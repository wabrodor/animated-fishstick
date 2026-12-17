import mongoose from 'mongoose';
import { CarePlan, CarePlanExecution, CareTask, LabInterpretation, Patient, PatientReview, User } from './models.js';

// Resolve the model from Mongoose at runtime. This avoids an ESM initialization
// edge case when patient-review.ts imports this module while the model module
// is still being evaluated.
const ClinicalSignal = mongoose.models.ClinicalSignal ?? mongoose.model('ClinicalSignal');
import { enqueueOutboxEvent } from './outbox.js';

export type ClinicalSignalSource = 'LAB_INTERPRETATION' | 'ADHERENCE_REVIEW';
export type ClinicalSignalKind = 'URGENT_LAB' | 'ABNORMAL_LAB' | 'LOW_ADHERENCE' | 'REPEATED_MISSED_TASKS';

function signalKey(source: ClinicalSignalSource, sourceId: string, kind: ClinicalSignalKind) {
  return `clinical-signal:${source}:${sourceId}:${kind}`;
}

export async function ensureLabClinicalSignals(input: { organizationId: string; patientId: string; interpretationId: string }) {
  const interpretation = await LabInterpretation.findOne({
    _id: input.interpretationId,
    organizationId: input.organizationId,
    patientId: input.patientId,
    clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] },
  }).lean();
  if (!interpretation) return { created: 0, idempotent: false };

  const kinds: ClinicalSignalKind[] = [];
  if (interpretation.urgentReview) kinds.push('URGENT_LAB');
  if (interpretation.suggestedDiscussionPoints.length > 0) kinds.push('ABNORMAL_LAB');
  let created = 0;

  for (const kind of kinds) {
    const key = signalKey('LAB_INTERPRETATION', String(interpretation._id), kind);
    const existing = await ClinicalSignal.findOne({
      organizationId: input.organizationId,
      signalKey: key,
    }).lean();
    if (existing) continue;

    let createdSignal;
    try {
      createdSignal = await ClinicalSignal.create({
        organizationId: input.organizationId,
        patientId: input.patientId,
        sourceType: 'LAB_INTERPRETATION',
        sourceId: interpretation._id,
        signalKey: key,
        kind,
        priority: kind === 'URGENT_LAB' ? 'HIGH' : 'MEDIUM',
        status: 'OPEN',
        summary: interpretation.clinicianSummary,
        evidence: {
          interpretationId: String(interpretation._id),
          labDocumentId: String(interpretation.labDocumentId),
          suggestedDiscussionPoints: interpretation.suggestedDiscussionPoints,
          confidence: interpretation.confidence,
        },
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      continue;
    }
    created += 1;
    await enqueueOutboxEvent({
      organizationId: input.organizationId,
      eventKey: `clinical-signal-opened:${key}`,
      eventType: 'CLINICAL_SIGNAL_OPENED',
      aggregateType: 'ClinicalSignal',
      aggregateId: createdSignal._id,
      payload: { organizationId: input.organizationId, patientId: input.patientId, signalKey: key, sourceType: 'LAB_INTERPRETATION', sourceId: String(interpretation._id), kind },
    });
  }
  return { created, idempotent: created === 0 };
}

export async function ensureAdherenceClinicalSignal(input: { organizationId: string; patientId: string; reviewId: string }) {
  const review = await PatientReview.findOne({ _id: input.reviewId, organizationId: input.organizationId, patientId: input.patientId, status: 'COMPLETED' }).lean();
  if (!review?.adherenceSnapshot) return null;
  const snapshot = review.adherenceSnapshot;
  const low = snapshot.totalDueTasks > 0 && snapshot.completionRate < 0.7;
  const missed = snapshot.overdueTasks >= 3;
  if (!low && !missed) return { created: 0, idempotent: false };

  const kind: ClinicalSignalKind = low ? 'LOW_ADHERENCE' : 'REPEATED_MISSED_TASKS';
  const key = signalKey('ADHERENCE_REVIEW', String(review._id), kind);
  const existing = await ClinicalSignal.findOne({ organizationId: input.organizationId, signalKey: key }).lean();
  if (existing) return { signal: existing, created: 0, idempotent: true };

  try {
    const signal = await ClinicalSignal.create({
      organizationId: input.organizationId,
      patientId: input.patientId,
      sourceType: 'ADHERENCE_REVIEW',
      sourceId: review._id,
      signalKey: key,
      kind,
      priority: low ? 'HIGH' : 'MEDIUM',
      status: 'OPEN',
      summary: low ? `Care-plan completion rate is ${Math.round(snapshot.completionRate * 100)}%.` : `${snapshot.overdueTasks} care tasks are overdue.`,
      evidence: { reviewId: String(review._id), completionRate: snapshot.completionRate, overdueTasks: snapshot.overdueTasks, skippedTasks: snapshot.skippedTasks, totalDueTasks: snapshot.totalDueTasks },
    });
    await enqueueOutboxEvent({ organizationId: input.organizationId, eventKey: `clinical-signal-opened:${key}`, eventType: 'CLINICAL_SIGNAL_OPENED', aggregateType: 'ClinicalSignal', aggregateId: signal._id, payload: { organizationId: input.organizationId, patientId: input.patientId, signalKey: key, sourceType: 'ADHERENCE_REVIEW', sourceId: String(review._id), kind } });
    return { signal: signal.toObject(), created: 1, idempotent: false };
  } catch (error) {
    if ((error as { code?: number })?.code !== 11000) throw error;
    const signal = await ClinicalSignal.findOne({ organizationId: input.organizationId, signalKey: key }).lean();
    return { signal, created: 0, idempotent: true };
  }
}

export type ClinicalSignalCoordinatorOutcome = 'REACHED' | 'NO_ANSWER' | 'APPOINTMENT_SCHEDULED' | 'PATIENT_DECLINED' | 'ESCALATED' | 'OTHER';

export async function reviewClinicalSignal(input: { organizationId: string; signalId: string; clinicianUserId: string; decision: 'ACTION_REQUIRED' | 'DISMISSED' | 'REVIEWED'; notes?: string }) {
  const signal = await ClinicalSignal.findOne({
    _id: input.signalId,
    organizationId: input.organizationId,
    status: { $in: ['OPEN', 'ACTION_REQUIRED'] },
  });
  if (!signal) return null;
  const patient = await Patient.findOne({ _id: signal.patientId, organizationId: input.organizationId, assignedClinicianId: input.clinicianUserId, status: 'ACTIVE' }).select('_id assignedClinicianId name').lean();
  if (!patient) return null;

  if (input.decision !== 'ACTION_REQUIRED') {
    // Coordinator work is operational only. The clinical signal remains ACTION_REQUIRED
    // until the coordinator has completed the linked task and recorded an outcome, and
    // the assigned clinician explicitly reviews it here.
    if (signal.status === 'ACTION_REQUIRED') {
      const followUp = signal.actionTaskId
        ? await CareTask.findOne({ _id: signal.actionTaskId, organizationId: input.organizationId, patientId: signal.patientId }).select('status coordinatorOutcome').lean()
        : null;
      if (!followUp || followUp.status !== 'COMPLETED' || !followUp.coordinatorOutcome) {
        return { errorCode: 'COORDINATOR_FOLLOW_UP_PENDING' as const };
      }
    }
    signal.status = input.decision === 'DISMISSED' ? 'DISMISSED' : 'REVIEWED';
    signal.reviewedByUserId = input.clinicianUserId as never;
    signal.reviewedAt = new Date();
    signal.reviewNotes = input.notes;
    await signal.save();
    return { signal: signal.toObject(), task: null };
  }

  // Preserve the existing schema invariant: every FOLLOW_UP must have a carePlanId.
  const execution = await CarePlanExecution.findOne({ organizationId: input.organizationId, patientId: signal.patientId, status: 'ACTIVE' }).sort({ startDate: -1 }).lean()
    ?? await CarePlanExecution.findOne({ organizationId: input.organizationId, patientId: signal.patientId }).sort({ startDate: -1 }).lean();
  const executionCarePlan = execution?.carePlanId
    ? await CarePlan.findOne({ _id: execution.carePlanId, organizationId: input.organizationId, patientId: signal.patientId }).select('_id').lean()
    : null;
  const carePlan = executionCarePlan ?? await CarePlan.findOne({ organizationId: input.organizationId, patientId: signal.patientId }).sort({ startDate: -1 }).select('_id').lean();
  const carePlanId = carePlan?._id;
  if (!carePlanId) return { errorCode: 'CARE_PLAN_REQUIRED' as const };
  const executionId = execution && executionCarePlan && String(execution.carePlanId) === String(carePlanId) ? execution._id : undefined;

  const taskKey = `CLINICAL_SIGNAL:${signal._id}`;
  let task = await CareTask.findOne({ organizationId: input.organizationId, clinicalSignalId: signal._id }).lean();
  const idempotent = Boolean(task);
  if (!task) {
    const dueAt = new Date(Date.now() + 60 * 60 * 1000);
    try {
      task = await CareTask.create({
        organizationId: input.organizationId,
        patientId: signal.patientId,
        carePlanId,
        ...(executionId ? { executionId } : {}),
        clinicalSignalId: signal._id,
        taskKey,
        type: 'FOLLOW_UP',
        title: 'Patient follow-up',
        dueAt,
        status: 'PENDING',
      }).then((doc) => doc.toObject());
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      task = await CareTask.findOne({ organizationId: input.organizationId, clinicalSignalId: signal._id }).lean();
    }
  }

  if (!task) return null;
  signal.status = 'ACTION_REQUIRED';
  signal.reviewedByUserId = input.clinicianUserId as never;
  signal.reviewedAt = new Date();
  signal.reviewNotes = input.notes;
  signal.actionTaskId = task._id;
  await signal.save();
  const patientName = `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim();
  await enqueueOutboxEvent({
    organizationId: input.organizationId,
    eventKey: `clinical-signal-action:${signal._id}`,
    eventType: 'CLINICAL_SIGNAL_ACTION_REQUIRED',
    aggregateType: 'ClinicalSignal',
    aggregateId: signal._id,
    payload: {
      organizationId: input.organizationId,
      patientId: String(signal.patientId),
      patientName,
      signalId: String(signal._id),
      signalKind: signal.kind,
      signalSummary: signal.summary,
      taskId: String(task._id),
    },
  });
  return { signal: signal.toObject(), task, idempotent };
}

const ACTIVE_COORDINATOR_TASK_STATUSES = ['PENDING', 'OVERDUE', 'SKIPPED'];

export async function claimClinicalSignalFollowUp(input: { organizationId: string; taskId: string; coordinatorUserId: string }) {
  const task = await CareTask.findOne({ _id: input.taskId, organizationId: input.organizationId, type: 'FOLLOW_UP', clinicalSignalId: { $type: 'objectId' } }).lean();
  if (!task) return { errorCode: 'COORDINATOR_TASK_NOT_FOUND' as const };
  if (!ACTIVE_COORDINATOR_TASK_STATUSES.includes(task.status)) return { errorCode: 'COORDINATOR_TASK_NOT_ACTIVE' as const };
  const currentOwner = task.assignedCoordinatorUserId ? String(task.assignedCoordinatorUserId) : null;
  if (currentOwner && currentOwner !== input.coordinatorUserId) return { errorCode: 'COORDINATOR_TASK_ALREADY_CLAIMED' as const, assignedCoordinatorUserId: currentOwner };

  const claimed = await CareTask.findOneAndUpdate(
    {
      _id: input.taskId,
      organizationId: input.organizationId,
      type: 'FOLLOW_UP',
      clinicalSignalId: { $type: 'objectId' },
      status: { $in: ACTIVE_COORDINATOR_TASK_STATUSES },
      $or: [
        { assignedCoordinatorUserId: { $exists: false } },
        { assignedCoordinatorUserId: null },
        { assignedCoordinatorUserId: input.coordinatorUserId },
      ],
    },
    { $set: { assignedCoordinatorUserId: input.coordinatorUserId, claimedAt: task.claimedAt ?? new Date() } },
    { new: true },
  ).lean();
  if (!claimed) return { errorCode: 'COORDINATOR_TASK_ALREADY_CLAIMED' as const };
  return { task: claimed };
}

export async function releaseClinicalSignalFollowUp(input: { organizationId: string; taskId: string; coordinatorUserId: string }) {
  const task = await CareTask.findOneAndUpdate(
    { _id: input.taskId, organizationId: input.organizationId, type: 'FOLLOW_UP', clinicalSignalId: { $type: 'objectId' }, assignedCoordinatorUserId: input.coordinatorUserId, status: { $in: ACTIVE_COORDINATOR_TASK_STATUSES } },
    { $unset: { assignedCoordinatorUserId: 1, claimedAt: 1 } },
    { new: true },
  ).lean();
  return task ? { task } : { errorCode: 'COORDINATOR_TASK_NOT_OWNED' as const };
}

export async function recordClinicalSignalCoordinatorOutcome(input: { organizationId: string; taskId: string; coordinatorUserId: string; outcome: ClinicalSignalCoordinatorOutcome; notes?: string }) {
  const now = new Date();
  const task = await CareTask.findOneAndUpdate(
    {
      _id: input.taskId,
      organizationId: input.organizationId,
      type: 'FOLLOW_UP',
      clinicalSignalId: { $type: 'objectId' },
      assignedCoordinatorUserId: input.coordinatorUserId,
      status: { $in: ACTIVE_COORDINATOR_TASK_STATUSES },
    },
    {
      $set: {
        coordinatorOutcome: input.outcome,
        coordinatorOutcomeNotes: input.notes ?? '',
        coordinatorOutcomeAt: now,
        coordinatorOutcomeByUserId: input.coordinatorUserId,
        contactStatus: input.outcome === 'NO_ANSWER' ? 'UNANSWERED' : 'CONTACTED',
        lastContactedAt: now,
        lastContactedByUserId: input.coordinatorUserId,
        contactNotes: input.notes ?? '',
      },
    },
    { new: true },
  ).lean();
  if (!task) return { errorCode: 'COORDINATOR_TASK_NOT_OWNED' as const };

  const [signalResult, patientResult] = await Promise.all([
    ClinicalSignal.findOne({ _id: task.clinicalSignalId, organizationId: input.organizationId, status: 'ACTION_REQUIRED' }).select('_id patientId reviewedByUserId').lean(),
    Patient.findOne({ _id: task.patientId, organizationId: input.organizationId, status: 'ACTIVE' }).select('assignedClinicianId name').lean(),
  ]);
  const signal = signalResult as unknown as { _id: unknown; reviewedByUserId?: unknown } | null;
  const patient = patientResult as unknown as { _id: unknown; assignedClinicianId?: unknown; name?: { first?: string; last?: string } } | null;
  const clinicianRecipientId = signal?.reviewedByUserId ?? patient?.assignedClinicianId;
  if (signal && patient && clinicianRecipientId) {
    const patientName = `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim();
    await enqueueOutboxEvent({
      organizationId: input.organizationId,
      eventKey: `clinical-signal-coordinator-outcome:${task._id}:${now.getTime()}`,
      eventType: 'CLINICAL_SIGNAL_COORDINATOR_OUTCOME_RECORDED',
      aggregateType: 'ClinicalSignal',
      aggregateId: String(signal._id),
      payload: {
        organizationId: input.organizationId,
        signalId: String(signal._id),
        taskId: String(task._id),
        patientId: String(patient._id),
        patientName,
        recipientUserId: String(clinicianRecipientId),
        outcome: input.outcome,
      },
    });
  }
  return { task };
}

export async function listClinicalSignals(input: { organizationId: string; status?: string; patientId?: string; clinicianUserId?: string; limit?: number }) {
  const query: Record<string, unknown> = { organizationId: input.organizationId };
  if (input.status) query.status = input.status;
  if (input.clinicianUserId) {
    const patients = await Patient.find({ organizationId: input.organizationId, assignedClinicianId: input.clinicianUserId }).select('_id').lean();
    const assignedPatientIds = patients.map((p) => String(p._id));
    if (input.patientId) {
      if (!assignedPatientIds.includes(input.patientId)) return [];
      query.patientId = input.patientId;
    } else {
      query.patientId = { $in: patients.map((p) => p._id) };
    }
  } else if (input.patientId) {
    query.patientId = input.patientId;
  }

  const signals = await ClinicalSignal.find(query).sort({ priority: -1, createdAt: 1 }).limit(Math.min(input.limit ?? 100, 200)).lean();
  const signalIds = signals.map((signal) => signal._id);
  const actionTaskIds = signals.map((signal) => signal.actionTaskId).filter(Boolean);
  if (!signalIds.length && !actionTaskIds.length) return signals;

  const tasks = await CareTask.find({
    organizationId: input.organizationId,
    $or: [
      ...(signalIds.length ? [{ clinicalSignalId: { $in: signalIds } }] : []),
      ...(actionTaskIds.length ? [{ _id: { $in: actionTaskIds } }] : []),
    ],
  }).select('_id patientId carePlanId clinicalSignalId status dueAt assignedCoordinatorUserId claimedAt coordinatorOutcome coordinatorOutcomeNotes coordinatorOutcomeAt coordinatorOutcomeByUserId completedAt').lean();
  const taskBySignal = new Map(tasks.filter((task) => task.clinicalSignalId).map((task) => [String(task.clinicalSignalId), task]));
  const taskById = new Map(tasks.map((task) => [String(task._id), task]));
  const coordinatorIds = [...new Set(tasks.flatMap((task) => [task.assignedCoordinatorUserId, task.coordinatorOutcomeByUserId].filter(Boolean).map(String)))];
  const coordinators = coordinatorIds.length ? await User.find({ _id: { $in: coordinatorIds }, organizationId: input.organizationId }).select('_id name').lean() : [];
  const coordinatorNames = new Map(coordinators.map((user) => [String(user._id), user.name]));

  return signals.map((signal) => {
    const task = taskBySignal.get(String(signal._id)) ?? (signal.actionTaskId ? taskById.get(String(signal.actionTaskId)) : undefined);
    const assignedId = task?.assignedCoordinatorUserId ? String(task.assignedCoordinatorUserId) : null;
    const outcomeById = task?.coordinatorOutcomeByUserId ? String(task.coordinatorOutcomeByUserId) : null;
    return {
      ...signal,
      coordinatorFollowUp: task ? {
        taskId: String(task._id),
        carePlanId: String(task.carePlanId),
        status: task.status,
        dueAt: task.dueAt,
        assignedCoordinatorUserId: assignedId,
        assignedCoordinatorName: assignedId ? coordinatorNames.get(assignedId) ?? null : null,
        claimedAt: task.claimedAt ?? null,
        outcome: task.coordinatorOutcome ?? null,
        outcomeNotes: task.coordinatorOutcomeNotes ?? null,
        outcomeAt: task.coordinatorOutcomeAt ?? null,
        outcomeByUserId: outcomeById,
        outcomeByName: outcomeById ? coordinatorNames.get(outcomeById) ?? null : null,
        completedAt: task.completedAt ?? null,
      } : null,
    };
  });
}
