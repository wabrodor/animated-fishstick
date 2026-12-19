import { randomUUID } from 'node:crypto';
import { env } from './config.js';
import { buildCareCoordinationNarrative, buildHypertensionProgressSummary, buildPatientEngagementNarrative, type HypertensionProgressSummary } from './ai.js';
import { AIAnalysis, Appointment, CarePlan, CareTask, CoordinatorEscalation, LabInterpretation, MedicationRecord, Patient, VitalRecord } from './models.js';

export const AI_ORCHESTRATOR_VERSION = 'apexcare-orchestrator-v1';
export const CLINICAL_AGENT_PROMPT_VERSION = 'hypertension-clinical-summary-v1';

export type ClinicalIntelligenceRequest = {
  organizationId: string;
  patientId: string;
  requestedByUserId: string;
  triggerEvent: string;
  idempotencyKey?: string;
};

function safeIdempotencyKey(value?: string): string {
  const candidate = value?.trim() || randomUUID();
  if (candidate.length > 180 || !/^[a-zA-Z0-9._:-]+$/.test(candidate)) {
    throw new Error('AI_IDEMPOTENCY_KEY_INVALID');
  }
  return candidate;
}

/**
 * MVP orchestrator entry point for clinician-requested hypertension analysis.
 * It deliberately delegates clinical summarisation to the existing AI service;
 * it does not duplicate its prompt, data queries, or model-provider integration.
 */
export async function runClinicalIntelligence(input: ClinicalIntelligenceRequest): Promise<HypertensionProgressSummary | null> {
  const patient = await Patient.findOne({
    _id: input.patientId,
    organizationId: input.organizationId,
    status: 'ACTIVE',
    assignedClinicianId: input.requestedByUserId,
    conditions: { $elemMatch: { code: 'HYPERTENSION', status: { $ne: 'INACTIVE' } } },
  }).select('_id').lean();

  if (!patient) return null;

  const idempotencyKey = safeIdempotencyKey(input.idempotencyKey);
  const existing = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
  if (existing) {
    if (String(existing.patientId) !== input.patientId || String(existing.requestedByUserId) !== input.requestedByUserId || existing.agentType !== 'CLINICAL') {
      throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    }
    if (existing.status === 'COMPLETED' && existing.result) {
      return existing.result as HypertensionProgressSummary;
    }
    if (existing.status === 'PROCESSING') throw new Error('AI_ANALYSIS_IN_PROGRESS');
    throw new Error('AI_ANALYSIS_PREVIOUSLY_FAILED');
  }

  let audit;
  try {
    audit = await AIAnalysis.create({
      organizationId: input.organizationId,
      patientId: input.patientId,
      requestedByUserId: input.requestedByUserId,
      agentType: 'CLINICAL',
      triggerType: 'USER_REQUEST',
      triggerEvent: input.triggerEvent.slice(0, 120),
      idempotencyKey,
      status: 'PROCESSING',
      orchestratorVersion: AI_ORCHESTRATOR_VERSION,
      promptVersion: CLINICAL_AGENT_PROMPT_VERSION,
      startedAt: new Date(),
    });
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    const concurrent = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
    if (concurrent && (String(concurrent.patientId) !== input.patientId || String(concurrent.requestedByUserId) !== input.requestedByUserId || concurrent.agentType !== 'CLINICAL')) {
      throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    }
    if (concurrent?.status === 'COMPLETED' && concurrent.result) {
      return concurrent.result as HypertensionProgressSummary;
    }
    throw new Error('AI_ANALYSIS_IN_PROGRESS');
  }

  try {
    const summary = await buildHypertensionProgressSummary(input.organizationId, input.patientId);
    if (!summary) {
      await AIAnalysis.updateOne({ _id: audit._id, organizationId: input.organizationId }, { $set: { status: 'FAILED', safeErrorCode: 'PATIENT_CONTEXT_UNAVAILABLE', completedAt: new Date() } });
      return null;
    }

    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      {
        $set: {
          status: 'COMPLETED',
          result: summary,
          provider: summary.ai.generatedText ? env.AI_PROVIDER : undefined,
          model: summary.ai.generatedText ? env.AI_MODEL : undefined,
          completedAt: new Date(),
        },
        $unset: { safeErrorCode: 1 },
      },
    );
    return summary;
  } catch (error) {
    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      { $set: { status: 'FAILED', safeErrorCode: 'AI_ORCHESTRATION_FAILED', completedAt: new Date() } },
    );
    throw error;
  }
}


export const COORDINATION_AGENT_PROMPT_VERSION = 'hypertension-coordination-rules-v1';

export type CoordinationAttentionItem = {
  source: 'CARE_TASK' | 'COORDINATOR_ESCALATION';
  sourceId: string;
  category: 'OVERDUE_TASK' | 'SKIPPED_TASK' | 'DUE_SOON' | 'UNCLAIMED_FOLLOW_UP' | 'NON_ADHERENCE_ESCALATION';
  operationalPriority: 'HIGH' | 'MEDIUM' | 'LOW';
  title: string;
  dueAt?: string;
  daysOverdue?: number;
  assignedCoordinatorUserId?: string | null;
  requiresCoordinatorClaim?: boolean;
  reason: string;
  suggestedNextStep: string;
};

export type CareCoordinationSummary = {
  patientId: string;
  generatedAt: string;
  scope: 'HYPERTENSION_COORDINATION';
  counts: {
    pendingTasks: number;
    overdueTasks: number;
    skippedTasks: number;
    dueSoonTasks: number;
    unclaimedFollowUps: number;
    openEscalations: number;
  };
  attentionItems: CoordinationAttentionItem[];
  recommendations: string[];
  humanActionRequired: boolean;
  clinicalUrgencyAssessed: false;
  ai: { enabled: boolean; provider: string | null; model: string | null; narrative: string | null };
};

/**
 * Coordinator-facing operational intelligence. It uses existing CareTask and
 * CoordinatorEscalation records only; it does not expose ClinicalSignal details,
 * create/close tasks, or make clinical urgency decisions.
 */
export async function runCareCoordinationIntelligence(input: ClinicalIntelligenceRequest): Promise<CareCoordinationSummary | null> {
  const patient = await Patient.findOne({
    _id: input.patientId,
    organizationId: input.organizationId,
    status: 'ACTIVE',
    conditions: { $elemMatch: { code: 'HYPERTENSION', status: { $ne: 'INACTIVE' } } },
  }).select('_id').lean();
  if (!patient) return null;

  const idempotencyKey = safeIdempotencyKey(input.idempotencyKey);
  const existing = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
  if (existing) {
    if (String(existing.patientId) !== input.patientId || String(existing.requestedByUserId) !== input.requestedByUserId || existing.agentType !== 'COORDINATION') {
      throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    }
    if (existing.status === 'COMPLETED' && existing.result) return existing.result as CareCoordinationSummary;
    if (existing.status === 'PROCESSING') throw new Error('AI_ANALYSIS_IN_PROGRESS');
    throw new Error('AI_ANALYSIS_PREVIOUSLY_FAILED');
  }

  let audit;
  try {
    audit = await AIAnalysis.create({
      organizationId: input.organizationId,
      patientId: input.patientId,
      requestedByUserId: input.requestedByUserId,
      agentType: 'COORDINATION',
      triggerType: 'USER_REQUEST',
      triggerEvent: input.triggerEvent.slice(0, 120),
      idempotencyKey,
      status: 'PROCESSING',
      orchestratorVersion: AI_ORCHESTRATOR_VERSION,
      promptVersion: COORDINATION_AGENT_PROMPT_VERSION,
      startedAt: new Date(),
    });
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    const concurrent = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
    if (concurrent && (String(concurrent.patientId) !== input.patientId || String(concurrent.requestedByUserId) !== input.requestedByUserId || concurrent.agentType !== 'COORDINATION')) {
      throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    }
    if (concurrent?.status === 'COMPLETED' && concurrent.result) return concurrent.result as CareCoordinationSummary;
    throw new Error('AI_ANALYSIS_IN_PROGRESS');
  }

  try {
    const now = new Date();
    const [tasks, escalations] = await Promise.all([
      CareTask.find({ organizationId: input.organizationId, patientId: input.patientId, status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] } })
        .sort({ dueAt: 1 }).limit(200)
        .select('_id type title dueAt status assignedCoordinatorUserId clinicalSignalId contactStatus')
        .lean(),
      CoordinatorEscalation.find({ organizationId: input.organizationId, patientId: input.patientId, status: 'OPEN' })
        .sort({ priority: -1, openedAt: 1 }).limit(50)
        .select('_id reason priority openedAt evidence')
        .lean(),
    ]);

    const attentionItems: CoordinationAttentionItem[] = [];
    let overdueTasks = 0;
    let skippedTasks = 0;
    let dueSoonTasks = 0;
    let unclaimedFollowUps = 0;
    let pendingTasks = 0;

    for (const task of tasks) {
      const dueAt = new Date(task.dueAt);
      const isOverdue = task.status === 'OVERDUE' || (task.status === 'PENDING' && dueAt.getTime() < now.getTime());
      const daysOverdue = isOverdue ? Math.max(1, Math.ceil((now.getTime() - dueAt.getTime()) / 86400000)) : 0;
      const isSkipped = task.status === 'SKIPPED';
      const isPending = task.status === 'PENDING' && !isOverdue;
      const isDueSoon = isPending && dueAt.getTime() <= now.getTime() + 48 * 60 * 60 * 1000;
      const isSignalLinkedFollowUp = Boolean(task.clinicalSignalId);
      const isUnclaimedFollowUp = isSignalLinkedFollowUp && !task.assignedCoordinatorUserId;

      if (isPending) pendingTasks += 1;
      if (isOverdue) overdueTasks += 1;
      if (isSkipped) skippedTasks += 1;
      if (isDueSoon) dueSoonTasks += 1;
      if (isUnclaimedFollowUp) unclaimedFollowUps += 1;

      if (!isOverdue && !isSkipped && !isDueSoon && !isUnclaimedFollowUp) continue;

      const category: CoordinationAttentionItem['category'] = isOverdue
        ? 'OVERDUE_TASK'
        : isSkipped
          ? 'SKIPPED_TASK'
          : isUnclaimedFollowUp
            ? 'UNCLAIMED_FOLLOW_UP'
            : 'DUE_SOON';
      const operationalPriority: CoordinationAttentionItem['operationalPriority'] = isOverdue && daysOverdue > 7
        ? 'HIGH'
        : isOverdue || isSkipped
          ? 'MEDIUM'
          : 'LOW';
      const title = isSignalLinkedFollowUp ? 'Patient follow-up' : task.title;
      const reason = isOverdue
        ? `This task is ${daysOverdue} day${daysOverdue === 1 ? '' : 's'} past its due date.`
        : isSkipped
          ? 'This task was skipped and may need coordinator review.'
          : isUnclaimedFollowUp
            ? 'A patient follow-up is awaiting coordinator assignment.'
            : 'This task is due within the next 48 hours.';
      const suggestedNextStep = isOverdue
        ? 'Review the task and contact the patient or reschedule it according to the existing workflow.'
        : isSkipped
          ? 'Check why the task was skipped and decide whether it should be rescheduled.'
          : isUnclaimedFollowUp
            ? 'Claim the follow-up through the existing coordinator workflow.'
            : 'Check whether the patient needs a reminder before the due date.';

      attentionItems.push({
        source: 'CARE_TASK',
        sourceId: String(task._id),
        category,
        operationalPriority,
        title,
        dueAt: dueAt.toISOString(),
        ...(isOverdue ? { daysOverdue } : {}),
        assignedCoordinatorUserId: task.assignedCoordinatorUserId ? String(task.assignedCoordinatorUserId) : null,
        ...(isSignalLinkedFollowUp ? { requiresCoordinatorClaim: true } : {}),
        reason,
        suggestedNextStep,
      });
    }

    for (const escalation of escalations) {
      attentionItems.push({
        source: 'COORDINATOR_ESCALATION',
        sourceId: String(escalation._id),
        category: 'NON_ADHERENCE_ESCALATION',
        operationalPriority: escalation.priority === 'HIGH' ? 'HIGH' : escalation.priority === 'LOW' ? 'LOW' : 'MEDIUM',
        title: 'Patient adherence follow-up',
        reason: escalation.reason === 'LOW_ADHERENCE'
          ? 'An existing non-adherence escalation is open.'
          : 'An existing repeated-missed-task escalation is open.',
        suggestedNextStep: 'Review the existing escalation and record the coordinator outcome using the current workflow.',
      });
    }

    const priorityRank = { HIGH: 0, MEDIUM: 1, LOW: 2 };
    attentionItems.sort((a, b) => priorityRank[a.operationalPriority] - priorityRank[b.operationalPriority]);
    const recommendations: string[] = [];
    if (overdueTasks) recommendations.push('Review overdue tasks, starting with the oldest; use the existing task completion or rescheduling workflow.');
    if (skippedTasks) recommendations.push('Review skipped tasks and document whether follow-up is still required.');
    if (unclaimedFollowUps) recommendations.push('Assign or claim unclaimed patient follow-ups using the existing coordinator workflow.');
    if (dueSoonTasks) recommendations.push('Check tasks due within 48 hours and send reminders where appropriate.');
    if (escalations.length) recommendations.push('Review open non-adherence escalations and record their outcomes.');

    const summary: CareCoordinationSummary = {
      patientId: input.patientId,
      generatedAt: now.toISOString(),
      scope: 'HYPERTENSION_COORDINATION',
      counts: { pendingTasks, overdueTasks, skippedTasks, dueSoonTasks, unclaimedFollowUps, openEscalations: escalations.length },
      attentionItems,
      recommendations,
      humanActionRequired: attentionItems.length > 0,
      clinicalUrgencyAssessed: false,
      ai: { enabled: false, provider: null, model: null, narrative: null },
    };
    const narrative = await buildCareCoordinationNarrative({
      counts: summary.counts,
      attentionItems: summary.attentionItems.map(({ source, category, operationalPriority, dueAt, daysOverdue, reason, suggestedNextStep }) => ({ source, category, operationalPriority, dueAt, daysOverdue, reason, suggestedNextStep })),
      recommendations: summary.recommendations,
    });
    summary.ai = {
      enabled: Boolean(narrative),
      provider: narrative ? env.AI_PROVIDER : null,
      model: narrative ? (env.AI_MODEL ?? null) : null,
      narrative,
    };

    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      { $set: { status: 'COMPLETED', result: summary, provider: narrative ? env.AI_PROVIDER : undefined, model: narrative ? env.AI_MODEL : undefined, completedAt: new Date() }, $unset: { safeErrorCode: 1 } },
    );
    return summary;
  } catch (error) {
    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      { $set: { status: 'FAILED', safeErrorCode: 'COORDINATION_ANALYSIS_FAILED', completedAt: new Date() } },
    );
    throw error;
  }
}


export const PATIENT_ENGAGEMENT_AGENT_PROMPT_VERSION = 'patient-engagement-adherence-v1';

export type PatientEngagementSummary = {
  patientId: string;
  generatedAt: string;
  scope: 'PATIENT_ENGAGEMENT';
  headline: string;
  narrative: string | null;
  metrics: {
    completedTasks: number;
    totalTasks: number;
    overdueTasks: number;
    dueSoonTasks: number;
    activeMedicationRecords: number;
    latestBloodPressure: { systolic: number; diastolic: number; recordedAt: string } | null;
    upcomingAppointment: { startsAt: string; status: 'REQUESTED' | 'SCHEDULED'; type: string } | null;
    latestApprovedLabSummary: string | null;
  };
  focusItems: Array<{ title: string; detail: string; type: 'CARE_TASK' | 'VITALS' | 'CARE_PLAN' }>;
  ai: { enabled: boolean; provider: string | null; model: string | null };
  limitations: string[];
};

/**
 * Patient-facing engagement intelligence. It uses only the authenticated
 * patient's own record and patient-visible facts. Deterministic code calculates
 * metrics and focus items; the LLM may only explain those facts.
 */
export async function runPatientEngagementIntelligence(input: {
  organizationId: string;
  patientId: string;
  patientIdentityId?: string;
  idempotencyKey?: string;
  triggerType?: 'USER_REQUEST' | 'EVENT' | 'SCHEDULED';
  triggerEvent?: string;
}): Promise<PatientEngagementSummary | null> {
  const patient = await Patient.findOne({
    _id: input.patientId,
    organizationId: input.organizationId,
    status: 'ACTIVE',
  }).select('_id conditions').lean();
  if (!patient) return null;

  const idempotencyKey = safeIdempotencyKey(input.idempotencyKey);
  const existing = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
  if (existing) {
    if (
      String(existing.patientId) !== input.patientId ||
      (input.patientIdentityId ? String(existing.requestedByPatientIdentityId ?? '') !== input.patientIdentityId : Boolean(existing.requestedByPatientIdentityId)) ||
      existing.agentType !== 'PATIENT_ENGAGEMENT_LIFESTYLE'
    ) throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    if (existing.status === 'COMPLETED' && existing.result) return existing.result as PatientEngagementSummary;
    if (existing.status === 'PROCESSING') throw new Error('AI_ANALYSIS_IN_PROGRESS');
    throw new Error('AI_ANALYSIS_PREVIOUSLY_FAILED');
  }

  let audit;
  try {
    audit = await AIAnalysis.create({
      organizationId: input.organizationId,
      patientId: input.patientId,
      ...(input.patientIdentityId ? { requestedByPatientIdentityId: input.patientIdentityId } : {}),
      agentType: 'PATIENT_ENGAGEMENT_LIFESTYLE',
      triggerType: input.triggerType ?? 'USER_REQUEST',
      triggerEvent: input.triggerEvent ?? 'PATIENT_HOME_SUMMARY',
      idempotencyKey,
      status: 'PROCESSING',
      orchestratorVersion: AI_ORCHESTRATOR_VERSION,
      promptVersion: PATIENT_ENGAGEMENT_AGENT_PROMPT_VERSION,
      startedAt: new Date(),
    });
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    const concurrent = await AIAnalysis.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
    if (concurrent && (
      String(concurrent.patientId) !== input.patientId ||
      (input.patientIdentityId ? String(concurrent.requestedByPatientIdentityId ?? '') !== input.patientIdentityId : Boolean(concurrent.requestedByPatientIdentityId)) ||
      concurrent.agentType !== 'PATIENT_ENGAGEMENT_LIFESTYLE'
    )) throw new Error('AI_IDEMPOTENCY_KEY_CONFLICT');
    if (concurrent?.status === 'COMPLETED' && concurrent.result) return concurrent.result as PatientEngagementSummary;
    throw new Error('AI_ANALYSIS_IN_PROGRESS');
  }

  try {
    const now = new Date();
    const [tasks, plan, medications, latestVital, upcomingAppointment, latestApprovedLab] = await Promise.all([
      CareTask.find({ organizationId: input.organizationId, patientId: input.patientId })
        .sort({ dueAt: 1 }).limit(100).select('_id title type dueAt status').lean(),
      CarePlan.findOne({ organizationId: input.organizationId, patientId: input.patientId, status: { $in: ['ACTIVE', 'PAUSED'] } })
        .sort({ startDate: -1 }).select('condition status goals').lean(),
      MedicationRecord.find({ clinicOrganizationId: input.organizationId, patientId: input.patientId, status: 'ACTIVE' })
        .select('_id').lean(),
      VitalRecord.findOne({ organizationId: input.organizationId, patientId: input.patientId })
        .sort({ recordedAt: -1 }).select('bloodPressure recordedAt').lean(),
      Appointment.findOne({ organizationId: input.organizationId, patientId: input.patientId, status: { $in: ['REQUESTED', 'SCHEDULED'] }, startsAt: { $gte: now } })
        .sort({ startsAt: 1 }).select('startsAt status type').lean(),
      LabInterpretation.findOne({ organizationId: input.organizationId, patientId: input.patientId, clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] }, patientApprovedSummary: { $exists: true, $ne: '' } })
        .sort({ createdAt: -1 }).select('patientApprovedSummary createdAt').lean(),
    ]);

    const completedTasks = tasks.filter((task) => task.status === 'COMPLETED').length;
    const overdueTasks = tasks.filter((task) => task.status === 'OVERDUE' || (task.status === 'PENDING' && new Date(task.dueAt).getTime() < now.getTime())).length;
    const dueSoon = tasks.filter((task) => task.status === 'PENDING' && new Date(task.dueAt).getTime() >= now.getTime() && new Date(task.dueAt).getTime() <= now.getTime() + 7 * 86400000);
    const latestBloodPressure = latestVital?.bloodPressure
      ? { systolic: latestVital.bloodPressure.systolic, diastolic: latestVital.bloodPressure.diastolic, recordedAt: new Date(latestVital.recordedAt).toISOString() }
      : null;

    const focusItems: PatientEngagementSummary['focusItems'] = [];
    if (overdueTasks > 0) focusItems.push({
      title: 'A care-plan task needs attention',
      detail: `${overdueTasks} task${overdueTasks === 1 ? ' is' : 's are'} overdue. Contact your clinic if you need help completing or rescheduling them.`,
      type: 'CARE_TASK',
    });
    if (dueSoon.length > 0) focusItems.push({
      title: 'Coming up this week',
      detail: `${dueSoon.length} care-plan task${dueSoon.length === 1 ? ' is' : 's are'} due within the next seven days.`,
      type: 'CARE_TASK',
    });
    if (!latestBloodPressure) focusItems.push({
      title: 'Keep your readings up to date',
      detail: 'No blood-pressure reading is available in your shared record yet. Follow your clinic’s instructions for recording your readings.',
      type: 'VITALS',
    });
    if (!plan) focusItems.push({
      title: 'Check your care plan',
      detail: 'An active care plan is not currently available in your patient record. Contact your clinic for guidance.',
      type: 'CARE_PLAN',
    });

    const headline = overdueTasks > 0
      ? 'Let’s work through your next care steps.'
      : tasks.length > 0 && completedTasks === tasks.length
        ? 'You have completed all recorded care tasks.'
        : 'Keep moving forward with your care plan.';
    const safeInput = {
      taskProgress: { completed: completedTasks, total: tasks.length, overdue: overdueTasks, dueWithinSevenDays: dueSoon.length },
      activeCarePlan: plan ? { condition: plan.condition, status: plan.status, goals: (plan.goals ?? []).slice(0, 5).map((goal: any) => ({ title: goal.title, target: goal.target })) } : null,
      activeMedicationRecordCount: medications.length,
      latestBloodPressure,
      upcomingAppointment: upcomingAppointment ? { startsAt: new Date(upcomingAppointment.startsAt).toISOString(), status: upcomingAppointment.status === 'REQUESTED' ? 'REQUESTED' : 'SCHEDULED', type: upcomingAppointment.type } : null,
      latestApprovedLabSummary: latestApprovedLab?.patientApprovedSummary ?? null,
      note: 'Medication records indicate what is listed in the clinic record only; they do not prove doses were taken. Blood pressure is reported as a recorded measurement only, without clinical interpretation. Lab information is included only after clinician approval. Appointment requests are not confirmed bookings.',
    };
    const narrative = await buildPatientEngagementNarrative(safeInput);
    const summary: PatientEngagementSummary = {
      patientId: input.patientId,
      generatedAt: now.toISOString(),
      scope: 'PATIENT_ENGAGEMENT',
      headline,
      narrative,
      metrics: {
        completedTasks,
        totalTasks: tasks.length,
        overdueTasks,
        dueSoonTasks: dueSoon.length,
        activeMedicationRecords: medications.length,
        latestBloodPressure,
        upcomingAppointment: upcomingAppointment ? { startsAt: new Date(upcomingAppointment.startsAt).toISOString(), status: upcomingAppointment.status === 'REQUESTED' ? 'REQUESTED' : 'SCHEDULED', type: upcomingAppointment.type } : null,
        latestApprovedLabSummary: latestApprovedLab?.patientApprovedSummary ?? null,
      },
      focusItems,
  ai: {
  enabled: Boolean(narrative),
  provider: narrative ? (env.AI_PROVIDER ?? null) : null,
  model: narrative ? (env.AI_MODEL ?? null) : null
},
      limitations: [
        'This is a care-engagement summary, not a medical diagnosis.',
        'Medication records do not confirm whether a dose was taken.',
        'Do not change medicines or treatment based on this summary; contact your clinic for medical advice.',
      ],
    };

    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      { $set: { status: 'COMPLETED', result: summary, provider: narrative ? env.AI_PROVIDER : undefined, model: narrative ? env.AI_MODEL : undefined, completedAt: new Date() }, $unset: { safeErrorCode: 1 } },
    );
    return summary;
  } catch (error) {
    await AIAnalysis.updateOne(
      { _id: audit._id, organizationId: input.organizationId, status: 'PROCESSING' },
      { $set: { status: 'FAILED', safeErrorCode: 'PATIENT_ENGAGEMENT_ANALYSIS_FAILED', completedAt: new Date() } },
    );
    throw error;
  }
}
