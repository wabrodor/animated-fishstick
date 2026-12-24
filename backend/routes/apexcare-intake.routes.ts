import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { ensureCarePlanExecution, attachCarePlanTasksToExecution, getCarePlanExecution, getMilestoneDay, transitionCarePlanMilestone } from '../care-plan-execution.js';
import { createHash } from 'node:crypto';
import { Router, raw, type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import { env, whatsappConfig } from '../config.js';
import { issueAccessToken, requireOrganizationType, requireRoles, type AuthenticatedRequest } from '../auth.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead, createPatientAppNotification } from '../notifications.js';
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, hypertensionDraftGenerationJobId, schedulePrescriptionAnalysis, schedulePrescriptionVerification, scheduleWhatsAppSend } from '../queues.js';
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
import { buildMedicationReconciliation } from '../medication-reconciliation.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlan, CarePlanDraft, NutritionPlan, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, PatientMedicationDocument, PatientMedicationDocumentRequest, PatientPortalIdentity, WhatsAppOptOut, MedicationDraft, MedicationRecord, MedicationHistory, MedicineCatalogue, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

import * as Common from './shared.js';

const apexCareReferralFollowUpInputSchema = z.object({
  channel: z.enum(['PHONE', 'EMAIL', 'WHATSAPP', 'OTHER']),
  outcome: z.enum([
    'CONTACTED',
    'NO_RESPONSE',
    'LEFT_MESSAGE',
    'OTHER',
  ]),
  notes: z.string().trim().min(1).max(1500),
});


function boundedQueryLimit(value: unknown, fallback = 200) {
  const parsed = typeof value === 'string' ? Number(value) : Number.NaN;
  return Number.isFinite(parsed) ? Math.max(1, Math.min(500, Math.floor(parsed))) : fallback;
}
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;



protectedRouter.get('/apexcare/referrals', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const filter: Record<string, unknown> = { apexcareOrganizationId: auth.organizationId, status: 'PENDING_STAFF' };
    const limit = boundedQueryLimit(req.query.limit, 200);
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) { res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } }); return; }
      filter.clinicOrganizationId = new mongoose.Types.ObjectId(clinicId);
    }
    const referrals = await ApexCareReferral.find(filter).sort({ staffEscalatedAt: -1, referredAt: -1 }).limit(limit).lean();
const [clinics, patients] = referrals.length ? await Promise.all([
  Organization.find({
    _id: { $in: referrals.map((item) => item.clinicOrganizationId) },
    type: 'CLINIC',
  }).select('name status adminUserId').lean(),

  Patient.find({
    $or: referrals.map((item) => ({
      _id: item.patientId,
      organizationId: item.clinicOrganizationId,
    })),
    status: 'ACTIVE',
  }).select('name medicalRecordNumber phone').lean(),
]) : [[], []];

const clinicById = new Map(
  clinics.map((clinic) => [String(clinic._id), clinic]),
);

const patientById = new Map(
  patients.map((patient) => [String(patient._id), patient]),
);

const clinicIds = clinics.map((clinic) => clinic._id);

const contactUserIds = [
  ...referrals.map((item) => item.referredByUserId),
  ...clinics.map((clinic) => clinic.adminUserId).filter(Boolean),
];

const contactUsers = contactUserIds.length
  ? await User.find({
      _id: { $in: contactUserIds },
      organizationId: { $in: clinicIds },
      status: 'ACTIVE',
    }).select('name email organizationId').lean()
  : [];

const contactUserById = new Map(
  contactUsers.map((user) => [String(user._id), user]),
);

res.json({
  data: referrals.map((item) => {
    const clinic = clinicById.get(String(item.clinicOrganizationId));

    const referringClinician = contactUserById.get(
      String(item.referredByUserId),
    );

    const clinicAdmin = clinic?.adminUserId
      ? contactUserById.get(String(clinic.adminUserId))
      : undefined;

    const toContact = (
      user: typeof contactUsers[number] | undefined,
    ) => user
      ? { name: user.name, email: user.email }
      : null;

    return {
      ...item,

      clinic: clinic
        ? {
            _id: String(item.clinicOrganizationId),
            name: clinic.name,
          }
        : null,

      patient: patientById.get(String(item.patientId)) || null,

      clinicContacts: {
        referringClinician: toContact(referringClinician),
        clinicAdmin: toContact(clinicAdmin),
      },
    };
  }),
});
  } catch (error) { next(error); }
});

protectedRouter.post(
  '/apexcare/referrals/:referralId/follow-ups',
  requireOrganizationType('APEXCARE'),
  requireRoles('APEXCARE_COORDINATOR'),
  async (req: Request, res, next) => {
    try {
      const auth = authContext(req);

      const parsed = apexCareReferralFollowUpInputSchema.safeParse(
        req.body,
      );

      if (!parsed.success) {
        res.status(422).json({
          error: {
            code: 'VALIDATION_ERROR',
            message: 'Enter the contact method, outcome and a follow-up note.',
            details: parsed.error.flatten(),
          },
        });
        return;
      }

      const referral = await ApexCareReferral.findOne({
        _id: routeParam(req.params.referralId, 'referralId'),
        apexcareOrganizationId: auth.organizationId,
        status: 'PENDING_STAFF',
      });

      if (!referral) {
        res.status(404).json({
          error: {
            code: 'APEXCARE_REFERRAL_NOT_FOUND',
            message: 'Pending ApexCare referral not found.',
          },
        });
        return;
      }

      const actor = await User.findOne({
        _id: auth.userId,
        organizationId: auth.organizationId,
        status: 'ACTIVE',
      }).select('name').lean();

      if (!actor) {
        res.status(403).json({
          error: {
            code: 'COORDINATOR_NOT_FOUND',
            message: 'The signed-in coordinator could not be verified.',
          },
        });
        return;
      }

      referral.followUpHistory.push({
        ...parsed.data,
        createdByUserId: new mongoose.Types.ObjectId(auth.userId),
        createdByName: actor.name,
      });

      await referral.save();

      const savedFollowUp =
        referral.followUpHistory[
          referral.followUpHistory.length - 1
        ];

      res.status(201).json({
        data: savedFollowUp.toObject(),
      });
    } catch (error) {
      next(error);
    }
  },
);

protectedRouter.get('/apexcare/referrals/escalated', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const referrals = await ApexCareReferral.find({ apexcareOrganizationId: auth.organizationId, status: 'PENDING_STAFF', staffEscalatedAt: { $ne: null } })
      .sort({ staffEscalatedAt: 1 }).limit(200).lean();
    res.json({ data: referrals });
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/enrollments/:enrollmentId/coordinator-call', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(coordinatorCallSchema, req.body, res);
    if (!input) return;
    const enrollment = await ApexCareEnrollment.findOne({ _id: routeParam(req.params.enrollmentId, 'enrollmentId'), apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' });
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'ApexCare enrollment not found.' } }); return; }
    enrollment.coordinatorCallStatus = input.status;
    enrollment.coordinatorCalledAt = new Date();
    await enrollment.save();
    res.json({ data: enrollment });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/coordinator-queue', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    // Call outcome and history completion are independent workstreams. A CONTACTED
    // patient remains here until the coordinator submits the general history.
    const enrollmentFilter: Record<string, unknown> = {
      apexcareOrganizationId: auth.organizationId,
      status: 'ACTIVE',
      $or: [
        { coordinatorCallStatus: { $in: ['PENDING', 'ESCALATED', 'NO_ANSWER'] } },
        { generalHistoryStatus: { $in: ['NOT_STARTED', 'IN_PROGRESS'] } },
        { carePlanGenerationStatus: { $in: ['QUEUED', 'PROCESSING', 'FAILED'] } },
        // Include existing enrollments created before the history fields were added.
        { generalHistoryStatus: { $exists: false } },
        { returnedCarePlanDraftId: { $exists: true, $ne: null } },
      ],
    };
    if (typeof req.query.clinicId === 'string' && req.query.clinicId.trim()) {
      const clinicId = req.query.clinicId.trim();
      if (!mongoose.isValidObjectId(clinicId)) { res.status(422).json({ error: { code: 'INVALID_CLINIC_ID', message: 'A valid clinic filter is required.' } }); return; }
      enrollmentFilter.clinicOrganizationId = new mongoose.Types.ObjectId(clinicId);
    }
    const limit = boundedQueryLimit(req.query.limit, 200);
    const enrollments = await ApexCareEnrollment.find(enrollmentFilter).sort({ coordinatorCallDueAt: 1, createdAt: 1 }).limit(limit).lean();
    const [patients, returnedDrafts, clinics] = await Promise.all([
      Patient.find({ $or: enrollments.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })), status: 'ACTIVE' })
        .select('name phone preferredLanguage medicalRecordNumber').lean(),
      CarePlanDraft.find({ _id: { $in: enrollments.map((item) => item.returnedCarePlanDraftId).filter(Boolean) }, status: 'REJECTED' }).lean(),
      Organization.find({ _id: { $in: enrollments.map((item) => item.clinicOrganizationId) }, type: 'CLINIC' }).select('name status').lean(),
    ]);
    const patientById = new Map(patients.map((patient) => [String(patient._id), patient]));
    const clinicById = new Map(clinics.map((clinic) => [String(clinic._id), clinic]));
    const returnedDraftById = new Map(returnedDrafts.map((draft) => [String(draft._id), draft]));
    res.json({ data: enrollments.flatMap((enrollment) => {
      const patient = patientById.get(String(enrollment.patientId));
      if (!patient) return [];
      return [{
      ...enrollment,
      clinic: clinicById.get(String(enrollment.clinicOrganizationId)) ? { _id: String(enrollment.clinicOrganizationId), name: clinicById.get(String(enrollment.clinicOrganizationId))!.name } : null,
      patient,
      generalHistoryStatus: ['PENDING_REVIEW', 'COMPLETED', 'DECLINED'].includes(String(enrollment.generalHistoryStatus))
        ? 'RECORDED'
        : enrollment.generalHistoryStatus || 'NOT_STARTED',
      generalHistoryId: enrollment.generalHistoryId || null,
      returnedCarePlanDraft: enrollment.returnedCarePlanDraftId ? returnedDraftById.get(String(enrollment.returnedCarePlanDraftId)) || null : null,
      }];
    }) });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/dietitian-overview', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_DIETITIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const now = new Date();
    const [pendingAssessments, assignedReferrals, reviewsDue, activePlans] = await Promise.all([
      ApexCareEnrollment.countDocuments({
        apexcareOrganizationId: auth.organizationId,
        status: 'ACTIVE',
        coordinatorCallStatus: 'CONTACTED',
        dietitianAssessmentStatus: 'PENDING',
      }),
      ServiceCase.countDocuments({
        apexcareOrganizationId: auth.organizationId,
        service: 'DIETITIAN',
        assignedApexcareUserId: auth.userId,
        status: { $in: ['ASSIGNED', 'SCHEDULED'] },
      }),
      NutritionPlan.countDocuments({
        apexcareOrganizationId: auth.organizationId,
        status: 'ACTIVE',
        nextReviewAt: { $lte: now },
      }),
      NutritionPlan.countDocuments({
        apexcareOrganizationId: auth.organizationId,
        status: 'ACTIVE',
      }),
    ]);

    res.json({ data: { pendingAssessments, assignedReferrals, reviewsDue, activePlans } });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/dietitian-queue', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_DIETITIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const now = new Date();
    const [initialEnrollments, duePlans, dietitianCases] = await Promise.all([
      ApexCareEnrollment.find({
        apexcareOrganizationId: auth.organizationId,
        status: 'ACTIVE',
        coordinatorCallStatus: 'CONTACTED',
        dietitianAssessmentStatus: 'PENDING',
      }).select('_id patientId').sort({ enrolledAt: 1, createdAt: 1 }).limit(200).lean(),
      NutritionPlan.find({
        apexcareOrganizationId: auth.organizationId,
        status: 'ACTIVE',
        nextReviewAt: { $lte: now },
      }).select('enrollmentId').lean(),
      ServiceCase.find({
        apexcareOrganizationId: auth.organizationId,
        service: 'DIETITIAN',
        assignedApexcareUserId: auth.userId,
        status: { $in: ['ASSIGNED', 'SCHEDULED'] },
      }).sort({ createdAt: -1 }).limit(200).lean(),
    ]);

    const initialIds = initialEnrollments.map((item) => item._id);
    const reviewIds = duePlans.map((item) => item.enrollmentId);
    const referralPatientIds = dietitianCases.map((item) => item.patientId);
    const workClauses: Record<string, unknown>[] = [];
    if (initialIds.length) workClauses.push({ _id: { $in: initialIds } });
    if (reviewIds.length) workClauses.push({ _id: { $in: reviewIds } });
    if (referralPatientIds.length) workClauses.push({ patientId: { $in: referralPatientIds } });

    if (!workClauses.length) {
      res.json({ data: [] });
      return;
    }

    const enrollments = await ApexCareEnrollment.find({
      apexcareOrganizationId: auth.organizationId,
      status: 'ACTIVE',
      $or: workClauses,
    }).sort({ enrolledAt: 1, createdAt: 1 }).limit(200).lean();

    if (!enrollments.length) {
      res.json({ data: [] });
      return;
    }

    const enrollmentIds = enrollments.map((item) => item._id);
    const [patients, assessments, nutritionPlans] = await Promise.all([
      Patient.find({
        $or: enrollments.map((item) => ({ _id: item.patientId, organizationId: item.clinicOrganizationId })),
        status: 'ACTIVE',
      }).select('name conditions medicalRecordNumber phone').lean(),
      DietitianAssessment.find({
        apexcareOrganizationId: auth.organizationId,
        apexCareEnrollmentId: { $in: enrollmentIds },
      }).lean(),
      NutritionPlan.find({
        apexcareOrganizationId: auth.organizationId,
        enrollmentId: { $in: enrollmentIds },
        status: { $in: ['READY', 'ACTIVE'] },
      }).sort({ version: -1 }).lean(),
    ]);

    const patientsById = new Map(patients.map((item) => [String(item._id), item]));
    const assessmentsByEnrollment = new Map(assessments.map((item) => [String(item.apexCareEnrollmentId), item]));
    const nutritionByEnrollment = new Map<string, typeof nutritionPlans[number]>();
    for (const item of nutritionPlans) {
      if (!nutritionByEnrollment.has(String(item.enrollmentId))) nutritionByEnrollment.set(String(item.enrollmentId), item);
    }
    const casesByPatient = new Map<string, typeof dietitianCases>();
    for (const serviceCase of dietitianCases) {
      const key = String(serviceCase.patientId);
      casesByPatient.set(key, [...(casesByPatient.get(key) || []), serviceCase]);
    }
    const initialSet = new Set(initialIds.map(String));
    const reviewSet = new Set(reviewIds.map(String));

    res.json({ data: enrollments.flatMap((item) => {
      const patient = patientsById.get(String(item.patientId));
      if (!patient) return [];
      const referrals = casesByPatient.get(String(item.patientId)) || [];
      const workReasons = [
        ...(initialSet.has(String(item._id)) ? ['INITIAL_ASSESSMENT'] : []),
        ...(reviewSet.has(String(item._id)) ? ['REVIEW_DUE'] : []),
        ...(referrals.length ? ['CLINICIAN_REFERRAL'] : []),
      ];
      return [{
        ...item,
        patient,
        assessment: assessmentsByEnrollment.get(String(item._id)) || null,
        nutritionPlan: nutritionByEnrollment.get(String(item._id)) || null,
        dietitianReferrals: referrals,
        dietitianWorkReasons: workReasons,
      }];
    }) });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/dietitian-active-plans', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_DIETITIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const search = typeof req.query.search === 'string' ? req.query.search.trim().slice(0, 80) : '';
    const pageValue = Number(req.query.page ?? 1);
    const limitValue = Number(req.query.limit ?? 20);
    const page = Number.isFinite(pageValue) ? Math.max(1, Math.min(10000, Math.floor(pageValue))) : 1;
    const limit = Number.isFinite(limitValue) ? Math.max(1, Math.min(50, Math.floor(limitValue))) : 20;

    // Do not enumerate or return the active-plan population. Search must be explicit.
    if (search.length < 2) {
      res.json({ data: { data: [], pagination: { page, limit, total: 0, pages: 0 }, searchRequired: true } });
      return;
    }

    const escaped = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const matcher = new RegExp(escaped, 'i');
    const [result] = await NutritionPlan.aggregate([
      {
        $match: {
          apexcareOrganizationId: new mongoose.Types.ObjectId(auth.organizationId),
          status: 'ACTIVE',
        },
      },
      {
        $lookup: {
          from: Patient.collection.name,
          let: { planPatientId: '$patientId', planClinicOrganizationId: '$clinicOrganizationId' },
          pipeline: [
            {
              $match: {
                $expr: {
                  $and: [
                    { $eq: ['$_id', '$$planPatientId'] },
                    { $eq: ['$organizationId', '$$planClinicOrganizationId'] },
                    { $eq: ['$status', 'ACTIVE'] },
                  ],
                },
              },
            },
            { $project: { _id: 1, name: 1, phone: 1, medicalRecordNumber: 1, conditions: 1 } },
          ],
          as: 'patient',
        },
      },
      { $unwind: '$patient' },
      {
        $match: {
          $or: [
            { 'patient.name.first': matcher },
            { 'patient.name.last': matcher },
            { 'patient.phone': matcher },
            { 'patient.medicalRecordNumber': matcher },
          ],
        },
      },
      {
        $facet: {
          data: [
            { $sort: { 'patient.name.first': 1, nextReviewAt: 1, _id: 1 } },
            { $skip: (page - 1) * limit },
            { $limit: limit },
            {
              $project: {
                _id: 1,
                patientId: 1,
                enrollmentId: 1,
                carePlanId: 1,
                version: 1,
                status: 1,
                reviewReason: 1,
                summary: 1,
                dietaryPattern: 1,
                foodPreferences: 1,
                allergiesOrIntolerances: 1,
                activityLevel: 1,
                nutritionGoals: 1,
                nextReviewAt: 1,
                createdAt: 1,
                patient: 1,
              },
            },
          ],
          metadata: [{ $count: 'total' }],
        },
      },
    ]);
    const plans = result?.data || [];
    const total = result?.metadata?.[0]?.total || 0;
    res.json({
      data: {
        data: plans,
        pagination: { page, limit, total, pages: Math.ceil(total / limit) },
      },
    });
  } catch (error) { next(error); }
});



protectedRouter.post('/apexcare/enrollments/:enrollmentId/medication-document-requests', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const parsed = z.object({
      requestedTypes: z.array(z.enum(['CURRENT_PRESCRIPTION', 'PREVIOUS_PRESCRIPTION', 'MEDICINE_PACKAGING'])).min(1).max(3),
    }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: { code: 'INVALID_DOCUMENT_REQUEST', message: 'Choose at least one document type.' } }); return; }
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).select('patientId clinicOrganizationId').lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const patient = await Patient.findOne({ _id: enrollment.patientId, organizationId: enrollment.clinicOrganizationId, status: 'ACTIVE' })
      .select('name phone whatsapp preferredLanguage communicationPreferences whatsappConsent').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient record not found.' } }); return; }

    const activeRequest = await PatientMedicationDocumentRequest.findOne({
      patientId: enrollment.patientId, enrollmentId, status: { $in: ['REQUESTED', 'NOTIFIED'] },
    }).sort({ createdAt: -1 }).lean();
    if (activeRequest) { res.status(409).json({ error: { code: 'DOCUMENT_REQUEST_ALREADY_ACTIVE', message: 'An active medication document request already exists.', requestId: String(activeRequest._id), channel: activeRequest.channel } }); return; }

    // An activation ID is created when an invitation is issued, so its mere
    // presence does not prove that the patient activated the app. Require the
    // identity to be ACTIVE, activated, and phone-verified.
    const identity = await PatientPortalIdentity.findOne({
      patientId: enrollment.patientId, organizationId: enrollment.clinicOrganizationId,
      status: 'ACTIVE', activatedAt: { $exists: true }, phoneVerifiedAt: { $exists: true },
    }).select('_id activationId status activatedAt phoneVerifiedAt').lean();
    const appActivated = Boolean(identity?._id && identity.activationId && identity.activatedAt && identity.phoneVerifiedAt);
    const whatsappConsent = patient.communicationPreferences?.whatsappMessages === true
      && patient.whatsappConsent?.status === 'GRANTED'
      && patient.whatsappConsent?.purpose === 'CARE_REMINDERS';
    const whatsappTemplate = whatsappConfig.templates.byPurpose.MEDICATION_DOCUMENT_REQUEST;
    const whatsappTemplateAvailable = Boolean(whatsappTemplate?.en || whatsappTemplate?.ml);
    let channel: 'APP' | 'WHATSAPP' | 'MANUAL' = 'MANUAL';
    let channelReason = 'APP_NOT_ACTIVATED_AND_WHATSAPP_UNAVAILABLE';
    if (appActivated) {
      // App upload is available to an activated account even if routine app
      // notifications are disabled. The request is visible in the Medicine tab.
      channel = 'APP';
      channelReason = 'ACTIVE_PATIENT_APP';
    } else {
      const rawPhone = patient.whatsapp || patient.phone || '';
      const normalizedPhone = rawPhone.trim().replace(/[\s().-]/g, '');
      const validPhone = /^\+[1-9]\d{7,14}$/.test(normalizedPhone);
      const optedOut = validPhone ? await WhatsAppOptOut.exists({ phone: normalizedPhone }) : false;
      if (optedOut) channelReason = 'WHATSAPP_OPTED_OUT';
      else if (!whatsappConsent) channelReason = 'WHATSAPP_CONSENT_NOT_GRANTED';
      else if (!validPhone) channelReason = 'WHATSAPP_NUMBER_MISSING_OR_INVALID';
      else if (!whatsappConfig.enabled) channelReason = 'WHATSAPP_PROVIDER_DISABLED';
      else if (!whatsappTemplateAvailable) channelReason = 'WHATSAPP_TEMPLATE_NOT_CONFIGURED';
      else {
        channel = 'WHATSAPP';
        channelReason = 'WHATSAPP_FALLBACK';
      }
    }

    const request = await PatientMedicationDocumentRequest.create({
      organizationId: auth.organizationId, clinicOrganizationId: enrollment.clinicOrganizationId,
      patientId: enrollment.patientId, enrollmentId, requestedByUserId: auth.userId,
      requestedTypes: [...new Set(parsed.data.requestedTypes)], channel, channelReason,
      status: channel === 'MANUAL' ? 'MANUAL_FOLLOW_UP' : 'REQUESTED',
      ...(channel === 'MANUAL' ? { failureReason: channelReason } : {}),
    });

    if (channel === 'WHATSAPP') {
      const message = 'Your ApexCare care team has requested medication documents. Please upload them in the ApexCare app or contact your care team for help. Reply STOP to stop WhatsApp reminders.';
      const communication = await PatientCommunication.create({
        organizationId: enrollment.clinicOrganizationId, patientId: enrollment.patientId,
        purpose: 'MEDICATION_DOCUMENT_REQUEST', channel: 'WHATSAPP',
        language: patient.preferredLanguage || 'en', message, status: 'READY',
        idempotencyKey: `medication-document-request:${request._id}:whatsapp`,
        sentByUserId: auth.userId,
      });
      request.communicationId = communication._id;
      await request.save();
      await PatientMedicationDocumentRequest.updateOne({ _id: request._id }, { $set: { status: 'NOTIFIED' } });
      await scheduleWhatsAppSend(String(communication._id));
    } else if (channel === 'APP') {
      const communication = await PatientCommunication.create({
        organizationId: enrollment.clinicOrganizationId, patientId: enrollment.patientId,
        purpose: 'MEDICATION_DOCUMENT_REQUEST', channel: 'APP',
        language: patient.preferredLanguage || 'en',
        message: 'Your ApexCare care team has requested medication documents. Open the Medicine section to upload them.',
        status: 'DELIVERED',
        idempotencyKey: `medication-document-request:${request._id}:app`,
        sentByUserId: auth.userId, deliveredAt: new Date(),
      });
      request.communicationId = communication._id;
      await request.save();
      await createPatientAppNotification({
        organizationId: String(enrollment.clinicOrganizationId), patientId: String(enrollment.patientId),
        communicationId: String(communication._id), eventType: 'MEDICATION_DOCUMENT_REQUEST',
        title: 'Medication documents requested',
        body: 'Your care team has requested medication documents. Open the Medicine section to upload them.',
        href: '/medicine',
      });
      await PatientMedicationDocumentRequest.updateOne({ _id: request._id }, { $set: { status: 'NOTIFIED' } });
    }

    res.status(201).json({ data: { requestId: String(request._id), channel, channelReason, status: channel === 'MANUAL' ? 'MANUAL_FOLLOW_UP' : 'NOTIFIED', requestedTypes: request.requestedTypes } });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/enrollments/:enrollmentId/medication-documents', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).select('patientId clinicOrganizationId').lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const documents = await PatientMedicationDocument.find({
      patientId: enrollment.patientId,
      clinicOrganizationId: enrollment.clinicOrganizationId,
      apexcareOrganizationId: auth.organizationId,
    }).sort({ createdAt: -1 }).limit(50).select('-storageKey -storageProvider').lean();
    res.json({ data: documents });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/enrollments/:enrollmentId/medication-documents/:documentId/image', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).select('patientId clinicOrganizationId').lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const document = await PatientMedicationDocument.findOne({ _id: documentId, patientId: enrollment.patientId, clinicOrganizationId: enrollment.clinicOrganizationId, apexcareOrganizationId: auth.organizationId }).select('storageKey storageProvider mimeType fileName').lean();
    if (!document) { res.status(404).json({ error: { code: 'MEDICATION_DOCUMENT_NOT_FOUND', message: 'Medication document not found.' } }); return; }
    const image = await readPrescriptionImage(document.storageKey, document.storageProvider);
    res.setHeader('Content-Type', document.mimeType);
    res.setHeader('Content-Disposition', `inline; filename="${document.fileName.replace(/["\\r\\n]/g, '')}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(image);
  } catch (error) { next(error); }
});

protectedRouter.patch('/apexcare/enrollments/:enrollmentId/medication-documents/:documentId/review', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const parsed = z.object({
      status: z.enum(['REVIEWED', 'NEEDS_CLARIFICATION']),
      reviewNote: z.string().trim().max(500).optional(),
    }).strict().safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: { code: 'INVALID_DOCUMENT_REVIEW', message: 'Choose a review status.' } }); return; }
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const documentId = routeParam(req.params.documentId, 'documentId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).select('patientId clinicOrganizationId').lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const document = await PatientMedicationDocument.findOneAndUpdate(
      { _id: documentId, patientId: enrollment.patientId, clinicOrganizationId: enrollment.clinicOrganizationId, apexcareOrganizationId: auth.organizationId, status: { $in: ['PENDING_COORDINATOR_REVIEW', 'NEEDS_CLARIFICATION'] } },
      { $set: { status: parsed.data.status, reviewNote: parsed.data.reviewNote, reviewedByUserId: auth.userId, reviewedAt: new Date() } },
      { new: true },
    ).select('-storageKey -storageProvider').lean();
    if (!document) { res.status(409).json({ error: { code: 'MEDICATION_DOCUMENT_NOT_REVIEWABLE', message: 'This document is unavailable or has already been reviewed.' } }); return; }
    res.json({ data: document });
  } catch (error) { next(error); }
});

protectedRouter.get('/apexcare/enrollments/:enrollmentId/general-history', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).lean();
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    const history = await ApexCareGeneralHistory.findOne({ enrollmentId: enrollment._id, apexcareOrganizationId: auth.organizationId }).lean();
    if (!history) { res.json({ data: null }); return; }
    const legacyRecorded = ['PENDING_REVIEW', 'COMPLETED', 'DECLINED'].includes(String(history.status));
    res.json({ data: { ...history, status: legacyRecorded ? 'RECORDED' : history.status, recordedAt: history.recordedAt || history.submittedAt || null } });
  } catch (error) { next(error); }
});

/**
 * A doctor-level ApexCare coordinator confirms the catalogue identity of a
 * reported history entry. Similarity search is never accepted as confirmation:
 * this endpoint binds only an explicitly selected catalogue record and stores
 * an audit event on the immutable intake record.
 */
protectedRouter.patch('/apexcare/enrollments/:enrollmentId/general-history/medications/:entryIndex/catalogue-match', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const rawIndex = String(req.params.entryIndex ?? '');
    const entryIndex = Number(rawIndex);
    const catalogueId = typeof req.body?.catalogueId === 'string' ? req.body.catalogueId : '';
    if (!Number.isInteger(entryIndex) || entryIndex < 0 || entryIndex > 49 || !mongoose.isValidObjectId(catalogueId)) {
      res.status(422).json({ error: { code: 'INVALID_HISTORY_CATALOGUE_MATCH', message: 'A valid medication entry index and catalogueId are required.' } }); return;
    }
    const [enrollment, catalogue] = await Promise.all([
      ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' }).lean(),
      MedicineCatalogue.findById(catalogueId).select('sourceId brandName dosageForm releaseType ingredients discontinued').lean(),
    ]);
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }
    if (!catalogue || !catalogue.ingredients?.length || catalogue.discontinued) {
      res.status(422).json({ error: { code: 'CATALOGUE_PRODUCT_NOT_USABLE', message: 'Select a non-discontinued catalogue product with parsed active ingredients.' } }); return;
    }
    const history = await ApexCareGeneralHistory.findOne({ enrollmentId: enrollment._id, apexcareOrganizationId: auth.organizationId, status: 'RECORDED' });
    if (!history) { res.status(404).json({ error: { code: 'RECORDED_HISTORY_NOT_FOUND', message: 'Recorded medication history not found.' } }); return; }
    const entries = history.medicationEntries as any[];
    if (!entries?.[entryIndex]) { res.status(404).json({ error: { code: 'MEDICATION_HISTORY_ENTRY_NOT_FOUND', message: 'Medication history entry not found.' } }); return; }
    const ingredients = catalogue.ingredients.map((item: any) => ({
      sourceText: item.sourceText, ingredientName: item.ingredientName, normalizedIngredient: item.normalizedIngredient,
      ...(item.strengthValue !== undefined ? { strengthValue: item.strengthValue } : {}),
      ...(item.strengthUnit ? { strengthUnit: item.strengthUnit } : {}),
      ...(item.strengthText ? { strengthText: item.strengthText } : {}),
    }));
    const existingMatch = entries[entryIndex].catalogueMatch;
    if (existingMatch?.status === 'CONFIRMED' && String(existingMatch.medicineCatalogueId) === String(catalogue._id)) {
      res.json({ data: { entryIndex, catalogueMatch: { status: 'CONFIRMED', medicineCatalogueId: String(catalogue._id), brandName: catalogue.brandName, ingredients: existingMatch.ingredients ?? [] }, idempotentReplay: true } }); return;
    }
    entries[entryIndex].catalogueMatch = {
      status: 'CONFIRMED', medicineCatalogueId: catalogue._id, sourceId: catalogue.sourceId,
      brandName: catalogue.brandName, dosageForm: catalogue.dosageForm, releaseType: catalogue.releaseType,
      ingredients, confirmedByUserId: new mongoose.Types.ObjectId(auth.userId), confirmedAt: new Date(),
    };
    history.markModified('medicationEntries');
    history.lastUpdatedByUserId = new mongoose.Types.ObjectId(auth.userId);
    history.events.push({ eventType: 'MEDICATION_CATALOGUE_MATCH_CONFIRMED', actorUserId: new mongoose.Types.ObjectId(auth.userId), actorRole: 'APEXCARE_COORDINATOR', notes: `Confirmed catalogue identity for medication history entry ${entryIndex}.`, createdAt: new Date() } as never);
    await history.save();
    res.json({ data: { entryIndex, catalogueMatch: { status: 'CONFIRMED', medicineCatalogueId: String(catalogue._id), brandName: catalogue.brandName, dosageForm: catalogue.dosageForm ?? null, releaseType: catalogue.releaseType ?? null, ingredients }, message: 'Catalogue identity recorded. This confirms product identification only, not actual use or clinical safety.' } });
  } catch (error) { next(error); }
});

protectedRouter.put('/apexcare/enrollments/:enrollmentId/general-history', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(apexGeneralHistorySaveSchema, req.body, res);
    if (!input) return;
    const shouldRecord = input.record || input.submit === true;
    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE' });
    if (!enrollment) { res.status(404).json({ error: { code: 'APEXCARE_ENROLLMENT_NOT_FOUND', message: 'Active ApexCare enrollment not found.' } }); return; }

    let history = await ApexCareGeneralHistory.findOne({ enrollmentId: enrollment._id, apexcareOrganizationId: auth.organizationId });
    if (history && ['RECORDED', 'PENDING_REVIEW', 'COMPLETED', 'DECLINED'].includes(String(history.status))) {
      res.status(409).json({ error: { code: 'GENERAL_HISTORY_ALREADY_RECORDED', message: 'This history is already recorded and is read-only. Do not overwrite the original patient history.' } }); return;
    }

    const questionMap = new Map<string, (typeof APEX_GENERAL_HISTORY_QUESTIONS)[number]>(APEX_GENERAL_HISTORY_QUESTIONS.map((question) => [question.questionId, question]));
    const canonicalAnswers = input.answers.map((answer) => {
      const question = questionMap.get(answer.questionId)!;
      return { questionId: question.questionId, section: question.section, question: question.question, answer: answer.answer, details: answer.answer === 'YES' ? answer.details?.trim() || undefined : undefined };
    });
    const now = new Date();
    const nextStatus = shouldRecord ? 'RECORDED' : 'IN_PROGRESS';

    if (!history) {
      history = new ApexCareGeneralHistory({
        enrollmentId: enrollment._id,
        patientId: enrollment.patientId,
        clinicOrganizationId: enrollment.clinicOrganizationId,
        apexcareOrganizationId: enrollment.apexcareOrganizationId,
        status: nextStatus,
        questionnaireVersion: APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION,
        answers: canonicalAnswers,
        medicationEntries: input.medicationEntries,
        medicationHistoryCompleteness: input.medicationHistoryCompleteness ?? 'NOT_ASSESSED',
        allergyStatus: input.allergyStatus ?? 'NOT_ASSESSED',
        allergyEntries: input.allergyEntries,
        notes: input.notes,
        collectedByUserId: auth.userId,
        lastUpdatedByUserId: auth.userId,
        collectedAt: now,
        recordedAt: shouldRecord ? now : undefined,
        events: [],
      });
    } else {
      history.set('answers', canonicalAnswers);
      history.set('medicationEntries', input.medicationEntries);
      history.medicationHistoryCompleteness = input.medicationHistoryCompleteness ?? 'NOT_ASSESSED';
      history.allergyStatus = input.allergyStatus ?? 'NOT_ASSESSED';
      history.set('allergyEntries', input.allergyEntries);
      history.questionnaireVersion = APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION;
      history.notes = input.notes;
      history.lastUpdatedByUserId = new mongoose.Types.ObjectId(auth.userId);
      history.status = nextStatus;
      if (shouldRecord) { history.recordedAt = now; history.carePlanReturnReason = undefined; }
      if (!history.collectedAt) history.collectedAt = now;
    }
    history.events.push({
      eventType: shouldRecord ? 'RECORDED' : 'DRAFT_SAVED',
      actorUserId: new mongoose.Types.ObjectId(auth.userId),
      actorRole: 'APEXCARE_COORDINATOR',
      createdAt: now,
    } as never);

    try {
      await history.save();
    } catch (error) {
      if (isDuplicateKey(error)) { res.status(409).json({ error: { code: 'GENERAL_HISTORY_CONCURRENT_UPDATE', message: 'Another coordinator saved this history at the same time. Reload before continuing.' } }); return; }
      throw error;
    }

    enrollment.generalHistoryId = history._id;
    enrollment.generalHistoryStatus = nextStatus;
    enrollment.generalHistoryUpdatedAt = now;
    enrollment.generalHistoryRecordedAt = shouldRecord ? now : undefined;
    if (shouldRecord) {
      enrollment.coordinatorCallStatus = 'CONTACTED';
      enrollment.coordinatorCalledAt = now;
    }
    await enrollment.save();
    let medicationReconciliation: unknown = null;
    if (shouldRecord) {
      try {
        medicationReconciliation = await buildMedicationReconciliation(String(enrollment.patientId), String(enrollment.clinicOrganizationId));
      } catch (reconciliationError) {
        console.error(JSON.stringify({ type: 'MEDICATION_RECONCILIATION_BUILD_FAILED', patientId: String(enrollment.patientId), reason: reconciliationError instanceof Error ? reconciliationError.message : 'UNKNOWN' }));
      }
    }
    if (shouldRecord && ['NOT_STARTED', 'FAILED'].includes(enrollment.carePlanGenerationStatus)) {
      const clinician = await Patient.findOne({ _id: enrollment.patientId, organizationId: enrollment.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
      if (clinician?.assignedClinicianId) {
        const attempt = (enrollment.carePlanGenerationAttempt || 0) + 1;
        const jobId = hypertensionDraftGenerationJobId({ enrollmentId: String(enrollment._id), assessmentId: String(history._id), attempt });
        const claimed = await ApexCareEnrollment.findOneAndUpdate(
          { _id: enrollment._id, apexcareOrganizationId: auth.organizationId, generalHistoryStatus: 'RECORDED', carePlanGenerationStatus: enrollment.carePlanGenerationStatus },
          { $set: { carePlanGenerationStatus: 'QUEUED', carePlanGenerationAttempt: attempt, carePlanGenerationAssessmentId: history._id, carePlanGenerationJobId: jobId, carePlanGenerationError: null } },
          { new: true },
        ).lean();
        if (claimed) {
          try {
            await scheduleHypertensionDraftGeneration({ patientId: String(enrollment.patientId), clinicOrganizationId: String(enrollment.clinicOrganizationId), apexcareOrganizationId: auth.organizationId, clinicianId: String(clinician.assignedClinicianId), enrollmentId: String(enrollment._id), assessmentId: String(history._id), attempt });
          } catch {
            await ApexCareEnrollment.updateOne({ _id: enrollment._id, carePlanGenerationStatus: 'QUEUED', carePlanGenerationAttempt: attempt, carePlanGenerationJobId: jobId }, { $set: { carePlanGenerationStatus: 'FAILED', carePlanGenerationError: 'Unable to schedule draft generation.' } });
          }
        }
      } else {
        await ApexCareEnrollment.updateOne(
          { _id: enrollment._id, carePlanGenerationStatus: 'NOT_STARTED', generalHistoryStatus: 'RECORDED' },
          { $set: { carePlanGenerationStatus: 'FAILED', carePlanGenerationError: 'An active assigned clinic clinician is required before draft generation.' } },
        );
      }
    }
    res.json({ data: { ...history.toObject(), medicationReconciliation } });
  } catch (error) { next(error); }
});

protectedRouter.post('/apexcare/enrollments/:enrollmentId/care-plan-drafts/:draftId/revise', requireOrganizationType('APEXCARE'), requireRoles('APEXCARE_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const planSchema = z.object({
      summary: z.string().trim().min(1).max(2000),
      goals: z.array(z.object({ title: z.string().trim().min(1).max(180), target: z.string().max(120).optional(), unit: z.string().max(32).optional(), rationale: z.string().max(500).optional() })).max(10),
      tasks: z.array(z.object({ type: z.enum(['OPD_VISIT', 'VITALS', 'LAB', 'MEDICATION', 'DIETITIAN_SESSION', 'FOLLOW_UP']), title: z.string().trim().min(1).max(180), dueDay: z.number().int().min(0).max(90), rationale: z.string().max(500).optional() })).max(20),
      clinicalInterventionNeeded: z.boolean(),
      confidence: z.number().min(0).max(1),
      safetyNotes: z.array(z.string().trim().min(1).max(500)).max(10),
      coordinatorNotes: z.string().trim().min(3).max(2000),
    }).safeParse(req.body);
    if (!planSchema.success) { res.status(422).json({ error: { code: 'INVALID_CARE_PLAN_REVISION', message: 'Provide a revised care plan and notes for regeneration.', details: planSchema.error.flatten() } }); return; }

    const enrollmentId = routeParam(req.params.enrollmentId, 'enrollmentId');
    const draftId = routeParam(req.params.draftId, 'draftId');
    const enrollment = await ApexCareEnrollment.findOne({ _id: enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'ACTIVE', returnedCarePlanDraftId: draftId }).select('patientId clinicOrganizationId generalHistoryId carePlanGenerationAttempt').lean();
    if (!enrollment?.generalHistoryId) { res.status(404).json({ error: { code: 'RETURNED_CARE_PLAN_NOT_FOUND', message: 'This rejected plan is no longer waiting for coordinator revision.' } }); return; }
    const [draft, patient] = await Promise.all([
      CarePlanDraft.findOne({ _id: draftId, organizationId: enrollment.clinicOrganizationId, patientId: enrollment.patientId, condition: 'HYPERTENSION', status: 'REJECTED' }),
      Patient.findOne({ _id: enrollment.patientId, organizationId: enrollment.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean(),
    ]);
    if (!draft || !patient?.assignedClinicianId) { res.status(409).json({ error: { code: 'CARE_PLAN_REVISION_CONTEXT_INVALID', message: 'The rejected draft or assigned clinician is no longer available.' } }); return; }
    const history = await ApexCareGeneralHistory.findOne({ _id: enrollment.generalHistoryId, enrollmentId, apexcareOrganizationId: auth.organizationId, status: 'RECORDED' }).select('_id').lean();
    if (!history) { res.status(409).json({ error: { code: 'RECORDED_HISTORY_REQUIRED', message: 'A recorded coordinator history is required to regenerate this care plan.' } }); return; }

    draft.coordinatorRevisionPlan = {
      summary: planSchema.data.summary,
      goals: planSchema.data.goals,
      tasks: planSchema.data.tasks,
      clinicalInterventionNeeded: planSchema.data.clinicalInterventionNeeded,
      confidence: planSchema.data.confidence,
      safetyNotes: planSchema.data.safetyNotes,
    };
    draft.coordinatorRevisionNotes = planSchema.data.coordinatorNotes;
    await draft.save();
    const attempt = (enrollment.carePlanGenerationAttempt || 0) + 1;
    const jobId = hypertensionDraftGenerationJobId({ enrollmentId, assessmentId: String(history._id), attempt });
    const claimed = await ApexCareEnrollment.findOneAndUpdate(
      { _id: enrollmentId, returnedCarePlanDraftId: draftId, carePlanGenerationStatus: 'FAILED' },
      { $set: { carePlanGenerationStatus: 'QUEUED', carePlanGenerationAttempt: attempt, carePlanGenerationAssessmentId: history._id, carePlanGenerationJobId: jobId, carePlanGenerationError: null } },
      { new: true },
    ).lean();
    if (!claimed) { res.status(409).json({ error: { code: 'CARE_PLAN_REVISION_ALREADY_QUEUED', message: 'This plan is already being regenerated.' } }); return; }
    try {
      await scheduleHypertensionDraftGeneration({ patientId: String(enrollment.patientId), clinicOrganizationId: String(enrollment.clinicOrganizationId), apexcareOrganizationId: auth.organizationId, clinicianId: String(patient.assignedClinicianId), enrollmentId, assessmentId: String(history._id), attempt });
      res.status(202).json({ data: { status: 'QUEUED', jobId } });
    } catch {
      await ApexCareEnrollment.updateOne({ _id: enrollmentId, carePlanGenerationStatus: 'QUEUED', carePlanGenerationAttempt: attempt, carePlanGenerationJobId: jobId }, { $set: { carePlanGenerationStatus: 'FAILED', carePlanGenerationError: 'Unable to schedule care-plan regeneration.' } });
      res.status(503).json({ error: { code: 'CARE_PLAN_REGENERATION_UNAVAILABLE', message: 'The revised plan was saved, but regeneration could not be queued. Try again.' } });
    }
  } catch (error) { next(error); }
});

/**
 * Clinician-only read endpoint for Patient 360. It returns the latest recorded
 * coordinator-collected history for a patient in the caller's clinic. Drafts
 * remain private to the ApexCare coordinator until recorded.
 */
protectedRouter.get('/patients/:patientId/apexcare/general-history', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await findAccessiblePatient(patientId, auth.organizationId, auth.roles, auth.userId);
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient not found.' } }); return; }

    const history = await ApexCareGeneralHistory.findOne({
      patientId,
      clinicOrganizationId: auth.organizationId,
      status: { $in: ['RECORDED', 'PENDING_REVIEW', 'COMPLETED', 'DECLINED'] },
    })
      .select('_id patientId status questionnaireVersion answers medicationEntries medicationHistoryCompleteness allergyStatus allergyEntries notes collectedByUserId collectedAt recordedAt submittedAt createdAt updatedAt')
      .sort({ recordedAt: -1, submittedAt: -1, updatedAt: -1, createdAt: -1 })
      .lean();

    if (!history) { res.json({ data: null }); return; }
    const collector = history.collectedByUserId
      ? await User.findById(history.collectedByUserId).select('name').lean()
      : null;
    res.json({ data: {
      _id: history._id,
      patientId: history.patientId,
      status: 'RECORDED',
      source: 'APEXCARE_COORDINATOR',
      questionnaireVersion: history.questionnaireVersion,
      answers: history.answers,
      medicationEntries: history.medicationEntries ?? [],
      medicationHistoryCompleteness: history.medicationHistoryCompleteness ?? 'NOT_ASSESSED',
      allergyStatus: history.allergyStatus ?? 'NOT_ASSESSED',
      allergyEntries: history.allergyEntries ?? [],
      notes: history.notes,
      collectedAt: history.collectedAt,
      collectedByName: collector?.name || 'ApexCare coordinator',
      recordedAt: history.recordedAt || history.submittedAt || history.updatedAt || history.createdAt,
      updatedAt: history.updatedAt,
    } });
  } catch (error) { next(error); }
});

