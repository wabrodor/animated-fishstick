import { Types } from 'mongoose';
import { ClinicalReviewCase, ClinicalReviewEvent, MedicationDraft, PrescriptionDocument, Patient } from './models.js';
import { scheduleClinicalReviewSla } from './queues.js';
import { enqueueOutboxEvent } from './outbox.js';

const toObjectId = (value: string) => new Types.ObjectId(value);

export type MedicationClinicalReviewReason =
  | 'AI_VERIFICATION_REQUIRED'
  | 'AI_DISCREPANCY'
  | 'AI_ANALYSIS_FAILURE'
  | 'AI_VERIFICATION_FAILURE'
  | 'OCR_REUPLOAD_VERIFICATION'
  | 'STAFF_REJECTED';

export async function openMedicationClinicalReview(params: {
  patientId: string;
  clinicOrganizationId: string;
  apexcareOrganizationId: string;
  prescriptionDocumentId: string;
  medicationDraftId: string;
  clinicClinicianId: string;
  reasonCode: MedicationClinicalReviewReason;
  reason: string;
}): Promise<void> {
  const now = new Date();
  const clinicReviewDueAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);

  const existing = await ClinicalReviewCase.findOne({ medicationDraftId: params.medicationDraftId });
  if (existing) {
    if (existing.status === 'CLINICIAN_REVIEW' && existing.reason !== params.reason) {
      existing.reason = params.reason;
      existing.reasonCode = params.reasonCode;
      await existing.save();
    }
    return;
  }

  let reviewCase;
  try {
    reviewCase = await ClinicalReviewCase.create({
      patientId: params.patientId,
      clinicOrganizationId: params.clinicOrganizationId,
      apexcareOrganizationId: params.apexcareOrganizationId,
      prescriptionDocumentId: params.prescriptionDocumentId,
      medicationDraftId: params.medicationDraftId,
      clinicClinicianId: params.clinicClinicianId,
      reasonCode: params.reasonCode,
      reason: params.reason,
      status: 'CLINICIAN_REVIEW',
      clinicReviewDueAt,
    });
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && (error as { code?: number }).code === 11000) return;
    throw error;
  }

  await ClinicalReviewEvent.create({
    clinicalReviewCaseId: reviewCase._id,
    patientId: params.patientId,
    clinicOrganizationId: params.clinicOrganizationId,
    apexcareOrganizationId: params.apexcareOrganizationId,
    eventType: 'OPENED',
    fromStatus: null,
    toStatus: 'CLINICIAN_REVIEW',
    actorType: 'SYSTEM',
    reason: params.reason,
  });

  try {
    await scheduleClinicalReviewSla(String(reviewCase._id), clinicReviewDueAt);
  } catch (error) {
    console.error('Clinical review SLA could not be scheduled.', error);
  }
  const patient = await Patient.findById(params.patientId).select('name').lean();
  await enqueueOutboxEvent({
    organizationId: params.clinicOrganizationId,
    eventKey: `clinical-review-opened:${reviewCase._id}`,
    eventType: 'CLINICAL_REVIEW_OPENED',
    aggregateType: 'ClinicalReviewCase',
    aggregateId: String(reviewCase._id),
    payload: { patientId: params.patientId, patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), clinicianId: params.clinicClinicianId, clinicalReviewCaseId: String(reviewCase._id) },
  });
}


async function notifyClinicalReviewDecision(reviewCase: { _id: unknown; patientId: unknown; prescriptionDocumentId: unknown; clinicOrganizationId: unknown; clinicClinicianId: unknown }, decision: string) {
  const patient = await Patient.findById(reviewCase.patientId).select('name').lean();
  await enqueueOutboxEvent({
    organizationId: String(reviewCase.clinicOrganizationId),
    eventKey: `clinical-review-decision:${reviewCase._id}:${decision}`,
    eventType: 'CLINICAL_REVIEW_DECIDED',
    aggregateType: 'ClinicalReviewCase',
    aggregateId: String(reviewCase._id),
    payload: { patientId: String(reviewCase.patientId), prescriptionDocumentId: String(reviewCase.prescriptionDocumentId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), clinicianId: String(reviewCase.clinicClinicianId), decision },
  });
}

export async function approveMedicationClinicalReview(reviewCaseId: string, actorUserId: string, actorType: 'CLINICIAN' | 'APEXCARE_COORDINATOR', approvedMedications?: Array<{ name: string; strength?: string; dose?: string; route?: string; frequency?: string; duration?: string; instructions?: string; confidence?: number; sourceText?: string }>) {
  const reviewCase = await ClinicalReviewCase.findOne({ _id: reviewCaseId, status: { $in: ['CLINICIAN_REVIEW', 'APEXCARE_REVIEW'] } });
  if (!reviewCase) return null;

  const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId });
  const document = await PrescriptionDocument.findOne({ _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId });
  if (!draft || !document) return { error: 'REVIEW_CONTEXT_NOT_FOUND' as const };
  if (draft.status === 'REJECTED') return { error: 'MEDICATION_DRAFT_REJECTED' as const };

  // Step 1 verifies the transcription only. Catalogue identity is a separate
  // clinician decision in Step 2 and the clinical-review case remains open.
  // Keep the edit audit available to the legacy ApexCare approval branch too.
  let medicationEdits: Array<{ index: number; before: Record<string, unknown>; after: Record<string, unknown> }> = [];
  if (actorType === 'CLINICIAN') {
    if (reviewCase.reviewStage === 'MEDICINE_IDENTITY_REVIEW') return { error: 'IDENTITY_REVIEW_ALREADY_STARTED' as const };
    const finalEntries = approvedMedications ?? (draft.medications ?? []).map((item: any) => ({ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions, confidence: item.confidence, sourceText: item.sourceText }));
    if (!finalEntries.length) return { error: 'PRESCRIPTION_MEDICATIONS_REQUIRED' as const };
    const missingDose = finalEntries.findIndex((item) => !String(item.dose ?? '').trim());
    if (missingDose >= 0) return { error: 'PRESCRIPTION_DOSE_UNCLEAR' as const };

    const before = (draft.medications ?? []).map((item: any) => ({ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions }));
    const after = finalEntries.map((item) => ({ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions, confidence: item.confidence, sourceText: item.sourceText }));
    const afterComparable = after.map(({ confidence: _confidence, sourceText: _sourceText, ...item }) => item);
    medicationEdits = Array.from({ length: Math.max(before.length, afterComparable.length) }, (_, index) => ({ index, before: before[index] ?? {}, after: afterComparable[index] ?? {} })).filter((change) => JSON.stringify(change.before) !== JSON.stringify(change.after));

    draft.set('medications', after.map((item) => ({ ...item, catalogueIdentity: { status: 'PENDING_CONFIRMATION' } })));
    draft.status = 'IDENTITY_REVIEW_REQUIRED';
    draft.clinicalReviewRequired = false;
    draft.clinicalReviewReason = undefined;
    await draft.save();

    document.status = 'IDENTITY_REVIEW_REQUIRED';
    document.analysisStatus = 'COMPLETED';
    document.clinicalReviewReason = undefined;
    await document.save();

    reviewCase.reviewStage = 'MEDICINE_IDENTITY_REVIEW';
    reviewCase.prescriptionVerifiedByUserId = toObjectId(actorUserId);
    reviewCase.prescriptionVerifiedAt = new Date();
    await reviewCase.save();

    await ClinicalReviewEvent.create({
      clinicalReviewCaseId: reviewCase._id,
      patientId: reviewCase.patientId,
      clinicOrganizationId: reviewCase.clinicOrganizationId,
      apexcareOrganizationId: reviewCase.apexcareOrganizationId,
      eventType: 'PRESCRIPTION_VERIFIED',
      fromStatus: 'CLINICIAN_REVIEW',
      toStatus: 'CLINICIAN_REVIEW',
      actorUserId,
      actorType: 'CLINICIAN',
      reason: 'Prescription transcription reviewed. Medicine identity resolution is now required.',
      ...(medicationEdits.length ? { medicationEdits } : {}),
    });
    return reviewCase.toObject();
  }

  // ApexCare's existing escalated clinical-review path retains its original behavior.
  let editSummary = '';
  if (approvedMedications) {
    const before = (draft.medications ?? []).map((item: any) => ({ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions }));
    const after = approvedMedications.map((item) => ({ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions, confidence: item.confidence, sourceText: item.sourceText }));
    const afterComparable = after.map(({ confidence: _confidence, sourceText: _sourceText, ...item }) => item);
    medicationEdits = Array.from({ length: Math.max(before.length, afterComparable.length) }, (_, index) => ({ index, before: before[index] ?? {}, after: afterComparable[index] ?? {} })).filter((change) => JSON.stringify(change.before) !== JSON.stringify(change.after));
    draft.set('medications', after);
    await draft.save();
    editSummary = ` ApexCare reviewer updated ${after.length} medication entries.`;
  }
  const previousStatus = reviewCase.status;
  reviewCase.status = 'APPROVED';
  reviewCase.decision = 'APPROVED';
  reviewCase.decisionReason = `Medication list approved after clinical review.${editSummary}`;
  reviewCase.reviewedByUserId = toObjectId(actorUserId) as never;
  reviewCase.reviewedAt = new Date();
  // The clinician branch returns after opening Step 2, so this remaining
  // approval path is necessarily an ApexCare coordinator decision.
  reviewCase.apexcareReviewedAt = new Date();
  await reviewCase.save();

  draft.status = 'VERIFIED';
  draft.clinicalReviewRequired = false;
  draft.clinicalReviewReason = undefined;
  draft.verifiedByUserId = toObjectId(actorUserId);
  draft.verifiedAt = new Date();
  await draft.save();

  document.status = 'VERIFIED';
  document.analysisStatus = 'COMPLETED';
  document.clinicalReviewReason = undefined;
  document.verifiedByUserId = toObjectId(actorUserId);
  document.verifiedAt = new Date();
  await document.save();

  await ClinicalReviewEvent.create({
    clinicalReviewCaseId: reviewCase._id,
    patientId: reviewCase.patientId,
    clinicOrganizationId: reviewCase.clinicOrganizationId,
    apexcareOrganizationId: reviewCase.apexcareOrganizationId,
    eventType: 'DECISION',
    fromStatus: previousStatus,
    toStatus: 'APPROVED',
    actorUserId,
    actorType,
    decision: 'APPROVED',
    reason: reviewCase.decisionReason,
    ...(medicationEdits.length ? { medicationEdits } : {}),
  });

  await notifyClinicalReviewDecision(reviewCase, 'APPROVED');
  return reviewCase.toObject();
}

export async function returnMedicationForCorrection(reviewCaseId: string, actorUserId: string, reason: string) {
  const reviewCase = await ClinicalReviewCase.findOne({ _id: reviewCaseId, status: 'CLINICIAN_REVIEW' });
  if (!reviewCase) return null;
  const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId });
  const document = await PrescriptionDocument.findOne({ _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId });
  if (!draft || !document) return { error: 'REVIEW_CONTEXT_NOT_FOUND' as const };
  if (draft.extractionSource !== 'OCR' || document.source !== 'IMAGE') return { error: 'REUPLOAD_NOT_SUPPORTED_FOR_SOURCE' as const };

  const previousStatus = reviewCase.status;
  reviewCase.status = 'REJECTED';
  reviewCase.decision = 'RETURNED_FOR_CORRECTION';
  reviewCase.decisionReason = reason;
  reviewCase.reviewedByUserId = toObjectId(actorUserId);
  reviewCase.reviewedAt = new Date();
  reviewCase.clinicReviewedAt = new Date();
  await reviewCase.save();

  draft.status = 'REJECTED';
  draft.clinicalReviewRequired = false;
  draft.clinicalReviewReason = undefined;
  draft.rejectionReason = reason;
  draft.reuploadAfterRejection = true;
  await draft.save();

  document.status = 'REUPLOAD_REQUIRED';
  document.clinicalReviewReason = reason;
  await document.save();

  await ClinicalReviewEvent.create({
    clinicalReviewCaseId: reviewCase._id,
    patientId: reviewCase.patientId,
    clinicOrganizationId: reviewCase.clinicOrganizationId,
    apexcareOrganizationId: reviewCase.apexcareOrganizationId,
    eventType: 'RETURNED_FOR_CORRECTION',
    fromStatus: previousStatus,
    toStatus: 'REJECTED',
    actorUserId,
    actorType: 'CLINICIAN',
    decision: 'RETURNED_FOR_CORRECTION',
    reason,
  });

  const patient = await Patient.findById(reviewCase.patientId).select('name').lean();
  await enqueueOutboxEvent({
    organizationId: String(reviewCase.clinicOrganizationId),
    eventKey: `prescription-reupload-requested:${reviewCase._id}`,
    eventType: 'PRESCRIPTION_REUPLOAD_REQUESTED',
    aggregateType: 'ClinicalReviewCase',
    aggregateId: String(reviewCase._id),
    payload: { patientId: String(reviewCase.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), prescriptionDocumentId: String(reviewCase.prescriptionDocumentId), reason },
  });
  return reviewCase.toObject();
}

export async function rejectMedicationClinicalReview(reviewCaseId: string, actorUserId: string, actorType: 'CLINICIAN' | 'APEXCARE_COORDINATOR', reason: string) {
  const reviewCase = await ClinicalReviewCase.findOne({ _id: reviewCaseId, status: { $in: ['CLINICIAN_REVIEW', 'APEXCARE_REVIEW'] } });
  if (!reviewCase) return null;

  const previousStatus = reviewCase.status;
  reviewCase.status = 'REJECTED';
  reviewCase.decision = 'REJECTED';
  reviewCase.decisionReason = reason;
  reviewCase.reviewedByUserId = toObjectId(actorUserId);
  reviewCase.reviewedAt = new Date();
  if (actorType === 'CLINICIAN') reviewCase.clinicReviewedAt = new Date();
  else reviewCase.apexcareReviewedAt = new Date();
  await reviewCase.save();

  const isOcrCorrectionCase = reviewCase.reasonCode === 'OCR_REUPLOAD_VERIFICATION';
  await MedicationDraft.updateOne(
    { _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId },
    isOcrCorrectionCase
      ? { $set: { status: 'REJECTED', clinicalReviewRequired: false, rejectionReason: reason }, $unset: { clinicalReviewReason: 1 } }
      : { $set: { status: 'REJECTED', clinicalReviewRequired: true, clinicalReviewReason: reason, rejectionReason: reason } },
  );
  await PrescriptionDocument.updateOne(
    { _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId },
    { $set: { status: isOcrCorrectionCase ? 'REUPLOAD_REQUIRED' : 'NEEDS_CLINICAL_REVIEW', clinicalReviewReason: reason } },
  );

  await ClinicalReviewEvent.create({
    clinicalReviewCaseId: reviewCase._id,
    patientId: reviewCase.patientId,
    clinicOrganizationId: reviewCase.clinicOrganizationId,
    apexcareOrganizationId: reviewCase.apexcareOrganizationId,
    eventType: 'DECISION',
    fromStatus: previousStatus,
    toStatus: 'REJECTED',
    actorUserId,
    actorType,
    decision: 'REJECTED',
    reason,
  });

  await notifyClinicalReviewDecision(reviewCase, 'REJECTED');
  return reviewCase.toObject();
}

export async function escalateMedicationClinicalReview(reviewCaseId: string, actorUserId: string, actorType: 'CLINICIAN', reason: string) {
  const reviewCase = await ClinicalReviewCase.findOne({ _id: reviewCaseId, status: 'CLINICIAN_REVIEW' });
  if (!reviewCase) return null;
  if (reviewCase.reasonCode === 'OCR_REUPLOAD_VERIFICATION') return { error: 'OCR_REUPLOAD_REQUIRED' as const };

  reviewCase.status = 'APEXCARE_REVIEW';
  reviewCase.decision = 'ESCALATED';
  reviewCase.decisionReason = reason;
  reviewCase.clinicReviewedAt = new Date();
  reviewCase.apexcareEscalatedAt = new Date();
  await reviewCase.save();

  await ClinicalReviewEvent.create({
    clinicalReviewCaseId: reviewCase._id,
    patientId: reviewCase.patientId,
    clinicOrganizationId: reviewCase.clinicOrganizationId,
    apexcareOrganizationId: reviewCase.apexcareOrganizationId,
    eventType: 'ESCALATED',
    fromStatus: 'CLINICIAN_REVIEW',
    toStatus: 'APEXCARE_REVIEW',
    actorUserId,
    actorType,
    decision: 'ESCALATED',
    reason,
  });

  await notifyClinicalReviewDecision(reviewCase, 'ESCALATED');
  await enqueueOutboxEvent({
    organizationId: String(reviewCase.apexcareOrganizationId),
    eventKey: `clinical-review-escalated-apexcare:${reviewCase._id}`,
    eventType: 'CLINICAL_REVIEW_ESCALATED_TO_APEXCARE',
    aggregateType: 'ClinicalReviewCase',
    aggregateId: String(reviewCase._id),
    payload: { patientId: String(reviewCase.patientId), clinicalReviewCaseId: String(reviewCase._id), reason },
  });
  return reviewCase.toObject();
}
