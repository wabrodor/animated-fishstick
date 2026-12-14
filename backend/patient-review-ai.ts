import { CarePlan, CarePlanExecution, CarePlanMilestone, CareTask, LabResult, MedicationRecord, Patient, PatientReview, PatientReviewSummary, VitalRecord } from './models.js';
import { env } from './config.js';

export type PatientReviewSummaryResult = {
  summary: Record<string, unknown>;
  idempotent: boolean;
};

type GeneratedSummary = {
  clinicianSummary: string;
  patientSummary: string;
  suggestedActions: string[];
  clinicianReviewRequired: boolean;
};

function summaryKey(reviewId: string, version = 1) {
  return `patient-review-summary:${reviewId}:v${version}`;
}

async function callReviewSummaryAi(input: Record<string, unknown>): Promise<GeneratedSummary | null> {
  if (!env.AI_ENABLED || !env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) return null;

  const response = await fetch(`${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({
      model: env.AI_MODEL,
      temperature: 0.1,
      max_completion_tokens: 1200,
      response_format: { type: 'json_object' },
      messages: [
        {
          role: 'system',
          content: 'You are a clinical documentation assistant for chronic-care follow-up. Use only supplied minimized, de-identified structured facts. Keep output concise. Produce JSON with clinicianSummary, patientSummary, suggestedActions, and clinicianReviewRequired. clinicianSummary is a compact snapshot for the treating clinician, comparing the current review with the supplied active care plan goals and tasks where useful. Mention relevant current plan items and whether the review data indicates follow-up is due; do not claim tasks are complete unless supplied data says so. patientSummary must be understandable to a patient and written in the supplied language. Do not diagnose, prescribe, change medication, invent facts, or claim that a suggested action was ordered. Suggested actions are questions or follow-up considerations for the clinician/staff. The clinician remains the final authority.',
        },
        { role: 'user', content: JSON.stringify(input) },
      ],
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`AI review summary request failed with HTTP ${response.status}.`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const content = body.choices?.[0]?.message?.content?.trim();
  if (!content) throw new Error('AI review summary response was empty.');
  let parsed: Partial<GeneratedSummary>;
  try {
    parsed = JSON.parse(content) as Partial<GeneratedSummary>;
  } catch {
    throw new Error('AI review summary response was not valid JSON.');
  }
  if (typeof parsed.clinicianSummary !== 'string' || typeof parsed.patientSummary !== 'string' || !Array.isArray(parsed.suggestedActions)) {
    throw new Error('AI review summary response did not contain the required fields.');
  }
  return {
    clinicianSummary: parsed.clinicianSummary.trim(),
    patientSummary: parsed.patientSummary.trim(),
    suggestedActions: parsed.suggestedActions.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean).slice(0, 10),
    clinicianReviewRequired: parsed.clinicianReviewRequired !== false,
  };
}

async function buildReviewSummaryInput(organizationId: string, patientId: string, reviewId: string) {
  const review = await PatientReview.findOne({ _id: reviewId, organizationId, patientId }).lean();
  if (!review) return null;
  const [patient, execution, milestone] = await Promise.all([
    Patient.findOne({ _id: patientId, organizationId, status: 'ACTIVE' }).lean(),
    CarePlanExecution.findOne({ _id: review.executionId, organizationId, patientId }).lean(),
    CarePlanMilestone.findOne({ _id: review.milestoneId, organizationId, patientId, executionId: review.executionId }).lean(),
  ]);
  if (!patient || !execution || !milestone) return null;
  const [plan, medications, labs] = await Promise.all([
    CarePlan.findOne({ _id: execution.carePlanId, organizationId, patientId }).select('condition summary goals version startDate endDate').lean(),
    MedicationRecord.find({ clinicOrganizationId: organizationId, patientId, status: 'ACTIVE' }).select('name strength dose route frequency').limit(12).lean(),
    LabResult.find({ organizationId, patientId, reviewStatus: { $ne: 'SUPERSEDED' } }).sort({ createdAt: -1 }).select('normalizedTestName valueText unit abnormalFlag reviewStatus').limit(12).lean(),
  ]);
  const planTasks = await CareTask.find({ organizationId, patientId, carePlanId: execution.carePlanId }).sort({ dueAt: 1 }).limit(20).select('type title dueAt status').lean();
  const vitals = review.vitalsRecordId
    ? await VitalRecord.findOne({ _id: review.vitalsRecordId, organizationId, patientId }).lean()
    : null;
  const safeAnswerValues = new Set(['yes', 'no', 'not sure', 'unknown', 'declined', 'daily', '2–3 times a week', 'occasionally', 'not checking', '1–2 doses', 'several doses']);
  return {
    executionId: String(execution._id),
    milestoneId: String(milestone._id),
    prompt: {
    language: (patient.preferredLanguage || 'en').replace(/[^a-zA-Z-]/g, '').slice(0, 12) || 'en',
    condition: execution.condition,
    reviewDay: milestone.day,
    // Exclude free text, names, dates, record IDs, contact data and coordinator notes.
    answers: (review.answers || []).slice(0, 20).map((answer) => ({
      topic: answer.topic,
      answered: Boolean(answer.answer?.trim()),
      ...(answer.answer && safeAnswerValues.has(answer.answer.trim().toLowerCase()) ? { selectedResponse: answer.answer.trim() } : {}),
    })),
    vitals: vitals ? {
      ...(vitals.bloodPressure ? { bloodPressure: { systolic: vitals.bloodPressure.systolic, diastolic: vitals.bloodPressure.diastolic } } : {}),
      ...(vitals.bloodSugar ? { bloodSugar: { type: vitals.bloodSugar.type, unit: vitals.bloodSugar.unit, value: vitals.bloodSugar.value } } : {}),
      ...(vitals.weightKg != null ? { weightKg: vitals.weightKg } : {}),
      symptomCount: vitals.symptoms?.length || 0,
    } : null,
    activeMedications: medications.map((item) => ({ name: item.name, ...(item.strength ? { strength: item.strength } : {}), ...(item.dose ? { dose: item.dose } : {}), ...(item.route ? { route: item.route } : {}), ...(item.frequency ? { frequency: item.frequency } : {}) })),
    recentLabResults: labs.map((item) => ({ test: item.normalizedTestName.replace(/[^A-Z0-9 _-]/gi, '').slice(0, 80), value: item.valueText.replace(/[^A-Za-z0-9 .,+-]/g, '').slice(0, 40), ...(item.unit ? { unit: item.unit.replace(/[^A-Za-z0-9/%.-]/g, '').slice(0, 20) } : {}), flag: item.abnormalFlag, verified: item.reviewStatus === 'VERIFIED' })),
    activeCarePlan: plan ? {
      version: plan.version ?? 1,
      summary: plan.summary?.slice(0, 1600) ?? '',
      goals: (plan.goals || []).slice(0, 10).map((goal) => ({ title: goal.title, ...(goal.target ? { target: goal.target } : {}), ...(goal.unit ? { unit: goal.unit } : {}) })),
      tasks: planTasks.map((task) => ({ type: task.type, title: task.title, dueAt: task.dueAt.toISOString(), status: task.status })),
    } : null,
    hasActivePlan: Boolean(plan),
    },
  };
}

export async function generatePatientReviewSummary(input: {
  organizationId: string;
  patientId: string;
  reviewId: string;
  version?: number;
  now?: Date;
}): Promise<PatientReviewSummaryResult | null> {
  const version = input.version ?? 1;
  const key = summaryKey(input.reviewId, version);
  const now = input.now ?? new Date();
  const source = await buildReviewSummaryInput(input.organizationId, input.patientId, input.reviewId);
  if (!source) return null;

  const existing = await PatientReviewSummary.findOne({ organizationId: input.organizationId, summaryKey: key }).lean();
  if (existing?.status === 'COMPLETED' || existing?.status === 'GENERATING') {
    return { summary: existing as unknown as Record<string, unknown>, idempotent: true };
  }

  let claimed;
  if (existing?.status === 'FAILED') {
    claimed = await PatientReviewSummary.findOneAndUpdate(
      { _id: existing._id, organizationId: input.organizationId, status: 'FAILED' },
      { $set: { status: 'GENERATING', generationStartedAt: now, lastError: undefined, patientId: input.patientId, reviewId: input.reviewId, executionId: source.executionId, milestoneId: source.milestoneId, language: source.prompt.language }, $inc: { attempts: 1 } },
      { new: true },
    ).lean();
  } else {
    try {
      claimed = await PatientReviewSummary.create({
        organizationId: input.organizationId,
        patientId: input.patientId,
        reviewId: input.reviewId,
        executionId: source.executionId,
        milestoneId: source.milestoneId,
        summaryKey: key,
        version,
        language: source.prompt.language,
        status: 'GENERATING',
        generationStartedAt: now,
        attempts: 1,
      });
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      const concurrent = await PatientReviewSummary.findOne({ organizationId: input.organizationId, summaryKey: key }).lean();
      return concurrent ? { summary: concurrent as unknown as Record<string, unknown>, idempotent: true } : null;
    }
  }
  if (!claimed) return null;

  try {
    const generated = await callReviewSummaryAi(source.prompt);
    if (!generated) {
      const failed = await PatientReviewSummary.findOneAndUpdate({ _id: claimed._id, organizationId: input.organizationId, status: 'GENERATING' }, { $set: { status: 'FAILED', lastError: 'AI is not configured or enabled.' } }, { new: true }).lean();
      return failed ? { summary: failed as unknown as Record<string, unknown>, idempotent: false } : null;
    }
    const completed = await PatientReviewSummary.findOneAndUpdate(
      { _id: claimed._id, organizationId: input.organizationId, status: 'GENERATING' },
      { $set: { status: 'COMPLETED', clinicianSummary: generated.clinicianSummary, patientSummary: generated.patientSummary, suggestedActions: generated.suggestedActions, clinicianReviewRequired: generated.clinicianReviewRequired, provider: env.AI_PROVIDER, model: env.AI_MODEL, generatedAt: now, lastError: undefined } },
      { new: true },
    ).lean();
    return completed ? { summary: completed as unknown as Record<string, unknown>, idempotent: false } : null;
  } catch (error) {
    await PatientReviewSummary.updateOne({ _id: claimed._id, organizationId: input.organizationId, status: 'GENERATING' }, { $set: { status: 'FAILED', lastError: error instanceof Error ? error.message.slice(0, 1000) : 'AI generation failed.' } });
    throw error;
  }
}

export async function getPatientReviewSummary(input: { organizationId: string; patientId: string; reviewId: string; version?: number }) {
  return PatientReviewSummary.findOne({ organizationId: input.organizationId, patientId: input.patientId, reviewId: input.reviewId, version: input.version ?? 1 }).lean();
}
