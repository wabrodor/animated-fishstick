import { normalizeMedicineText } from './normalization.js';
import {
  ApexCareGeneralHistory,
  LabInterpretation,
  LabResult,
  MedicationRecord,
  MedicationReconciliation,
  Patient,
} from '../models.js';

export type MedicationSafetyReviewStatus =
  | 'REVIEW_CONTEXT_READY'
  | 'REVIEW_CONTEXT_INCOMPLETE';

/**
 * Builds a clinician-facing evidence packet from existing verified records.
 * This deliberately does not diagnose, calculate interaction severity, or
 * infer that the absence of a finding means a medicine is safe.
 */
export async function buildMedicationSafetyReviewContext(input: {
  patientId: string;
  clinicOrganizationId: string;
  apexcareOrganizationId: string;
}) {
  const [patient, medications, history, verifiedLabs, interpretations, reconciliation] = await Promise.all([
    Patient.findOne({ _id: input.patientId, organizationId: input.clinicOrganizationId, status: 'ACTIVE' })
      .select('conditions labAiProcessingConsent')
      .lean(),
    MedicationRecord.find({
      patientId: input.patientId,
      clinicOrganizationId: input.clinicOrganizationId,
      apexcareOrganizationId: input.apexcareOrganizationId,
      status: 'ACTIVE',
    }).sort({ startedAt: -1 }).lean(),
    ApexCareGeneralHistory.findOne({
      patientId: input.patientId,
      clinicOrganizationId: input.clinicOrganizationId,
      apexcareOrganizationId: input.apexcareOrganizationId,
      status: 'RECORDED',
    }).sort({ recordedAt: -1, updatedAt: -1 }).lean(),
    LabResult.find({
      patientId: input.patientId,
      organizationId: input.clinicOrganizationId,
      reviewStatus: 'VERIFIED',
    }).sort({ createdAt: -1 }).limit(100).lean(),
    LabInterpretation.find({
      patientId: input.patientId,
      organizationId: input.clinicOrganizationId,
      status: 'READY',
      clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] },
    }).sort({ createdAt: -1 }).limit(30).lean(),
    MedicationReconciliation.findOne({
      patientId: input.patientId,
      clinicOrganizationId: input.clinicOrganizationId,
      apexcareOrganizationId: input.apexcareOrganizationId,
      status: { $ne: 'OUTDATED' },
    }).sort({ version: -1, createdAt: -1 }).lean(),
  ]);

  const legacyAllergyAnswers = (history?.answers ?? []).filter((answer) =>
    answer.section === 'ALLERGIES' &&
    ['medicine-allergy', 'other-allergy'].includes(answer.questionId),
  ).map((answer) => ({
    questionId: answer.questionId,
    question: answer.question,
    answer: answer.answer,
    details: answer.details ?? undefined,
  }));

  const structuredAllergyEntries = (history?.allergyEntries ?? []).map((entry) => ({
    substance: entry.substance,
    reactionType: entry.reactionType,
    reaction: entry.reaction ?? null,
    severity: entry.severity ?? 'UNKNOWN',
    source: entry.source,
    verificationStatus: entry.verificationStatus,
  }));
  const allergyAnswers = legacyAllergyAnswers;
  const structuredAllergyStatus = history?.allergyStatus;
  const medicineAllergy = allergyAnswers.find((answer) => answer.questionId === 'medicine-allergy');
  const allergyState = structuredAllergyStatus
    ? structuredAllergyStatus === 'KNOWN_ALLERGY'
      ? 'REACTION_REPORTED_REQUIRES_CLINICIAN_REVIEW'
      : structuredAllergyStatus === 'NO_KNOWN_ALLERGIES_REPORTED'
        ? 'NO_MEDICINE_REACTION_REPORTED'
        : structuredAllergyStatus
    : !history || !medicineAllergy
      ? 'NOT_ASSESSED'
      : medicineAllergy.answer === 'YES'
        ? 'REACTION_REPORTED_REQUIRES_CLINICIAN_REVIEW'
        : medicineAllergy.answer === 'NO'
          ? 'NO_MEDICINE_REACTION_REPORTED'
          : medicineAllergy.answer === 'UNKNOWN'
            ? 'UNKNOWN'
            : 'DECLINED';

  const duplicateGroups = new Map<string, typeof medications>();
  for (const medication of medications) {
    const key = `${normalizeMedicineText(medication.name)}|${normalizeMedicineText(medication.strength ?? '')}`;
    const existing = duplicateGroups.get(key) ?? [];
    existing.push(medication);
    duplicateGroups.set(key, existing);
  }
  const potentialDuplicates = [...duplicateGroups.entries()]
    .filter(([, records]) => records.length > 1)
    .map(([normalizedKey, records]) => ({
      normalizedKey,
      medicationRecordIds: records.map((record) => String(record._id)),
      names: records.map((record) => record.name),
      strengths: records.map((record) => record.strength ?? null),
      status: 'POTENTIAL_DUPLICATE_REQUIRES_CLINICIAN_REVIEW' as const,
    }));

  const reviewFlags: Array<{ code: string; severity: 'INFO' | 'REVIEW'; message: string }> = [];
  if (!medications.length) {
    reviewFlags.push({ code: 'NO_ACTIVE_VERIFIED_MEDICATIONS', severity: 'REVIEW', message: 'No active verified medication records were found. Confirm whether the medication list is complete.' });
  }
  if (allergyState === 'NOT_ASSESSED' || allergyState === 'UNKNOWN' || allergyState === 'DECLINED') {
    reviewFlags.push({ code: 'MEDICINE_ALLERGY_STATUS_INCOMPLETE', severity: 'REVIEW', message: 'Medicine allergy/reaction status is not confirmed. Do not interpret missing information as no known allergies.' });
  }
  if (allergyState === 'REACTION_REPORTED_REQUIRES_CLINICIAN_REVIEW') {
    reviewFlags.push({ code: 'MEDICINE_REACTION_REPORTED', severity: 'REVIEW', message: 'A medicine allergy or significant reaction was reported. Review the recorded details and verify the reaction before making clinical decisions.' });
  }
  if (potentialDuplicates.length) {
    reviewFlags.push({ code: 'POTENTIAL_DUPLICATE_MEDICATION_RECORDS', severity: 'REVIEW', message: 'Potential duplicate medication records were found by exact normalized name and strength. Confirm whether these represent duplicate records or separate prescriptions.' });
  }
  const unconfirmedCatalogueMatches = medications.filter((medication) => medication.catalogueMatch?.status !== 'CONFIRMED' || medication.catalogueMatch?.confirmationSource !== 'CLINICIAN');
  if (unconfirmedCatalogueMatches.length) {
    reviewFlags.push({ code: 'MEDICINE_CATALOGUE_MATCH_REQUIRES_CONFIRMATION', severity: 'REVIEW', message: `${unconfirmedCatalogueMatches.length} active medication record(s) require clinician confirmation of their catalogue identity before ingredient-level safety screening.` });
  }
  if (!verifiedLabs.length) {
    reviewFlags.push({ code: 'NO_VERIFIED_LABS_AVAILABLE', severity: 'INFO', message: 'No clinician-verified lab results were found in this review context.' });
  }

  return {
    status: medications.length && allergyState !== 'NOT_ASSESSED' && allergyState !== 'UNKNOWN' && allergyState !== 'DECLINED'
      ? 'REVIEW_CONTEXT_READY' as MedicationSafetyReviewStatus
      : 'REVIEW_CONTEXT_INCOMPLETE' as MedicationSafetyReviewStatus,
    generatedAt: new Date().toISOString(),
    scope: 'CLINICIAN_REVIEW_ONLY',
    medications: medications.map((medication) => ({
      medicationRecordId: String(medication._id),
      name: medication.name,
      strength: medication.strength ?? null,
      dose: medication.dose ?? null,
      route: medication.route ?? null,
      frequency: medication.frequency ?? null,
      duration: medication.duration ?? null,
      startedAt: medication.startedAt,
      source: 'CLINICIAN_VERIFIED_PRESCRIPTION_RECORD',
      catalogueMatch: {
        status: medication.catalogueMatch?.status ?? 'NOT_MATCHED',
        confirmationSource: medication.catalogueMatch?.confirmationSource ?? null,
        ...(medication.catalogueMatch?.medicineCatalogueId ? { medicineCatalogueId: String(medication.catalogueMatch.medicineCatalogueId) } : {}),
        ...(medication.catalogueMatch?.brandName ? { brandName: medication.catalogueMatch.brandName } : {}),
        ingredients: (medication.catalogueMatch?.ingredients ?? []).map((ingredient) => ({
          ingredientName: ingredient.ingredientName,
          normalizedIngredient: ingredient.normalizedIngredient,
          strengthText: ingredient.strengthText ?? null,
          strengthValue: ingredient.strengthValue ?? null,
          strengthUnit: ingredient.strengthUnit ?? null,
        })),
      },
    })),
    allergy: {
      state: allergyState,
      source: history ? 'APEXCARE_GENERAL_HISTORY' : 'NO_HISTORY_RECORD',
      structuredStatus: structuredAllergyStatus ?? 'NOT_ASSESSED',
      entries: structuredAllergyEntries,
      answers: allergyAnswers,
      interpretationBoundary: structuredAllergyStatus === 'NO_KNOWN_ALLERGIES_REPORTED'
        ? 'No known allergies were reported during intake; this is not proof that no allergy exists.'
        : 'Reported allergy and side-effect entries require clinician interpretation. Missing information is not a negative allergy history.',
    },
    potentialDuplicates,
    reconciliation: reconciliation ? {
      reconciliationId: String(reconciliation._id),
      version: reconciliation.version,
      status: reconciliation.status,
      sourceFingerprint: reconciliation.sourceFingerprint,
      summary: reconciliation.summary,
      discrepancies: (reconciliation.discrepancies ?? []).map((item: any, index: number) => ({
        findingId: `${String(reconciliation._id)}:${index}`,
        type: item.type,
        severity: item.severity,
        status: item.status,
        message: item.message,
        clinicianDecision: item.clinicianDecision ?? null,
        clinicianNote: item.clinicianNote ?? null,
        decidedAt: item.decidedAt ?? null,
      })),
      generatedAt: reconciliation.generatedAt,
      updatedAt: reconciliation.updatedAt,
    } : null,
    labs: verifiedLabs.map((lab) => ({
      labResultId: String(lab._id),
      testName: lab.testName,
      normalizedTestName: lab.normalizedTestName,
      valueNumber: lab.valueNumber ?? null,
      valueText: lab.valueText,
      unit: lab.unit ?? null,
      referenceRangeText: lab.referenceRangeText ?? null,
      abnormalFlag: lab.abnormalFlag,
      createdAt: lab.createdAt,
      reviewStatus: lab.reviewStatus,
    })),
    clinicianApprovedLabInterpretations: interpretations.map((item) => ({
      interpretationId: String(item._id),
      clinicianSummary: item.clinicianApprovedSummary ?? item.clinicianSummary,
      clinicianReviewStatus: item.clinicianReviewStatus,
      clinicianReviewedAt: item.clinicianReviewedAt ?? null,
      createdAt: item.createdAt,
    })),
    conditions: (patient?.conditions ?? [])
      .filter((condition) => condition.status !== 'INACTIVE')
      .map((condition) => ({ code: condition.code, status: condition.status })),
    labAiConsentGranted: patient?.labAiProcessingConsent?.status === 'GRANTED',
    fdaEvidence: {
      status: 'AWAITING_CLINICIAN_CONFIRMED_CATALOGUE_MATCH_AND_SCREENING',
      message: 'FDA label evidence must only be attached after a clinician confirms the medicine catalogue match. No FDA lookup result is interpreted as proof of safety.',
    },
    reviewFlags,
    safetyBoundary: [
      'This packet is an evidence summary for clinician review, not a diagnosis or medication safety clearance.',
      'Potential duplicate records are data-quality signals and require confirmation.',
      'Label-text screening signals are not definitive drug-drug interaction conclusions.',
      'Missing allergy, laboratory or FDA information must not be interpreted as absence of risk.',
      'Do not start, stop or change medication based on this packet alone.',
    ],
  };
}
