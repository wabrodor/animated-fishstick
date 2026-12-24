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
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, schedulePrescriptionAnalysis, schedulePrescriptionVerification, scheduleLabDocumentExtraction, scheduleLabResultStructuring, scheduleLabInterpretation, scheduleOpdTriageAcknowledgementSla, schedulePatientEngagementRefresh } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { getOpdProtocol, isOpdProtocolApproved } from '../opd-protocols.js';
import { generateHypertensionVisitAssist } from '../visit-assist.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, createHypertensionOpdAmendmentDraft, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate } from '../prescription-analysis.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, createPatientReviewReminderCommunication } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { ensureLabClinicalSignals, listClinicalSignals, reviewClinicalSignal } from '../clinical-signal.js';
import { deletePrescriptionImage, readLabPdf, readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, Appointment, CarePlan, CarePlanDraft, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, ClinicalReviewCase, ClinicalReviewEvent, LabResult, LabOrder, ProgramConsent, Subscription, User, WhatsAppOptOut, VitalRecord, OpdVisit, OpdTriageEvent, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { evaluateHypertensionOpdTriage } from '../hypertension-opd-triage.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';
import { normalizeE164 } from '../whatsapp-cloud-api.js';
import { randomUUID } from 'node:crypto';

import * as Common from './shared.js';
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, opdTriageIntakeSchema, opdVisitCompletionSchema, opdTriageAcknowledgeSchema, opdTriageOverrideSchema, opdRoutingConfigSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, hypertensionDraftPlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

async function completeLinkedAppointment(appointmentId: mongoose.Types.ObjectId | null | undefined, organizationId: string, clinicianId: string, completedAt: Date) {
  if (!appointmentId) return;
  await Appointment.updateOne({ _id: appointmentId, organizationId }, { $set: { status: 'COMPLETED', statusUpdatedByUserId: clinicianId, statusUpdatedAt: completedAt } });
  const appointment = await Appointment.findById(appointmentId).select('careTaskId').lean();
  if (appointment?.careTaskId) await CareTask.updateOne({ _id: appointment.careTaskId, status: 'PENDING' }, { $set: { status: 'COMPLETED', completedAt, completedByUserId: clinicianId } });
}

async function handOffCompletedOpd(input: { visit: any; organizationId: string; patientId: string; clinicianId: string; tests: string[]; otherTest?: string }) {
  const review = await PatientReview.findOne({ organizationId: input.organizationId, patientId: input.patientId, opdVisitId: input.visit._id, status: { $in: ['OPEN', 'IN_PROGRESS'] } }).select('_id').lean();
  if (!input.tests.length) {
    if (review) await PatientReview.updateOne({ _id: review._id, organizationId: input.organizationId }, { $set: { workflowStage: 'FINAL_HANDOFF' } });
    return null;
  }
  const order = await LabOrder.create({ organizationId: input.organizationId, patientId: input.patientId, opdVisitId: input.visit._id, ...(review ? { patientReviewId: review._id } : {}), orderedByUserId: input.clinicianId, orderedAt: new Date(), tests: input.tests, otherTest: input.otherTest, status: 'ORDERED' });
  input.visit.labOrderIds = [...(input.visit.labOrderIds || []), order._id];
  await input.visit.save();
  if (review) await PatientReview.updateOne({ _id: review._id, organizationId: input.organizationId }, { $set: { reviewType: 'LAB_ONLY', workflowStage: 'LAB_FOLLOWUP', labOrderId: order._id, status: 'IN_PROGRESS' }, $unset: { clinicianHandoffAt: 1 } });
  return order;
}

type OpdTriageIntakeInput = z.infer<typeof opdTriageIntakeSchema>;

function ageAtDate(dateOfBirth: Date | undefined | null, at: Date): number | undefined {
  if (!dateOfBirth || !Number.isFinite(dateOfBirth.getTime())) return undefined;
  let age = at.getUTCFullYear() - dateOfBirth.getUTCFullYear();
  const beforeBirthday = at.getUTCMonth() < dateOfBirth.getUTCMonth()
    || (at.getUTCMonth() === dateOfBirth.getUTCMonth() && at.getUTCDate() < dateOfBirth.getUTCDate());
  if (beforeBirthday) age -= 1;
  return age;
}

function buildTriageEvaluationInput(intake: any, ageYears: number | undefined, screeningRecords: any[], repeatRecords: any[]) {
  const toRuleReading = (record: (typeof repeatRecords)[number], standardizedRepeat: boolean) => ({
    id: String(record._id),
    systolic: record.bloodPressure!.systolic,
    diastolic: record.bloodPressure!.diastolic,
    source: 'CLINIC' as const,
    standardizedRepeat,
    quality: (record.bloodPressure!.quality ?? 'VALID') as 'VALID' | 'QUESTIONABLE' | 'INVALID',
  });
  const repeatMetaComplete = intake.repeatReadings.length === 3
    && intake.repeatReadings.every((reading: any) => reading.arm !== 'NOT_RECORDED' && reading.position === 'SEATED' && !!reading.cuffSize?.trim() && !!reading.deviceIdentifier?.trim() && !!reading.deviceType?.trim())
    && new Set(intake.repeatReadings.map((reading: any) => reading.arm)).size === 1;
  const anyQuestionable = !!intake.measurementQuestionableReason
    || intake.repeatReadings.some((reading: any) => reading.quality !== 'VALID');
  const initialRecord = screeningRecords.reduce<(typeof screeningRecords)[number] | undefined>((best, record) => {
    if (!best) return record;
    const pressure = record.bloodPressure!;
    const bestPressure = best.bloodPressure!;
    return Math.max(pressure.systolic, pressure.diastolic) > Math.max(bestPressure.systolic, bestPressure.diastolic) ? record : best;
  }, undefined);
  const nonRed = intake.nonRedSymptoms;
  return {
    ageYears,
    pregnancyStatus: intake.pregnancyStatus,
    postpartumWithinSixWeeks: intake.postpartumWithinSixWeeks,
    emergencyScreen: intake.emergencyScreen,
    nonRedSymptoms: {
      ISOLATED_HEADACHE: nonRed.isolatedHeadache,
      NOSEBLEED: nonRed.nosebleed,
      ANXIETY_PANIC: nonRed.anxietyPanic,
      DIZZINESS: nonRed.dizziness,
      PALPITATIONS: nonRed.palpitations,
      MILD_BREATHLESSNESS: nonRed.mildBreathlessness,
    },
    measurementContextComplete: repeatMetaComplete,
    measurementQuestionable: anyQuestionable,
    repeatReadings: repeatRecords.map((record) => toRuleReading(record, true)),
    ...(initialRecord ? { initialScreeningReading: toRuleReading(initialRecord, false) } : {}),
    knownHypertensionMedicationIssue: intake.medicationContext.missedDoses === 'YES'
      || intake.medicationContext.recentTreatmentChange === 'YES'
      || intake.medicationContext.suspectedAdverseEffect === 'YES',
  };
}

protectedRouter.get('/patients', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const filter: Record<string, unknown> = { organizationId: auth.organizationId, status: 'ACTIVE' };
    if (auth.roles.includes('CLINICIAN') && !auth.roles.includes('CLINIC_ADMIN') && !auth.roles.includes('CLINIC_COORDINATOR')) filter.assignedClinicianId = auth.userId;
    const patients = await Patient.find(filter).sort({ createdAt: -1 }).limit(100).lean();
    res.json({ data: patients });
  } catch (error) { next(error); }
});

protectedRouter.get('/subscription', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const subscription = await Subscription.findOne({ organizationId: authContext(req).organizationId }).lean();
    if (!subscription) { res.status(404).json({ error: { code: 'SUBSCRIPTION_NOT_FOUND', message: 'Subscription not found.' } }); return; }
    res.json({ data: { planCode: subscription.planCode, status: subscription.status, activePatientLimit: subscription.activePatientLimit, activePatientCount: subscription.activePatientCount, availablePatientSlots: Math.max(0, subscription.activePatientLimit - subscription.activePatientCount), currentPeriodStart: subscription.currentPeriodStart, currentPeriodEnd: subscription.currentPeriodEnd } });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(clinicianPatientSchema, req.body, res);
    if (!input) return;
    const assignedClinicianId = input.assignedClinicianId ?? auth.userId;
    if (assignedClinicianId !== auth.userId) {
      res.status(403).json({ error: { code: 'PATIENT_CLINICIAN_MISMATCH', message: 'A clinician can create a diagnosis record only for their own assigned patient.' } }); return;
    }
    const clinician = await User.exists({ _id: auth.userId, organizationId: auth.organizationId, status: 'ACTIVE', roles: 'CLINICIAN' });
    if (!clinician) { res.status(403).json({ error: { code: 'CLINICIAN_REQUIRED', message: 'An active clinician account is required.' } }); return; }
    const patient = await Patient.create({
      organizationId: auth.organizationId,
      medicalRecordNumber: `APX-${randomUUID().replaceAll('-', '').slice(0, 10).toUpperCase()}`, 
      name: input.name,
      ageAtRegistration: input.ageAtRegistration,
      sexAtBirth: input.sexAtBirth,
      assignedClinicianId,
      conditions: [{ code: input.diagnosis.condition, status: 'CONFIRMED', diagnosedAt: input.diagnosis.diagnosedAt ?? new Date() }],
      enrollmentStatus: 'NOT_ENROLLED',
      status: 'ACTIVE',
    });
    try {
      await Diagnosis.create({
        organizationId: auth.organizationId,
        patientId: patient._id,
        condition: input.diagnosis.condition,
        status: 'CONFIRMED',
        diagnosedAt: input.diagnosis.diagnosedAt ?? new Date(),
        diagnosedByUserId: auth.userId,
        source: 'CLINICIAN',
        notes: input.diagnosis.notes,
      });
    } catch (error) {
      await Patient.deleteOne({ _id: patient._id, organizationId: auth.organizationId });
      throw error;
    }

    const apexcareOrganization = await findApexCareOrganization();
    let referral = null;
    if (apexcareOrganization) {
      const referredAt = new Date();
      const staffEscalationDueAt = new Date(referredAt.getTime() + 12 * 60 * 60 * 1000);
      referral = await ApexCareReferral.create({
        patientId: patient._id,
        clinicOrganizationId: auth.organizationId,
        apexcareOrganizationId: apexcareOrganization._id,
        referredByUserId: auth.userId,
        condition: input.diagnosis.condition,
        status: 'PENDING_STAFF',
        referredAt,
        staffEscalationDueAt,
      });
      try { await scheduleApexCareReferralEscalation(String(referral._id), staffEscalationDueAt); }
      catch (error) { console.error('ApexCare referral SLA could not be scheduled.', error); }
      await enqueueOutboxEvent({
        organizationId: auth.organizationId,
        eventKey: `patient-referral-created:${referral._id}`,
        eventType: 'PATIENT_REFERRAL_CREATED',
        aggregateType: 'ApexCareReferral',
        aggregateId: String(referral._id),
        payload: { patientId: String(patient._id), patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last ?? ''}`.trim(), referralId: String(referral._id), clinicianId: auth.userId },
      });
    }
    res.status(201).json({ data: patient, referral });
  } catch (error) {
    if (isDuplicateKey(error)) { res.status(409).json({ error: { code: 'MRN_EXISTS', message: 'This medical-record number is already used in the clinic.' } }); return; }
    next(error);
  }
});

protectedRouter.post('/patients/:patientId/diagnoses', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(diagnosisRecordSchema, req.body, res);
    if (!input) return;
    const patient = await Patient.findOne({ _id: routeParam(req.params.patientId, 'patientId'), organizationId: auth.organizationId, status: 'ACTIVE' }).select('assignedClinicianId enrollmentStatus name').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const patientId = String(patient._id);
    if (String(patient.assignedClinicianId) !== auth.userId) { res.status(403).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'Only the assigned clinician can record this diagnosis.' } }); return; }
    if (patient.enrollmentStatus && patient.enrollmentStatus !== 'NOT_ENROLLED') { res.status(409).json({ error: { code: 'PATIENT_ALREADY_ENROLLED', message: 'Diagnosis changes after ApexCare enrolment require the clinical workflow.' } }); return; }
    const diagnosedAt = input.diagnosedAt ?? new Date();
    const diagnosis = await Diagnosis.create({ organizationId: auth.organizationId, patientId: patient._id, condition: input.condition, status: 'CONFIRMED', diagnosedAt, diagnosedByUserId: auth.userId, source: 'CLINICIAN', notes: input.notes });
    await Patient.updateOne({ _id: patient._id, organizationId: auth.organizationId }, { $set: { conditions: [{ code: input.condition, status: 'CONFIRMED', diagnosedAt }] } });
    const apexcareOrganization = await findApexCareOrganization();
    let referral = null;
    if (apexcareOrganization) {
      const referredAt = new Date();
      const staffEscalationDueAt = new Date(referredAt.getTime() + 12 * 60 * 60 * 1000);
      referral = await ApexCareReferral.create({ patientId: patient._id, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: apexcareOrganization._id, referredByUserId: auth.userId, condition: input.condition, status: 'PENDING_STAFF', referredAt, staffEscalationDueAt });
      try { await scheduleApexCareReferralEscalation(String(referral._id), staffEscalationDueAt); }
      catch (error) { console.error('ApexCare referral SLA could not be scheduled.', error); }
      await enqueueOutboxEvent({
        organizationId: auth.organizationId,
        eventKey: `patient-referral-created:${referral._id}`,
        eventType: 'PATIENT_REFERRAL_CREATED',
        aggregateType: 'ApexCareReferral',
        aggregateId: String(referral._id),
        payload: { patientId, patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last ?? ''}`.trim(), referralId: String(referral._id), clinicianId: auth.userId },
      });
    }
    res.status(201).json({ data: diagnosis, referral });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/diagnoses', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patient = await findAccessiblePatient(routeParam(req.params.patientId, 'patientId'), auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const diagnoses = await Diagnosis.find({ organizationId: auth.organizationId, patientId: routeParam(req.params.patientId, 'patientId') }).sort({ diagnosedAt: -1 }).lean();
    res.json({ data: diagnoses });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/enrollment-profile', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(enrollmentProfileSchema, req.body, res);
    if (!input) return;
    const patient = await Patient.findOneAndUpdate(
      { _id: routeParam(req.params.patientId, 'patientId'), organizationId: auth.organizationId, status: 'ACTIVE', enrollmentStatus: 'NOT_ENROLLED' },
      { $set: input },
      { new: true, runValidators: true },
    ).select('name dateOfBirth sexAtBirth phone whatsapp preferredLanguage communicationPreferences whatsappConsent enrollmentStatus').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found or already enrolled.' } }); return; }
    res.json({ data: patient });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/whatsapp-consent', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const parsed = z.object({ consentGiven: z.literal(true), source: z.enum(['VERBAL', 'WRITTEN', 'DIGITAL']) }).safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: { code: 'WHATSAPP_CONSENT_REQUIRED', message: 'Record an explicit patient WhatsApp consent method.' } }); return; }
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('whatsapp').lean();
    if (!patient?.whatsapp) { res.status(422).json({ error: { code: 'WHATSAPP_NUMBER_REQUIRED', message: 'Add a WhatsApp number before recording WhatsApp consent.' } }); return; }
    const normalizedPhone = normalizeE164(patient.whatsapp);
    if (!normalizedPhone) { res.status(422).json({ error: { code: 'WHATSAPP_NUMBER_INVALID', message: 'Store the patient WhatsApp number in E.164 format.' } }); return; }
    if (await WhatsAppOptOut.exists({ phone: normalizedPhone })) { res.status(409).json({ error: { code: 'WHATSAPP_NUMBER_OPTED_OUT', message: 'This number has sent a WhatsApp opt-out request. The clinic cannot re-enable messages for it here.' } }); return; }
    await Patient.updateOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }, { $set: { whatsappConsent: { status: 'GRANTED', recordedAt: new Date(), recordedByUserId: auth.userId, source: parsed.data.source, purpose: 'CARE_REMINDERS' } } });
    const dueReviews = await PatientReview.find({ organizationId: auth.organizationId, patientId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, contactStatus: 'NOT_CONTACTED', dueAt: { $lte: new Date() } }).select('_id dueAt').lean();
    for (const review of dueReviews) await enqueueOutboxEvent({ organizationId: auth.organizationId, eventKey: `patient-review-whatsapp-due:${review._id}:consent:${Date.now()}`, eventType: 'PATIENT_REVIEW_WHATSAPP_DUE', aggregateType: 'PatientReview', aggregateId: String(review._id), payload: { organizationId: auth.organizationId, patientId, reviewId: String(review._id), dueAt: review.dueAt.toISOString() } });
    res.json({ data: { patientId, whatsappConsentStatus: 'GRANTED' } });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients/:patientId/prescription-documents/upload', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id enrollmentStatus').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const input = parseOrReply(prescriptionDocumentSchema, req.body, res);
    if (!input) return;
    let linkedVisit: { _id: mongoose.Types.ObjectId; status: string; prescriptionDocumentId?: mongoose.Types.ObjectId | null; planUpdateDraftId?: mongoose.Types.ObjectId | null } | null = null;
    if (input.opdVisitId) {
      linkedVisit = await OpdVisit.findOne({ _id: input.opdVisitId, patientId, organizationId: auth.organizationId }).select('_id status prescriptionDocumentId planUpdateDraftId').lean();
      if (!linkedVisit) { res.status(404).json({ error: { code: 'OPD_VISIT_NOT_FOUND', message: 'The OPD encounter was not found for this patient.' } }); return; }
      if (!['COMPLETED', 'PLAN_UPDATE_REQUESTED'].includes(linkedVisit.status)) { res.status(409).json({ error: { code: 'OPD_VISIT_NOT_COMPLETED', message: 'A signed prescription can only be linked after clinician documentation is complete.' } }); return; }
      if (linkedVisit.prescriptionDocumentId) { res.status(409).json({ error: { code: 'OPD_PRESCRIPTION_ALREADY_LINKED', message: 'A prescription is already linked to this OPD encounter.' } }); return; }
    } else {
      const referral = await ApexCareReferral.findOne({ patientId, clinicOrganizationId: auth.organizationId, status: 'PENDING_STAFF' }).select('_id').lean();
      if (!referral) { res.status(409).json({ error: { code: 'APEXCARE_REFERRAL_REQUIRED', message: 'An active clinician referral is required before initial prescription capture.' } }); return; }
    }
    const apexcareOrganization = await findApexCareOrganization();
    if (!apexcareOrganization) { res.status(503).json({ error: { code: 'APEXCARE_NOT_CONFIGURED', message: 'ApexCare organization is not configured.' } }); return; }
    const encodedImage = input.imageBase64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(encodedImage, 'base64');
    const stored = await savePrescriptionImage(buffer, input.mimeType, auth.organizationId, patientId);
    const document = await PrescriptionDocument.create({ patientId, ...(input.opdVisitId ? { opdVisitId: input.opdVisitId } : {}), clinicOrganizationId: auth.organizationId, apexcareOrganizationId: apexcareOrganization._id, source: 'IMAGE', status: 'ANALYZING', fileName: input.fileName, originalFileName: input.fileName, mimeType: input.mimeType, storageKey: stored.storageKey, storageProvider: stored.storageProvider, sizeBytes: stored.sizeBytes, sha256: stored.sha256, analysisStatus: 'PENDING', processingStage: 'QUEUED', capturedByUserId: auth.userId }).catch(async (error) => {
      try {
        await deletePrescriptionImage(stored.storageKey, stored.storageProvider);
      } catch (cleanupError) {
        const code = (cleanupError as { code?: string })?.code;
        console.error('Prescription document orphan cleanup failed', { errorCode: typeof code === 'string' ? code : 'STORAGE_DELETE_FAILED' });
      }
      throw error;
    });
    if (linkedVisit) {
      const visitLink = await OpdVisit.updateOne({ _id: linkedVisit._id, patientId, organizationId: auth.organizationId, prescriptionDocumentId: { $exists: false } }, { $set: { prescriptionDocumentId: document._id } });
      if (visitLink.modifiedCount !== 1) {
        await PrescriptionDocument.deleteOne({ _id: document._id, patientId, clinicOrganizationId: auth.organizationId });
        await deletePrescriptionImage(stored.storageKey, stored.storageProvider);
        res.status(409).json({ error: { code: 'OPD_PRESCRIPTION_ALREADY_LINKED', message: 'A prescription is already linked to this OPD encounter.' } }); return;
      }
      if (linkedVisit.planUpdateDraftId) {
        await CarePlanDraft.updateOne(
          { _id: linkedVisit.planUpdateDraftId, organizationId: auth.organizationId, patientId, sourceOpdVisitId: linkedVisit._id, status: 'CLINICIAN_REVIEW' },
          { $set: { 'inputSnapshot.latestPrescriptionDocumentId': String(document._id), 'inputSnapshot.latestPrescriptionStatus': 'PENDING_VERIFICATION' } },
        );
      }
    }
    const draft = await MedicationDraft.create({
      patientId,
      clinicOrganizationId: auth.organizationId,
      apexcareOrganizationId: apexcareOrganization._id,
      prescriptionDocumentId: document._id,
      extractionSource: 'OCR',
      status: 'DRAFT',
      medications: [],
      extractedByUserId: auth.userId,
      clinicalReviewRequired: false,
    });
    let jobId: string;
    try {
      jobId = await schedulePrescriptionAnalysis(String(document._id), document.processingVersion ?? 1);
    } catch (queueError) {
      console.error('Prescription analysis job could not be scheduled.', queueError);
      document.analysisStatus = 'FAILED';
      document.status = 'NEEDS_CLINICAL_REVIEW';
      document.processingStage = 'FAILED';
      document.safeLastErrorCode = 'QUEUE_UNAVAILABLE';
      document.clinicalReviewReason = 'Prescription analysis could not be queued. Manual clinical review is required.';
      await document.save();
      res.status(503).json({ error: { code: 'PRESCRIPTION_ANALYSIS_QUEUE_UNAVAILABLE', message: 'The prescription was captured, but AI analysis could not be queued. Please retry or review it manually.', prescriptionDocumentId: String(document._id) } });
      return;
    }
    const assignedPatient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId }).select('assignedClinicianId name').lean();
    if (assignedPatient?.assignedClinicianId) {
      await enqueueOutboxEvent({
        organizationId: auth.organizationId,
        eventKey: `prescription-uploaded:${document._id}`,
        eventType: 'PRESCRIPTION_UPLOADED',
        aggregateType: 'PrescriptionDocument',
        aggregateId: String(document._id),
        payload: { patientId, patientName: `${assignedPatient.name?.first ?? 'Patient'} ${assignedPatient.name?.last ?? ''}`.trim(), prescriptionDocumentId: String(document._id), clinicianId: String(assignedPatient.assignedClinicianId) },
      });
    }
      const { storageKey: _storageKey, storageProvider: _storageProvider, ...publicDocument } = document.toObject();
      res.status(202).json({ data: { prescriptionDocument: publicDocument, medicationDraft: draft, analysisStatus: 'PENDING', jobId } });
  } catch (error) {
    if (error instanceof Error && /Unsupported prescription image|Prescription image|Invalid storage path|storage/i.test(error.message)) { res.status(422).json({ error: { code: 'INVALID_PRESCRIPTION_IMAGE', message: error.message } }); return; }
    next(error);
  }
});

// Corrected prescription upload after clinician rejects OCR extraction.
// Keeps the previous image and rejected MedicationDraft as immutable audit history,
// then creates a new draft and queues a fresh OCR run against the replacement image.
protectedRouter.post('/patients/:patientId/prescription-documents/:documentId/reupload', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res: Response, next: NextFunction) => {
  let newlyStored: { storageKey: string; storageProvider?: 'local' | 's3'; sizeBytes: number; sha256: string } | null = null;
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }

    const input = parseOrReply(prescriptionDocumentSchema.omit({ source: true, opdVisitId: true }), req.body, res);
    if (!input) return;

    const document = await PrescriptionDocument.findOne({
      _id: documentId,
      patientId,
      clinicOrganizationId: auth.organizationId,
      status: 'REUPLOAD_REQUIRED',
      source: 'IMAGE',
    });
    if (!document) {
      res.status(409).json({ error: { code: 'PRESCRIPTION_NOT_AWAITING_REUPLOAD', message: 'This prescription is not awaiting a corrected upload.' } });
      return;
    }

    const rejectedDraft = await MedicationDraft.findOne({
      prescriptionDocumentId: document._id,
      patientId,
      clinicOrganizationId: auth.organizationId,
      status: 'REJECTED',
      extractionSource: 'OCR',
    }).sort({ createdAt: -1 });
    if (!rejectedDraft) {
      res.status(409).json({ error: { code: 'REJECTED_OCR_DRAFT_NOT_FOUND', message: 'A rejected OCR extraction is required before re-upload.' } });
      return;
    }

    const encodedImage = input.imageBase64.replace(/^data:[^;]+;base64,/, '');
    const buffer = Buffer.from(encodedImage, 'base64');
    newlyStored = await savePrescriptionImage(buffer, input.mimeType, auth.organizationId, patientId);

    const previousVersion = document.currentUploadVersion ?? 1;
    document.uploadVersions.push({
      version: previousVersion,
      fileName: document.fileName,
      mimeType: document.mimeType,
      storageKey: document.storageKey,
      storageProvider: document.storageProvider,
      sizeBytes: document.sizeBytes,
      sha256: document.sha256,
      uploadedByUserId: document.capturedByUserId,
      uploadedAt: document.capturedAt ?? document.createdAt ?? new Date(),
      rejectedDraftId: rejectedDraft._id,
      rejectionReason: rejectedDraft.rejectionReason,
    } as never);

    document.fileName = input.fileName;
    document.originalFileName = input.fileName;
    document.mimeType = input.mimeType;
    document.storageKey = newlyStored.storageKey;
    document.storageProvider = newlyStored.storageProvider;
    document.sizeBytes = newlyStored.sizeBytes;
    document.sha256 = newlyStored.sha256;
    document.capturedByUserId = new mongoose.Types.ObjectId(auth.userId);
    document.capturedAt = new Date();
    document.currentUploadVersion = previousVersion + 1;
    document.processingVersion = (document.processingVersion ?? 1) + 1;
    document.processingAttempts = 0;
    document.analysisStatus = 'PENDING';
    document.status = 'ANALYZING';
    document.processingStage = 'QUEUED';
    document.clinicalReviewReason = undefined;
    document.safeLastErrorCode = undefined;
    document.set('ocrLines', []);
    document.ocrFullText = undefined;
    document.ocrEngine = undefined;
    document.ocrEngineVersion = undefined;
    document.ocrProcessedAt = undefined;
    document.ocrWarningCode = undefined;
    await document.save();
    // From this point the new object is the document's active source; do not delete it in a later catch.
    newlyStored = null;

    const previousDrafts = await MedicationDraft.find({ prescriptionDocumentId: document._id }).sort({ analysisVersion: -1, createdAt: -1 }).select('analysisVersion').limit(1).lean();
    const nextAnalysisVersion = (previousDrafts[0]?.analysisVersion ?? 0) + 1;
    const newDraft = await MedicationDraft.create({
      patientId,
      clinicOrganizationId: auth.organizationId,
      apexcareOrganizationId: document.apexcareOrganizationId,
      prescriptionDocumentId: document._id,
      extractionSource: 'OCR',
      status: 'DRAFT',
      medications: [],
      extractedByUserId: auth.userId,
      clinicalReviewRequired: false,
      analysisVersion: nextAnalysisVersion,
      reuploadAfterRejection: true,
    });

    let jobId: string;
    try {
      jobId = await schedulePrescriptionAnalysis(String(document._id), document.processingVersion ?? 1);
    } catch (queueError) {
      console.error('Prescription re-upload OCR job could not be scheduled.', queueError);
      document.analysisStatus = 'FAILED';
      document.status = 'REUPLOAD_REQUIRED';
      document.processingStage = 'FAILED';
      document.safeLastErrorCode = 'QUEUE_UNAVAILABLE';
      document.clinicalReviewReason = 'Corrected prescription was saved, but OCR could not be queued. Re-upload after the queue service is available.';
      await document.save();
      res.status(503).json({ error: { code: 'PRESCRIPTION_REUPLOAD_QUEUE_UNAVAILABLE', message: 'The corrected prescription was saved, but OCR could not be queued.', prescriptionDocumentId: String(document._id), medicationDraftId: String(newDraft._id) } });
      return;
    }

    const { storageKey: _storageKey, storageProvider: _storageProvider, uploadVersions: _uploadVersions, ...publicDocument } = document.toObject();
    res.status(202).json({ data: { prescriptionDocument: publicDocument, medicationDraft: newDraft, analysisStatus: 'PENDING', uploadVersion: document.currentUploadVersion, jobId } });
  } catch (error) {
    if (newlyStored) {
      try { await deletePrescriptionImage(newlyStored.storageKey, newlyStored.storageProvider); }
      catch (cleanupError) { console.error('Prescription re-upload orphan cleanup failed.', cleanupError); }
    }
    if (error instanceof Error && /Unsupported prescription image|Prescription image|Invalid storage path|storage/i.test(error.message)) {
      res.status(422).json({ error: { code: 'INVALID_PRESCRIPTION_IMAGE', message: error.message } });
      return;
    }
    next(error);
  }
});

// Legacy metadata endpoint retained for existing integrations/tests. New staff UI should use /upload.
protectedRouter.post('/patients/:patientId/prescription-documents', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const input = z.object({ source: z.enum(['PAPER_IMAGE', 'EMR_DOCUMENT']), fileName: z.string().trim().min(1).max(255), mimeType: z.string().trim().min(1).max(100), storageKey: z.string().trim().min(1).max(500) }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Legacy metadata endpoint requires a source, filename, MIME type and storage key.' } }); return; }
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const apexcareOrganization = await findApexCareOrganization();
    if (!apexcareOrganization) { res.status(503).json({ error: { code: 'APEXCARE_NOT_CONFIGURED', message: 'ApexCare organization is not configured.' } }); return; }
    const document = await PrescriptionDocument.create({ ...input.data, patientId, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: apexcareOrganization._id, capturedByUserId: auth.userId, status: 'CAPTURED' });
    res.status(201).json({ data: document });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/prescription-documents/:documentId/image', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res: Response, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).select('storageKey storageProvider mimeType fileName').lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_DOCUMENT_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const image = await readPrescriptionImage(document.storageKey, document.storageProvider);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Disposition', `inline; filename=\"${document.fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}\"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(image);
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/prescription-documents/:documentId/versions/:version/image', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const version = Number(req.params.version);
    if (!Number.isInteger(version) || version < 1) { res.status(422).json({ error: { code: 'INVALID_PRESCRIPTION_VERSION', message: 'A valid positive upload version is required.' } }); return; }
    const document = await PrescriptionDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId }).select('uploadVersions').lean();
    if (!document) { res.status(404).json({ error: { code: 'PRESCRIPTION_DOCUMENT_NOT_FOUND', message: 'Prescription document not found.' } }); return; }
    const previous = document.uploadVersions?.find((item: any) => item.version === version);
    if (!previous) { res.status(404).json({ error: { code: 'PRESCRIPTION_VERSION_NOT_FOUND', message: 'The requested previous upload version was not found.' } }); return; }
    const image = await readPrescriptionImage(previous.storageKey, previous.storageProvider);
    res.setHeader('Content-Type', previous.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${String(previous.fileName).replace(/[^a-zA-Z0-9._-]/g, '_')}"`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.send(image);
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/prescription-documents', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patient = await findAccessiblePatient(routeParam(req.params.patientId, 'patientId'), auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const documents = await PrescriptionDocument.find({ clinicOrganizationId: auth.organizationId, patientId: patient._id })
      .select('_id fileName originalFileName mimeType sizeBytes sha256 source status analysisStatus processingVersion currentUploadVersion uploadVersions.version uploadVersions.fileName uploadVersions.mimeType uploadVersions.sizeBytes uploadVersions.uploadedAt uploadVersions.rejectedDraftId uploadVersions.rejectionReason processingStage processingAttempts safeLastErrorCode clinicalReviewReason capturedAt createdAt')
      .sort({ createdAt: -1 }).limit(20).lean();
    res.json({ data: documents });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients/:patientId/enrol', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(enrolPatientSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const diagnosis = await Diagnosis.findOne({ organizationId: auth.organizationId, patientId, status: 'CONFIRMED' }).sort({ diagnosedAt: -1 }).lean();
    if (!diagnosis) { res.status(422).json({ error: { code: 'CONFIRMED_DIAGNOSIS_REQUIRED', message: 'A clinician-confirmed diagnosis is required before ApexCare enrolment.' } }); return; }
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE', enrollmentStatus: 'NOT_ENROLLED' }).select('phone whatsapp dateOfBirth assignedClinicianId').lean();
    if (!patient) { res.status(409).json({ error: { code: 'PATIENT_ALREADY_ENROLLED', message: 'Patient is already enrolled or no longer active.' } }); return; }
    if (!patient.phone) { res.status(422).json({ error: { code: 'PATIENT_PHONE_REQUIRED', message: 'Staff must capture a patient phone number before ApexCare enrolment.' } }); return; }
    if (!patient.dateOfBirth) { res.status(422).json({ error: { code: 'PATIENT_DOB_REQUIRED', message: 'Clinic staff must record the patient’s date of birth before ApexCare enrolment.' } }); return; }
    const whatsappConsentPhone = normalizeE164(patient.whatsapp || patient.phone);
    const whatsappGloballyOptedOut = whatsappConsentPhone ? Boolean(await WhatsAppOptOut.exists({ phone: whatsappConsentPhone })) : false;
    const whatsappConsentStatus = input.whatsappConsentGiven && !whatsappGloballyOptedOut ? 'GRANTED' : input.whatsappConsentGiven && whatsappGloballyOptedOut ? 'OPTED_OUT' : 'DECLINED';
    const prescription = await PrescriptionDocument.findOne({ clinicOrganizationId: auth.organizationId, patientId, source: 'IMAGE', storageKey: { $exists: true, $ne: '' } }).sort({ createdAt: -1 }).lean();
    if (!prescription) { res.status(422).json({ error: { code: 'PRESCRIPTION_REQUIRED', message: 'A prescription image must be captured before ApexCare enrolment.' } }); return; }
    const vitalRecord = await VitalRecord.findOne({ organizationId: auth.organizationId, patientId }).sort({ recordedAt: -1 }).lean();
    if (!vitalRecord) { res.status(422).json({ error: { code: 'VITALS_REQUIRED', message: 'Clinic staff must capture at least one vital record before ApexCare enrolment.' } }); return; }
    const referral = await ApexCareReferral.findOne({ patientId, clinicOrganizationId: auth.organizationId, status: 'PENDING_STAFF' }).sort({ referredAt: -1 });
    if (!referral) { res.status(409).json({ error: { code: 'APEXCARE_REFERRAL_REQUIRED', message: 'A clinician referral is required before ApexCare enrolment.' } }); return; }
    const subscription = await reservePatientSlot(auth.organizationId);
    if (!subscription) { res.status(402).json({ error: { code: 'PATIENT_LIMIT_REACHED', message: 'Your active-patient plan limit has been reached. Upgrade the plan to enrol another patient.' } }); return; }
    const enrolledAt = new Date();
    const patientUpdated = await Patient.findOneAndUpdate(
      { _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE', enrollmentStatus: 'NOT_ENROLLED' },
      { $set: { enrollmentStatus: 'ENROLLED', enrolledByUserId: auth.userId, programmeConsent: { acceptedAt: enrolledAt, acceptedByUserId: auth.userId, communicationConsent: input.communicationConsent }, communicationPreferences: { phoneCalls: false, whatsappMessages: whatsappConsentStatus === 'GRANTED', appNotifications: false, updatedAt: enrolledAt, updatedByUserId: auth.userId, updatedSource: 'SYSTEM' }, whatsappConsent: { status: whatsappConsentStatus, recordedAt: enrolledAt, recordedByUserId: auth.userId, source: input.consentMethod, purpose: 'CARE_REMINDERS' } } },
      { new: true },
    ).lean();
    if (!patientUpdated) {
      await Subscription.updateOne({ _id: subscription._id, activePatientCount: { $gt: 0 } }, { $inc: { activePatientCount: -1 } });
      res.status(409).json({ error: { code: 'PATIENT_ALREADY_ENROLLED', message: 'Patient is already enrolled or no longer active.' } }); return;
    }
    try {
      const apexcareOrganization = await findApexCareOrganization();
      if (!apexcareOrganization) throw new Error('ApexCare organization is not configured.');
      await ProgramConsent.create({ organizationId: auth.organizationId, patientId: patientUpdated._id, program: 'APEXCARE_CHRONIC_CARE', consentGiven: true, consentAt: enrolledAt, method: input.consentMethod, recordedByUserId: auth.userId, consentVersion: input.consentVersion, communicationConsent: input.communicationConsent });
      await PatientClinicRelationship.updateOne(
        { patientId: patientUpdated._id, clinicOrganizationId: auth.organizationId, status: 'ACTIVE' },
        { $setOnInsert: { patientId: patientUpdated._id, clinicOrganizationId: auth.organizationId, relationshipType: 'PRIMARY', status: 'ACTIVE', startedAt: enrolledAt } },
        { upsert: true },
      );
      const coordinatorCallDueAt = new Date(enrolledAt.getTime() + 24 * 60 * 60 * 1000);
      const enrollment = await ApexCareEnrollment.findOneAndUpdate(
        { patientId: patientUpdated._id, apexcareOrganizationId: apexcareOrganization._id },
        { $set: { clinicOrganizationId: auth.organizationId, status: 'ACTIVE', enrolledAt, enrolledByUserId: auth.userId, coordinatorCallDueAt, coordinatorCallStatus: 'PENDING', dietitianAssessmentStatus: 'PENDING', carePlanDraftId: null, carePlanGenerationStatus: 'NOT_STARTED', carePlanGenerationJobId: null, carePlanGenerationAttempt: 0, carePlanGenerationError: null, carePlanGenerationAssessmentId: null } },
        { new: true, upsert: true },
      );
      if (referral) {
        referral.status = 'ENROLLED';
        referral.enrolledAt = enrolledAt;
        referral.enrolledByUserId = new mongoose.Types.ObjectId(auth.userId);
        await referral.save();
      }
      try { await scheduleCoordinatorCallSla(String(enrollment._id), coordinatorCallDueAt); }
      catch (error) { console.error('Coordinator call SLA could not be scheduled.', error); }
      try {
        await enqueueOutboxEvent({
          organizationId: String(apexcareOrganization._id),
          eventKey: `apexcare-patient-enrolled:${enrollment._id}`,
          eventType: 'APEXCARE_PATIENT_ENROLLED',
          aggregateType: 'ApexCareEnrollment',
          aggregateId: String(enrollment._id),
          payload: { patientId: String(patientUpdated._id), patientName: `${patientUpdated.name?.first ?? 'Patient'} ${patientUpdated.name?.last || ''}`.trim(), enrollmentId: String(enrollment._id) },
        });
      } catch (error) { console.error('ApexCare enrollment notifications could not be created.', error); }
    } catch (error) {
      await Patient.updateOne({ _id: patientUpdated._id, organizationId: auth.organizationId }, { $set: { enrollmentStatus: 'NOT_ENROLLED', enrolledByUserId: null, programmeConsent: null }, $unset: { communicationPreferences: 1, whatsappConsent: 1 } });
      await Subscription.updateOne({ _id: subscription._id, activePatientCount: { $gt: 0 } }, { $inc: { activePatientCount: -1 } });
      throw error;
    }
    res.status(202).json({ data: { patientId, enrollmentStatus: 'ENROLLED', whatsappConsentStatus, coordinatorCallDueAt: new Date(enrolledAt.getTime() + 24 * 60 * 60 * 1000), prescriptionDocumentId: String(prescription._id) } });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patient = await findAccessiblePatient(routeParam(req.params.patientId, 'patientId'), auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    res.json({ data: patient });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/lab-ai-consent', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const parsed = z.object({ status: z.enum(['GRANTED', 'DECLINED']) }).safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: { code: 'INVALID_LAB_AI_CONSENT', message: 'Record whether the patient granted or declined external lab AI processing.' } }); return; }
    const consent = { ...parsed.data, policyVersion: 'lab-ai-minimized-data-v1', recordedAt: new Date(), recordedByUserId: auth.userId };
    await Patient.updateOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }, { $set: { labAiProcessingConsent: consent } });
    res.json({ data: consent });
  } catch (error) { next(error); }
});


//visit ai

protectedRouter.post(
  '/patients/:patientId/hypertension/visit-assist',
  requireRoles('CLINIC_COORDINATOR'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');

      const patient = await Patient.findOne({
        _id: patientId,
        organizationId: auth.organizationId,
        status: 'ACTIVE',
      })
        .select('assignedClinicianId enrollmentStatus conditions')
        .lean();

      if (!patient) {
        res.status(404).json({
          error: {
            code: 'PATIENT_NOT_FOUND',
            message: 'Patient not found.',
          },
        });
        return;
      }

      const hasHypertension = patient.conditions.some(
        (condition) =>
          condition.code === 'HYPERTENSION' &&
          condition.status !== 'INACTIVE',
      );

      if (!hasHypertension) {
        res.status(422).json({
          error: {
            code: 'CONDITION_NOT_ENROLLED',
            message:
              'Hypertension is not an active condition for this patient.',
          },
        });
        return;
      }

      if (
        !['ENROLLED', 'CARE_PLAN_REVIEW', 'ACTIVE_CARE'].includes(
          patient.enrollmentStatus,
        )
      ) {
        res.status(409).json({
          error: {
            code: 'PATIENT_NOT_ENROLLED',
            message:
              'The patient must be enrolled in ApexCare before using the visit assistant.',
          },
        });
        return;
      }

      const assist = await generateHypertensionVisitAssist(
        auth.organizationId,
        patientId,
      );

      if (!assist) {
        res.status(404).json({
          error: {
            code: 'VISIT_ASSIST_UNAVAILABLE',
            message: 'Visit assistant context is unavailable.',
          },
        });
        return;
      }

      /*
       * Intentionally return ONLY information-gap prompts.
       * No patient summary or clinical interpretation is exposed
       * to the coordinator.
       */
      res.json({
        data: assist,
      });
    } catch (error) {
      next(error);
    }
  },
);


// ============================================================
// NEW: Diagnoses awaiting coordinator enrolment
//
// This is intentionally separate from /care-queue.
// /care-queue handles active-care operational tasks.
// This endpoint handles the handoff between clinician
// diagnosis and coordinator enrolment.
//
// Access:
// - CLINIC_ADMIN
// - CLINIC_COORDINATOR
//
// A patient leaves this queue automatically when
// enrollmentStatus changes from NOT_ENROLLED.
// ============================================================

protectedRouter.post('/patients/:patientId/vitals', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(vitalRecordSchema, req.body, res);
    if (!input) return;
    const patient = await findAccessiblePatient(routeParam(req.params.patientId, 'patientId'), auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const record = await VitalRecord.create({ ...input, organizationId: auth.organizationId, patientId: routeParam(req.params.patientId, 'patientId'), recordedByUserId: auth.userId });
    await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId: String(record.patientId), event: 'VITALS_RECORDED' });
    res.status(201).json({ data: record });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/vitals', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR', 'PATIENT'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    if (auth.principalType === 'PATIENT' && auth.patientId !== patientId) { res.status(403).json({ error: { code: 'PATIENT_SCOPE_FORBIDDEN', message: 'Patients can only view their own records.' } }); return; }
    const patient = auth.principalType === 'PATIENT'
      ? await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean()
      : await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const records = await VitalRecord.find({ patientId, organizationId: auth.organizationId }).sort({ recordedAt: -1 }).limit(100).lean();
    res.json({ data: records });
  } catch (error) { next(error); }
});

protectedRouter.post('/patients/:patientId/opd-visits', requireRoles('CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(opdVisitSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    if (!input.reason?.trim()) { res.status(422).json({ error: { code: 'OPD_COMPLAINT_REQUIRED', message: 'Record the reason for this OPD encounter.' } }); return; }
    const visitAt = input.visitAt ?? new Date();
    const isCoordinator = auth.roles.includes('CLINIC_COORDINATOR');
    const reviewHandoffId = input.reviewHandoffId ?? input.patientReviewId;
    const linkedPatientReview = reviewHandoffId
      ? await PatientReview.findOne({ _id: reviewHandoffId, patientId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, clinicianHandoffAt: { $exists: true }, reviewType: 'CLINIC_REVIEW' }).select('_id opdVisitId appointmentId vitalsRecordId').lean()
      : null;
    if (reviewHandoffId) {
      if (!linkedPatientReview) { res.status(404).json({ error: { code: 'PATIENT_REVIEW_NOT_HANDED_OFF', message: 'Complete and send the separate coordinator review intake before linking an OPD encounter.' } }); return; }
      if (linkedPatientReview.opdVisitId) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_ENCOUNTER_EXISTS', message: 'This patient review is already linked to an OPD encounter.' } }); return; }
      if (!linkedPatientReview.appointmentId || String(linkedPatientReview.appointmentId) !== input.appointmentId) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_APPOINTMENT_REQUIRED', message: 'Book and select the confirmed patient review appointment before starting clinic intake.' } }); return; }
    }
    const linkedReviewVital = linkedPatientReview?.vitalsRecordId
      ? await VitalRecord.findOne({ _id: linkedPatientReview.vitalsRecordId, patientId, organizationId: auth.organizationId }).lean()
      : null;
    if (linkedPatientReview && !linkedReviewVital) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_VITALS_MISSING', message: 'The coordinator intake vital record could not be found. Reopen the review intake before continuing.' } }); return; }
    const isConfirmedHypertension = patient.conditions.some((condition) => condition.code === 'HYPERTENSION' && ['CONFIRMED', 'CONTROLLED'].includes(condition.status));
    const hypertensionProtocol = getOpdProtocol('HYPERTENSION');
    const protocolApproved = isOpdProtocolApproved('HYPERTENSION', env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE);
    if (input.triageIntake && (!env.OPD_HTN_TRIAGE_ENABLED || !protocolApproved || !isConfirmedHypertension)) {
      res.status(409).json({ error: { code: 'OPD_HTN_TRIAGE_UNAVAILABLE', message: 'Hypertension OPD triage is disabled or the patient is not on the confirmed hypertension pathway.' } }); return;
    }
    if (input.triageIntake) {
      const org = await Organization.findById(auth.organizationId).select('opdEscalation').lean();
      const routing = org?.opdEscalation;
      const routingReady = !!routing?.backupClinicianId && !!routing?.redAcknowledgementTimeoutSeconds && !!routing?.orangeAcknowledgementTimeoutSeconds;
      if (!routingReady || !protocolApproved || routing?.medicalDirectorApprovalReference !== env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE || routing?.protocolId !== hypertensionProtocol?.protocolId || routing?.protocolVersion !== hypertensionProtocol?.version) {
        res.status(503).json({ error: { code: 'OPD_TRIAGE_GOVERNANCE_NOT_READY', message: 'Assign a backup clinician and obtain medical-director approval before triage intake can be enabled.' } }); return;
      }
    }
    if (env.OPD_HTN_TRIAGE_ENABLED && isConfirmedHypertension && !input.triageIntake) {
      res.status(422).json({ error: { code: 'OPD_HTN_TRIAGE_INTAKE_REQUIRED', message: 'Complete the structured hypertension intake before opening this encounter.' } }); return;
    }
    if (isCoordinator && (input.assessment || input.planAdjustment || input.carePlanId)) { res.status(403).json({ error: { code: 'CLINICIAN_DOCUMENTATION_ONLY', message: 'Coordinators may capture encounter intake and vitals, but cannot enter clinical assessment or alter the care plan.' } }); return; }
    if (isCoordinator && input.clinicianId && input.clinicianId !== String(patient.assignedClinicianId)) { res.status(403).json({ error: { code: 'CLINICIAN_MISMATCH', message: 'The encounter must be routed to the patient’s assigned clinician.' } }); return; }
    if (!isCoordinator) {
      if (String(patient.assignedClinicianId) !== auth.userId) { res.status(403).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'Only the assigned clinician can document this OPD visit.' } }); return; }
      if (input.clinicianId && input.clinicianId !== auth.userId) { res.status(403).json({ error: { code: 'CLINICIAN_MISMATCH', message: 'The OPD visit clinician must be the authenticated assigned clinician.' } }); return; }
      if (!input.assessment?.trim()) { res.status(422).json({ error: { code: 'CLINICIAN_ASSESSMENT_REQUIRED', message: 'The clinician must record an assessment for a completed OPD visit.' } }); return; }
    }
    const encounterId = new mongoose.Types.ObjectId();
    const linkedAppointment = input.appointmentId
      ? await Appointment.findOne({ _id: input.appointmentId, organizationId: auth.organizationId, patientId, clinicianId: patient.assignedClinicianId, status: { $in: ['SCHEDULED', 'NEEDS_RESCHEDULE'] }, startsAt: { $gte: new Date(visitAt.getTime() - 12 * 60 * 60_000), $lte: new Date(visitAt.getTime() + 30 * 60_000) } }).select('_id careTaskId patientReviewId').lean()
      : await Appointment.findOne({ organizationId: auth.organizationId, patientId, clinicianId: patient.assignedClinicianId, status: { $in: ['SCHEDULED', 'NEEDS_RESCHEDULE'] }, startsAt: { $gte: new Date(visitAt.getTime() - 12 * 60 * 60_000), $lte: new Date(visitAt.getTime() + 30 * 60_000) } }).sort({ startsAt: 1 }).select('_id careTaskId patientReviewId').lean();
    if (input.appointmentId && !linkedAppointment) { res.status(404).json({ error: { code: 'APPOINTMENT_NOT_LINKABLE', message: 'The selected appointment is not open for this patient and assigned clinician.' } }); return; }
    if (linkedPatientReview && String(linkedAppointment?.patientReviewId ?? '') !== String(linkedPatientReview._id)) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_APPOINTMENT_MISMATCH', message: 'Choose the appointment booked for this patient review before starting intake.' } }); return; }
    try {
      const visit = await OpdVisit.create({
        _id: encounterId,
        organizationId: auth.organizationId,
        patientId,
        visitAt,
        recordedByUserId: auth.userId,
        clinicianId: patient.assignedClinicianId,
        ...(linkedAppointment ? { appointmentId: linkedAppointment._id } : {}),
        status: isCoordinator || input.triageIntake ? 'OPEN' : 'COMPLETED',
        reason: input.reason,
        onset: input.onset,
        symptoms: input.symptoms,
        ...(linkedReviewVital ? { vitalsRecordId: linkedReviewVital._id } : {}),
        ...(isCoordinator || input.triageIntake ? {} : { assessment: input.assessment, planAdjustment: input.planAdjustment, clinicianReviewedAt: new Date() }),
        carePlanId: input.carePlanId,
        ...(input.triageIntake ? {
          pregnancyStatus: input.triageIntake.pregnancyStatus,
          postpartumWithinSixWeeks: input.triageIntake.postpartumWithinSixWeeks,
          emergencyScreen: input.triageIntake.emergencyScreen,
          nonRedSymptoms: input.triageIntake.nonRedSymptoms,
          medicationContext: input.triageIntake.medicationContext,
          relevantHistory: input.triageIntake.relevantHistory,
        } : {}),
      });
      if (input.vitals && !linkedReviewVital) {
        const vital = await VitalRecord.create({ ...input.vitals, source: 'OPD', organizationId: auth.organizationId, patientId, opdVisitId: encounterId, recordedByUserId: auth.userId });
        visit.vitalsRecordId = vital._id;
        await visit.save();
      }
      if (input.triageIntake) {
        const makeVital = (reading: any, readingKind: 'SCREENING' | 'STANDARDIZED_REPEAT', sequence: number) => ({
          organizationId: auth.organizationId, patientId, opdVisitId: encounterId, source: 'OPD' as const,
          recordedAt: reading.recordedAt ?? visitAt, recordedByUserId: auth.userId,
          bloodPressure: { systolic: reading.systolic, diastolic: reading.diastolic, pulse: reading.pulse, unit: 'MMHG', readingKind, sequence, arm: reading.arm ?? 'NOT_RECORDED', position: reading.position ?? 'UNKNOWN', cuffSize: reading.cuffSize, deviceIdentifier: reading.deviceIdentifier, deviceType: reading.deviceType, quality: reading.quality ?? 'VALID' },
          measurementContext: reading.contextNotes,
        });
        const screeningReadings = input.triageIntake.screeningReadings ?? [];
        const repeatReadings = input.triageIntake.repeatReadings ?? [];
        const linkedScreening: any[] = linkedReviewVital?.bloodPressure ? [{ ...linkedReviewVital, bloodPressure: { ...linkedReviewVital.bloodPressure, readingKind: 'SCREENING', sequence: 1, arm: linkedReviewVital.bloodPressure.arm ?? 'NOT_RECORDED', position: linkedReviewVital.bloodPressure.position ?? 'UNKNOWN', quality: linkedReviewVital.bloodPressure.quality ?? 'VALID' } }] : [];
        const screeningRecords: any[] = linkedScreening.length ? linkedScreening : screeningReadings.length
          ? await VitalRecord.insertMany(screeningReadings.map((reading, index) => makeVital(reading, 'SCREENING', index + 1))) as any[] : [];
        const repeatRecords: any[] = repeatReadings.length
          ? await VitalRecord.insertMany(repeatReadings.map((reading, index) => makeVital(reading, 'STANDARDIZED_REPEAT', index + 1))) as any[] : [];
        const triage = evaluateHypertensionOpdTriage(buildTriageEvaluationInput(input.triageIntake as Required<OpdTriageIntakeInput>, ageAtDate(patient.dateOfBirth, visitAt), screeningRecords, repeatRecords));
        const allReadings = [...screeningRecords, ...repeatRecords];
        visit.vitalsRecordIds = [...new Set(allReadings.map((record) => String(record._id)))].map((id) => new mongoose.Types.ObjectId(id));
        if (allReadings[0]) visit.vitalsRecordId = allReadings[0]._id;
        visit.triageEvaluations.push({ ...triage, usedReadingIds: triage.usedReadingIds as unknown as mongoose.Types.ObjectId[], highestReadingId: triage.highestReadingId as unknown as mongoose.Types.ObjectId | undefined, evaluatedByUserId: auth.userId, evaluatedAt: new Date() } as never);
        await visit.save();
        await OpdTriageEvent.create([
          { organizationId: auth.organizationId, patientId, opdVisitId: encounterId, eventType: 'INTAKE_RECORDED', actorUserId: auth.userId, actorRole: isCoordinator ? 'CLINIC_COORDINATOR' : 'CLINICIAN', payload: { readingCount: allReadings.length } },
          { organizationId: auth.organizationId, patientId, opdVisitId: encounterId, eventType: 'TRIAGE_EVALUATED', actorUserId: auth.userId, actorRole: 'SYSTEM', payload: triage },
        ]);
        if (triage.requiresImmediateAcknowledgement) {
          await enqueueOutboxEvent({ organizationId: auth.organizationId, eventKey: `opd-triage:${encounterId}:urgent:${triage.triageLevel}`, eventType: 'OPD_TRIAGE_ACTION_REQUIRED', aggregateType: 'OPD_VISIT', aggregateId: String(encounterId), payload: { patientId, patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last ?? ''}`.trim(), clinicianId: String(patient.assignedClinicianId), triageLevel: triage.triageLevel, reasonCodes: triage.reasonCodes } });
          const org = await Organization.findById(auth.organizationId).select('opdEscalation').lean();
          const delaySeconds = triage.triageLevel === 'RED' ? org?.opdEscalation?.redAcknowledgementTimeoutSeconds : org?.opdEscalation?.orangeAcknowledgementTimeoutSeconds;
          if (delaySeconds) await scheduleOpdTriageAcknowledgementSla(String(encounterId), new Date(Date.now() + delaySeconds * 1000));
        }
      }
      if (!isCoordinator && linkedAppointment) {
        const completedAt = new Date();
        await Appointment.updateOne({ _id: linkedAppointment._id, organizationId: auth.organizationId }, { $set: { status: 'COMPLETED', statusUpdatedByUserId: auth.userId, statusUpdatedAt: completedAt } });
        if (linkedAppointment.careTaskId) await CareTask.updateOne({ _id: linkedAppointment.careTaskId, status: 'PENDING' }, { $set: { status: 'COMPLETED', completedAt, completedByUserId: auth.userId } });
      }
      if (visit.vitalsRecordId || input.vitals || input.triageIntake) {
        await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId, event: 'VITALS_RECORDED' });
      }
      if (linkedPatientReview) {
        const updatedReview = await PatientReview.updateOne(
          { _id: linkedPatientReview._id, organizationId: auth.organizationId, patientId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, opdVisitId: { $exists: false } },
          { $set: { opdVisitId: encounterId, status: 'IN_PROGRESS', startedAt: new Date(), ...(visit.vitalsRecordId ? { vitalsRecordId: visit.vitalsRecordId } : {}) } },
        );
        if (updatedReview.modifiedCount !== 1) throw new Error('PATIENT_REVIEW_ENCOUNTER_LINK_FAILED');
      }
      res.status(201).json({ data: visit });
    } catch (error) {
      await Promise.all([
        OpdVisit.deleteOne({ _id: encounterId, organizationId: auth.organizationId, patientId }),
        VitalRecord.deleteMany({ opdVisitId: encounterId, organizationId: auth.organizationId, patientId }),
      ]);
      throw error;
    }
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/opd-visits/:visitId/complete', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const visitId = routeParam(req.params.visitId, 'visitId');
    const input = parseOrReply(opdVisitCompletionSchema, req.body, res);
    if (!input) return;
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    if (String(patient.assignedClinicianId) !== auth.userId) { res.status(403).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'Only the assigned clinician can complete this OPD encounter.' } }); return; }
    const visit = await OpdVisit.findOne({ _id: visitId, patientId, organizationId: auth.organizationId, clinicianId: auth.userId, status: 'OPEN' });
    if (!visit) { res.status(404).json({ error: { code: 'OPEN_OPD_VISIT_NOT_FOUND', message: 'Open OPD encounter not found.' } }); return; }
    if (visit.triageEvaluations.at(-1)?.requiresImmediateAcknowledgement && !visit.triageAcknowledgedAt) { res.status(409).json({ error: { code: 'URGENT_TRIAGE_ACKNOWLEDGEMENT_REQUIRED', message: 'Acknowledge urgent triage before completing this encounter.' } }); return; }
    const now = new Date();
    if (input.disposition === 'REFER_OR_TRANSFER' && (!input.referralDestination?.trim() || !input.handoverAt)) { res.status(422).json({ error: { code: 'TRANSFER_HANDOVER_REQUIRED', message: 'Record the destination and handover time before completing a referral or transfer.' } }); return; }
    if (input.clinicianSuspectsAcuteOrganInjury) visit.clinicianSuspectsAcuteOrganInjury = input.clinicianSuspectsAcuteOrganInjury;
    if (input.clinicianSignificantRise !== undefined) visit.clinicianSignificantRise = input.clinicianSignificantRise;
    if (input.clinicianApprovedPriorityModifier !== undefined) visit.clinicianApprovedPriorityModifier = input.clinicianApprovedPriorityModifier;
    if (input.clinicianPriorityReason) visit.clinicianPriorityReason = input.clinicianPriorityReason;
    if (input.disposition) visit.clinicianDisposition = input.disposition;
    if (input.referralDestination) visit.referralDestination = input.referralDestination;
    if (input.referralMethod) visit.referralMethod = input.referralMethod;
    if (input.receivingFacilityContact) visit.receivingFacilityContact = input.receivingFacilityContact;
    if (input.handoverAt) visit.handoverAt = input.handoverAt;
    if (input.clinicianSuspectsAcuteOrganInjury || input.clinicianSignificantRise !== undefined || input.clinicianApprovedPriorityModifier !== undefined) {
      const records = await VitalRecord.find({ _id: { $in: visit.vitalsRecordIds }, patientId, organizationId: auth.organizationId, $or: [{ opdVisitId: visitId }, { _id: visit.vitalsRecordId }] }).lean();
      const repeatRecords = records.filter((record) => record.bloodPressure?.readingKind === 'STANDARDIZED_REPEAT');
      const screeningRecords = records.filter((record) => record.bloodPressure?.readingKind === 'SCREENING');
      const old = visit.triageOverrideLevel ?? visit.triageEvaluations.at(-1)?.triageLevel;
      if (repeatRecords.length) {
        const original = visit.triageEvaluations.at(-1);
        const intake = { pregnancyStatus: visit.pregnancyStatus ?? 'UNKNOWN', postpartumWithinSixWeeks: visit.postpartumWithinSixWeeks ?? 'UNKNOWN', emergencyScreen: visit.emergencyScreen ?? {}, nonRedSymptoms: visit.nonRedSymptoms ?? {}, medicationContext: visit.medicationContext ?? {}, relevantHistory: visit.relevantHistory ?? {}, screeningReadings: [], repeatReadings: repeatRecords.map((record) => ({ recordedAt: record.recordedAt, systolic: record.bloodPressure!.systolic, diastolic: record.bloodPressure!.diastolic, arm: record.bloodPressure!.arm, position: record.bloodPressure!.position, cuffSize: record.bloodPressure!.cuffSize, deviceIdentifier: record.bloodPressure!.deviceIdentifier, deviceType: record.bloodPressure!.deviceType, quality: record.bloodPressure!.quality, contextNotes: record.measurementContext })), measurementQuestionableReason: undefined } as unknown as Required<OpdTriageIntakeInput>;
        const result = evaluateHypertensionOpdTriage({ ...buildTriageEvaluationInput(intake, ageAtDate(patient.dateOfBirth, visit.visitAt), screeningRecords as never, repeatRecords as never), clinicianSuspectsAcuteOrganInjury: input.clinicianSuspectsAcuteOrganInjury ?? visit.clinicianSuspectsAcuteOrganInjury ?? 'UNKNOWN', clinicianSignificantRise: input.clinicianSignificantRise ?? visit.clinicianSignificantRise ?? undefined, clinicianApprovedPriorityModifier: input.clinicianApprovedPriorityModifier ?? visit.clinicianApprovedPriorityModifier ?? undefined });
        if (old && old !== result.triageLevel) {
          await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'OVERRIDDEN', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { previousLevel: old, newLevel: result.triageLevel, reason: input.clinicianPriorityReason ?? 'Clinician reassessment during encounter completion' } });
        }
        visit.triageEvaluations.push({ ...result, usedReadingIds: result.usedReadingIds as unknown as mongoose.Types.ObjectId[], highestReadingId: result.highestReadingId as unknown as mongoose.Types.ObjectId | undefined, evaluatedByUserId: auth.userId, evaluatedAt: now } as never);
      }
    }
    if (input.outcome === 'NO_PLAN_CHANGE') {
      visit.assessment = input.assessment;
      visit.outcome = input.outcome;
      visit.orderedInvestigations = input.orderedInvestigations ?? [];
      visit.otherInvestigation = input.otherInvestigation;
      visit.medicationChanged = input.medicationChanged ?? false;
      visit.chronicPlanChangeConfirmed = false;
      visit.status = 'COMPLETED';
      visit.clinicianReviewedAt = now;
      await visit.save();
      await handOffCompletedOpd({ visit, organizationId: auth.organizationId, patientId, clinicianId: auth.userId, tests: input.orderedInvestigations ?? [], otherTest: input.otherInvestigation });
      if (visit.triageEvaluations.length) await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'DISPOSITION_RECORDED', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { disposition: visit.clinicianDisposition ?? 'NO_CHRONIC_PLAN_CHANGE', outcome: input.outcome } });
      if (input.disposition === 'REFER_OR_TRANSFER') await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'TRANSFER_RECORDED', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { destination: input.referralDestination, method: input.referralMethod, receivingFacilityContact: input.receivingFacilityContact, handoverAt: input.handoverAt } });
      await completeLinkedAppointment(visit.appointmentId, auth.organizationId, auth.userId, now);
      res.json({ data: visit });
      return;
    }
    const draft = await createHypertensionOpdAmendmentDraft({ organizationId: auth.organizationId, patientId, clinicianId: auth.userId, opdVisitId: visitId, assessment: input.assessment, planAdjustment: input.planAdjustment! });
    if ('error' in draft) {
      const status = draft.error === 'ACTIVE_CARE_PLAN_REQUIRED' ? 409 : 409;
      res.status(status).json({ error: { code: draft.error, message: draft.error === 'ACTIVE_CARE_PLAN_REQUIRED' ? 'An active care plan is required before creating an OPD amendment.' : 'A care-plan amendment is already awaiting clinician review.' } });
      return;
    }
    try {
      visit.assessment = input.assessment;
      visit.planAdjustment = input.planAdjustment;
      visit.outcome = input.outcome;
      visit.orderedInvestigations = input.orderedInvestigations ?? [];
      visit.otherInvestigation = input.otherInvestigation;
      visit.medicationChanged = input.medicationChanged ?? false;
      visit.chronicPlanChangeConfirmed = true;
      visit.status = 'PLAN_UPDATE_REQUESTED';
      visit.planUpdateDraftId = draft._id;
      visit.clinicianReviewedAt = now;
      await visit.save();
      await handOffCompletedOpd({ visit, organizationId: auth.organizationId, patientId, clinicianId: auth.userId, tests: input.orderedInvestigations ?? [], otherTest: input.otherInvestigation });
      if (visit.triageEvaluations.length) await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'DISPOSITION_RECORDED', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { disposition: visit.clinicianDisposition ?? 'REQUEST_CARE_PLAN_REVISION', outcome: input.outcome, draftId: String(draft._id) } });
      if (input.disposition === 'REFER_OR_TRANSFER') await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'TRANSFER_RECORDED', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { destination: input.referralDestination, method: input.referralMethod, receivingFacilityContact: input.receivingFacilityContact, handoverAt: input.handoverAt } });
      await completeLinkedAppointment(visit.appointmentId, auth.organizationId, auth.userId, now);
    } catch (error) {
      await CarePlanDraft.deleteOne({ _id: draft._id, status: 'CLINICIAN_REVIEW', sourceOpdVisitId: visitId });
      throw error;
    }
    res.status(201).json({ data: { visit, carePlanDraft: draft } });
  } catch (error) { next(error); }
});

protectedRouter.patch('/opd-triage/routing', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(opdRoutingConfigSchema, req.body, res);
    if (!input) return;
    const backup = await User.findOne({ _id: input.backupClinicianId, organizationId: auth.organizationId, status: 'ACTIVE', roles: 'CLINICIAN' }).select('_id').lean();
    if (!backup) { res.status(422).json({ error: { code: 'BACKUP_CLINICIAN_INVALID', message: 'Select an active clinician from this clinic.' } }); return; }
    await Organization.updateOne({ _id: auth.organizationId }, { $set: { opdEscalation: { ...input, medicalDirectorApprovalReference: env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1' } } });
    res.json({ data: { configured: true, protocolId: 'APEX_HTN_OPD_ADULT', protocolVersion: '1.1', approvalReferencePresent: !!env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE } });
  } catch (error) { next(error); }
});

protectedRouter.get('/opd-triage/routing', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const org = await Organization.findById(auth.organizationId).select('opdEscalation').lean();
    const routing = org?.opdEscalation;
    res.json({ data: {
      backupClinicianId: routing?.backupClinicianId ? String(routing.backupClinicianId) : '',
      redAcknowledgementTimeoutSeconds: routing?.redAcknowledgementTimeoutSeconds ?? 60,
      orangeAcknowledgementTimeoutSeconds: routing?.orangeAcknowledgementTimeoutSeconds ?? 300,
    } });
  } catch (error) { next(error); }
});

protectedRouter.get('/opd-triage/status', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const org = await Organization.findById(auth.organizationId).select('opdEscalation').lean();
    const routing = org?.opdEscalation;
    const routingReady = !!routing?.backupClinicianId && !!routing?.redAcknowledgementTimeoutSeconds && !!routing?.orangeAcknowledgementTimeoutSeconds;
    const protocol = getOpdProtocol('HYPERTENSION');
    const approved = isOpdProtocolApproved('HYPERTENSION', env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE)
      && routing?.medicalDirectorApprovalReference === env.OPD_HTN_TRIAGE_APPROVAL_REFERENCE
      && routing?.protocolId === protocol?.protocolId
      && routing?.protocolVersion === protocol?.version;
    res.json({ data: { enabled: env.OPD_HTN_TRIAGE_ENABLED && routingReady && approved, configured: routingReady && approved, protocolId: protocol?.protocolId ?? 'APEX_HTN_OPD_ADULT', protocolVersion: protocol?.version ?? '1.1' } });
  } catch (error) { next(error); }
});

protectedRouter.get('/opd-triage/worklist', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const filter: Record<string, unknown> = { organizationId: auth.organizationId, triageEvaluations: { $exists: true, $ne: [] }, status: { $in: ['OPEN', 'PLAN_UPDATE_REQUESTED'] } };
    if (auth.roles.includes('CLINICIAN') && !auth.roles.includes('CLINIC_ADMIN')) filter.clinicianId = auth.userId;
    const visits = await OpdVisit.find(filter).sort({ visitAt: 1 }).populate('patientId', 'name medicalRecordNumber').lean();
    res.json({ data: visits.map((visit) => ({ ...visit, effectiveTriageLevel: visit.triageOverrideLevel ?? visit.triageEvaluations.at(-1)?.triageLevel })) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/opd-visits/:visitId/triage/acknowledge', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(opdTriageAcknowledgeSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const visitId = routeParam(req.params.visitId, 'visitId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient || String(patient.assignedClinicianId) !== auth.userId) { res.status(404).json({ error: { code: 'OPD_VISIT_NOT_FOUND', message: 'Assigned OPD encounter not found.' } }); return; }
    const visit = await OpdVisit.findOne({ _id: visitId, patientId, organizationId: auth.organizationId, clinicianId: auth.userId, status: 'OPEN', triageEvaluations: { $exists: true, $ne: [] } });
    if (!visit) { res.status(404).json({ error: { code: 'OPD_TRIAGE_NOT_FOUND', message: 'Triage encounter not found.' } }); return; }
    if (!visit.triageAcknowledgedAt) {
      visit.triageAcknowledgedAt = new Date();
      visit.triageAcknowledgedByUserId = auth.userId as unknown as mongoose.Types.ObjectId;
      await visit.save();
      await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'ACKNOWLEDGED', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { comment: input.comment } });
    }
    res.json({ data: visit });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patients/:patientId/opd-visits/:visitId/triage/override', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(opdTriageOverrideSchema, req.body, res);
    if (!input) return;
    const patientId = routeParam(req.params.patientId, 'patientId');
    const visitId = routeParam(req.params.visitId, 'visitId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient || String(patient.assignedClinicianId) !== auth.userId) { res.status(404).json({ error: { code: 'OPD_VISIT_NOT_FOUND', message: 'Assigned OPD encounter not found.' } }); return; }
    const visit = await OpdVisit.findOne({ _id: visitId, patientId, organizationId: auth.organizationId, clinicianId: auth.userId, status: 'OPEN', triageEvaluations: { $exists: true, $ne: [] } });
    if (!visit) { res.status(404).json({ error: { code: 'OPD_TRIAGE_NOT_FOUND', message: 'Triage encounter not found.' } }); return; }
    const previousLevel = visit.triageOverrideLevel ?? visit.triageEvaluations.at(-1)?.triageLevel;
    visit.triageOverrideLevel = input.triageLevel;
    visit.triageOverrideReason = input.reason;
    visit.triageOverriddenByUserId = auth.userId as unknown as mongoose.Types.ObjectId;
    visit.triageOverriddenAt = new Date();
    await visit.save();
    await OpdTriageEvent.create({ organizationId: auth.organizationId, patientId, opdVisitId: visitId, eventType: 'OVERRIDDEN', actorUserId: auth.userId, actorRole: 'CLINICIAN', payload: { previousLevel, triageLevel: input.triageLevel, reason: input.reason } });
    res.json({ data: visit });
  } catch (error) { next(error); }
});

protectedRouter.get('/opd/encounters', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patients = await Patient.find({ organizationId: auth.organizationId, status: 'ACTIVE', ...(auth.roles.includes('CLINICIAN') ? { assignedClinicianId: auth.userId } : {}) }).select('_id name medicalRecordNumber conditions assignedClinicianId').limit(1000).lean();
    const patientById = new Map(patients.map((patient) => [String(patient._id), patient]));
    const visits = await OpdVisit.find({ organizationId: auth.organizationId, patientId: { $in: patients.map((patient) => patient._id) }, status: 'OPEN' }).sort({ visitAt: 1 }).limit(200).lean();
    res.json({ data: visits.map((visit) => {
      const patient = patientById.get(String(visit.patientId));
      return { ...visit, patient: patient ? { _id: String(patient._id), name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(), medicalRecordNumber: patient.medicalRecordNumber, condition: patient.conditions.find((item) => item.status !== 'INACTIVE')?.code } : undefined };
    }).filter((visit) => visit.patient) });
  } catch (error) { next(error); }
});

protectedRouter.get('/patients/:patientId/opd-visits', requireRoles('CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patient = await findAccessiblePatient(routeParam(req.params.patientId, 'patientId'), auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    const visits = await OpdVisit.find({ patientId: routeParam(req.params.patientId, 'patientId'), organizationId: auth.organizationId }).sort({ visitAt: -1 }).limit(100).lean();
    res.json({ data: visits });
  } catch (error) { next(error); }
});

protectedRouter.post(
  '/patients/:patientId/lab-documents',
  raw({ type: 'application/pdf', limit: env.LAB_PDF_MAX_UPLOAD_BYTES }),
  requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) {
        res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } });
        return;
      }

      const enrollment = await ApexCareEnrollment.findOne({
        patientId,
        clinicOrganizationId: auth.organizationId,
        status: 'ACTIVE',
      }).select('_id apexcareOrganizationId').lean();
      if (!enrollment) {
        res.status(409).json({ error: { code: 'APEXCARE_ENROLLMENT_REQUIRED', message: 'An active ApexCare enrollment is required before uploading a lab document.' } });
        return;
      }

      const idempotencyKey = req.header('Idempotency-Key')?.trim();
      if (!idempotencyKey) {
        res.status(400).json({ error: { code: 'IDEMPOTENCY_KEY_REQUIRED', message: 'Idempotency-Key header is required.' } });
        return;
      }
      if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
        res.status(400).json({ error: { code: 'LAB_PDF_REQUIRED', message: 'A non-empty application/pdf body is required.' } });
        return;
      }

      const fileName = req.header('X-File-Name')?.trim() || 'lab-report.pdf';
      const reviewId = req.header('X-Patient-Review-Id')?.trim();
      const labOrderId = req.header('X-Lab-Order-Id')?.trim();
      const labOrder = labOrderId
        ? await LabOrder.findOne({ _id: labOrderId, organizationId: auth.organizationId, patientId, status: { $in: ['ORDERED', 'AWAITING_RESULT'] } }).select('_id patientReviewId').lean()
        : null;
      if (labOrderId && (!auth.roles.includes('CLINIC_COORDINATOR') || !labOrder)) {
        res.status(409).json({ error: { code: 'LAB_ORDER_UPLOAD_NOT_ALLOWED', message: 'This lab order is not open for coordinator result upload.' } }); return;
      }
      const labOnlyReview = reviewId
        ? await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, patientId, reviewType: 'LAB_ONLY', status: { $in: ['OPEN', 'IN_PROGRESS'] }, coordinatorIntakeAt: { $exists: true } }).select('_id').lean()
        : labOrder?.patientReviewId ? await PatientReview.findOne({ _id: labOrder.patientReviewId, organizationId: auth.organizationId, patientId, reviewType: 'LAB_ONLY', status: { $in: ['OPEN', 'IN_PROGRESS'] } }).select('_id').lean() : null;
      if (labOrder?.patientReviewId && reviewId && String(labOrder.patientReviewId) !== reviewId) {
        res.status(409).json({ error: { code: 'LAB_ORDER_REVIEW_MISMATCH', message: 'The selected lab order belongs to a different patient review.' } }); return;
      }
      if (reviewId && (!auth.roles.includes('CLINIC_COORDINATOR') || !labOnlyReview)) {
        res.status(409).json({ error: { code: 'PATIENT_REVIEW_LAB_UPLOAD_NOT_ALLOWED', message: 'A lab result can only be linked from an open lab-only review with completed coordinator intake.' } }); return;
      }
      const result = await createLabDocument({
        clinicOrganizationId: auth.organizationId,
        apexcareOrganizationId: String(enrollment.apexcareOrganizationId),
        patientId,
        uploadedByUserId: auth.userId,
        fileName,
        idempotencyKey,
        buffer: req.body,
      });
      if (labOnlyReview) {
        await PatientReview.updateOne({ _id: labOnlyReview._id, organizationId: auth.organizationId, patientId }, { $set: { labDocumentId: result.document._id, workflowStage: 'CLINICIAN_LAB_REVIEW' } });
      }
      if (labOrder) {
        await LabOrder.updateOne({ _id: labOrder._id, organizationId: auth.organizationId, patientId }, { $set: { labDocumentId: result.document._id, status: 'RESULT_RECEIVED' } });
        await LabDocument.updateOne({ _id: result.document._id, clinicOrganizationId: auth.organizationId, patientId }, { $set: { labOrderId: labOrder._id } });
      }

      const { storageKey: _storageKey, storageProvider: _storageProvider, ...publicDocument } = result.document;
      res.status(result.idempotent ? 200 : 202).json({ data: { ...result, document: publicDocument } });
    } catch (error) {
      if ((error as { code?: string })?.code === 'IDEMPOTENCY_KEY_REUSE') {
        res.status(409).json({ error: { code: 'IDEMPOTENCY_KEY_REUSE', message: 'The Idempotency-Key was already used for a different lab document.' } });
        return;
      }
      if ((error as { code?: number })?.code === 11000) {
        res.status(409).json({ error: { code: 'LAB_DOCUMENT_DUPLICATE', message: 'This lab document has already been uploaded.' } });
        return;
      }
      if (error instanceof Error && /PDF|size is invalid/i.test(error.message)) {
        res.status(422).json({ error: { code: 'INVALID_LAB_PDF', message: error.message } });
        return;
      }
      next(error);
    }
  },
);

protectedRouter.get(
  '/patients/:patientId/lab-documents/:documentId/file',
  requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN', 'PATIENT'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const documentId = routeParam(req.params.documentId, 'documentId');
      if (auth.principalType === 'PATIENT' && auth.patientId !== patientId) { res.status(403).json({ error: { code: 'PATIENT_SCOPE_FORBIDDEN', message: 'Patients can only view their own reports.' } }); return; }
      const patient = auth.principalType === 'PATIENT'
        ? await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean()
        : await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      const document = await LabDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId })
        .select('storageKey storageProvider fileName mimeType')
        .lean();
      if (!document) { res.status(404).json({ error: { code: 'LAB_DOCUMENT_NOT_FOUND', message: 'Lab document not found.' } }); return; }
      const pdf = await readLabPdf(document.storageKey, document.storageProvider);
      const safeFileName = document.fileName.replace(/[^a-zA-Z0-9._-]/g, '_');
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `inline; filename="${safeFileName}"`);
      res.setHeader('Content-Length', String(pdf.length));
      res.setHeader('Cache-Control', 'private, no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.send(pdf);
    } catch (error) { next(error); }
  },
);

protectedRouter.get(
  '/patients/:patientId/lab-documents',
  requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN', 'PATIENT'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      if (auth.principalType === 'PATIENT' && auth.patientId !== patientId) { res.status(403).json({ error: { code: 'PATIENT_SCOPE_FORBIDDEN', message: 'Patients can only view their own records.' } }); return; }
      const patient = auth.principalType === 'PATIENT'
        ? await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean()
        : await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      const documents = await LabDocument.find({ clinicOrganizationId: auth.organizationId, patientId })
        .select('_id source status fileName mimeType sizeBytes sha256 uploadedAt extractionStatus extractionVersion extractionWarningCode ocrEngine ocrEngineVersion ocrProcessedAt ocrWarningCode structuringStatus structuringError structuringVersion structuredAt structuredResultCount interpretationStatus interpretationError processingVersion processingStage processingAttempts safeLastErrorCode createdAt')
        .sort({ createdAt: -1 }).limit(100).lean();
      if (auth.principalType === 'PATIENT') {
        res.json({ data: documents.map((document) => ({ _id: document._id, fileName: document.fileName, mimeType: document.mimeType, uploadedAt: document.uploadedAt, createdAt: document.createdAt, status: document.status, extractionStatus: document.extractionStatus, interpretationStatus: document.interpretationStatus })) });
      } else res.json({ data: documents });
    } catch (error) { next(error); }
  },
);

protectedRouter.post(
  '/patients/:patientId/lab-documents/:documentId/retry',
  requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR', 'CLINICIAN'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const documentId = routeParam(req.params.documentId, 'documentId');
      const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      const parsed = z.object({ stage: z.enum(['OCR', 'AI_EXTRACTION', 'INTERPRETATION']).optional() }).safeParse(req.body ?? {});
      if (!parsed.success) { res.status(422).json({ error: { code: 'INVALID_RETRY_STAGE', message: 'Retry stage must be OCR, AI_EXTRACTION or INTERPRETATION.' } }); return; }
      const document = await LabDocument.findOne({ _id: documentId, patientId, clinicOrganizationId: auth.organizationId });
      if (!document) { res.status(404).json({ error: { code: 'LAB_DOCUMENT_NOT_FOUND', message: 'Lab document not found.' } }); return; }
      const stage = parsed.data.stage ?? (document.extractionStatus === 'FAILED' ? 'OCR' : 'AI_EXTRACTION');
      if (stage === 'OCR' && document.extractionStatus !== 'FAILED') {
        res.status(409).json({ error: { code: 'OCR_RETRY_NOT_ALLOWED', message: 'OCR can be retried only after an extraction failure.' } }); return;
      }
      if (stage === 'AI_EXTRACTION' && (document.extractionStatus !== 'COMPLETED' || !(document.structuringStatus === 'FAILED' || (document.structuringStatus === 'COMPLETED' && document.structuredResultCount === 0)))) {
        res.status(409).json({ error: { code: 'AI_RETRY_NOT_ALLOWED', message: 'AI extraction can be retried after OCR completes when structuring fails or finds no lab results.' } }); return;
      }
      if (stage === 'INTERPRETATION' && (document.extractionStatus !== 'COMPLETED' || document.structuringStatus !== 'COMPLETED' || document.interpretationStatus !== 'FAILED')) {
        res.status(409).json({ error: { code: 'INTERPRETATION_RETRY_NOT_ALLOWED', message: 'Interpretation can be retried only after extraction and structuring complete and interpretation fails.' } }); return;
      }
      const nextVersion = document.processingVersion + 1;
      const updated = await LabDocument.findOneAndUpdate(
        { _id: document._id, clinicOrganizationId: auth.organizationId, processingVersion: document.processingVersion, ...(stage === 'OCR' ? { extractionStatus: 'FAILED' } : stage === 'AI_EXTRACTION' ? { extractionStatus: 'COMPLETED', $or: [{ structuringStatus: 'FAILED' }, { structuringStatus: 'COMPLETED', structuredResultCount: 0 }] } : { extractionStatus: 'COMPLETED', structuringStatus: 'COMPLETED', interpretationStatus: 'FAILED' }) },
        { $set: { processingVersion: nextVersion, processingStage: stage, safeLastErrorCode: undefined, ...(stage === 'OCR' ? { extractionStatus: 'QUEUED', status: 'UPLOADED', extractionError: undefined, structuringStatus: 'NOT_STARTED', structuringError: undefined } : stage === 'AI_EXTRACTION' ? { structuringStatus: 'NOT_STARTED', structuringError: undefined, interpretationStatus: 'NOT_STARTED', interpretationError: undefined } : { interpretationStatus: 'NOT_STARTED', interpretationError: undefined }) } },
        { new: true },
      );
      if (!updated) { res.status(409).json({ error: { code: 'DOCUMENT_RETRY_CONFLICT', message: 'Document processing changed. Refresh and retry if needed.' } }); return; }
      try {
        const input = { documentId: String(updated._id), organizationId: String(updated.clinicOrganizationId), patientId: String(updated.patientId), apexcareOrganizationId: String(updated.apexcareOrganizationId), processingVersion: nextVersion };
        const jobId = stage === 'OCR' ? await scheduleLabDocumentExtraction(input) : stage === 'AI_EXTRACTION' ? await scheduleLabResultStructuring(input) : await scheduleLabInterpretation(input);
        res.status(202).json({ data: { documentId: String(updated._id), processingVersion: nextVersion, stage, jobId } });
      } catch {
        await LabDocument.updateOne({ _id: updated._id, processingVersion: nextVersion }, { $set: { ...(stage === 'OCR' ? { extractionStatus: 'FAILED', extractionError: 'LAB_EXTRACTION_QUEUE_UNAVAILABLE' } : stage === 'AI_EXTRACTION' ? { structuringStatus: 'FAILED', structuringError: 'LAB_STRUCTURING_QUEUE_UNAVAILABLE' } : { interpretationStatus: 'FAILED', interpretationError: 'LAB_INTERPRETATION_QUEUE_UNAVAILABLE' }), processingStage: 'FAILED', safeLastErrorCode: 'LAB_QUEUE_UNAVAILABLE' } });
        res.status(503).json({ error: { code: 'LAB_QUEUE_UNAVAILABLE', message: 'Document retry could not be queued. The original file is retained; try again later.' } });
      }
    } catch (error) { next(error); }
  },
);

protectedRouter.get(
  '/patients/:patientId/lab-documents/:documentId/results',
  requireRoles('CLINICIAN', 'PATIENT'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const documentId = routeParam(req.params.documentId, 'documentId');
      if (auth.principalType === 'PATIENT' && auth.patientId !== patientId) { res.status(403).json({ error: { code: 'PATIENT_SCOPE_FORBIDDEN', message: 'Patients can only view their own reports.' } }); return; }
      const patient = auth.principalType === 'PATIENT'
        ? await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean()
        : await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      const document = await LabDocument.findOne({ _id: documentId, clinicOrganizationId: auth.organizationId, patientId }).select('_id structuringStatus structuringError').lean();
      if (!document) { res.status(404).json({ error: { code: 'LAB_DOCUMENT_NOT_FOUND', message: 'Lab document not found.' } }); return; }
      const results = await LabResult.find({ organizationId: auth.organizationId, patientId, labDocumentId: documentId, reviewStatus: auth.principalType === 'PATIENT' ? 'VERIFIED' : { $ne: 'SUPERSEDED' } }).sort({ normalizedTestName: 1, createdAt: 1 }).lean();
      res.json({ data: { document: auth.principalType === 'PATIENT' ? { _id: document._id, structuringStatus: document.structuringStatus } : document, results } });
    } catch (error) { next(error); }
  },
);

protectedRouter.get(
  '/patients/:patientId/lab-documents/:documentId/interpretation',
  requireRoles('CLINICIAN', 'PATIENT'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const documentId = routeParam(req.params.documentId, 'documentId');
      if (auth.principalType === 'PATIENT' && auth.patientId !== patientId) { res.status(403).json({ error: { code: 'PATIENT_SCOPE_FORBIDDEN', message: 'Patients can only view their own reports.' } }); return; }
      const patient = auth.principalType === 'PATIENT'
        ? await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id').lean()
        : await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      const interpretation = await LabInterpretation.findOne({ organizationId: auth.organizationId, patientId, labDocumentId: documentId, ...(auth.principalType === 'PATIENT' ? { clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] }, patientApprovedSummary: { $exists: true, $ne: '' } } : {}) }).sort({ createdAt: -1 }).lean();
      if (!interpretation) { res.status(404).json({ error: { code: 'LAB_INTERPRETATION_NOT_FOUND', message: 'A clinician-approved patient explanation is not available yet.' } }); return; }
      res.json({ data: auth.principalType === 'PATIENT' ? { patientApprovedSummary: interpretation.patientApprovedSummary, clinicianReviewStatus: interpretation.clinicianReviewStatus, createdAt: interpretation.createdAt } : interpretation });
    } catch (error) { next(error); }
  },
);

protectedRouter.patch(
  '/patients/:patientId/lab-documents/:documentId/interpretation/review',
  requireRoles('CLINICIAN'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const patientId = routeParam(req.params.patientId, 'patientId');
      const documentId = routeParam(req.params.documentId, 'documentId');
      const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
      if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
      if (String(patient.assignedClinicianId) !== auth.userId) { res.status(403).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'Only the assigned clinician can review this interpretation.' } }); return; }
      const input = z.object({
        decision: z.enum(['APPROVED', 'MODIFIED', 'REJECTED']),
        clinicianApprovedSummary: z.string().trim().min(1).max(8000).optional(),
        patientApprovedSummary: z.string().trim().min(1).max(8000).optional(),
      }).safeParse(req.body);
      if (!input.success) { res.status(422).json({ error: { code: 'INVALID_INTERPRETATION_REVIEW', message: 'Invalid interpretation review.' } }); return; }
      if (input.data.decision === 'MODIFIED' && (!input.data.clinicianApprovedSummary || !input.data.patientApprovedSummary)) {
        res.status(422).json({ error: { code: 'MODIFIED_SUMMARIES_REQUIRED', message: 'Provide both the clinician summary and patient-friendly summary when modifying an interpretation.' } });
        return;
      }

      // Load the AI draft so an ordinary approval can publish the reviewed
      // patient-friendly summary even when the clinician did not edit it.
      const pendingInterpretation = await LabInterpretation.findOne({
        organizationId: auth.organizationId,
        patientId,
        labDocumentId: documentId,
        clinicianReviewStatus: 'PENDING',
      }).lean();
      if (!pendingInterpretation) {
        res.status(409).json({ error: { code: 'INTERPRETATION_ALREADY_REVIEWED', message: 'The interpretation has already been reviewed or does not exist.' } });
        return;
      }

      const reviewUpdate = input.data.decision === 'REJECTED'
        ? {
            $set: {
              clinicianReviewStatus: input.data.decision,
              clinicianReviewedByUserId: auth.userId,
              clinicianReviewedAt: new Date(),
            },
            // A rejected interpretation must never appear in the patient portal.
            $unset: { clinicianApprovedSummary: 1, patientApprovedSummary: 1 },
          }
        : {
            $set: {
              clinicianReviewStatus: input.data.decision,
              clinicianReviewedByUserId: auth.userId,
              clinicianReviewedAt: new Date(),
              clinicianApprovedSummary: input.data.clinicianApprovedSummary ?? pendingInterpretation.clinicianSummary,
              patientApprovedSummary: input.data.patientApprovedSummary ?? pendingInterpretation.patientSummary,
            },
          };
      const interpretation = await LabInterpretation.findOneAndUpdate(
        { _id: pendingInterpretation._id, organizationId: auth.organizationId, patientId, labDocumentId: documentId, clinicianReviewStatus: 'PENDING' },
        reviewUpdate,
        { new: true },
      ).lean();
      if (!interpretation) { res.status(409).json({ error: { code: 'INTERPRETATION_ALREADY_REVIEWED', message: 'The interpretation has already been reviewed or does not exist.' } }); return; }
      if (interpretation.clinicianReviewStatus === 'APPROVED' || interpretation.clinicianReviewStatus === 'MODIFIED') {
        await ensureLabClinicalSignals({ organizationId: auth.organizationId, patientId, interpretationId: String(interpretation._id) });
        await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId, event: 'LAB_RESULT_APPROVED' });
      }
      await LabOrder.updateMany(
        { organizationId: auth.organizationId, patientId, labDocumentId: documentId, status: 'RESULT_RECEIVED' },
        { $set: { status: interpretation.clinicianReviewStatus === 'REJECTED' ? 'FOLLOW_UP_REQUIRED' : 'REVIEWED', clinicianDisposition: interpretation.clinicianReviewStatus, clinicianReviewedByUserId: auth.userId, clinicianReviewedAt: new Date() } },
      );
      res.json({ data: interpretation });
    } catch (error) { next(error); }
  },
);

protectedRouter.get('/notifications', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const unreadOnly = req.query.unreadOnly === 'true';
    const limit = typeof req.query.limit === 'string' ? Number(req.query.limit) : 30;
    const recipient = auth.principalType === 'PATIENT' && auth.patientIdentityId ? { recipientPatientIdentityId: auth.patientIdentityId } : { recipientUserId: auth.userId };
    const result = await listNotifications({ organizationId: auth.organizationId, ...recipient, unreadOnly, limit });
    res.json({ data: result });
  } catch (error) { next(error); }
});

protectedRouter.patch('/notifications/:notificationId/read', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const recipient = auth.principalType === 'PATIENT' && auth.patientIdentityId ? { recipientPatientIdentityId: auth.patientIdentityId } : { recipientUserId: auth.userId };
    const notification = await markNotificationRead({ organizationId: auth.organizationId, ...recipient, notificationId: routeParam(req.params.notificationId, 'notificationId') });
    if (!notification) { res.status(404).json({ error: { code: 'NOTIFICATION_NOT_FOUND', message: 'Notification not found or already read.' } }); return; }
    res.json({ data: notification });
  } catch (error) { next(error); }
});

protectedRouter.patch('/notifications/read-all', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const auth = authContext(req);
    const recipient = auth.principalType === 'PATIENT' && auth.patientIdentityId ? { recipientPatientIdentityId: auth.patientIdentityId } : { recipientUserId: auth.userId };
    const modified = await markAllNotificationsRead({ organizationId: auth.organizationId, ...recipient });
    res.json({ data: { modified } });
  } catch (error) { next(error); }
});

protectedRouter.get('/care-queue/apexcare-referrals', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const referrals = await ApexCareReferral.find({ clinicOrganizationId: auth.organizationId, status: 'PENDING_STAFF' })
      .sort({ staffEscalatedAt: -1, referredAt: -1 }).limit(200).lean();
    res.json({ data: referrals });
  } catch (error) { next(error); }
});

protectedRouter.get(
  '/care-queue/new-diagnoses',
  requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);
      const referrals = await ApexCareReferral.find({
        clinicOrganizationId: auth.organizationId,
        status: 'PENDING_STAFF',
      })
        .sort({ referredAt: -1 })
        .limit(100)
        .lean();

      const patientIds = referrals.map((referral) => referral.patientId);
      const patients = await Patient.find({
        _id: { $in: patientIds },
        organizationId: auth.organizationId,
        status: 'ACTIVE',
      })
        .select('name medicalRecordNumber assignedClinicianId conditions enrollmentStatus createdAt')
        .lean();

      const patientMap = new Map(patients.map((patient) => [String(patient._id), patient]));
      const clinicianIds = patients.map((patient) => String(patient.assignedClinicianId));
      const clinicians = await User.find({
        _id: { $in: clinicianIds },
        organizationId: auth.organizationId,
        status: 'ACTIVE',
        roles: 'CLINICIAN',
      }).select('_id name').lean();
      const clinicianMap = new Map(clinicians.map((clinician) => [String(clinician._id), clinician.name]));

      const data = referrals
        .map((referral) => {
          const patient = patientMap.get(String(referral.patientId));
          if (!patient) return null;
          const condition = patient.conditions.find((item) => item.code === referral.condition && item.status !== 'INACTIVE');
          return {
            referralId: String(referral._id),
            patientId: String(patient._id),
            medicalRecordNumber: patient.medicalRecordNumber,
            patientName: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`,
            condition: referral.condition,
            diagnosedAt: condition?.diagnosedAt ?? null,
            referredAt: referral.referredAt,
            staffEscalationDueAt: referral.staffEscalationDueAt,
            staffEscalatedAt: referral.staffEscalatedAt ?? null,
            assignedClinicianId: String(patient.assignedClinicianId),
            assignedClinicianName: clinicianMap.get(String(patient.assignedClinicianId)) ?? null,
            enrollmentStatus: patient.enrollmentStatus,
          };
        })
        .filter((item): item is NonNullable<typeof item> => Boolean(item));

      res.json({ data });
    } catch (error) { next(error); }
  },
);

// ---------------------------------------------------------------------------
// Patient portal
// Patients are mapped to User.patientId. These routes intentionally expose
// only patient-safe data and never return source lab PDFs or clinician-only
// interpretation text.
// ---------------------------------------------------------------------------
