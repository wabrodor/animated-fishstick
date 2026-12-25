import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { ensureCarePlanExecution, attachCarePlanTasksToExecution, getCarePlanExecution, getMilestoneDay, transitionCarePlanMilestone } from '../care-plan-execution.js';
import { createHash } from 'node:crypto';
import { Router, raw, type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import { env } from '../config.js';
import { issueAccessToken, requireOrganizationType, requireRoles, type AuthenticatedRequest } from '../auth.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../notifications.js';
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, schedulePrescriptionAnalysis, schedulePrescriptionVerification } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { generateHypertensionVisitAssist } from '../visit-assist.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate, suggestMedicationNameCorrections } from '../prescription-analysis.js';
import { matchMedicineCatalogue } from '../medicine/matching.js';
import { catalogueIdentityWarnings } from '../medicine/identity-verification.js';
import { medicationPipelineDebug } from '../medicine/diagnostics.js';
import { buildMedicationReconciliation } from '../medication-reconciliation.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview, returnMedicationForCorrection } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, createPatientReviewReminderCommunication } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { ensureLabClinicalSignals, listClinicalSignals, reviewClinicalSignal } from '../clinical-signal.js';
import { readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlan, CarePlanDraft, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, MedicationReconciliation, MedicineCatalogue, MedicineCatalogueResearchRequest, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

import * as Common from './shared.js';
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, identityMedicationEditSchema, catalogueIdentityConfirmSchema, catalogueResearchRequestSchema, returnPrescriptionForCorrectionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

protectedRouter.post('/patients/:patientId/prescription-documents/:documentId/medication-drafts/:draftId/submit', requireRoles('CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(medicationSubmitSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const draftId = routeParam(req.params.draftId, 'draftId');
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: draftId, prescriptionDocumentId: document._id, patientId, clinicOrganizationId: auth.organizationId });
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    if (draft.status === 'DRAFT') { res.status(409).json({ error: { code: 'MEDICATION_DRAFT_ANALYSIS_PENDING', message: 'Prescription analysis is still running. Wait for the draft to reach VERIFICATION_REQUIRED before submitting it.' } }); return; }
    if (document.analysisStatus === 'FAILED') { res.status(409).json({ error: { code: 'PRESCRIPTION_ANALYSIS_FAILED', message: 'Prescription analysis failed. This prescription requires clinical review before medication submission.' } }); return; }
    if (draft.status === 'VERIFIED' || draft.status === 'VERIFYING') { res.status(409).json({ error: { code: 'MEDICATION_DRAFT_ALREADY_SUBMITTED', message: 'This medication draft has already been submitted or is currently being verified.' } }); return; }
    const medications: MedicationCandidate[] = input.medications.map((item) => ({ ...item }));
    draft.set('medications', medications);
    draft.set('staffSubmittedByUserId', auth.userId);
    draft.staffSubmittedAt = new Date();
    draft.clinicalReviewRequired = false;
    draft.clinicalReviewReason = undefined;
    draft.status = 'VERIFYING';
    await draft.save();

    let jobId: string;
    try {
      jobId = await schedulePrescriptionVerification(String(document._id), String(draft._id));
    } catch (queueError) {
      console.error('Prescription verification job could not be scheduled.', queueError);
      draft.status = 'VERIFICATION_REQUIRED';
      draft.clinicalReviewRequired = true;
      draft.clinicalReviewReason = 'Prescription verification could not be queued. Please retry the submission or review it manually.';
      await draft.save();
      const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
      if (patient?.assignedClinicianId) {
        await openMedicationClinicalReview({
          patientId,
          clinicOrganizationId: auth.organizationId,
          apexcareOrganizationId: String(document.apexcareOrganizationId),
          prescriptionDocumentId: String(document._id),
          medicationDraftId: String(draft._id),
          clinicClinicianId: String(patient.assignedClinicianId),
          reasonCode: 'AI_VERIFICATION_FAILURE',
          reason: draft.clinicalReviewReason,
        });
      }
      res.status(503).json({ error: { code: 'PRESCRIPTION_VERIFICATION_QUEUE_UNAVAILABLE', message: 'The medication list was saved, but AI verification could not be queued. Please retry.', medicationDraftId: String(draft._id) } });
      return;
    }
    res.status(202).json({ data: { draft, prescriptionStatus: 'VERIFYING', analysisStatus: 'PENDING', jobId } });
  } catch (error) { next(error); }
});

protectedRouter.get('/clinical-review-queue', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const cases = await ClinicalReviewCase.find({
      clinicOrganizationId: auth.organizationId,
      clinicClinicianId: auth.userId,
      status: 'CLINICIAN_REVIEW',
    }).sort({ clinicReviewDueAt: 1, createdAt: 1 }).limit(200).lean();
    res.json({ data: cases });
  } catch (error) { next(error); }
});

protectedRouter.get('/clinical-review-cases/:caseId', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const reviewCase = await ClinicalReviewCase.findOne({
      _id: routeParam(req.params.caseId, 'caseId'),
      clinicOrganizationId: auth.organizationId,
      clinicClinicianId: auth.userId,
    }).lean();
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found.' } }); return; }
    const [events, draft, document] = await Promise.all([
      ClinicalReviewEvent.find({ clinicalReviewCaseId: reviewCase._id }).sort({ createdAt: 1 }).lean(),
      MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId }).lean(),
      PrescriptionDocument.findOne({ _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId }).select('_id fileName mimeType status analysisStatus clinicalReviewReason createdAt').lean(),
    ]);
    res.json({ data: { reviewCase, draft, document, events } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/medication-name-suggestions', requireRoles('CLINICIAN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW' }).lean();
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found or no longer awaiting review.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId }).lean();
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    const suggestions = await suggestMedicationNameCorrections((draft.medications ?? []) as MedicationCandidate[]);
    res.json({ data: { suggestions, catalogueQueried: false, notice: 'AI spelling suggestions only. No catalogue lookup was performed. Compare every suggestion with the original prescription.' } });
  } catch (error) { next(error); }
});

protectedRouter.patch('/clinical-review-cases/:caseId/medications/:medicationItemId', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(identityMedicationEditSchema, req.body, res);
    if (!input) return;
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW', reviewStage: 'MEDICINE_IDENTITY_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'IDENTITY_REVIEW_NOT_FOUND', message: 'Medicine identity review is not available.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, status: 'IDENTITY_REVIEW_REQUIRED' });
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    const item = (draft.medications as any).id(routeParam(req.params.medicationItemId, 'medicationItemId'));
    if (!item) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_ITEM_NOT_FOUND', message: 'Medication entry not found.' } }); return; }
    for (const [key, value] of Object.entries(input)) if (value !== undefined) item.set(key, value);
    if (item.catalogueIdentity?.researchRequestId) {
      await MedicineCatalogueResearchRequest.updateOne(
        { _id: item.catalogueIdentity.researchRequestId, status: { $in: ['OPEN', 'CLAIMED', 'PENDING_APPROVAL'] } },
        { $set: { status: 'CANCELLED', cancelledByUserId: auth.userId, cancelledAt: new Date(), cancellationReason: 'Prescription medicine details changed; previous catalogue research request is no longer applicable.' } },
      );
    }
    item.set('catalogueIdentity', { status: 'PENDING_CONFIRMATION' });
    await draft.save();
    await ClinicalReviewEvent.create({ clinicalReviewCaseId: reviewCase._id, patientId: reviewCase.patientId, clinicOrganizationId: reviewCase.clinicOrganizationId, apexcareOrganizationId: reviewCase.apexcareOrganizationId, eventType: 'PRESCRIPTION_VERIFIED', fromStatus: 'CLINICIAN_REVIEW', toStatus: 'CLINICIAN_REVIEW', actorUserId: auth.userId, actorType: 'CLINICIAN', reason: `Clinician corrected medication entry ${String(item._id)} and reset catalogue matching.` });
    res.json({ data: { medication: item.toObject(), matchingReset: true } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/medications/:medicationItemId/match', requireRoles('CLINICIAN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW', reviewStage: 'MEDICINE_IDENTITY_REVIEW' }).lean();
    if (!reviewCase) { res.status(404).json({ error: { code: 'IDENTITY_REVIEW_NOT_FOUND', message: 'Medicine identity review is not available.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, status: 'IDENTITY_REVIEW_REQUIRED' }).lean();
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    const item = (draft.medications ?? []).find((entry: any) => String(entry._id) === routeParam(req.params.medicationItemId, 'medicationItemId')) as any;
    if (!item) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_ITEM_NOT_FOUND', message: 'Medication entry not found.' } }); return; }
    const candidates = await matchMedicineCatalogue({ medicineName: item.name, strength: item.strength, limit: 8 });
    let suggestions: Array<{ index: number; suggestedName: string; reason: string; confidence: number }> = [];
    const topCandidate = candidates[0];
    if (!topCandidate || topCandidate.score < 55) {
      try {
        const suggestionResult = await suggestMedicationNameCorrections([{ name: item.name, strength: item.strength, dose: item.dose, route: item.route, frequency: item.frequency, duration: item.duration, instructions: item.instructions, sourceText: item.sourceText }]);
        suggestions = suggestionResult.map((suggestion) => ({ ...suggestion, index: 0 }));
      } catch { /* A failed AI spelling suggestion must not block manual matching. */ }
    }
    res.json({ data: { candidates, suggestions, autoConfirmed: false, notice: 'Catalogue candidates and AI name corrections are suggestions only. Review the original prescription. Identity is confirmed only by the clinician.' } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/medications/:medicationItemId/confirm', requireRoles('CLINICIAN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(catalogueIdentityConfirmSchema, req.body, res);
    if (!input) return;
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW', reviewStage: 'MEDICINE_IDENTITY_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'IDENTITY_REVIEW_NOT_FOUND', message: 'Medicine identity review is not available.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, status: 'IDENTITY_REVIEW_REQUIRED' });
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    const item = (draft.medications as any).id(routeParam(req.params.medicationItemId, 'medicationItemId'));
    if (!item) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_ITEM_NOT_FOUND', message: 'Medication entry not found.' } }); return; }
    const product = await MedicineCatalogue.findById(input.catalogueId).lean() as any;
    if (!product) { res.status(404).json({ error: { code: 'MEDICINE_NOT_FOUND', message: 'Catalogue medicine not found.' } }); return; }
    const ingredients = (product.ingredients ?? []).map((ingredient: any) => ({ ingredientName: ingredient.ingredientName, normalizedIngredient: ingredient.normalizedIngredient, strengthText: ingredient.strengthText, strengthValue: ingredient.strengthValue, strengthUnit: ingredient.strengthUnit }));
    const warnings = catalogueIdentityWarnings({ prescriptionName: item.name, catalogueBrandName: product.brandName, prescriptionStrength: item.strength, ingredients, dosageFormAvailable: Boolean(product.dosageForm) });
    const blockingWarnings = warnings.filter((warning) => ['PRESCRIPTION_NAME_DOES_NOT_MATCH_CATALOGUE', 'STRENGTH_MISMATCH', 'PRESCRIPTION_STRENGTH_NOT_RECORDED', 'STRENGTH_COMPARISON_UNAVAILABLE', 'CATALOGUE_INGREDIENTS_MISSING'].includes(warning));
    if (product.discontinued) { res.status(422).json({ error: { code: 'DISCONTINUED_MEDICINE_CANNOT_CONFIRM', message: 'This catalogue product is discontinued. Choose another candidate or request catalogue research.' } }); return; }
    if (blockingWarnings.length) { res.status(422).json({ error: { code: 'MEDICINE_IDENTITY_HARD_MISMATCH', message: 'This candidate cannot be confirmed because its composition or strength cannot be safely reconciled with the prescription.', warnings: blockingWarnings } }); return; }
    const acknowledgementWarnings = warnings.filter((warning) => !['PRESCRIPTION_INGREDIENTS_REQUIRE_SOURCE_REVIEW', 'DOSAGE_FORM_NOT_AVAILABLE_IN_CATALOGUE'].includes(warning));
    if (acknowledgementWarnings.length && (!input.acknowledgeWarnings || (input.note ?? '').trim().length < 10)) { res.status(409).json({ error: { code: 'IDENTITY_WARNINGS_ACK_REQUIRED', message: 'Review the warnings and provide a clinical rationale before confirming this catalogue identity.', warnings: acknowledgementWarnings } }); return; }
    if (item.catalogueIdentity?.researchRequestId) {
      await MedicineCatalogueResearchRequest.updateOne(
        { _id: item.catalogueIdentity.researchRequestId, status: { $in: ['OPEN', 'CLAIMED', 'PENDING_APPROVAL'] } },
        { $set: { status: 'CANCELLED', cancelledByUserId: auth.userId, cancelledAt: new Date(), cancellationReason: 'Clinician confirmed an available catalogue product before research publication.' } },
      );
    }
    item.set('catalogueIdentity', {
      status: 'CONFIRMED', medicineCatalogueId: product._id, sourceId: product.sourceId, brandName: product.brandName,
      manufacturerName: product.manufacturerName, dosageForm: product.dosageForm, releaseType: product.releaseType,
      ingredients, confirmedByUserId: auth.userId, confirmedAt: new Date(), confirmationNote: input.note?.trim(),
    });
    await draft.save();
    await ClinicalReviewEvent.create({ clinicalReviewCaseId: reviewCase._id, patientId: reviewCase.patientId, clinicOrganizationId: reviewCase.clinicOrganizationId, apexcareOrganizationId: reviewCase.apexcareOrganizationId, eventType: 'IDENTITY_CONFIRMED', fromStatus: 'CLINICIAN_REVIEW', toStatus: 'CLINICIAN_REVIEW', actorUserId: auth.userId, actorType: 'CLINICIAN', reason: `Clinician confirmed catalogue identity for ${item.name}. ${input.note ?? ''}`.trim() });
    res.json({ data: { medication: item.toObject(), warnings, confirmed: true } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/medications/:medicationItemId/request-catalogue-research', requireRoles('CLINICIAN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(catalogueResearchRequestSchema, req.body, res);
    if (!input) return;
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW', reviewStage: 'MEDICINE_IDENTITY_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'IDENTITY_REVIEW_NOT_FOUND', message: 'Medicine identity review is not available.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, status: 'IDENTITY_REVIEW_REQUIRED' });
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found.' } }); return; }
    const item = (draft.medications as any).id(routeParam(req.params.medicationItemId, 'medicationItemId'));
    if (!item) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_ITEM_NOT_FOUND', message: 'Medication entry not found.' } }); return; }
    const requestKey = `${draft._id}:${item._id}`;
    let researchRequest = await MedicineCatalogueResearchRequest.findOne({ requestKey });
    if (!researchRequest) {
      researchRequest = await MedicineCatalogueResearchRequest.create({
        requestKey, patientId: draft.patientId, clinicOrganizationId: draft.clinicOrganizationId, apexcareOrganizationId: draft.apexcareOrganizationId,
        prescriptionDocumentId: draft.prescriptionDocumentId, medicationDraftId: draft._id, medicationDraftItemId: item._id, requestedByUserId: auth.userId,
        requestedName: item.name, requestedStrength: item.strength, requestedDose: item.dose, requestedRoute: item.route, requestedFrequency: item.frequency, reason: input.reason,
      });
    } else if (researchRequest.status !== 'PUBLISHED') {
      researchRequest.reason = input.reason;
      researchRequest.status = 'OPEN';
      researchRequest.assignedToUserId = undefined;
      await researchRequest.save();
    }
    item.set('catalogueIdentity', { status: 'RESEARCH_REQUESTED', researchRequestId: researchRequest._id });
    await draft.save();
    await ClinicalReviewEvent.create({ clinicalReviewCaseId: reviewCase._id, patientId: reviewCase.patientId, clinicOrganizationId: reviewCase.clinicOrganizationId, apexcareOrganizationId: reviewCase.apexcareOrganizationId, eventType: 'CATALOGUE_RESEARCH_REQUESTED', fromStatus: 'CLINICIAN_REVIEW', toStatus: 'CLINICIAN_REVIEW', actorUserId: auth.userId, actorType: 'CLINICIAN', reason: `Catalogue research requested for ${item.name}. ${input.reason}` });
    const patient = await Patient.findById(draft.patientId).select('name').lean();
    await enqueueOutboxEvent({ organizationId: String(draft.apexcareOrganizationId), eventKey: `medicine-catalogue-research:${researchRequest._id}`, eventType: 'MEDICINE_CATALOGUE_RESEARCH_REQUESTED', aggregateType: 'MedicineCatalogueResearchRequest', aggregateId: String(researchRequest._id), payload: { patientId: String(draft.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), medicineName: item.name, strength: item.strength, requestId: String(researchRequest._id) } });
    res.status(201).json({ data: { requestId: String(researchRequest._id), status: researchRequest.status, medication: item.toObject() } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/complete-identity-review', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW', reviewStage: 'MEDICINE_IDENTITY_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'IDENTITY_REVIEW_NOT_FOUND', message: 'Medicine identity review is not available.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, status: 'IDENTITY_REVIEW_REQUIRED' });
    const document = await PrescriptionDocument.findOne({ _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId, clinicOrganizationId: auth.organizationId });
    if (!draft || !document) { res.status(404).json({ error: { code: 'REVIEW_CONTEXT_NOT_FOUND', message: 'Prescription review context not found.' } }); return; }
    const incomplete = (draft.medications ?? []).filter((item: any) => !String(item.dose ?? '').trim() || !['CONFIRMED', 'RESEARCH_REQUESTED'].includes(String(item.catalogueIdentity?.status ?? '')));
    if (incomplete.length) { res.status(409).json({ error: { code: 'MEDICATION_IDENTITY_REVIEW_INCOMPLETE', message: 'Every medicine needs a clinician-confirmed catalogue identity or a catalogue research request, and every prescribed dose must be readable.', incompleteMedicationItemIds: incomplete.map((item: any) => String(item._id)) } }); return; }
    reviewCase.status = 'APPROVED'; reviewCase.decision = 'APPROVED'; reviewCase.decisionReason = 'Prescription details and medicine identity dispositions were reviewed by the clinician.';
    reviewCase.reviewedByUserId = new mongoose.Types.ObjectId(auth.userId); reviewCase.reviewedAt = new Date(); reviewCase.clinicReviewedAt = new Date();
    await reviewCase.save();
    draft.status = 'VERIFIED'; draft.verifiedByUserId = new mongoose.Types.ObjectId(auth.userId); draft.verifiedAt = new Date(); draft.clinicalReviewRequired = false; draft.clinicalReviewReason = undefined;
    await draft.save();
    document.status = 'VERIFIED'; document.verifiedByUserId = new mongoose.Types.ObjectId(auth.userId); document.verifiedAt = new Date(); document.clinicalReviewReason = undefined;
    await document.save();
    await ClinicalReviewEvent.create({ clinicalReviewCaseId: reviewCase._id, patientId: reviewCase.patientId, clinicOrganizationId: reviewCase.clinicOrganizationId, apexcareOrganizationId: reviewCase.apexcareOrganizationId, eventType: 'DECISION', fromStatus: 'CLINICIAN_REVIEW', toStatus: 'APPROVED', actorUserId: auth.userId, actorType: 'CLINICIAN', decision: 'APPROVED', reason: reviewCase.decisionReason });
    await enqueueOutboxEvent({ organizationId: String(reviewCase.clinicOrganizationId), eventKey: `clinical-review-decision:${reviewCase._id}:APPROVED`, eventType: 'CLINICAL_REVIEW_DECIDED', aggregateType: 'ClinicalReviewCase', aggregateId: String(reviewCase._id), payload: { patientId: String(reviewCase.patientId), prescriptionDocumentId: String(reviewCase.prescriptionDocumentId), clinicianId: String(reviewCase.clinicClinicianId), decision: 'APPROVED' } });
    res.json({ data: { reviewCase: reviewCase.toObject(), draft: draft.toObject(), document: document.toObject(), readyToFinalize: true } });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinical-review-cases/:caseId/return-to-coordinator', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(returnPrescriptionForCorrectionSchema, req.body, res);
    if (!input) return;
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found.' } }); return; }
    const result = await returnMedicationForCorrection(String(reviewCase._id), auth.userId, input.reason);
    if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This review was already processed.' } }); return; }
    if ('error' in result) { res.status(409).json({ error: { code: result.error, message: result.error === 'REUPLOAD_NOT_SUPPORTED_FOR_SOURCE' ? 'This document cannot use the image re-upload workflow. Please create a corrected transcription through the clinic workflow.' : 'The prescription review context is no longer available.' } }); return; }
    res.json({ data: result });
  } catch (error) { next(error); }
});

protectedRouter.patch('/clinical-review-cases/:caseId/decision', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(clinicalReviewDecisionSchema, req.body, res);
    if (!input) return;
    const caseId = routeParam(req.params.caseId, 'caseId');
    const reviewCase = await ClinicalReviewCase.findOne({ _id: caseId, clinicOrganizationId: auth.organizationId, clinicClinicianId: auth.userId, status: 'CLINICIAN_REVIEW' });
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found or is no longer awaiting clinic review.' } }); return; }
    if (input.decision === 'REJECT' && !input.reason) { res.status(422).json({ error: { code: 'REVIEW_REASON_REQUIRED', message: 'A reason is required when rejecting a clinical review case.' } }); return; }
    if (input.decision === 'ESCALATE_TO_APEXCARE' && !input.reason) { res.status(422).json({ error: { code: 'REVIEW_REASON_REQUIRED', message: 'A reason is required when escalating a clinical review case.' } }); return; }
    if (input.decision === 'ESCALATE_TO_APEXCARE' && reviewCase.reasonCode === 'OCR_REUPLOAD_VERIFICATION') {
      res.status(409).json({ error: { code: 'OCR_REUPLOAD_REQUIRED', message: 'OCR rejection must be returned to the clinic coordinator for corrected document upload. ApexCare escalation is not available for this scenario.' } });
      return;
    }

    if (input.decision === 'APPROVE') {
      const result = await approveMedicationClinicalReview(caseId, auth.userId, 'CLINICIAN', input.medications as MedicationCandidate[] | undefined);
      if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This clinical review case has already been processed.' } }); return; }
      if ('error' in result) {
        const messages: Record<string, string> = {
          REVIEW_CONTEXT_NOT_FOUND: 'The medication review context is no longer available.',
          MEDICATION_DRAFT_REJECTED: 'This medication draft was already rejected.',
          PRESCRIPTION_MEDICATIONS_REQUIRED: 'At least one extracted medicine is required.',
          PRESCRIPTION_DOSE_UNCLEAR: 'At least one medicine has no readable prescribed dose. Return the prescription to the clinic coordinator for a clearer upload or correction.',
          IDENTITY_REVIEW_ALREADY_STARTED: 'Medicine identity review has already started.',
        };
        res.status(409).json({ error: { code: result.error, message: messages[result.error] ?? 'The medication review context is no longer available.' } }); return;
      }
      res.json({ data: result });
      return;
    }

    if (input.decision === 'REJECT') {
      const result = await rejectMedicationClinicalReview(caseId, auth.userId, 'CLINICIAN', input.reason!);
      if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This clinical review case has already been processed.' } }); return; }
      res.json({ data: result });
      return;
    }

    const result = await escalateMedicationClinicalReview(caseId, auth.userId, 'CLINICIAN', input.reason!);
    if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This clinical review case has already been processed.' } }); return; }
    res.json({ data: result });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/clinical-review-queue', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const cases = await ClinicalReviewCase.find({ apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW', reasonCode: { $ne: 'OCR_REUPLOAD_VERIFICATION' } })
      .sort({ clinicReviewDueAt: 1, createdAt: 1 }).limit(200).lean();
    const [patients, clinics] = cases.length ? await Promise.all([
      Patient.find({ $or: cases.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })), status: 'ACTIVE' })
        .select('_id organizationId name medicalRecordNumber').lean(),
      Organization.find({ _id: { $in: cases.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' })
        .select('_id name').lean(),
    ]) : [[], []];
    const patientByKey = new Map(patients.map((item) => [`${String(item.organizationId)}:${String(item._id)}`, item]));
    const clinicById = new Map(clinics.map((item) => [String(item._id), item]));
    res.json({ data: cases.map((item) => ({
      ...item,
      patient: patientByKey.get(`${String(item.clinicOrganizationId)}:${String(item.patientId)}`)
        ? { _id: String(item.patientId), name: patientByKey.get(`${String(item.clinicOrganizationId)}:${String(item.patientId)}`)!.name, medicalRecordNumber: patientByKey.get(`${String(item.clinicOrganizationId)}:${String(item.patientId)}`)!.medicalRecordNumber }
        : null,
      clinic: clinicById.get(String(item.clinicOrganizationId))
        ? { _id: String(item.clinicOrganizationId), name: clinicById.get(String(item.clinicOrganizationId))!.name }
        : null,
    })) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/clinical-review-cases/:caseId/claim', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const caseId = routeParam(req.params.caseId, 'caseId');
    const reviewCase = await ClinicalReviewCase.findOneAndUpdate(
      { _id: caseId, apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW', reasonCode: { $ne: 'OCR_REUPLOAD_VERIFICATION' }, $or: [{ apexcareAssignedUserId: { $exists: false } }, { apexcareAssignedUserId: null }] },
      { $set: { apexcareAssignedUserId: auth.userId } },
      { new: true },
    ).lean();
    if (!reviewCase) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_UNAVAILABLE', message: 'The clinical review case is unavailable or already assigned.' } }); return; }
    await ClinicalReviewEvent.create({
      clinicalReviewCaseId: reviewCase._id,
      patientId: reviewCase.patientId,
      clinicOrganizationId: reviewCase.clinicOrganizationId,
      apexcareOrganizationId: reviewCase.apexcareOrganizationId,
      eventType: 'CLAIMED',
      fromStatus: 'APEXCARE_REVIEW',
      toStatus: 'APEXCARE_REVIEW',
      actorUserId: auth.userId,
      actorType: 'APEXCARE_COORDINATOR',
      reason: 'ApexCare coordinator claimed the clinical review case.',
    });
    res.json({ data: reviewCase });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/clinical-review-cases/:caseId/decision', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(apexCareClinicalReviewDecisionSchema, req.body, res);
    if (!input) return;
    const caseId = routeParam(req.params.caseId, 'caseId');
    const reviewCase = await ClinicalReviewCase.findOne({ _id: caseId, apexcareOrganizationId: auth.organizationId, status: 'APEXCARE_REVIEW', reasonCode: { $ne: 'OCR_REUPLOAD_VERIFICATION' } });
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found or is no longer awaiting ApexCare review.' } }); return; }
    if (!reviewCase.apexcareAssignedUserId || String(reviewCase.apexcareAssignedUserId) !== auth.userId) { res.status(403).json({ error: { code: 'CLINICAL_REVIEW_NOT_ASSIGNED', message: 'This clinical review case is not assigned to you.' } }); return; }
    if (input.decision === 'REJECT' && !input.reason) { res.status(422).json({ error: { code: 'REVIEW_REASON_REQUIRED', message: 'A reason is required when rejecting a clinical review case.' } }); return; }

    if (input.decision === 'APPROVE') {
      const result = await approveMedicationClinicalReview(caseId, auth.userId, 'APEXCARE_COORDINATOR');
      if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This clinical review case has already been processed.' } }); return; }
      if ('error' in result) { res.status(409).json({ error: { code: result.error, message: 'The medication review context is no longer available.' } }); return; }
      res.json({ data: result });
      return;
    }

    const result = await rejectMedicationClinicalReview(caseId, auth.userId, 'APEXCARE_COORDINATOR', input.reason!);
    if (!result) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_ALREADY_PROCESSED', message: 'This clinical review case has already been processed.' } }); return; }
    res.json({ data: result });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/clinical-review-cases/:caseId', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const reviewCase = await ClinicalReviewCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId, reasonCode: { $ne: 'OCR_REUPLOAD_VERIFICATION' } }).lean();
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'Clinical review case not found.' } }); return; }
    const [events, draft, document] = await Promise.all([
      ClinicalReviewEvent.find({ clinicalReviewCaseId: reviewCase._id }).sort({ createdAt: 1 }).lean(),
      MedicationDraft.findOne({ _id: reviewCase.medicationDraftId, prescriptionDocumentId: reviewCase.prescriptionDocumentId }).lean(),
      PrescriptionDocument.findOne({ _id: reviewCase.prescriptionDocumentId, patientId: reviewCase.patientId }).select('_id fileName mimeType status analysisStatus clinicalReviewReason createdAt').lean(),
    ]);
    res.json({ data: { reviewCase, draft, document, events } });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients/:patientId/prescription-documents/:documentId/medication-drafts/:draftId/finalize', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(medicationFinalizeSchema, req.body ?? {}, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const draftId = routeParam(req.params.draftId, 'draftId');
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const draft = await MedicationDraft.findOne({ _id: draftId, prescriptionDocumentId: document._id, patientId, clinicOrganizationId: auth.organizationId, status: 'VERIFIED' }).lean();
    if (!draft) { res.status(409).json({ error: { code: 'MEDICATION_DRAFT_NOT_VERIFIED', message: 'Only a verified medication draft can become a medication record.' } }); return; }
    if (draft.finalizedAt) { res.status(409).json({ error: { code: 'MEDICATION_DRAFT_ALREADY_FINALIZED', message: 'This verified prescription has already been finalized by the clinic clinician.' } }); return; }
    if (draft.clinicalReviewRequired) { res.status(409).json({ error: { code: 'MEDICATION_DRAFT_REQUIRES_CLINICAL_REVIEW', message: 'Clinical review is required before medication records can be created.' } }); return; }
    const openReview = await ClinicalReviewCase.findOne({ medicationDraftId: draft._id, status: { $in: ['CLINICIAN_REVIEW', 'APEXCARE_REVIEW'] } }).select('_id').lean();
    if (openReview) { res.status(409).json({ error: { code: 'CLINICAL_REVIEW_PENDING', message: 'This medication draft has an unresolved clinical review.' } }); return; }

    const created: Array<{ recordId: string; medicationName: string }> = [];
    let pendingCatalogueCount = 0;
    let unmatchedCatalogueCount = 0;
    medicationPipelineDebug('prescription.finalize.start', { medicationCount: draft.medications.length });
    for (const medication of draft.medications) {
      const medicationKey = createHash('sha256').update([medication.name, medication.strength ?? '', medication.route ?? ''].map((v) => v.trim().toLowerCase()).join('|')).digest('hex');
      const existing = await MedicationRecord.findOne({ patientId, medicationKey, status: 'ACTIVE', clinicOrganizationId: auth.organizationId });
      if (existing) continue;
      // The clinician has already recorded an identity disposition in Step 2.
      // Never rerun a fuzzy matcher here or silently change that decision.
      const identity = (medication as any).catalogueIdentity;
      let catalogueMatch: Record<string, unknown> = { status: 'NOT_MATCHED' };
      if (identity?.status === 'CONFIRMED' && identity.medicineCatalogueId) {
        catalogueMatch = {
          status: 'CONFIRMED', medicineCatalogueId: identity.medicineCatalogueId, sourceId: identity.sourceId,
          brandName: identity.brandName, dosageForm: identity.dosageForm, releaseType: identity.releaseType,
          ingredients: identity.ingredients, confirmationSource: 'CLINICIAN', confirmedByUserId: identity.confirmedByUserId,
          confirmedAt: identity.confirmedAt, confirmationNote: identity.confirmationNote,
        };
      } else if (identity?.status === 'RESEARCH_REQUESTED') {
        unmatchedCatalogueCount += 1;
      } else {
        // Compatibility for non-clinical review drafts and legacy records: keep unmatched visible.
        unmatchedCatalogueCount += 1;
      }
      const record = await MedicationRecord.create({
        patientId, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: document.apexcareOrganizationId,
        prescriptionDocumentId: document._id, medicationDraftId: draft._id, medicationDraftItemId: (medication as any)._id,
        name: medication.name, strength: medication.strength, dose: medication.dose, route: medication.route, frequency: medication.frequency, duration: medication.duration, instructions: medication.instructions, status: 'ACTIVE',
        catalogueMatch,
        startedAt: new Date(), createdByUserId: auth.userId, updatedByUserId: auth.userId, medicationKey,
      });
      await MedicationHistory.create({
        patientId, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: document.apexcareOrganizationId,
        medicationRecordId: record._id, prescriptionDocumentId: document._id, medicationDraftId: draft._id, version: 1, action: 'CREATED',
        snapshot: { ...medication, catalogueMatch, status: 'ACTIVE' }, reason: input.reason, changedByUserId: auth.userId,
      });
      created.push({ recordId: String(record._id), medicationName: medication.name });
    }
    medicationPipelineDebug('prescription.finalize.catalogue.complete', { createdCount: created.length, autoConfirmedCatalogueCount: 0, pendingCatalogueCount, unmatchedCatalogueCount });
    await MedicationDraft.updateOne(
      { _id: draft._id, prescriptionDocumentId: document._id, patientId, clinicOrganizationId: auth.organizationId, status: 'VERIFIED' },
      { $set: { finalizedByUserId: auth.userId, finalizedAt: new Date() } },
    );
    let medicationReconciliation: unknown = null;
    try {
      medicationReconciliation = await buildMedicationReconciliation(patientId, auth.organizationId);
    } catch (reconciliationError) {
      console.error(JSON.stringify({ type: 'MEDICATION_RECONCILIATION_BUILD_FAILED', patientId, reason: reconciliationError instanceof Error ? reconciliationError.message : 'UNKNOWN' }));
    }
    if (document.opdVisitId) {
      const linkedVisit = await OpdVisit.findOne({ _id: document.opdVisitId, patientId, organizationId: auth.organizationId }).select('planUpdateDraftId').lean();
      if (linkedVisit?.planUpdateDraftId) {
        const verifiedMedications = await MedicationRecord.find({ prescriptionDocumentId: document._id, patientId, clinicOrganizationId: auth.organizationId, status: 'ACTIVE' }).select('name strength dose route frequency duration').lean();
        await CarePlanDraft.updateOne(
          { _id: linkedVisit.planUpdateDraftId, organizationId: auth.organizationId, patientId, sourceOpdVisitId: document.opdVisitId, status: 'CLINICIAN_REVIEW' },
          { $set: { 'inputSnapshot.latestPrescriptionDocumentId': String(document._id), 'inputSnapshot.latestPrescriptionStatus': 'VERIFIED', 'inputSnapshot.verifiedPrescriptionMedications': verifiedMedications } },
        );
      }
    }
    res.status(201).json({ data: { medicationRecords: created, sourceDraftId: String(draft._id), medicationReconciliation } });
  } catch (error) { next(error); }
});

protectedRouter.get('/medication-reconciliation-queue', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const assignedPatients = await Patient.find({ organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id').lean();
    const patientIds = assignedPatients.map((patient) => patient._id);
    if (!patientIds.length) { res.json({ data: [] }); return; }
    const statusFilter = typeof req.query.status === 'string' && ['REQUIRES_CLINICIAN_REVIEW', 'INSUFFICIENT_INFORMATION', 'NO_DISCREPANCY_DETECTED', 'REVIEWED'].includes(req.query.status)
      ? { status: req.query.status } : { status: { $in: ['REQUIRES_CLINICIAN_REVIEW', 'INSUFFICIENT_INFORMATION'] } };
    const reconciliations = await MedicationReconciliation.find({ clinicOrganizationId: auth.organizationId, patientId: { $in: patientIds }, ...statusFilter })
      .sort({ createdAt: -1 }).limit(100).populate('patientId', 'name medicalRecordNumber').lean();
    res.json({ data: reconciliations });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/medication-reconciliation', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    // Rebuild using the current reconciliation algorithm before returning the
    // latest result. The source fingerprint includes an algorithm version, so
    // existing results are superseded once after a matching-logic deployment.
    await buildMedicationReconciliation(patientId, auth.organizationId);
    const reconciliation = await MedicationReconciliation.findOne({ patientId, clinicOrganizationId: auth.organizationId }).sort({ createdAt: -1 }).lean();
    res.json({ data: reconciliation });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/medication-reconciliation/:reconciliationId/decision', requireRoles('CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const reconciliationId = routeParam(req.params.reconciliationId, 'reconciliationId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const input = z.object({
      discrepancyIndex: z.number().int().min(0).max(99),
      decision: z.enum(['CONFIRMED_DISCREPANCY', 'NOT_A_DISCREPANCY', 'PATIENT_CLARIFICATION_REQUIRED', 'CLINIC_ACTION_RECORDED']),
      note: z.string().trim().min(3).max(1000),
    }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'INVALID_RECONCILIATION_DECISION', message: 'Provide a discrepancy index, valid clinical decision and explanatory note.', details: input.error.flatten() } }); return; }
    const reconciliation = await MedicationReconciliation.findOne({ _id: reconciliationId, patientId, clinicOrganizationId: auth.organizationId });
    if (!reconciliation) { res.status(404).json({ error: { code: 'MEDICATION_RECONCILIATION_NOT_FOUND', message: 'Medication reconciliation not found.' } }); return; }
    if (reconciliation.status === 'OUTDATED') { res.status(409).json({ error: { code: 'RECONCILIATION_OUTDATED', message: 'This reconciliation is outdated because one of its source records has changed.' } }); return; }
    const discrepancy = reconciliation.discrepancies[input.data.discrepancyIndex];
    if (!discrepancy || discrepancy.status === 'NOT_REQUIRED') { res.status(404).json({ error: { code: 'RECONCILIATION_DISCREPANCY_NOT_FOUND', message: 'Open discrepancy not found.' } }); return; }
    discrepancy.clinicianDecision = input.data.decision;
    discrepancy.clinicianNote = input.data.note;
    discrepancy.decidedByUserId = new mongoose.Types.ObjectId(auth.userId);
    discrepancy.decidedAt = new Date();
    discrepancy.decisionEvents.push({ decision: input.data.decision, note: input.data.note, actorUserId: new mongoose.Types.ObjectId(auth.userId), createdAt: new Date() });
    discrepancy.status = input.data.decision === 'PATIENT_CLARIFICATION_REQUIRED' ? 'NEEDS_PATIENT_CLARIFICATION'
      : input.data.decision === 'NOT_A_DISCREPANCY' ? 'NOT_A_DISCREPANCY' : 'RESOLVED';
    const unresolved = reconciliation.discrepancies.some((item: any) => ['OPEN', 'NEEDS_PATIENT_CLARIFICATION'].includes(item.status));
    if (!unresolved) {
      reconciliation.status = 'REVIEWED';
      reconciliation.reviewedByUserId = new mongoose.Types.ObjectId(auth.userId);
      reconciliation.reviewedAt = new Date();
    }
    await reconciliation.save();
    res.json({ data: reconciliation.toObject() });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/medications', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const medications = await MedicationRecord.find({ patientId, clinicOrganizationId: auth.organizationId }).sort({ status: 1, createdAt: -1 }).lean();
    res.json({ data: medications });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/medication-history', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const history = await MedicationHistory.find({ patientId, clinicOrganizationId: auth.organizationId }).sort({ changedAt: -1 }).limit(200).lean();
    res.json({ data: history });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/prescription-documents/:documentId/medication-drafts', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).select('_id').lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_DOCUMENT_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const drafts = await MedicationDraft.find({ prescriptionDocumentId: document._id, clinicOrganizationId: auth.organizationId }).sort({ createdAt: -1 }).limit(20).lean();
    res.json({ data: drafts });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients/:patientId/prescription-documents/:documentId/medication-drafts', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(medicationDraftCreateSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).select('_id apexcareOrganizationId status').lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_DOCUMENT_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    if (document.status === 'NEEDS_CLINICAL_REVIEW') { res.status(409).json({ error: { code: 'PRESCRIPTION_REQUIRES_CLINICAL_REVIEW', message: 'This prescription document requires clinical review before medication extraction can proceed.' } }); return; }
    if (!input.medications?.length && !input.rawText) { res.status(422).json({ error: { code: 'MEDICATION_DRAFT_EMPTY', message: 'Provide extracted prescription text or at least one medication candidate.' } }); return; }
    const draft = await MedicationDraft.create({
      patientId,
      clinicOrganizationId: auth.organizationId,
      apexcareOrganizationId: document.apexcareOrganizationId,
      prescriptionDocumentId: document._id,
      extractionSource: input.extractionSource,
      status: 'VERIFICATION_REQUIRED',
      rawText: input.rawText,
      medications: input.medications,
      extractedByUserId: auth.userId,
    });
    await PrescriptionDocument.updateOne({ _id: document._id, clinicOrganizationId: auth.organizationId }, { $set: { status: 'VERIFICATION_REQUIRED' } });
    res.status(201).json({ data: draft });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/prescription-documents/:documentId/medication-drafts/:draftId', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(medicationDraftReviewSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const draftId = routeParam(req.params.draftId, 'draftId');
    const draft = await MedicationDraft.findOne({ _id: draftId, patientId, prescriptionDocumentId: documentId, clinicOrganizationId: auth.organizationId, status: 'VERIFICATION_REQUIRED' });
    if (!draft) { res.status(404).json({ error: { code: 'MEDICATION_DRAFT_NOT_FOUND', message: 'Medication draft not found or already reviewed.' } }); return; }
    if (input.status !== 'REJECTED') { res.status(409).json({ error: { code: 'SUBMIT_REQUIRED', message: 'Medication drafts must be submitted through the prescription verification workflow.' } }); return; }
    if (!input.rejectionReason) { res.status(422).json({ error: { code: 'REJECTION_REASON_REQUIRED', message: 'A rejection reason is required.' } }); return; }
    const isOcrRejection = draft.extractionSource === 'OCR';
    draft.status = 'REJECTED';
    draft.clinicalReviewRequired = !isOcrRejection;
    draft.clinicalReviewReason = isOcrRejection ? undefined : input.rejectionReason;
    draft.rejectionReason = input.rejectionReason;
    await draft.save();
    await PrescriptionDocument.updateOne(
      { _id: documentId, clinicOrganizationId: auth.organizationId },
      { $set: { status: isOcrRejection ? 'REUPLOAD_REQUIRED' : 'NEEDS_CLINICAL_REVIEW', clinicalReviewReason: input.rejectionReason } },
    );

    if (!isOcrRejection) {
      const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
      if (patient?.assignedClinicianId) {
        await openMedicationClinicalReview({
          patientId,
          clinicOrganizationId: auth.organizationId,
          apexcareOrganizationId: String(draft.apexcareOrganizationId),
          prescriptionDocumentId: documentId,
          medicationDraftId: draftId,
          clinicClinicianId: String(patient.assignedClinicianId),
          reasonCode: 'STAFF_REJECTED',
          reason: input.rejectionReason,
        });
      }
    }

    // Only OCR extraction rejection returns to the clinic coordinator. Other clinical-review escalation paths remain unchanged.
    res.json({ data: { draft, prescriptionStatus: isOcrRejection ? 'REUPLOAD_REQUIRED' : 'NEEDS_CLINICAL_REVIEW', nextAction: isOcrRejection ? 'CLINIC_COORDINATOR_REUPLOAD' : 'CLINICIAN_REVIEW' } });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/patients/:patientId/prescription-documents/:documentId/image', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const reviewCase = await ClinicalReviewCase.findOne({
      patientId,
      prescriptionDocumentId: documentId,
      apexcareOrganizationId: auth.organizationId,
      status: 'APEXCARE_REVIEW',
    }).select('_id apexcareAssignedUserId').lean();
    if (!reviewCase) { res.status(404).json({ error: { code: 'CLINICAL_REVIEW_CASE_NOT_FOUND', message: 'No active ApexCare clinical review case exists for this prescription.' } }); return; }
    if (reviewCase.apexcareAssignedUserId && String(reviewCase.apexcareAssignedUserId) !== auth.userId) {
      res.status(403).json({ error: { code: 'CLINICAL_REVIEW_NOT_ASSIGNED', message: 'This clinical review case is assigned to another ApexCare coordinator.' } }); return;
    }
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, apexcareOrganizationId: auth.organizationId }).select('storageKey storageProvider mimeType fileName').lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_DOCUMENT_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const image = await readPrescriptionImage(document.storageKey, document.storageProvider);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Disposition', `inline; filename=\"${document.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}\"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(image);
  } catch (error) { next(error); }
});

