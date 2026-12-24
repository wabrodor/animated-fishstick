import {
  attachCarePlanTasksToExecution,
  ensureCarePlanExecution,
} from "./care-plan-execution.js";
import {
  ApexCareEnrollment,
  ApexCareGeneralHistory,
  CarePlan,
  CarePlanDraft,
  CarePlanExecution,
  Patient,
  VitalRecord,
  CareTask,
  OpdVisit,
  PatientReview,
  Diagnosis,
  ProgramConsent,
  MedicationRecord,
  LabResult,
  NutritionPlan,
} from "./models.js";
import { env } from "./config.js";
import { resolveCareProtocol } from './care-protocol.js';

const PLAN_DAYS = 90;

export type HypertensionCarePlanDraft = {
  summary: string;
  goals: Array<{
    title: string;
    target?: string;
    unit?: string;
    rationale?: string;
  }>;
  tasks: Array<{
    type:
      | "OPD_VISIT"
      | "VITALS"
      | "LAB"
      | "MEDICATION"
      | "DIETITIAN_SESSION"
      | "FOLLOW_UP";
    title: string;
    dueDay: number;
    rationale?: string;
  }>;
  clinicalInterventionNeeded: boolean;
  confidence: number;
  safetyNotes: string[];
};

type PatientSnapshot = {
  coordinatorHistory: string | null;
  protocol: { key: string; version: string; jurisdiction: string; sourceDocument?: string; clinicalGuidance: string; milestones: Array<{ key: string; offsetDays: number; label: string }> };
  nutritionInput: string | null;
  recentLabResults: Array<{ name: string; value: string; unit?: string; referenceRange?: string; flag: string; reviewStatus: string; recordedAt: string }>;
  currentMedicationSummary: string;
  reportedMedicationHistory: string | null;
  reportedAllergyHistory: string | null;
  ageYears: number | null;
  sexAtBirth: string | null;
  hypertensionStatus: string;
  diagnosedAt: string | null;
  latestBloodPressure: {
    systolic: number;
    diastolic: number;
    recordedAt: string;
  } | null;
  recentBloodPressures: Array<{
    systolic: number;
    diastolic: number;
    recordedAt: string;
  }>;
  latestWeightKg: number | null;
  weightChangeKg: number | null;
  recentTaskCompletionRate: number;
  overdueTaskCount: number;
  recentOpdVisits: number;
  dataCompleteness: { score: number; missing: string[]; known: string[] };
  currentCarePlan?: {
    id: string;
    version: number;
    summary?: string;
    goals: Array<{ title: string; target?: string; unit?: string }>;
    startDate: string;
    endDate: string;
  };
  currentCarePlanTasks?: Array<{
    type: string;
    title: string;
    dueAt: string;
    status: string;
  }>;
  patientReviewContext?: {
    clinicianAssessment: string;
    confirmedAdjustment: string;
    coordinatorIntakeAnswers: unknown[];
    latestPrescriptionDocumentId?: string;
  };
  coordinatorRevision?: {
    rejectionReason: string;
    coordinatorNotes: string;
    editedPlan: HypertensionCarePlanDraft;
  };
};

export async function generateHypertensionCarePlanDraft(
  apexcareOrganizationId: string,
  clinicOrganizationId: string,
  patientId: string,
  generatedByUserId: string,
  enrollmentId: string,
  assessmentId: string,
) {
  const patient = await Patient.findOne({
    _id: patientId,
    organizationId: clinicOrganizationId,
    status: "ACTIVE",
  }).lean();
  if (!patient) return null;
  if (
    !["ENROLLED", "CARE_PLAN_REVIEW"].includes(
      patient.enrollmentStatus ?? "NOT_ENROLLED",
    )
  )
    return { error: "PATIENT_NOT_ENROLLED" as const };

  const enrollment = await ApexCareEnrollment.findOne({
    _id: enrollmentId,
    patientId,
    clinicOrganizationId,
    apexcareOrganizationId,
    status: "ACTIVE",
    generalHistoryStatus: "RECORDED",
  }).lean();
  if (!enrollment)
    return { error: "CARE_PLAN_GENERATION_CONTEXT_INVALID" as const };

  const [
    diagnosis,
    consent,
    vitals,
    tasks,
    visits,
    generalHistory,
    returnedDraft,
    activeMedicines,
    labResults,
    nutritionPlan,
  ] = await Promise.all([
    Diagnosis.findOne({
      organizationId: clinicOrganizationId,
      patientId,
      condition: "HYPERTENSION",
      status: "CONFIRMED",
    })
      .sort({ diagnosedAt: -1 })
      .lean(),
    ProgramConsent.findOne({
      organizationId: clinicOrganizationId,
      patientId,
      program: "APEXCARE_CHRONIC_CARE",
    })
      .sort({ consentAt: -1 })
      .lean(),
    VitalRecord.find({ organizationId: clinicOrganizationId, patientId })
      .sort({ recordedAt: -1 })
      .limit(10)
      .lean(),
    CareTask.find({ organizationId: clinicOrganizationId, patientId }).lean(),
    OpdVisit.find({ organizationId: clinicOrganizationId, patientId })
      .sort({ visitAt: -1 })
      .limit(5)
      .lean(),
    ApexCareGeneralHistory.findOne({
      _id: assessmentId,
      enrollmentId: enrollment._id,
      patientId,
      clinicOrganizationId,
      apexcareOrganizationId,
      status: "RECORDED",
    }).lean(),
    enrollment.returnedCarePlanDraftId
      ? CarePlanDraft.findOne({
          _id: enrollment.returnedCarePlanDraftId,
          organizationId: clinicOrganizationId,
          patientId,
          status: "REJECTED",
        }).lean()
      : Promise.resolve(null),
    MedicationRecord.find({
      patientId,
      clinicOrganizationId,
      apexcareOrganizationId,
      status: "ACTIVE",
    })
      .sort({ updatedAt: -1 })
      .limit(20)
      .select("name strength dose route frequency duration")
      .lean(),
    LabResult.find({ organizationId: clinicOrganizationId, patientId, reviewStatus: { $ne: 'SUPERSEDED' } })
      .sort({ createdAt: -1 }).limit(30)
      .select('testName valueNumber valueText unit referenceLow referenceHigh referenceRangeText abnormalFlag reviewStatus createdAt')
      .lean(),
    NutritionPlan.find({ clinicOrganizationId, patientId, status: { $in: ['ACTIVE', 'READY'] } })
      .sort({ version: -1, updatedAt: -1 }).limit(1)
      .select('summary dietaryPattern foodPreferences allergiesOrIntolerances activityLevel nutritionGoals version')
      .lean().then((plans) => plans[0] ?? null),
  ]);
  const activePlan = await CarePlan.findOne({
    organizationId: clinicOrganizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
  }).lean();
  const priorExecution = activePlan ? await CarePlanExecution.findOne({ organizationId: clinicOrganizationId, patientId, carePlanId: activePlan._id }).select('protocolKey protocolVersion').lean() : null;
  const activeProtocol = await resolveCareProtocol('HYPERTENSION', priorExecution?.protocolVersion ?? undefined);
  const activePlanTasks = activePlan
    ? await CareTask.find({
        organizationId: clinicOrganizationId,
        patientId,
        carePlanId: activePlan._id,
        planVersion: activePlan.version ?? 1,
      })
        .sort({ dueAt: 1 })
        .lean()
    : [];
  if (!diagnosis) return { error: "CONFIRMED_DIAGNOSIS_REQUIRED" as const };
  if (!consent?.consentGiven || consent.withdrawnAt)
    return { error: "PROGRAM_CONSENT_REQUIRED" as const };
  if (!generalHistory) return { error: "RECORDED_HISTORY_REQUIRED" as const };

  const bp = vitals
    .filter((v) => v.bloodPressure)
    .map((v) => ({
      systolic: v.bloodPressure!.systolic,
      diastolic: v.bloodPressure!.diastolic,
      recordedAt: v.recordedAt.toISOString(),
    }));
  const weights = vitals
    .filter((v) => typeof v.weightKg === "number")
    .map((v) => v.weightKg as number);
  const latestWeightKg = weights[0] ?? null;
  const weightChangeKg =
    weights.length > 1
      ? Number((weights[0] - weights[weights.length - 1]).toFixed(1))
      : null;
  const completed = tasks.filter((task) => task.status === "COMPLETED").length;
  const overdue = tasks.filter(
    (task) =>
      task.status === "OVERDUE" ||
      (task.status === "PENDING" && task.dueAt < new Date()),
  ).length;
  const completionRate = tasks.length
    ? Math.round((completed / tasks.length) * 100)
    : 0;
  const ageYears =
    typeof patient.ageAtRegistration === "number"
      ? patient.ageAtRegistration
      : patient.dateOfBirth
        ? Math.max(
            0,
            Math.floor(
              (Date.now() - patient.dateOfBirth.getTime()) /
                (365.25 * 24 * 60 * 60 * 1000),
            ),
          )
        : null;

  const known: string[] = ["diagnosis"];
  const missing: string[] = [];
  if (ageYears !== null) known.push("age");
  else missing.push("age");
  if (patient.sexAtBirth && patient.sexAtBirth !== "NOT_RECORDED")
    known.push("sex");
  else missing.push("sex");
  if (bp.length) known.push("bloodPressure");
  else missing.push("bloodPressureTrend");
  if (latestWeightKg !== null) known.push("weight");
  else missing.push("weight");
  if (visits.length) known.push("opdHistory");
  else missing.push("opdHistory");
  if (generalHistory) known.push("coordinatorGeneralHistory");
  else missing.push("lifestyleHistory");
  missing.push("medicationAdherence");
  if (labResults.length) known.push('laboratoryResults');
  else missing.push('laboratoryResults');
  const completenessScore = Math.round(
    (known.length / (known.length + missing.length)) * 100,
  );

  const snapshot: PatientSnapshot = {
    protocol: {
      key: activeProtocol.protocolKey,
      version: activeProtocol.version,
      jurisdiction: activeProtocol.jurisdiction,
      ...(activeProtocol.sourceDocument ? { sourceDocument: activeProtocol.sourceDocument } : {}),
      clinicalGuidance: activeProtocol.clinicalGuidance ?? '',
      milestones: activeProtocol.milestones.map(({ key, offsetDays, label }) => ({ key, offsetDays, label })),
    },
    nutritionInput: nutritionPlan ? JSON.stringify({ version: nutritionPlan.version, summary: nutritionPlan.summary, dietaryPattern: nutritionPlan.dietaryPattern, foodPreferences: nutritionPlan.foodPreferences, allergiesOrIntolerances: nutritionPlan.allergiesOrIntolerances, activityLevel: nutritionPlan.activityLevel, nutritionGoals: nutritionPlan.nutritionGoals }) : null,
    recentLabResults: labResults.map((result) => ({
      name: result.testName,
      value: result.valueNumber === undefined || result.valueNumber === null ? result.valueText : String(result.valueNumber),
      ...(result.unit ? { unit: result.unit } : {}),
      ...(result.referenceRangeText ? { referenceRange: result.referenceRangeText } : result.referenceLow !== undefined || result.referenceHigh !== undefined ? { referenceRange: `${result.referenceLow ?? '—'}–${result.referenceHigh ?? '—'}` } : {}),
      flag: result.abnormalFlag,
      reviewStatus: result.reviewStatus,
      recordedAt: result.createdAt.toISOString(),
    })),
    coordinatorHistory: generalHistory
      ? summarizeGeneralHistory(generalHistory.answers)
      : null,
    currentMedicationSummary: summarizeActiveMedicines(activeMedicines),
    reportedMedicationHistory: generalHistory?.medicationEntries?.length
      ? JSON.stringify({
          source: 'CLINICIAN_RECORDED_COORDINATOR_INTAKE',
          collectedByRole: 'APEXCARE_COORDINATOR_DOCTOR',
          completeness: generalHistory.medicationHistoryCompleteness ?? 'NOT_ASSESSED',
          entries: generalHistory.medicationEntries.map((entry) => ({
            name: entry.name,
            strength: entry.strength ?? null,
            dose: entry.dose ?? null,
            route: entry.route ?? null,
            frequency: entry.frequency ?? null,
            duration: entry.duration ?? null,
            status: entry.status,
            source: entry.source,
            verificationStatus: entry.verificationStatus,
            notes: entry.notes ?? null,
          })),
        })
      : null,
    reportedAllergyHistory: generalHistory
      ? JSON.stringify({
          status: generalHistory.allergyStatus ?? 'NOT_ASSESSED',
          entries: generalHistory.allergyEntries ?? [],
          source: 'CLINICIAN_RECORDED_COORDINATOR_INTAKE',
          collectedByRole: 'APEXCARE_COORDINATOR_DOCTOR',
        })
      : null,
    ageYears,
    sexAtBirth: patient.sexAtBirth ?? null,
    hypertensionStatus:
      patient.conditions.find((condition) => condition.code === "HYPERTENSION")
        ?.status ?? "UNKNOWN",
    diagnosedAt:
      patient.conditions
        .find((condition) => condition.code === "HYPERTENSION")
        ?.diagnosedAt?.toISOString() ?? null,
    latestBloodPressure: bp[0] ?? null,
    recentBloodPressures: bp.slice(0, 5),
    latestWeightKg,
    weightChangeKg,
    recentTaskCompletionRate: completionRate,
    overdueTaskCount: overdue,
    recentOpdVisits: visits.length,
    dataCompleteness: { score: completenessScore, known, missing },
    ...(returnedDraft?.coordinatorRevisionPlan
      ? {
          coordinatorRevision: {
            rejectionReason:
              returnedDraft.rejectionReason || "Clinician requested revision.",
            coordinatorNotes: returnedDraft.coordinatorRevisionNotes || "",
            editedPlan:
              returnedDraft.coordinatorRevisionPlan as HypertensionCarePlanDraft,
          },
        }
      : {}),
    ...(activePlan
      ? {
          currentCarePlan: {
            id: String(activePlan._id),
            version: activePlan.version ?? 1,
            ...(activePlan.summary ? { summary: activePlan.summary } : {}),
            goals: activePlan.goals.map((goal) => ({
              title: goal.title,
              ...(goal.target ? { target: goal.target } : {}),
              ...(goal.unit ? { unit: goal.unit } : {}),
            })),
            startDate: activePlan.startDate.toISOString(),
            endDate: activePlan.endDate.toISOString(),
          },
          currentCarePlanTasks: activePlanTasks.map((task) => ({
            type: task.type,
            title: task.title,
            dueAt: task.dueAt.toISOString(),
            status: task.status,
          })),
        }
      : {}),
  };

  // Clinician-approved care plans are a separate workflow from dietitian-owned nutrition plans.
  const isAmendment = Boolean(activePlan);
  const existingDraft = await CarePlanDraft.findOne({
    organizationId: clinicOrganizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "CLINICIAN_REVIEW",
  }).lean();
  if (existingDraft) return existingDraft;

  const providerConfigured = Boolean(
    env.AI_ENABLED &&
    env.EXTERNAL_AI_PROCESSING_ENABLED &&
    env.AI_API_KEY &&
    env.AI_BASE_URL &&
    env.AI_MODEL,
  );
  const providerEligible =
    Boolean(snapshot.coordinatorRevision) || !isAmendment;
  let generated:
    | ReturnType<typeof generateSafeRulesDraft>
    | Awaited<ReturnType<typeof generateWithProvider>>;
  if (!providerEligible) {
    console.info(
      "[CARE_PLAN_AI] External request skipped for an active-plan amendment.",
      JSON.stringify({ reason: "AMENDMENT_RULES_WORKFLOW" }),
    );
    generated = generateAmendmentDraft(snapshot);
  } else if (providerConfigured) {
    generated = await generateWithProvider(snapshot);
  } else {
    console.info(
      "[CARE_PLAN_AI] External request skipped; using rules draft.",
      JSON.stringify({
        aiEnabled: env.AI_ENABLED,
        externalProcessingEnabled: env.EXTERNAL_AI_PROCESSING_ENABLED,
        hasApiKey: Boolean(env.AI_API_KEY),
        hasBaseUrl: Boolean(env.AI_BASE_URL),
        hasModel: Boolean(env.AI_MODEL),
      }),
    );
    generated = generateSafeRulesDraft(snapshot);
  }

  // Day 0 is reserved for baseline/non-appointment work. Keep the first
  // generated clinician appointment at day 3 or later even if model output
  // proposes an earlier OPD_VISIT.
  const normalizedGeneratedPlan = normalizeDraft(generated.plan);
  const firstVisit = normalizedGeneratedPlan.tasks
    .filter((task) => task.type === 'OPD_VISIT')
    .sort((a, b) => a.dueDay - b.dueDay)[0];
  if (firstVisit && firstVisit.dueDay < 3) firstVisit.dueDay = 3;

  try {
    return await CarePlanDraft.create({
      organizationId: clinicOrganizationId,
      patientId,
      condition: "HYPERTENSION",
      generatedByUserId,
      status: "CLINICIAN_REVIEW",
      draftType: isAmendment ? "AMENDMENT" : "INITIAL",
      ...(activePlan
        ? {
            basedOnCarePlanId: activePlan._id,
            basedOnVersion: activePlan.version ?? 1,
          }
        : {}),
      ...(snapshot.coordinatorRevision
        ? {
            changeSummary: `Coordinator revised the rejected plan after clinician feedback: ${snapshot.coordinatorRevision.rejectionReason}`,
          }
        : isAmendment
          ? {
              changeSummary:
                "Coordinator history was updated after clinician feedback. Assigned clinician review is required before this version becomes active.",
            }
          : {}),
      source: generated.source,
      provider: generated.provider,
      model: generated.model,
      inputSnapshot: snapshot,
      clinicianReviewDueAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      fallbackEligibleAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
      plan: normalizedGeneratedPlan,
    });
  } catch (error) {
    if ((error as { code?: number })?.code === 11000) {
      const duplicate = await CarePlanDraft.findOne({
        organizationId: clinicOrganizationId,
        patientId,
        condition: "HYPERTENSION",
        status: "CLINICIAN_REVIEW",
      }).lean();
      if (duplicate) return duplicate;
    }
    throw error;
  }
}

const historySections: Record<string, string> = {
  PAST_MEDICAL: "Past medical",
  FAMILY: "Family",
  SOCIAL: "Social",
  ALLERGIES: "Allergies",
  REPRODUCTIVE: "Reproductive",
  PRIOR_INVESTIGATIONS: "Prior investigations",
};

export function summarizeGeneralHistory(
  answers: Array<{
    section: string;
    questionId: string;
    answer: string;
    details?: string | null;
  }>,
  notes?: string | null,
) {
  const grouped = new Map<
    string,
    { yes: string[]; no: string[]; unknown: string[]; declined: string[] }
  >();
  for (const answer of answers) {
    const section = grouped.get(answer.section) ?? {
      yes: [],
      no: [],
      unknown: [],
      declined: [],
    };
    const item = answer.questionId.replaceAll("-", " ");
    if (answer.answer === "YES")
      section.yes.push(
        `${item}${answer.details?.trim() ? ` (${answer.details.trim().slice(0, 240)})` : ""}`,
      );
    else if (answer.answer === "NO") section.no.push(item);
    else if (answer.answer === "DECLINED") section.declined.push(item);
    else section.unknown.push(item);
    grouped.set(answer.section, section);
  }
  const summary = [...grouped.entries()]
    .map(([key, section]) => {
      const parts = [
        section.yes.length ? `reported: ${section.yes.join("; ")}` : "",
        section.no.length ? `denied: ${section.no.join(", ")}` : "",
        section.unknown.length ? `unknown: ${section.unknown.join(", ")}` : "",
        section.declined.length
          ? `declined: ${section.declined.join(", ")}`
          : "",
      ].filter(Boolean);
      return parts.length
        ? `${historySections[key] ?? key}: ${parts.join(" | ")}`
        : "";
    })
    .filter(Boolean);
  const cleanNotes = notes?.trim().slice(0, 500);
  if (cleanNotes) summary.push(`Coordinator notes: ${cleanNotes}`);
  return summary.join("\n").slice(0, 5000);
}

export function summarizeActiveMedicines(
  medicines: Array<{
    name: string;
    strength?: string | null;
    dose?: string | null;
    route?: string | null;
    frequency?: string | null;
    duration?: string | null;
  }>,
) {
  if (!medicines.length) return "No active medication records found.";
  return medicines
    .slice(0, 20)
    .map((medicine) =>
      [
        medicine.name,
        medicine.strength,
        medicine.dose,
        medicine.route,
        medicine.frequency,
        medicine.duration,
      ]
        .filter(Boolean)
        .join(" · "),
    )
    .join("\n")
    .slice(0, 4000);
}

export async function createHypertensionOpdAmendmentDraft(input: {
  organizationId: string;
  patientId: string;
  clinicianId: string;
  opdVisitId: string;
  assessment: string;
  planAdjustment: string;
}) {
  const activePlan = await CarePlan.findOne({
    organizationId: input.organizationId,
    patientId: input.patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
  }).lean();
  if (!activePlan) return { error: "ACTIVE_CARE_PLAN_REQUIRED" as const };
  const pendingDraft = await CarePlanDraft.findOne({
    organizationId: input.organizationId,
    patientId: input.patientId,
    condition: "HYPERTENSION",
    status: "CLINICIAN_REVIEW",
  })
    .select("_id")
    .lean();
  if (pendingDraft)
    return { error: "CARE_PLAN_AMENDMENT_ALREADY_PENDING" as const };

  const currentVersion = activePlan.version ?? 1;
  const existingTasks = await CareTask.find({
    organizationId: input.organizationId,
    patientId: input.patientId,
    carePlanId: activePlan._id,
    planVersion: currentVersion,
    status: { $in: ["PENDING", "OVERDUE"] },
  })
    .sort({ dueAt: 1 })
    .lean();
  const now = new Date();
  const dayStart = (value: Date) =>
    Date.UTC(value.getUTCFullYear(), value.getUTCMonth(), value.getUTCDate());
  const currentDay = Math.max(
    0,
    Math.floor((dayStart(now) - dayStart(activePlan.startDate)) / 86_400_000),
  );
  const tasks = existingTasks.flatMap((task) => {
    const dueDay = Math.max(
      0,
      Math.round(
        (dayStart(task.dueAt) - dayStart(activePlan.startDate)) / 86_400_000,
      ),
    );
    return dueDay < currentDay
      ? []
      : [
          {
            type: task.type as HypertensionCarePlanDraft["tasks"][number]["type"],
            title: task.title,
            dueDay,
          },
        ];
  });
  const sourceVisit = await OpdVisit.findOne({ _id: input.opdVisitId, organizationId: input.organizationId, patientId: input.patientId }).select('patientReviewId coordinatorIntakeAnswers prescriptionDocumentId').lean();
  const separateReviewIntake = sourceVisit?.patientReviewId
    ? await PatientReview.findOne({ _id: sourceVisit.patientReviewId, organizationId: input.organizationId, patientId: input.patientId }).select('answers').lean()
    : null;
  const changeSummary = input.planAdjustment.trim().slice(0, 1000);
  const [patient, vitals, labResults, nutritionPlan, medicines, priorExecution] = await Promise.all([
    Patient.findOne({ _id: input.patientId, organizationId: input.organizationId }).select('ageAtRegistration dateOfBirth sexAtBirth conditions').lean(),
    VitalRecord.find({ organizationId: input.organizationId, patientId: input.patientId }).sort({ recordedAt: -1 }).limit(5).lean(),
    LabResult.find({ organizationId: input.organizationId, patientId: input.patientId, reviewStatus: { $ne: 'SUPERSEDED' } }).sort({ createdAt: -1 }).limit(30).select('testName valueNumber valueText unit referenceLow referenceHigh referenceRangeText abnormalFlag reviewStatus createdAt').lean(),
    NutritionPlan.find({ clinicOrganizationId: input.organizationId, patientId: input.patientId, status: { $in: ['ACTIVE', 'READY'] } }).sort({ version: -1, updatedAt: -1 }).limit(1).select('summary dietaryPattern foodPreferences allergiesOrIntolerances activityLevel nutritionGoals version').lean().then((plans) => plans[0] ?? null),
    MedicationRecord.find({ clinicOrganizationId: input.organizationId, patientId: input.patientId, status: 'ACTIVE' }).sort({ updatedAt: -1 }).limit(20).select('name strength dose route frequency duration').lean(),
    CarePlanExecution.findOne({ organizationId: input.organizationId, patientId: input.patientId, carePlanId: activePlan._id }).select('protocolVersion').lean(),
  ]);
  const protocol = await resolveCareProtocol('HYPERTENSION', priorExecution?.protocolVersion ?? undefined);
  const generalHistory = await ApexCareGeneralHistory.findOne({
    patientId: input.patientId,
    clinicOrganizationId: input.organizationId,
    status: 'RECORDED',
  }).sort({ recordedAt: -1, updatedAt: -1 }).lean();
  const recentBloodPressures = vitals.flatMap((vital) => vital.bloodPressure ? [{ systolic: vital.bloodPressure.systolic, diastolic: vital.bloodPressure.diastolic, recordedAt: vital.recordedAt.toISOString() }] : []);
  const ageYears = patient?.ageAtRegistration ?? (patient?.dateOfBirth ? Math.max(0, Math.floor((Date.now() - patient.dateOfBirth.getTime()) / (365.25 * 24 * 60 * 60 * 1000))) : null);
  const amendmentSnapshot: PatientSnapshot = {
    protocol: { key: protocol.protocolKey, version: protocol.version, jurisdiction: protocol.jurisdiction, ...(protocol.sourceDocument ? { sourceDocument: protocol.sourceDocument } : {}), clinicalGuidance: protocol.clinicalGuidance ?? '', milestones: protocol.milestones.map(({ key, offsetDays, label }) => ({ key, offsetDays, label })) },
    coordinatorHistory: generalHistory ? summarizeGeneralHistory(generalHistory.answers) : null,
    reportedMedicationHistory: generalHistory?.medicationEntries?.length
      ? JSON.stringify({
          source: 'CLINICIAN_RECORDED_COORDINATOR_INTAKE',
          completeness: generalHistory.medicationHistoryCompleteness ?? 'NOT_ASSESSED',
          entries: generalHistory.medicationEntries.map((entry) => ({
            name: entry.name,
            strength: entry.strength ?? null,
            dose: entry.dose ?? null,
            route: entry.route ?? null,
            frequency: entry.frequency ?? null,
            duration: entry.duration ?? null,
            status: entry.status,
            source: entry.source,
            verificationStatus: entry.verificationStatus,
            notes: entry.notes ?? null,
          })),
        })
      : null,
    reportedAllergyHistory: generalHistory
      ? JSON.stringify({
          status: generalHistory.allergyStatus ?? 'NOT_ASSESSED',
          entries: generalHistory.allergyEntries ?? [],
          source: 'CLINICIAN_RECORDED_COORDINATOR_INTAKE',
        })
      : null,
    patientReviewContext: {
      clinicianAssessment: input.assessment.slice(0, 5000),
      confirmedAdjustment: changeSummary,
      coordinatorIntakeAnswers: separateReviewIntake?.answers?.length ? separateReviewIntake.answers : sourceVisit?.coordinatorIntakeAnswers ?? [],
      ...(sourceVisit?.prescriptionDocumentId ? { latestPrescriptionDocumentId: String(sourceVisit.prescriptionDocumentId) } : {}),
    },
    nutritionInput: nutritionPlan ? JSON.stringify({ version: nutritionPlan.version, summary: nutritionPlan.summary, dietaryPattern: nutritionPlan.dietaryPattern, foodPreferences: nutritionPlan.foodPreferences, allergiesOrIntolerances: nutritionPlan.allergiesOrIntolerances, activityLevel: nutritionPlan.activityLevel, nutritionGoals: nutritionPlan.nutritionGoals }) : null,
    recentLabResults: labResults.map((result) => ({ name: result.testName, value: result.valueNumber === undefined || result.valueNumber === null ? result.valueText : String(result.valueNumber), ...(result.unit ? { unit: result.unit } : {}), ...(result.referenceRangeText ? { referenceRange: result.referenceRangeText } : result.referenceLow !== undefined || result.referenceHigh !== undefined ? { referenceRange: `${result.referenceLow ?? '—'}–${result.referenceHigh ?? '—'}` } : {}), flag: result.abnormalFlag, reviewStatus: result.reviewStatus, recordedAt: result.createdAt.toISOString() })),
    currentMedicationSummary: summarizeActiveMedicines(medicines),
    ageYears,
    sexAtBirth: patient?.sexAtBirth ?? null,
    hypertensionStatus: patient?.conditions?.find((condition) => condition.code === 'HYPERTENSION')?.status ?? 'UNKNOWN',
    diagnosedAt: patient?.conditions?.find((condition) => condition.code === 'HYPERTENSION')?.diagnosedAt?.toISOString() ?? null,
    latestBloodPressure: recentBloodPressures[0] ?? null,
    recentBloodPressures,
    latestWeightKg: vitals.find((vital) => typeof vital.weightKg === 'number')?.weightKg ?? null,
    weightChangeKg: null,
    recentTaskCompletionRate: 0,
    overdueTaskCount: existingTasks.filter((task) => task.status === 'OVERDUE').length,
    recentOpdVisits: 1,
    dataCompleteness: { score: 0, known: ['activeCarePlan', ...(recentBloodPressures.length ? ['bloodPressure'] : []), ...(labResults.length ? ['laboratoryResults'] : []), ...(nutritionPlan ? ['nutritionInput'] : [])], missing: [...(!labResults.length ? ['laboratoryResults'] : []), ...(!nutritionPlan ? ['nutritionInput'] : []), ...(!ageYears ? ['age'] : [])] },
    currentCarePlan: { id: String(activePlan._id), version: currentVersion, ...(activePlan.summary ? { summary: activePlan.summary } : {}), goals: activePlan.goals.map((goal) => ({ title: goal.title, ...(goal.target ? { target: goal.target } : {}), ...(goal.unit ? { unit: goal.unit } : {}) })), startDate: activePlan.startDate.toISOString(), endDate: activePlan.endDate.toISOString() },
    currentCarePlanTasks: existingTasks.map((task) => ({ type: task.type, title: task.title, dueAt: task.dueAt.toISOString(), status: task.status })),
  };
  const providerConfigured = Boolean(env.AI_ENABLED && env.EXTERNAL_AI_PROCESSING_ENABLED && env.AI_API_KEY && env.AI_BASE_URL && env.AI_MODEL);
  const generated = providerConfigured
    ? await generateWithProvider(amendmentSnapshot)
    : generateAmendmentDraft(amendmentSnapshot);
  const generatedPlan = normalizeDraft(generated.plan);
  const generatedFirstVisit = generatedPlan.tasks.filter((task) => task.type === 'OPD_VISIT').sort((a, b) => a.dueDay - b.dueDay)[0];
  if (generatedFirstVisit && generatedFirstVisit.dueDay < 3) generatedFirstVisit.dueDay = 3;
  const draft = await CarePlanDraft.create({
    organizationId: input.organizationId,
    patientId: input.patientId,
    condition: "HYPERTENSION",
    status: "CLINICIAN_REVIEW",
    draftType: "AMENDMENT",
    basedOnCarePlanId: activePlan._id,
    basedOnVersion: currentVersion,
    sourceOpdVisitId: input.opdVisitId,
    changeSummary,
    generatedByUserId: input.clinicianId,
    source: generated.source,
    ...(generated.provider ? { provider: generated.provider } : {}),
    ...(generated.model ? { model: generated.model } : {}),
    inputSnapshot: {
      source: "OPD_ENCOUNTER",
      opdVisitId: input.opdVisitId,
      activeCarePlanId: String(activePlan._id),
      basedOnVersion: currentVersion,
      clinicianAssessment: input.assessment.slice(0, 5000),
      clinicianConfirmedPlanAdjustment: changeSummary,
      coordinatorIntakeAnswers: separateReviewIntake?.answers?.length ? separateReviewIntake.answers : sourceVisit?.coordinatorIntakeAnswers ?? [],
      patientContext: amendmentSnapshot,
      ...(sourceVisit?.prescriptionDocumentId ? { latestPrescriptionDocumentId: String(sourceVisit.prescriptionDocumentId), latestPrescriptionStatus: 'PENDING_VERIFICATION' } : {}),
    },
    plan: generatedPlan,
  });
  return draft;
}

function generateAmendmentDraft(snapshot: PatientSnapshot): {
  source: "RULES";
  provider: undefined;
  model: undefined;
  plan: HypertensionCarePlanDraft;
} {
  const currentPlan = snapshot.currentCarePlan;
  const start = currentPlan ? new Date(currentPlan.startDate) : new Date();
  const now = new Date();
  const currentDay = Math.max(
    0,
    Math.floor(
      (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
        Date.UTC(
          start.getUTCFullYear(),
          start.getUTCMonth(),
          start.getUTCDate(),
        )) /
        86_400_000,
    ),
  );
  const tasks = (snapshot.currentCarePlanTasks ?? []).flatMap((task) => {
    if (task.status !== "PENDING" && task.status !== "OVERDUE") return [];
    const dueAt = new Date(task.dueAt);
    const dueDay = Math.max(
      0,
      Math.round(
        (Date.UTC(
          dueAt.getUTCFullYear(),
          dueAt.getUTCMonth(),
          dueAt.getUTCDate(),
        ) -
          Date.UTC(
            start.getUTCFullYear(),
            start.getUTCMonth(),
            start.getUTCDate(),
          )) /
          86_400_000,
      ),
    );
    return dueDay < currentDay
      ? []
      : [
          {
            type: task.type as HypertensionCarePlanDraft["tasks"][number]["type"],
            title: task.title,
            dueDay,
          },
        ];
  });
  return {
    source: "RULES",
    provider: undefined,
    model: undefined,
    plan: {
      summary: `Proposed amendment based on clinician-approved plan version ${currentPlan?.version ?? 1}. Review the updated dietitian assessment and revise this draft before approval.`,
      goals:
        currentPlan?.goals.map((goal) => ({
          title: goal.title,
          ...(goal.target ? { target: goal.target } : {}),
          ...(goal.unit ? { unit: goal.unit } : {}),
        })) ?? [],
      tasks,
      clinicalInterventionNeeded: true,
      confidence: 0.5,
      safetyNotes: [
        "This amendment preserves the existing 90-day programme start and plan window.",
        "Dietitian input is supporting information; only the assigned clinician may approve a new active version.",
        "This draft does not prescribe or change medication.",
      ],
    },
  };
}

async function generateWithProvider(
  snapshot: PatientSnapshot,
): Promise<{
  source: "AI";
  provider: string;
  model?: string;
  plan: HypertensionCarePlanDraft;
}> {
  if (
    !env.EXTERNAL_AI_PROCESSING_ENABLED ||
    !env.AI_API_KEY ||
    !env.AI_BASE_URL ||
    !env.AI_MODEL
  )
    return {
      source: "AI",
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      plan: generateSafeRulesDraft(snapshot).plan,
    };

  const system = [
    "You generate a draft, non-prescriptive hypertension care plan for clinician review.",
    "Use only the supplied structured facts and the supplied versioned protocol. Do not diagnose, prescribe, recommend medication changes, or invent laboratory values.",
    "currentMedicationSummary contains existing active medication records. reportedMedicationHistory and reportedAllergyHistory come from a doctor-led ApexCare Coordinator intake. Treat them as clinician-recorded history, not automatically as independently clinician-verified facts or active prescriptions. Preserve each entry source and verificationStatus. Do not downgrade doctor-recorded history to unverified patient-only data; do not infer missing strengths or doses. Allergy entries must retain the distinction between allergy and side effect/intolerance.",
    "Do not create medication tasks that imply a medication or dose. Use VITALS, LAB, OPD_VISIT, FOLLOW_UP, or DIETITIAN_SESSION tasks only when justified.",
    "Goals must be measurable where possible. Tasks use dueDay: day 0 means the plan start date; day 90 is allowed.",
    "Use protocol milestones as the default timing framework while tailoring goals and task content to the patient's documented condition and context. The first OPD_VISIT appointment must be due on day 3 or later; day 0 is for baseline/non-appointment tasks. Deviate from milestone timing only when patient-specific facts justify it, and explain the reason in the task rationale or safetyNotes.",
    "For amendments, compare patientReviewContext and new clinical inputs with currentCarePlan and currentCarePlanTasks. Preserve useful existing goals/tasks, update only when the new facts support it, and make the summary state what changed and why.",
    "Treat missing information as unknown. Never infer missing facts. Use dataCompleteness to keep the plan conservative. If data is sparse or concerning, set clinicalInterventionNeeded=true and explain why in safetyNotes.",
    "When coordinatorRevision is present, address the clinician rejectionReason and incorporate the coordinatorNotes and editedPlan where they are supported by the supplied clinical facts. Preserve safety constraints and clinician approval requirements.",
    "Return JSON only matching the requested schema.",
  ].join(" ");
  const schema = {
    type: "object",
    additionalProperties: false,
    properties: {
      summary: { type: "string", maxLength: 2000 },
      goals: {
        type: "array",
        maxItems: 10,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            title: { type: "string", maxLength: 180 },
            target: {
              anyOf: [{ type: "string", maxLength: 120 }, { type: "null" }],
            },
            unit: {
              anyOf: [{ type: "string", maxLength: 32 }, { type: "null" }],
            },
            rationale: {
              anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }],
            },
          },
          required: ["title", "target", "unit", "rationale"],
        },
      },
      tasks: {
        type: "array",
        maxItems: 20,
        items: {
          type: "object",
          additionalProperties: false,
          properties: {
            type: {
              type: "string",
              enum: [
                "OPD_VISIT",
                "VITALS",
                "LAB",
                "FOLLOW_UP",
                "DIETITIAN_SESSION",
              ],
            },
            title: { type: "string", maxLength: 180 },
            dueDay: { type: "integer", minimum: 0, maximum: 90 },
            rationale: {
              anyOf: [{ type: "string", maxLength: 500 }, { type: "null" }],
            },
          },
          required: ["type", "title", "dueDay", "rationale"],
        },
      },
      clinicalInterventionNeeded: { type: "boolean" },
      confidence: { type: "number", minimum: 0, maximum: 1 },
      safetyNotes: {
        type: "array",
        maxItems: 10,
        items: { type: "string", maxLength: 500 },
      },
    },
    required: [
      "summary",
      "goals",
      "tasks",
      "clinicalInterventionNeeded",
      "confidence",
      "safetyNotes",
    ],
  };

  const endpoint = `${env.AI_BASE_URL.replace(/\/$/, "")}/chat/completions`;
  console.info(
    "[CARE_PLAN_AI] Provider request started.",
    JSON.stringify({
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      endpointHost: new URL(endpoint).host,
    }),
  );
  let response: Response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${env.AI_API_KEY}`,
      },
      body: JSON.stringify({
        model: env.AI_MODEL,
        temperature: 0.1,
        max_completion_tokens: 2048,
        ...(env.AI_PROVIDER === "groq-compatible"
          ? { reasoning_effort: "medium" }
          : {}),
        response_format: {
          type: "json_schema",
          json_schema: { name: "hypertension_care_plan", strict: true, schema },
        },
        messages: [
          { role: "system", content: system },
          { role: "user", content: JSON.stringify(snapshot) },
        ],
      }),
      signal: AbortSignal.timeout(12000),
    });
  } catch (error) {
    console.error(
      "[CARE_PLAN_AI] Provider request failed before a response.",
      JSON.stringify({
        provider: env.AI_PROVIDER,
        model: env.AI_MODEL,
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    throw error;
  }
  const requestId =
    response.headers.get("x-request-id") ??
    response.headers.get("request-id") ??
    undefined;
  if (!response.ok) {
    console.error(
      "[CARE_PLAN_AI] Provider rejected care-plan request.",
      JSON.stringify({
        provider: env.AI_PROVIDER,
        model: env.AI_MODEL,
        status: response.status,
        requestId,
      }),
    );
    return {
      source: "AI",
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      plan: generateSafeRulesDraft(snapshot).plan,
    };
  }
  let body: { choices?: Array<{ message?: { content?: string } }> };
  try {
    body = (await response.json()) as typeof body;
  } catch (error) {
    console.error(
      "[CARE_PLAN_AI] Provider response was not valid JSON.",
      JSON.stringify({
        provider: env.AI_PROVIDER,
        model: env.AI_MODEL,
        requestId,
        error: error instanceof Error ? error.name : "UnknownError",
      }),
    );
    return {
      source: "AI",
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      plan: generateSafeRulesDraft(snapshot).plan,
    };
  }
  try {
    const parsed = JSON.parse(body.choices?.[0]?.message?.content ?? "");
    console.info(
      "[CARE_PLAN_AI] Provider returned a care-plan response.",
      JSON.stringify({
        provider: env.AI_PROVIDER,
        model: env.AI_MODEL,
        requestId,
      }),
    );
    return {
      source: "AI",
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      plan: normalizeDraft(parsed),
    };
  } catch {
    console.error(
      "[CARE_PLAN_AI] Provider response did not match the care-plan JSON contract.",
      JSON.stringify({
        provider: env.AI_PROVIDER,
        model: env.AI_MODEL,
        requestId,
      }),
    );
    return {
      source: "AI",
      provider: env.AI_PROVIDER,
      model: env.AI_MODEL,
      plan: generateSafeRulesDraft(snapshot).plan,
    };
  }
}

function normalizeDraft(value: unknown): HypertensionCarePlanDraft {
  const draft = value as Partial<HypertensionCarePlanDraft>;
  const allowedTypes = new Set([
    "OPD_VISIT",
    "VITALS",
    "LAB",
    "FOLLOW_UP",
    "DIETITIAN_SESSION",
  ]);
  const goals = Array.isArray(draft.goals)
    ? draft.goals
        .slice(0, 10)
        .map((goal) => ({
          title: String(goal?.title ?? "")
            .trim()
            .slice(0, 180),
          target: goal?.target ? String(goal.target).slice(0, 120) : undefined,
          unit: goal?.unit ? String(goal.unit).slice(0, 32) : undefined,
          rationale: goal?.rationale
            ? String(goal.rationale).slice(0, 500)
            : undefined,
        }))
        .filter((goal) => goal.title)
    : [];
  const tasks = Array.isArray(draft.tasks)
    ? draft.tasks
        .slice(0, 20)
        .map((task) => ({
          type: allowedTypes.has(String(task?.type))
            ? (String(
                task.type,
              ) as HypertensionCarePlanDraft["tasks"][number]["type"])
            : "FOLLOW_UP",
          title: String(task?.title ?? "")
            .trim()
            .slice(0, 180),
          dueDay: Math.max(
            0,
            Math.min(90, Math.round(Number(task?.dueDay ?? 30))),
          ),
          rationale: task?.rationale
            ? String(task.rationale).slice(0, 500)
            : undefined,
        }))
        .filter((task) => task.title)
    : [];
  return {
    summary: String(
      draft.summary ??
        "Draft hypertension care plan generated for clinician review.",
    ).slice(0, 2000),
    goals,
    tasks,
    clinicalInterventionNeeded: Boolean(draft.clinicalInterventionNeeded),
    confidence: Math.max(0, Math.min(1, Number(draft.confidence ?? 0.5))),
    safetyNotes: Array.isArray(draft.safetyNotes)
      ? draft.safetyNotes.slice(0, 10).map((note) => String(note).slice(0, 500))
      : [],
  };
}

function generateSafeRulesDraft(snapshot: PatientSnapshot): {
  source: "RULES";
  provider: undefined;
  model: undefined;
  plan: HypertensionCarePlanDraft;
} {
  if (snapshot.coordinatorRevision) {
    const plan = normalizeDraft(snapshot.coordinatorRevision.editedPlan);
    return {
      source: "RULES",
      provider: undefined,
      model: undefined,
      plan: {
        ...plan,
        safetyNotes: [
          ...new Set([
            ...plan.safetyNotes,
            `Clinician requested revision: ${snapshot.coordinatorRevision.rejectionReason}`,
            `Coordinator revision notes: ${snapshot.coordinatorRevision.coordinatorNotes}`,
          ]),
        ].slice(0, 10),
      },
    };
  }
  const elevated = Boolean(
    snapshot.latestBloodPressure &&
    (snapshot.latestBloodPressure.systolic >= 140 ||
      snapshot.latestBloodPressure.diastolic >= 90),
  );
  const intervention =
    elevated ||
    snapshot.overdueTaskCount > 0 ||
    snapshot.recentBloodPressures.length === 0;
  return {
    source: "RULES",
    provider: undefined,
    model: undefined,
    plan: {
      summary:
        "Baseline hypertension care-plan draft generated from available structured data. Clinician review and approval are required.",
      goals: [
        {
          title: "Monitor blood pressure",
          target: "Record BP according to the clinician-approved schedule",
          rationale: "Trend monitoring supports follow-up decisions.",
        },
        {
          title: "Complete scheduled follow-up",
          target: "Attend planned OPD review",
          rationale:
            "Review is needed to assess progress and adjust the plan when clinically appropriate.",
        },
      ],
      tasks: [
        {
          type: "VITALS",
          title: "Record blood pressure and weight",
          dueDay: 0,
          rationale: "Establish or update the baseline.",
        },
        {
          type: "FOLLOW_UP",
          title: "Coordinator follow-up",
          dueDay: 14,
          rationale: "Check completion of the care plan and identify barriers.",
        },
        {
          type: "OPD_VISIT",
          title: "Hypertension OPD review",
          dueDay: 3,
          rationale:
            "First scheduled clinician appointment after baseline; review symptoms, available results, adherence and plan.",
        },
        {
          type: "OPD_VISIT",
          title: "90-day hypertension review",
          dueDay: 90,
          rationale: "End-of-programme clinical review.",
        },
      ],
      clinicalInterventionNeeded: intervention,
      confidence: snapshot.recentBloodPressures.length ? 0.65 : 0.4,
      safetyNotes: [
        "This draft does not prescribe or change medication.",
        "Clinician approval is required before activation.",
      ],
    },
  };
}

export async function approveHypertensionCarePlanDraft(
  organizationId: string,
  patientId: string,
  draftId: string,
  clinicianId: string,
) {
  const draft = await CarePlanDraft.findOne({
    _id: draftId,
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: { $in: ["GENERATED", "CLINICIAN_REVIEW"] },
  });
  if (!draft) return null;

  const inputSnapshot = draft.inputSnapshot as { latestPrescriptionDocumentId?: string; latestPrescriptionStatus?: string } | undefined;
  if (inputSnapshot?.latestPrescriptionDocumentId && inputSnapshot.latestPrescriptionStatus !== 'VERIFIED') {
    return { error: 'OPD_PRESCRIPTION_VERIFICATION_REQUIRED' as const };
  }

  if (!draft.plan) return { error: "INVALID_CARE_PLAN_DRAFT" as const };
  const draftPlan = normalizeDraft(draft.plan);

  const existingActivePlan = await CarePlan.findOne({
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
  });
  if (draft.draftType === "AMENDMENT") {
    if (
      !existingActivePlan ||
      String(existingActivePlan._id) !== String(draft.basedOnCarePlanId) ||
      (existingActivePlan.version ?? 1) !== draft.basedOnVersion
    ) {
      return { error: "STALE_CARE_PLAN_AMENDMENT" as const };
    }
    return approveCarePlanAmendment({
      organizationId,
      patientId,
      clinicianId,
      draft,
      plan: existingActivePlan,
      draftPlan,
    });
  }
  if (existingActivePlan) return { error: "ACTIVE_PLAN_EXISTS" as const };

  const startDate = new Date();
  const endDate = new Date(startDate);
  endDate.setUTCDate(endDate.getUTCDate() + PLAN_DAYS);
  const plan = await CarePlan.create({
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
    startDate,
    endDate,
    summary: draftPlan.summary,
    goals: draftPlan.goals.map((goal) => ({
      title: goal.title,
      target: goal.target,
      unit: goal.unit,
    })),
    sourceDraftId: draft._id,
    createdByUserId: draft.generatedByUserId,
    approvedByUserId: clinicianId,
    approvedAt: new Date(),
  });

  try {
    const tasks = draftPlan.tasks.map((task) => {
      const dueAt = new Date(startDate);
      dueAt.setUTCDate(dueAt.getUTCDate() + task.dueDay);
      return {
        type: task.type,
        title: task.title,
        dueAt,
        organizationId,
        patientId,
        carePlanId: plan._id,
        planVersion: 1,
      };
    });
    const createdTasks = await CareTask.insertMany(tasks);
    await ensureCarePlanExecution({
      organizationId,
      patientId,
      carePlanId: String(plan._id),
    });
    await attachCarePlanTasksToExecution({
      organizationId,
      patientId,
      carePlanId: String(plan._id),
      tasks: createdTasks,
    });
    draft.status = "APPROVED";
    draft.reviewCallbackStatus = "CLOSED";
    draft.approvedByUserId = clinicianId as never;
    draft.approvedAt = new Date();
    await draft.save();
    return plan;
  } catch (error) {
    await CareTask.deleteMany({
      _id: {
        $in: await CareTask.find({
          carePlanId: plan._id,
          organizationId,
          patientId,
        }).distinct("_id"),
      },
      organizationId,
      patientId,
      carePlanId: plan._id,
    });
    await CarePlan.deleteOne({ _id: plan._id, organizationId, patientId });
    throw error;
  }
}

async function approveCarePlanAmendment(input: {
  organizationId: string;
  patientId: string;
  clinicianId: string;
  draft: {
    _id: import("mongoose").Types.ObjectId;
    basedOnCarePlanId?: import("mongoose").Types.ObjectId | null;
    basedOnVersion?: number | null;
  };
  plan: {
    _id: import("mongoose").Types.ObjectId;
    version?: number | null;
    summary?: string | null;
    goals: Array<{
      title: string;
      target?: string | null;
      unit?: string | null;
    }>;
    startDate: Date;
    sourceDraftId?: import("mongoose").Types.ObjectId | null;
    approvedByUserId?: import("mongoose").Types.ObjectId | null;
    approvedAt?: Date | null;
    lastAdjustedByUserId?: import("mongoose").Types.ObjectId | null;
    lastAdjustedAt?: Date | null;
  };
  draftPlan: HypertensionCarePlanDraft;
}) {
  const { organizationId, patientId, clinicianId, draft, plan, draftPlan } =
    input;
  const baseVersion = plan.version ?? 1;
  const nextVersion = baseVersion + 1;
  const oldTasks = await CareTask.find({
    organizationId,
    patientId,
    carePlanId: plan._id,
    planVersion: baseVersion,
  }).lean();
  const snapshot = {
    version: baseVersion,
    summary: plan.summary,
    goals: plan.goals.map((goal) => ({
      title: goal.title,
      target: goal.target,
      unit: goal.unit,
    })),
    tasks: oldTasks.map((task) => ({
      type: task.type,
      title: task.title,
      dueAt: task.dueAt,
      status: task.status,
    })),
    sourceDraftId: plan.sourceDraftId,
    approvedByUserId: plan.approvedByUserId,
    approvedAt: plan.approvedAt,
    capturedAt: new Date(),
  };
  const now = new Date();
  const startDate = plan.startDate;
  const currentDay = Math.max(
    0,
    Math.floor(
      (Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
        Date.UTC(
          startDate.getUTCFullYear(),
          startDate.getUTCMonth(),
          startDate.getUTCDate(),
        )) /
        86_400_000,
    ),
  );
  const taskDocuments = draftPlan.tasks.flatMap((task, index) => {
    if (task.dueDay < currentDay) return [];
    const dueAt = new Date(startDate);
    dueAt.setUTCDate(dueAt.getUTCDate() + task.dueDay);
    return [
      {
        type: task.type,
        title: task.title,
        dueAt,
        organizationId,
        patientId,
        carePlanId: plan._id,
        planVersion: nextVersion,
        taskKey: `v${nextVersion}:${task.dueDay}:${task.type}:${index + 1}`,
      },
    ];
  });
  const createdTasks = taskDocuments.length
    ? await CareTask.insertMany(taskDocuments)
    : [];
  let updatedPlan;
  try {
    updatedPlan = await CarePlan.findOneAndUpdate(
      {
        _id: plan._id,
        organizationId,
        patientId,
        condition: "HYPERTENSION",
        status: "ACTIVE",
        version: baseVersion,
      },
      {
        $push: { versionHistory: snapshot },
        $set: {
          summary: draftPlan.summary,
          goals: draftPlan.goals.map(({ title, target, unit }) => ({
            title,
            target,
            unit,
          })),
          sourceDraftId: draft._id,
          lastAdjustedByUserId: clinicianId,
          lastAdjustedAt: now,
          approvedByUserId: clinicianId,
          approvedAt: now,
        },
        $inc: { version: 1 },
      },
      { new: true, runValidators: true },
    );
    if (!updatedPlan) {
      await CareTask.deleteMany({
        _id: { $in: createdTasks.map((task) => task._id) },
        organizationId,
        patientId,
        carePlanId: plan._id,
      });
      return { error: "STALE_CARE_PLAN_AMENDMENT" as const };
    }

    await CareTask.updateMany(
      {
        organizationId,
        patientId,
        carePlanId: plan._id,
        planVersion: baseVersion,
        status: { $in: ["PENDING", "OVERDUE"] },
      },
      { $set: { status: "SKIPPED" } },
    );
    if (createdTasks.length) {
      await attachCarePlanTasksToExecution({
        organizationId,
        patientId,
        carePlanId: String(plan._id),
        tasks: createdTasks,
      });
    }
    const approved = await CarePlanDraft.findOneAndUpdate(
      {
        _id: draft._id,
        organizationId,
        patientId,
        status: { $in: ["GENERATED", "CLINICIAN_REVIEW"] },
        basedOnCarePlanId: plan._id,
        basedOnVersion: baseVersion,
      },
      {
        $set: {
          status: "APPROVED",
          approvedByUserId: clinicianId,
          approvedAt: now,
          reviewCallbackStatus: "CLOSED",
        },
      },
      { new: true },
    );
    if (!approved) throw new Error("CARE_PLAN_AMENDMENT_REVIEW_STATE_CHANGED");
    return updatedPlan;
  } catch (error) {
    if (updatedPlan) {
      await CarePlan.updateOne(
        { _id: plan._id, organizationId, patientId, version: nextVersion },
        {
          $set: {
            summary: plan.summary,
            goals: plan.goals,
            sourceDraftId: plan.sourceDraftId,
            approvedByUserId: plan.approvedByUserId,
            approvedAt: plan.approvedAt,
            lastAdjustedByUserId: plan.lastAdjustedByUserId,
            lastAdjustedAt: plan.lastAdjustedAt,
          },
          $inc: { version: -1 },
          $pop: { versionHistory: 1 },
        },
      );
      await Promise.all(
        oldTasks.map((task) =>
          CareTask.updateOne(
            { _id: task._id },
            { $set: { status: task.status } },
          ),
        ),
      );
    }
    await CareTask.deleteMany({
      _id: { $in: createdTasks.map((task) => task._id) },
      organizationId,
      patientId,
      carePlanId: plan._id,
    });
    throw error;
  }
}

export async function approveHypertensionCarePlanDraftAsApexCare(
  organizationId: string,
  patientId: string,
  draftId: string,
  apexcareDoctorId: string,
) {
  const enrollment = await ApexCareEnrollment.findOne({
    patientId,
    clinicOrganizationId: organizationId,
    status: "ACTIVE",
  }).lean();
  if (!enrollment) return { error: "APEXCARE_ENROLLMENT_NOT_FOUND" as const };
  const draft = await CarePlanDraft.findOne({
    _id: draftId,
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: { $in: ["GENERATED", "CLINICIAN_REVIEW"] },
  });
  if (!draft) return null;
  if (draft.draftType === "AMENDMENT")
    return { error: "CLINICIAN_APPROVAL_REQUIRED" as const };
  if (!draft.plan) return { error: "INVALID_CARE_PLAN_DRAFT" as const };
  const draftPlan = normalizeDraft(draft.plan);
  const existingActivePlan = await CarePlan.exists({
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
  });
  if (existingActivePlan) return { error: "ACTIVE_PLAN_EXISTS" as const };
  if (
    !draft.fallbackEligibleAt ||
    draft.fallbackEligibleAt.getTime() > Date.now()
  )
    return { error: "CLINICIAN_REVIEW_WINDOW_ACTIVE" as const };
  const startDate = new Date();
  const endDate = new Date(startDate);
  endDate.setUTCDate(endDate.getUTCDate() + PLAN_DAYS);
  const plan = await CarePlan.create({
    organizationId,
    patientId,
    condition: "HYPERTENSION",
    status: "ACTIVE",
    startDate,
    endDate,
    summary: draftPlan.summary,
    goals: draftPlan.goals.map(({ title, target, unit }) => ({
      title,
      target,
      unit,
    })),
    sourceDraftId: draft._id,
    createdByUserId: draft.generatedByUserId,
    approvedByUserId: apexcareDoctorId,
    approvedAt: new Date(),
  });
  try {
    const tasks = draftPlan.tasks.map((task) => {
      const dueAt = new Date(startDate);
      dueAt.setUTCDate(dueAt.getUTCDate() + task.dueDay);
      return {
        type: task.type,
        title: task.title,
        dueAt,
        organizationId,
        patientId,
        carePlanId: plan._id,
        planVersion: 1,
      };
    });
    const createdTasks = await CareTask.insertMany(tasks);
    await ensureCarePlanExecution({
      organizationId,
      patientId,
      carePlanId: String(plan._id),
    });
    await attachCarePlanTasksToExecution({
      organizationId,
      patientId,
      carePlanId: String(plan._id),
      tasks: createdTasks,
    });
    draft.status = "APPROVED";
    draft.reviewCallbackStatus = "CLOSED";
    draft.approvedByUserId = apexcareDoctorId as never;
    draft.approvedAt = new Date();
    draft.fallbackApprovedByUserId = apexcareDoctorId as never;
    draft.fallbackApprovedAt = new Date();
    await draft.save();
    return plan;
  } catch (error) {
    await CareTask.deleteMany({
      _id: {
        $in: await CareTask.find({
          carePlanId: plan._id,
          organizationId,
          patientId,
        }).distinct("_id"),
      },
      organizationId,
      patientId,
      carePlanId: plan._id,
    });
    await CarePlan.deleteOne({ _id: plan._id, organizationId, patientId });
    throw error;
  }
}
