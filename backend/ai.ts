import { CarePlan, CareTask, ClinicalSignal, LabInterpretation, OpdVisit, Patient, VitalRecord } from './models.js';
import { env } from './config.js';
import { z } from 'zod';

export type HypertensionProgressSummary = {
  patientId: string;
  generatedAt: string;
  dataWindow: { from: string | null; to: string | null };
  vitals: {
    bloodPressureReadings: number;
    latestBloodPressure: { systolic: number; diastolic: number; recordedAt: string } | null;
    averageBloodPressure: { systolic: number; diastolic: number } | null;
    latestWeightKg: number | null;
    weightChangeKg: number | null;
  };
  careTasks: { total: number; completed: number; overdue: number; completionRate: number };
  opdVisits: number;
  observations: string[];
  clinicalContext: {
    laboratory: { totalInterpretations: number; awaitingClinicianReview: number; reviewed: Array<{ id: string; status: 'APPROVED' | 'MODIFIED'; summary: string; reviewedAt: string | null }> };
    signals: { open: number; actionRequired: number; items: Array<{ id: string; kind: string; priority: string; status: string; summary: string; createdAt: string }> };
  };
  reviewPriorities: Array<{ category: 'LAB_REVIEW' | 'CLINICAL_SIGNAL' | 'CARE_PLAN' | 'CARE_TASK'; priority: 'HIGH' | 'MEDIUM' | 'LOW'; title: string; reason: string }>;
  clinicianReviewRequired: boolean;
  ai: { enabled: boolean; provider: string | null; generatedText: string | null };
};

export async function buildHypertensionProgressSummary(organizationId: string, patientId: string): Promise<HypertensionProgressSummary | null> {
  const patient = await Patient.findOne({ _id: patientId, organizationId, status: 'ACTIVE' }).lean();
  if (!patient) return null;

  const [vitals, tasks, visits, activePlan, labInterpretations, clinicalSignals] = await Promise.all([
    VitalRecord.find({ organizationId, patientId }).sort({ recordedAt: -1 }).limit(30).lean(),
    CareTask.find({ organizationId, patientId }).lean(),
    OpdVisit.find({ organizationId, patientId }).sort({ visitAt: -1 }).limit(20).lean(),
    CarePlan.findOne({ organizationId, patientId, condition: 'HYPERTENSION', status: { $in: ['DRAFT', 'ACTIVE', 'PAUSED'] } }).sort({ startDate: -1 }).lean(),
    LabInterpretation.find({ organizationId, patientId, status: 'READY' }).sort({ createdAt: -1 }).limit(12).select('_id clinicianSummary clinicianApprovedSummary clinicianReviewStatus clinicianReviewedAt createdAt').lean(),
    ClinicalSignal.find({ organizationId, patientId, status: { $in: ['OPEN', 'ACTION_REQUIRED'] } }).sort({ priority: -1, createdAt: -1 }).limit(20).select('_id sourceType kind priority status summary createdAt').lean(),
  ]);

  const bp = vitals.filter((v) => v.bloodPressure).map((v) => ({
    systolic: v.bloodPressure!.systolic,
    diastolic: v.bloodPressure!.diastolic,
    recordedAt: v.recordedAt,
  }));
  const latest = bp[0] ?? null;
  const recent = bp.slice(0, 5);
  const average = recent.length
    ? {
        systolic: Math.round(recent.reduce((sum, item) => sum + item.systolic, 0) / recent.length),
        diastolic: Math.round(recent.reduce((sum, item) => sum + item.diastolic, 0) / recent.length),
      }
    : null;

  const weights = vitals.filter((v) => typeof v.weightKg === 'number').map((v) => v.weightKg as number);
  const latestWeightKg = weights[0] ?? null;
  const weightChangeKg = weights.length >= 2 ? Number((weights[0] - weights[weights.length - 1]).toFixed(1)) : null;

  const completed = tasks.filter((task) => task.status === 'COMPLETED').length;
  const overdue = tasks.filter((task) => task.status === 'OVERDUE' || (task.status === 'PENDING' && task.dueAt < new Date())).length;
  const completionRate = tasks.length ? Math.round((completed / tasks.length) * 100) : 0;

  const observations: string[] = [];
  if (overdue > 0) observations.push(`${overdue} care task${overdue === 1 ? '' : 's'} ${overdue === 1 ? 'is' : 'are'} overdue or still pending after the due time.`);
  if (!activePlan) observations.push('No active hypertension care plan was found.');

  const reviewedInterpretations = labInterpretations
    .filter((item) => item.clinicianReviewStatus === 'APPROVED' || item.clinicianReviewStatus === 'MODIFIED')
    .map((item) => ({
      id: String(item._id),
      status: item.clinicianReviewStatus as 'APPROVED' | 'MODIFIED',
      summary: item.clinicianApprovedSummary || item.clinicianSummary,
      reviewedAt: item.clinicianReviewedAt?.toISOString() ?? null,
    }));
  const awaitingLabReview = labInterpretations.filter((item) => item.clinicianReviewStatus === 'PENDING').length;
  const signalItems = clinicalSignals.map((signal) => ({
    id: String(signal._id), sourceType: signal.sourceType, kind: signal.kind, priority: signal.priority, status: signal.status,
    summary: signal.summary, createdAt: signal.createdAt.toISOString(),
  }));
  const reviewPriorities: HypertensionProgressSummary['reviewPriorities'] = [];
  if (awaitingLabReview > 0) reviewPriorities.push({ category: 'LAB_REVIEW', priority: 'MEDIUM', title: 'Laboratory interpretations awaiting review', reason: `${awaitingLabReview} interpretation(s) have not yet been reviewed by a clinician.` });
  for (const signal of signalItems) reviewPriorities.push({ category: 'CLINICAL_SIGNAL', priority: signal.priority as 'HIGH' | 'MEDIUM' | 'LOW', title: signal.kind.replaceAll('_', ' '), reason: signal.summary });
  if (!activePlan) reviewPriorities.push({ category: 'CARE_PLAN', priority: 'MEDIUM', title: 'Review care-plan status', reason: 'No active hypertension care plan was found.' });
  if (overdue > 0) reviewPriorities.push({ category: 'CARE_TASK', priority: 'LOW', title: 'Review overdue care tasks', reason: `${overdue} care task(s) are overdue or still pending after the due time.` });
  if (awaitingLabReview > 0) observations.push(`${awaitingLabReview} laboratory interpretation(s) are awaiting clinician review.`);
  if (signalItems.length > 0) observations.push(`${signalItems.length} open clinical signal(s) require clinician attention.`);

  const clinicalContext = {
    laboratory: { totalInterpretations: labInterpretations.length, awaitingClinicianReview: awaitingLabReview, reviewed: reviewedInterpretations },
    signals: { open: signalItems.filter((item) => item.status === 'OPEN').length, actionRequired: signalItems.filter((item) => item.status === 'ACTION_REQUIRED').length, items: signalItems },
  };
  // Lab-derived content is sent to an external model only when the patient's
  // explicit lab-AI processing consent is GRANTED. It remains visible to the
  // assigned clinician in the application regardless of external AI consent.
  const hasLabAiConsent = patient.labAiProcessingConsent?.status === 'GRANTED';
  const narrativeSignals = hasLabAiConsent ? signalItems : signalItems.filter((item) => item.sourceType !== 'LAB_INTERPRETATION');
  const narrativePriorities = reviewPriorities.filter((item) => item.category !== 'LAB_REVIEW' && (item.category !== 'CLINICAL_SIGNAL' || narrativeSignals.some((signal) => signal.summary === item.reason)));
  const generatedText = env.AI_ENABLED
    ? await generateAiNarrative({ condition: 'HYPERTENSION', latest, average, latestWeightKg, weightChangeKg, completionRate, overdue, visits: visits.length, observations: hasLabAiConsent ? observations : observations.filter((item) => !item.toLowerCase().includes('laboratory interpretation') && !item.toLowerCase().includes('clinical signal')), clinicalContext: hasLabAiConsent ? clinicalContext : { signals: { open: narrativeSignals.filter((item) => item.status === 'OPEN').length, actionRequired: narrativeSignals.filter((item) => item.status === 'ACTION_REQUIRED').length, items: narrativeSignals } }, reviewPriorities: narrativePriorities })
    : null;

  return {
    patientId,
    generatedAt: new Date().toISOString(),
    dataWindow: {
      from: vitals.at(-1)?.recordedAt?.toISOString() ?? null,
      to: vitals[0]?.recordedAt?.toISOString() ?? null,
    },
    vitals: { bloodPressureReadings: bp.length, latestBloodPressure: latest ? { ...latest, recordedAt: latest.recordedAt.toISOString() } : null, averageBloodPressure: average, latestWeightKg, weightChangeKg },
    careTasks: { total: tasks.length, completed, overdue, completionRate },
    opdVisits: visits.length,
    observations,
    clinicalContext,
    reviewPriorities,
    // Blood-pressure and weight values are displayed as measured facts. This
    // summary must not apply unconfigured clinical thresholds or escalation rules.
    clinicianReviewRequired: overdue > 0 || !activePlan || awaitingLabReview > 0 || signalItems.length > 0,
    ai: { enabled: Boolean(generatedText), provider: generatedText ? env.AI_PROVIDER : null, generatedText },
  };
}

async function generateAiNarrative(input: Record<string, unknown>): Promise<string | null> {
  if (!env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) return null;
  const response = await fetch(`${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({
      model: env.AI_MODEL,
      temperature: 0.1,
      messages: [
        { role: 'system', content: 'You are ApexCare Clinical Intelligence, a clinician-facing clinical documentation assistant. Produce a concise review brief using only supplied facts. Separate measured facts, existing clinician-reviewed interpretations, existing clinical signals, and operational care gaps. Never treat an unreviewed lab interpretation as established clinical fact. Do not invent trends, diagnoses, thresholds, urgency, causality, or missing facts. Do not prescribe, change medicines, or make decisions. Existing signal priority is supplied by deterministic clinical workflows; do not change it. If data is incomplete, say so. State what the clinician may want to review, without issuing orders.' },
        { role: 'user', content: JSON.stringify(input) },
      ],
    }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) return null;
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  return body.choices?.[0]?.message?.content?.trim() || null;
}

/**
 * Optional coordinator-facing explanation of already-computed operational facts.
 * The model may summarise, but must not change deterministic priorities or create
 * clinical urgency assessments. Patient identifiers are not included in input.
 */
export async function buildCareCoordinationNarrative(input: Record<string, unknown>): Promise<string | null> {
  if (!env.AI_ENABLED || !env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) return null;
  try {
    const response = await fetch(`${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL,
        temperature: 0.1,
        messages: [
          {
            role: 'system',
            content: 'You are an operational care-coordination assistant for a hypertension clinic. Summarise only the supplied task counts and operational follow-up items for a coordinator. Do not diagnose, interpret clinical signals, assess clinical urgency, change priority, invent facts, create tasks, or recommend medication changes. Do not reveal hidden clinical signal details. Keep the explanation concise and practical.',
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}


/**
 * Patient-facing engagement narrative. Input must contain only validated,
 * patient-visible facts and deterministic task counts. The model explains and
 * encourages; it must not diagnose, assess BP control, infer medication-taking,
 * or change treatment.
 */
export async function buildPatientEngagementNarrative(input: Record<string, unknown>): Promise<string | null> {
  if (!env.AI_ENABLED || !env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) return null;
  try {
    const response = await fetch(`${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL,
        temperature: 0.2,
        messages: [
          {
            role: 'system',
            content: 'You are ApexCare’s patient engagement assistant. Explain only the supplied patient-visible care facts in plain, warm, concise language. Encourage the patient to follow their existing clinician-approved care plan and complete the listed tasks. Do not diagnose, label blood pressure as controlled/uncontrolled or normal/abnormal, recommend or change medicines or doses, infer that a patient is taking or missing medicines, invent facts, or give emergency triage. If the data is incomplete, say so plainly. Tell the patient to contact their clinic for medical questions or changes to treatment. Return one short paragraph, without markdown tables or headings.',
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!response.ok) return null;
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    return body.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}


/**
 * Structured AI interpretation of deterministic medication-safety findings.
 * The model cannot create, remove, or modify screening findings.
 */
const medicationFindingAssessmentSchema = z.object({
  findingId: z.string().min(1).max(512),
  assessment: z.enum([
    'CLINICALLY_RELEVANT',
    'POSSIBLY_RELEVANT',
    'NOT_APPLICABLE',
    'INSUFFICIENT_EVIDENCE',
  ]),
  reasoningSummary: z.string().min(1).max(1200),
  supportingEvidenceIds: z.array(z.string().min(1).max(512)).max(20),
  missingInformation: z.array(z.string().min(1).max(300)).max(10),
  requiresClinicianReview: z.literal(true),
}).strict();

const medicationSafetyInterpretationSchema = z.object({
  interpretations: z.array(medicationFindingAssessmentSchema),
  overallLimitations: z.array(z.string().min(1).max(500)).max(10),
}).strict();

export type MedicationSafetyInterpretation = z.infer<typeof medicationSafetyInterpretationSchema>;

export async function interpretMedicationSafetyFindings(input: {
  findings: Array<Record<string, unknown>>;
  evidenceIds: string[];
  context: Record<string, unknown>;
}): Promise<MedicationSafetyInterpretation | null> {
  if (!input.findings.length) return { interpretations: [], overallLimitations: [] };
  if (!env.AI_ENABLED || !env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) return null;

  const expectedFindingIds = input.findings.map((finding) => String(finding.id ?? ''));
  if (expectedFindingIds.some((id) => !id) || new Set(expectedFindingIds).size !== expectedFindingIds.length) return null;
  const allowedEvidenceIds = new Set(input.evidenceIds);

  try {
    const response = await fetch(`${env.AI_BASE_URL.replace(/\/+$/, '')}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
      body: JSON.stringify({
        model: env.AI_MODEL,
        temperature: 0,
        response_format: { type: 'json_object' },
        messages: [
          {
            role: 'system',
            content: [
              'You are the interpretation capability of ApexCare Clinical Intelligence.',
              'Assess each supplied deterministic finding for applicability using ONLY the supplied context and evidence.',
              'Return JSON only, matching: { "interpretations": [{ "findingId": string, "assessment": "CLINICALLY_RELEVANT"|"POSSIBLY_RELEVANT"|"NOT_APPLICABLE"|"INSUFFICIENT_EVIDENCE", "reasoningSummary": string, "supportingEvidenceIds": string[], "missingInformation": string[], "requiresClinicianReview": true }], "overallLimitations": string[] }.',
              'Return exactly one interpretation for every findingId; do not add, omit, merge, or rewrite findings.',
              'Supporting evidence IDs must be selected only from the supplied evidenceIds.',
              'NOT_APPLICABLE means the supplied warning may not apply to the supplied patient context; it does NOT mean the medicine combination is safe and does NOT erase the screening finding.',
              'Do not infer absent risks from missing evidence. Do not invent interactions, contraindications, allergies, severity, urgency, diagnoses, or causal relationships.',
              'Do not recommend starting, stopping, or changing medication. requiresClinicianReview must always be true.',
              'If evidence is insufficient, use INSUFFICIENT_EVIDENCE and state what is missing.',
            ].join(' '),
          },
          { role: 'user', content: JSON.stringify(input) },
        ],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) return null;
    const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
    const raw = body.choices?.[0]?.message?.content?.trim();
    if (!raw) return null;
    const parsed = medicationSafetyInterpretationSchema.safeParse(JSON.parse(raw));
    if (!parsed.success) return null;

    const receivedIds = parsed.data.interpretations.map((item) => item.findingId);
    if (receivedIds.length !== expectedFindingIds.length ||
        new Set(receivedIds).size !== receivedIds.length ||
        expectedFindingIds.some((id) => !receivedIds.includes(id))) return null;

    if (parsed.data.interpretations.some((item) =>
      item.supportingEvidenceIds.some((id) => !allowedEvidenceIds.has(id)))) return null;

    return parsed.data;
  } catch {
    return null;
  }
}


/**
 * Clinician-facing explanation of deterministic medication safety findings.
 * AI may explain supplied evidence but must not invent clinical conclusions.
 */
export async function buildMedicationSafetyNarrative(
  input: Record<string, unknown>
): Promise<string | null> {
  if (
    !env.AI_ENABLED ||
    !env.EXTERNAL_AI_PROCESSING_ENABLED ||
    !env.AI_API_KEY ||
    !env.AI_BASE_URL ||
    !env.AI_MODEL
  ) {
    return null;
  }

  try {
    const response = await fetch(
      `${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${env.AI_API_KEY}`,
        },
        body: JSON.stringify({
          model: env.AI_MODEL,
          temperature: 0.1,
          messages: [
            {
              role: 'system',
              content: `
You are ApexCare Clinical Intelligence, assisting clinicians with
medication safety evidence review.

You are the AI assessment layer in a three-layer clinical review:
(1) Clinical Evidence, (2) AI Assessment, (3) Clinician Decision.

Explain only deterministic findings and source excerpts supplied in the input.
Keep measured/recorded facts separate from interpretation. For each material
finding, explain what was detected, which supplied evidence supports it, what
is uncertain, and what the clinician may wish to review.

Rules:
- Never invent drug interactions, contraindications, thresholds or diagnoses.
- Never infer severity, urgency, causality or a numeric risk score.
- Distinguish label-text mentions from confirmed patient-specific interactions.
- General adverse-reaction label text does not prove the patient experienced
  that reaction or that a medicine caused it.
- Missing FDA evidence does not mean a medicine is safe.
- Clearly identify incomplete evidence and unmatched catalogue products.
- Preserve source identifiers and source limitations.
- Do not diagnose or prescribe.
- Never recommend starting, stopping or changing medication.
- Do not create a clinical verdict or override clinician judgement.
- Do not use laboratory information when consent is not granted.

Return a concise clinician-facing AI assessment, not a clinical decision.
`,
            },
            {
              role: 'user',
              content: JSON.stringify(input),
            },
          ],
        }),
        signal: AbortSignal.timeout(15000),
      }
    );

    if (!response.ok) {
      return null;
    }

    const body = await response.json() as {
      choices?: Array<{
        message?: {
          content?: string;
        };
      }>;
    };

    return body.choices?.[0]?.message?.content?.trim() || null;
  } catch {
    return null;
  }
}
