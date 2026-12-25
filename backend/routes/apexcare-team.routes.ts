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
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, scheduleNutritionPlanReview, schedulePrescriptionAnalysis, schedulePrescriptionVerification } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { generateHypertensionVisitAssist } from '../visit-assist.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate } from '../prescription-analysis.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, createPatientReviewReminderCommunication } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { ensureLabClinicalSignals, listClinicalSignals, reviewClinicalSignal } from '../clinical-signal.js';
import { readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlan, CarePlanDraft, NutritionPlan, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

import * as Common from './shared.js';

function boundedQueryLimit(value: unknown, fallback = 200) {
  const parsed = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? Math.max(1, Math.min(500, Math.floor(parsed))) : fallback;
}
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

protectedRouter.post('/apexcare/patients/:patientId/nutrition-plan', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_DIETITIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = z.object({
      remarks: z.string().trim().min(1).max(5000),
      assessmentData: z.record(z.unknown()).optional(),
      reviewReason: z.enum(['ROUTINE_90_DAY', 'CLINICIAN_REFERRAL']).default('ROUTINE_90_DAY'),
      referralCaseId: objectIdSchema.optional(),
    }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'INVALID_NUTRITION_PLAN', message: 'Provide dietitian notes and valid nutrition-plan details.', details: input.error.flatten() } }); return; }

    const patientId = routeParam(req.params.patientId, 'patientId');
    const enrollment = await ApexCareEnrollment.findOne({ patientId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    if (enrollment.coordinatorCallStatus !== 'CONTACTED') { res.status(409).json({ error: { code: 'COORDINATOR_CALL_REQUIRED', message: 'The coordinator must complete the patient contact before the dietitian records a nutrition plan.' } }); return; }
    const patient = await Patient.findOne({ _id: patientId, organizationId: enrollment.clinicOrganizationId, status: 'ACTIVE' }).select('name conditions').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }
    if (!patient.conditions.some((condition) => condition.code === 'HYPERTENSION' && condition.status !== 'INACTIVE')) {
      res.status(422).json({ error: { code: 'CONDITION_NOT_AVAILABLE', message: 'The nutrition-plan workflow currently supports hypertension enrollments only.' } }); return;
    }

    let referralCase = null;
    if (input.data.referralCaseId) {
      referralCase = await ServiceCase.findOne({
        _id: input.data.referralCaseId,
        patientId,
        clinicOrganizationId: enrollment.clinicOrganizationId,
        apexcareOrganizationId: auth.organizationId,
        service: 'DIETITIAN',
        status: { $in: ['ASSIGNED', 'SCHEDULED'] },
        assignedApexcareUserId: auth.userId,
      });
      if (!referralCase) { res.status(404).json({ error: { code: 'DIETITIAN_REFERRAL_NOT_FOUND', message: 'Assigned clinician referral was not found.' } }); return; }
    }

    let assessment = await DietitianAssessment.findOne({ apexCareEnrollmentId: enrollment._id, apexcareOrganizationId: auth.organizationId, patientId });
    if (assessment) {
      assessment.remarks = input.data.remarks;
      assessment.assessmentData = input.data.assessmentData;
      assessment.dietitianUserId = new mongoose.Types.ObjectId(auth.userId) as never;
      assessment.completedAt = new Date();
      await assessment.save();
    } else {
      assessment = await DietitianAssessment.create({
        patientId,
        clinicOrganizationId: enrollment.clinicOrganizationId,
        apexcareOrganizationId: auth.organizationId,
        apexCareEnrollmentId: enrollment._id,
        dietitianUserId: auth.userId,
        remarks: input.data.remarks,
        assessmentData: input.data.assessmentData,
      });
    }

    const activeCarePlan = await CarePlan.findOne({ organizationId: enrollment.clinicOrganizationId, patientId, condition: 'HYPERTENSION', status: 'ACTIVE' }).select('_id').lean();
    const previousPlans = await NutritionPlan.find({ enrollmentId: enrollment._id }).sort({ version: -1 }).limit(1).select('version').lean();
    const version = (previousPlans[0]?.version ?? 0) + 1;
    const reviewAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    const source = input.data.assessmentData || {};
    const value = (key: string) => typeof source[key] === 'string' ? String(source[key]).trim() : '';
    const nutritionPlan = await NutritionPlan.create({
      clinicOrganizationId: enrollment.clinicOrganizationId,
      apexcareOrganizationId: auth.organizationId,
      enrollmentId: enrollment._id,
      patientId,
      ...(activeCarePlan ? { carePlanId: activeCarePlan._id } : {}),
      sourceDietitianAssessmentId: assessment._id,
      ...(referralCase ? { referredByCaseId: referralCase._id } : {}),
      version,
      status: activeCarePlan ? 'ACTIVE' : 'READY',
      reviewReason: referralCase ? 'CLINICIAN_REFERRAL' : input.data.reviewReason,
      summary: input.data.remarks,
      dietaryPattern: value('dietaryPattern'),
      foodPreferences: value('foodPreferences'),
      allergiesOrIntolerances: value('allergiesOrIntolerances'),
      activityLevel: value('activityLevel'),
      nutritionGoals: value('nutritionGoals'),
      createdByUserId: auth.userId,
      nextReviewAt: reviewAt,
    });

    await NutritionPlan.updateMany({ enrollmentId: enrollment._id, _id: { $ne: nutritionPlan._id }, status: { $in: ['READY', 'ACTIVE'] } }, { $set: { status: 'SUPERSEDED' } });
    await ApexCareEnrollment.updateOne({ _id: enrollment._id, apexcareOrganizationId: auth.organizationId }, { $set: { dietitianAssessmentStatus: 'COMPLETED', nutritionPlanId: nutritionPlan._id } });
    if (referralCase) {
      referralCase.status = 'COMPLETED';
      referralCase.handoffSummary = 'Nutrition plan v' + version + ' recorded and linked to ' + (activeCarePlan ? 'the active care plan' : 'the next active care plan') + '.';
      await referralCase.save();
      await enqueueOutboxEvent({
        organizationId: String(enrollment.clinicOrganizationId),
        eventKey: `apexcare-service-case-completed:${referralCase._id}`,
        eventType: 'APEXCARE_SERVICE_CASE_COMPLETED',
        aggregateType: 'ServiceCase',
        aggregateId: String(referralCase._id),
        payload: { patientId, patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last || ''}`.trim(), recipientUserId: String(referralCase.requestedByUserId) },
      });
    }
    try { await scheduleNutritionPlanReview(String(nutritionPlan._id), reviewAt); }
    catch (error) { console.error('90-day nutrition review reminder could not be scheduled.', error); }

    res.status(201).json({ data: { assessment, nutritionPlan, carePlanAttached: Boolean(activeCarePlan) } });
  } catch (error) { next(error); }
});
protectedRouter.get('/apexcare/care-plan-review-queue', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const drafts = await CarePlanDraft.find({ status: { $in: ['GENERATED', 'CLINICIAN_REVIEW'] }, fallbackEligibleAt: { $lte: new Date() } }).sort({ fallbackEligibleAt: 1 }).limit(500).lean();
    const patientIds = drafts.map((draft) => draft.patientId);
    const enrollments = await ApexCareEnrollment.find({ patientId: { $in: patientIds }, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' })
      .select('patientId clinicOrganizationId').lean();
    const enrollmentByPatientId = new Map(enrollments.map((item) => [String(item.patientId), item]));
    const [patients, clinics] = enrollments.length ? await Promise.all([
      Patient.find({ $or: enrollments.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })), status: 'ACTIVE' })
        .select('_id organizationId name medicalRecordNumber').lean(),
      Organization.find({ _id: { $in: enrollments.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' })
        .select('_id name').lean(),
    ]) : [[], []];
    const patientByKey = new Map(patients.map((item) => [`${String(item.organizationId)}:${String(item._id)}`, item]));
    const clinicById = new Map(clinics.map((item) => [String(item._id), item]));
    const eligibleDrafts = drafts.filter((draft) => enrollmentByPatientId.has(String(draft.patientId))).slice(0, 200);
    res.json({ data: eligibleDrafts.map((draft) => {
      const enrollment = enrollmentByPatientId.get(String(draft.patientId));
      const patient = enrollment ? patientByKey.get(`${String(enrollment.clinicOrganizationId)}:${String(draft.patientId)}`) : null;
      const clinic = enrollment ? clinicById.get(String(enrollment.clinicOrganizationId)) : null;
      return {
        ...draft,
        patient: patient ? { _id: String(patient._id), name: patient.name, medicalRecordNumber: patient.medicalRecordNumber } : null,
        clinic: clinic ? { _id: String(clinic._id), name: clinic.name } : null,
      };
    }) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/patients/:patientId/hypertension/care-plan-drafts/:draftId/fallback-approve', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const draftId = routeParam(req.params.draftId, 'draftId');
    const enrollment = await ApexCareEnrollment.findOne({ patientId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const plan = await approveHypertensionCarePlanDraftAsApexCare(String(enrollment.clinicOrganizationId), patientId, draftId, auth.userId);
    if (!plan) { res.status(404).json({ error: { code: 'CARE_PLAN_DRAFT_NOT_FOUND', message: 'Care-plan draft not found or already processed.' } }); return; }
    if ('error' in plan) {
      const status = plan.error === 'CLINICIAN_REVIEW_WINDOW_ACTIVE' ? 409 : 422;
      res.status(status).json({ error: { code: plan.error, message: plan.error === 'CLINICIAN_REVIEW_WINDOW_ACTIVE' ? 'The clinic clinician review window has not expired.' : 'The care-plan draft could not be approved.' } }); return;
    }
    await Patient.updateOne({ _id: patientId, organizationId: enrollment.clinicOrganizationId }, { $set: { enrollmentStatus: 'ACTIVE_CARE' } });
    const reviewAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    const waitingPlans = await NutritionPlan.find({ clinicOrganizationId: enrollment.clinicOrganizationId, patientId, status: 'READY' }).select('_id').lean();
    await NutritionPlan.updateMany({ clinicOrganizationId: enrollment.clinicOrganizationId, patientId, status: 'READY' }, { $set: { status: 'ACTIVE', carePlanId: plan._id, nextReviewAt: reviewAt }, $unset: { reviewDueNotifiedAt: 1 } });
    await Promise.allSettled(waitingPlans.map((nutritionPlan) => scheduleNutritionPlanReview(String(nutritionPlan._id), reviewAt)));
    res.status(201).json({ data: plan });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/service-cases', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const filter: Record<string, unknown> = {};
    const limit = boundedQueryLimit(req.query.limit, 200);
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) { res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } }); return; }
      filter.clinicOrganizationId = new mongoose.Types.ObjectId(clinicId);
    }
    if (auth.roles.includes('APEXCARE_DIETITIAN')) filter.service = 'DIETITIAN';
    if (auth.roles.includes('APEXCARE_SPECIALIST')) filter.service = 'ENDOCRINOLOGY';
    if (!auth.roles.includes('APEXCARE_COORDINATOR') && !auth.roles.includes('APEXCARE_DIETITIAN') && !auth.roles.includes('APEXCARE_SPECIALIST')) {
      res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Apexcare role required.' } }); return;
    }
    const cases = await ServiceCase.find({
      ...filter,
      apexcareOrganizationId: auth.organizationId,
      ...(auth.roles.includes('APEXCARE_COORDINATOR') ? {} : { assignedApexcareUserId: auth.userId }),
    }).sort({ createdAt: -1 }).limit(limit).lean();
    const [clinics, patients] = cases.length ? await Promise.all([
      Organization.find({ _id: { $in: cases.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' }).select('name status').lean(),
      Patient.find({ $or: cases.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })), status: 'ACTIVE' }).select('name medicalRecordNumber').lean(),
    ]) : [[], []];
    const clinicById = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));
    const patientById = new Map(patients.map((patient) => [String(patient._id), patient]));
    res.json({ data: cases.map((item) => ({
      ...item,
      clinic: clinicById.get(String(item.clinicOrganizationId)) ? { _id: String(item.clinicOrganizationId), name: clinicById.get(String(item.clinicOrganizationId))!.name } : null,
      patient: patientById.get(String(item.patientId)) || null,
    })) });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/service-cases/:caseId', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const serviceCase = await ServiceCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId }).lean();
    if (!serviceCase) { res.status(404).json({ error: { code: 'SERVICE_CASE_NOT_FOUND', message: 'Service case not found.' } }); return; }
    const isCoordinator = auth.roles.includes('APEXCARE_COORDINATOR');
    const isAssigned = String(serviceCase.assignedApexcareUserId || '') === auth.userId;
    if (!isCoordinator && !isAssigned) { res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Only the assigned Apexcare provider can access this service case.' } }); return; }
    const patient = await Patient.findOne({ _id: serviceCase.patientId, organizationId: serviceCase.clinicOrganizationId, status: 'ACTIVE' })
      .select('name dateOfBirth sexAtBirth preferredLanguage conditions assignedClinicianId')
      .lean();
    res.json({ data: { serviceCase, patient } });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/service-cases/:caseId/assign', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const input = z.object({ assignedApexcareUserId: z.string().regex(/^[a-f\d]{24}$/i) }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'A valid Apexcare assignee is required.', details: input.error.flatten() } }); return; }
    const auth = authContext(req);
    const serviceCase = await ServiceCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId });
    if (!serviceCase) { res.status(404).json({ error: { code: 'SERVICE_CASE_NOT_FOUND', message: 'Service case not found.' } }); return; }
    const role = serviceCase.service === 'DIETITIAN' ? 'APEXCARE_DIETITIAN' : 'APEXCARE_SPECIALIST';
    const assignee = await User.exists({ _id: input.data.assignedApexcareUserId, organizationId: auth.organizationId, status: 'ACTIVE', roles: role });
    if (!assignee) { res.status(422).json({ error: { code: 'INVALID_APEXCARE_ASSIGNEE', message: 'The assignee is not an active Apexcare team member for this service.' } }); return; }
    serviceCase.assignedApexcareUserId = input.data.assignedApexcareUserId as any;
    serviceCase.status = 'ASSIGNED';
    await serviceCase.save();
    if (serviceCase.service === 'DIETITIAN') {
      const patient = await Patient.findOne({ _id: serviceCase.patientId, organizationId: serviceCase.clinicOrganizationId }).select('name').lean();
      await enqueueOutboxEvent({
        organizationId: auth.organizationId,
        eventKey: `apexcare-service-case-assigned:${serviceCase._id}:${input.data.assignedApexcareUserId}`,
        eventType: 'APEXCARE_SERVICE_CASE_ASSIGNED',
        aggregateType: 'ServiceCase',
        aggregateId: String(serviceCase._id),
        payload: { patientId: String(serviceCase.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), recipientUserId: input.data.assignedApexcareUserId, reason: serviceCase.reason },
      });
    }
    res.json({ data: serviceCase });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/service-cases/:caseId/status', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST'), async (req: Request, res, next) => {
  try {
    const input = z.object({ status: z.enum(['SCHEDULED', 'COMPLETED', 'CANCELLED']), handoffSummary: z.string().trim().max(5000).optional() }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid service-case status update.', details: input.error.flatten() } }); return; }
    const auth = authContext(req);
    const serviceCase = await ServiceCase.findOne({ _id: routeParam(req.params.caseId, 'caseId'), apexcareOrganizationId: auth.organizationId });
    if (!serviceCase) { res.status(404).json({ error: { code: 'SERVICE_CASE_NOT_FOUND', message: 'Service case not found.' } }); return; }
    const isCoordinator = auth.roles.includes('APEXCARE_COORDINATOR');
    const isAssigned = String(serviceCase.assignedApexcareUserId || '') === auth.userId;
    if (!isCoordinator && !isAssigned) { res.status(403).json({ error: { code: 'FORBIDDEN', message: 'Only the assigned Apexcare provider or coordinator can update this case.' } }); return; }
    serviceCase.status = input.data.status;
    if (input.data.handoffSummary !== undefined) serviceCase.handoffSummary = input.data.handoffSummary;
    await serviceCase.save();
    res.json({ data: serviceCase });
  } catch (error) { next(error); }
});

