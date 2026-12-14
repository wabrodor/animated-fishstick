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
import { generatePatientReviewSummary, getPatientReviewSummary } from '../patient-review-ai.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate } from '../prescription-analysis.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, createPatientReviewReminderCommunication } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { ensureLabClinicalSignals, listClinicalSignals, reviewClinicalSignal } from '../clinical-signal.js';
import { readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, Appointment, CarePlan, CarePlanDraft, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, LabOrder, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

import * as Common from './shared.js';
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorReviewIntakeSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

protectedRouter.get('/patient/me', requireRoles('PATIENT'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const user = await User.findOne({ _id: auth.userId, organizationId: auth.organizationId, status: 'ACTIVE', roles: 'PATIENT' }).select('patientId name email').lean();
    if (!user?.patientId) { res.status(404).json({ error: { code: 'PATIENT_ACCOUNT_NOT_LINKED', message: 'This patient account is not linked to a patient record.' } }); return; }
    const patient = await Patient.findOne({ _id: user.patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient record not found.' } }); return; }
    res.json({ data: { patient, account: { id: String(user._id), name: user.name, email: user.email } } });
  } catch (error) { next(error); }
});

protectedRouter.get('/patient/care', requireRoles('PATIENT'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const user = await User.findOne({ _id: auth.userId, organizationId: auth.organizationId, status: 'ACTIVE', roles: 'PATIENT' }).select('patientId').lean();
    if (!user?.patientId) { res.status(404).json({ error: { code: 'PATIENT_ACCOUNT_NOT_LINKED', message: 'This patient account is not linked to a patient record.' } }); return; }
    const patientId = String(user.patientId);
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Patient record not found.' } }); return; }

    const now = new Date();
    await CareTask.updateMany({ organizationId: auth.organizationId, patientId, status: 'PENDING', dueAt: { $lt: now } }, { $set: { status: 'OVERDUE' } });

    const [plan, tasks, medicationsList, labSummaries, services] = await Promise.all([
      CarePlan.findOne({ organizationId: auth.organizationId, patientId, status: { $in: ['ACTIVE', 'PAUSED'] } }).sort({ startDate: -1 }).lean(),
      CareTask.find({ organizationId: auth.organizationId, patientId }).sort({ dueAt: 1 }).limit(100).lean(),
      MedicationRecord.find({ clinicOrganizationId: auth.organizationId, patientId, status: 'ACTIVE' }).sort({ startedAt: -1, createdAt: -1 }).lean(),
      LabInterpretation.find({ organizationId: auth.organizationId, patientId, clinicianReviewStatus: { $in: ['APPROVED', 'MODIFIED'] }, patientApprovedSummary: { $exists: true, $ne: '' } }).sort({ createdAt: -1 }).limit(20).select('labDocumentId patientApprovedSummary patientLanguage clinicianReviewStatus createdAt').lean(),
      ServiceCase.find({ clinicOrganizationId: auth.organizationId, patientId }).sort({ createdAt: -1 }).limit(20).lean(),
    ]);

    const pendingTasks = tasks.filter((task) => task.status === 'PENDING' || task.status === 'OVERDUE');
    const completedTasks = tasks.filter((task) => task.status === 'COMPLETED').length;
    const totalTasks = tasks.length;

    res.json({ data: { patient, plan, tasks, pendingTasks, completedTasks, totalTasks, medications: medicationsList, labSummaries, services } });
  } catch (error) { next(error); }
});

protectedRouter.patch('/patient/tasks/:taskId', requireRoles('PATIENT'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const user = await User.findOne({ _id: auth.userId, organizationId: auth.organizationId, status: 'ACTIVE', roles: 'PATIENT' }).select('patientId').lean();
    if (!user?.patientId) { res.status(404).json({ error: { code: 'PATIENT_ACCOUNT_NOT_LINKED', message: 'This patient account is not linked to a patient record.' } }); return; }
    const taskId = routeParam(req.params.taskId, 'taskId');
    const input = parseOrReply(taskCompleteSchema, req.body, res);
    if (!input) return;
    const task = await CareTask.findOneAndUpdate(
      { _id: taskId, organizationId: auth.organizationId, patientId: user.patientId, status: { $in: ['PENDING', 'OVERDUE'] } },
      { $set: { status: input.status, ...(input.status === 'COMPLETED' ? { completedAt: new Date() } : {}), completedByUserId: auth.userId } },
      { new: true },
    ).lean();
    if (!task) { res.status(404).json({ error: { code: 'PATIENT_TASK_NOT_FOUND', message: 'The task is not available for completion.' } }); return; }
    res.json({ data: task });
  } catch (error) { next(error); }
});

protectedRouter.get('/coordinator/lab-orders', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const orders = await LabOrder.find({ organizationId: auth.organizationId, status: { $in: ['ORDERED', 'AWAITING_RESULT'] } }).sort({ orderedAt: 1 }).limit(100).lean();
    const prescriptionFollowups = await PatientReview.find({ organizationId: auth.organizationId, reviewType: 'LAB_ONLY', workflowStage: { $in: ['FINAL_HANDOFF', 'LAB_FOLLOWUP', 'CLINICIAN_LAB_REVIEW'] }, status: { $in: ['OPEN', 'IN_PROGRESS'] }, opdVisitId: { $exists: true } }).select('_id patientId opdVisitId updatedAt').limit(100).lean();
    const patientIds = [...new Set(orders.map((order) => String(order.patientId)))];
    const followupPatientIds = [...new Set([...patientIds, ...prescriptionFollowups.map((review) => String(review.patientId))])];
    const encounterIds = [...orders.map((order) => order.opdVisitId).filter(Boolean), ...prescriptionFollowups.map((review) => review.opdVisitId).filter(Boolean)];
    const [patients, encounters] = await Promise.all([
      Patient.find({ _id: { $in: followupPatientIds }, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id name medicalRecordNumber conditions phone whatsapp').lean(),
      OpdVisit.find({ _id: { $in: encounterIds }, organizationId: auth.organizationId }).select('_id patientId visitAt reason assessment medicationChanged prescriptionDocumentId').lean(),
    ]);
    const patientMap = new Map(patients.map((patient) => [String(patient._id), patient]));
    const encounterMap = new Map(encounters.map((encounter) => [String(encounter._id), encounter]));
    const orderRows = orders.flatMap((order) => {
      const patient = patientMap.get(String(order.patientId));
      if (!patient) return [];
      return [{ ...order, _id: String(order._id), patientId: String(order.patientId), opdVisitId: order.opdVisitId ? String(order.opdVisitId) : undefined, patientReviewId: order.patientReviewId ? String(order.patientReviewId) : undefined, labDocumentId: order.labDocumentId ? String(order.labDocumentId) : undefined, followupKind: 'LAB' as const, patient: { _id: String(patient._id), name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(), medicalRecordNumber: patient.medicalRecordNumber, condition: patient.conditions.find((item) => item.status !== 'INACTIVE')?.code, phone: patient.phone, whatsapp: patient.whatsapp }, encounter: order.opdVisitId ? encounterMap.get(String(order.opdVisitId)) : undefined }];
    });
    const prescriptionRows = prescriptionFollowups.flatMap((review) => {
      const patient = patientMap.get(String(review.patientId));
      const encounter = review.opdVisitId ? encounterMap.get(String(review.opdVisitId)) : undefined;
      if (!patient || !encounter?.medicationChanged || encounter.prescriptionDocumentId) return [];
      return [{ _id: `prescription-${review._id}`, patientId: String(review.patientId), patientReviewId: String(review._id), opdVisitId: String(review.opdVisitId), orderedAt: review.updatedAt, tests: [], status: 'PRESCRIPTION_REQUIRED', followupKind: 'PRESCRIPTION' as const, patient: { _id: String(patient._id), name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(), medicalRecordNumber: patient.medicalRecordNumber, condition: patient.conditions.find((item) => item.status !== 'INACTIVE')?.code, phone: patient.phone, whatsapp: patient.whatsapp }, encounter }];
    });
    res.json({ data: [...orderRows, ...prescriptionRows] });
  } catch (error) { next(error); }
});

protectedRouter.get('/coordinator/reviews', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const requestedStatus = typeof req.query.status === 'string' ? req.query.status : 'OPEN';
    const status = ['OPEN', 'IN_PROGRESS', 'COMPLETED'].includes(requestedStatus) ? requestedStatus : 'OPEN';
    const statusFilter = status === 'OPEN' ? { $in: ['OPEN', 'IN_PROGRESS'] } : status;
    const now = new Date();

    const reviews = await PatientReview.find({
      organizationId: auth.organizationId,
      status: statusFilter,
    })
      .sort({ dueAt: 1, createdAt: 1 })
      .limit(100)
      .lean();

    const patientIds = reviews.map((review) => review.patientId);
    const milestoneIds = reviews.map((review) => review.milestoneId);
    const [patients, milestones, linkedVisits, reviewAppointments] = await Promise.all([
      Patient.find({
        _id: { $in: patientIds },
        organizationId: auth.organizationId,
        status: 'ACTIVE',
      })
        .select('_id name medicalRecordNumber enrollmentStatus assignedClinicianId conditions phone whatsapp preferredContactChannel')
        .lean(),
      CarePlanMilestone.find({
        _id: { $in: milestoneIds },
        organizationId: auth.organizationId,
      })
        .select('_id key day dueAt status reviewRequired')
        .lean(),
      OpdVisit.find({ _id: { $in: reviews.map((review) => review.opdVisitId).filter(Boolean) }, organizationId: auth.organizationId })
        .select('_id status outcome assessment planAdjustment orderedInvestigations otherInvestigation medicationChanged prescriptionDocumentId planUpdateDraftId carePlanGenerationStatus')
        .lean(),
      Appointment.find({ patientReviewId: { $in: reviews.map((review) => review._id) }, organizationId: auth.organizationId })
        .select('_id patientReviewId startsAt status')
        .lean(),
    ]);
    const reviewVitals = await VitalRecord.find({ _id: { $in: reviews.map((review) => review.vitalsRecordId).filter(Boolean) }, organizationId: auth.organizationId }).select('_id bloodPressure weightKg bloodSugar').lean();

    const patientMap = new Map(patients.map((patient) => [String(patient._id), patient]));
    const milestoneMap = new Map(milestones.map((milestone) => [String(milestone._id), milestone]));
    const visitMap = new Map(linkedVisits.map((visit) => [String(visit._id), visit]));
    const appointmentMap = new Map(reviewAppointments.map((appointment) => [String(appointment.patientReviewId), appointment]));
    const reviewVitalMap = new Map(reviewVitals.map((vital) => [String(vital._id), vital]));

    const data = reviews
      .map((review) => {
        const patient = patientMap.get(String(review.patientId));
        const milestone = milestoneMap.get(String(review.milestoneId));
        const linkedVisit = review.opdVisitId ? visitMap.get(String(review.opdVisitId)) : undefined;
        const appointment = appointmentMap.get(String(review._id));
        if (!patient || !milestone) return null;
        const hypertension = patient.conditions.find((condition) => condition.code === 'HYPERTENSION' && condition.status !== 'INACTIVE');
        const dueAt = new Date(review.dueAt);
        const hoursUntilDue = (dueAt.getTime() - now.getTime()) / (60 * 60 * 1000);
        const priority = hoursUntilDue <= 24 ? 'HIGH' : hoursUntilDue <= 72 ? 'MEDIUM' : 'LOW';
        const daysOverdue = dueAt.getTime() < now.getTime() ? Math.max(1, Math.ceil((now.getTime() - dueAt.getTime()) / 86400000)) : 0;
        return {
          ...review,
          ...(review.vitalsRecordId && reviewVitalMap.has(String(review.vitalsRecordId)) ? (() => { const vital = reviewVitalMap.get(String(review.vitalsRecordId))!; return { vitals: { bloodPressure: vital.bloodPressure ? { systolic: vital.bloodPressure.systolic, diastolic: vital.bloodPressure.diastolic } : undefined, weightKg: vital.weightKg, bloodSugar: vital.bloodSugar ? { value: vital.bloodSugar.value, unit: vital.bloodSugar.unit } : undefined } }; })() : {}),
          ...(appointment ? { appointmentId: String(appointment._id), appointmentStartsAt: appointment.startsAt, appointmentStatus: appointment.status } : {}),
          whatsappCallRequired: Boolean(review.contactStatus === 'MESSAGE_QUEUED' && review.whatsappReplyDeadlineAt && new Date(review.whatsappReplyDeadlineAt).getTime() <= now.getTime() && !review.whatsappReplyReceivedAt),
          ...(linkedVisit ? { opdVisitStatus: linkedVisit.status, opdVisitOutcome: linkedVisit.outcome, opdAssessment: linkedVisit.assessment, orderedInvestigations: linkedVisit.orderedInvestigations, otherInvestigation: linkedVisit.otherInvestigation, medicationChanged: linkedVisit.medicationChanged, prescriptionDocumentId: linkedVisit.prescriptionDocumentId ? String(linkedVisit.prescriptionDocumentId) : undefined, planUpdateDraftId: linkedVisit.planUpdateDraftId ? String(linkedVisit.planUpdateDraftId) : undefined, carePlanGenerationStatus: linkedVisit.carePlanGenerationStatus } : {}),
          priority,
          daysOverdue,
          milestone: {
            key: milestone.key,
            day: milestone.day,
            dueAt: milestone.dueAt,
            status: milestone.status,
          },
          patient: {
            _id: String(patient._id),
            name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(),
            medicalRecordNumber: patient.medicalRecordNumber,
            enrollmentStatus: patient.enrollmentStatus,
            condition: hypertension?.code ?? patient.conditions?.[0]?.code ?? null,
            phone: patient.phone ?? null,
            whatsapp: patient.whatsapp ?? null,
            preferredContactChannel: patient.preferredContactChannel ?? 'PHONE',
          },
        };
      })
      .filter(Boolean);

    res.json({ data });
  } catch (error) {
    next(error);
  }
});

protectedRouter.patch('/coordinator/reviews/:reviewId/intake', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const input = parseOrReply(coordinatorReviewIntakeSchema, req.body, res);
    if (!input) return;
    if (input.reviewType === 'CLINIC_REVIEW' && !input.vitals?.bloodPressure) { res.status(422).json({ error: { code: 'REVIEW_BP_REQUIRED', message: 'Record the blood pressure measured during this clinic visit.' } }); return; }
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, appointmentId: { $exists: true } });
    if (!review) { res.status(409).json({ error: { code: 'REVIEW_APPOINTMENT_REQUIRED', message: 'Book the patient-confirmed appointment before taking review intake.' } }); return; }
    const seen = new Set<string>();
    for (const answer of input.answers) {
      if (seen.has(answer.questionId)) { res.status(422).json({ error: { code: 'DUPLICATE_REVIEW_QUESTION', message: 'Review question IDs must be unique.' } }); return; }
      seen.add(answer.questionId);
    }
    if (input.answers.some((answer) => !answer.answer.trim())) { res.status(422).json({ error: { code: 'REVIEW_ANSWERS_REQUIRED', message: 'Answer every review question or record Unknown/Declined.' } }); return; }
    const vital = input.vitals ? await VitalRecord.create({ ...input.vitals, source: 'OPD', organizationId: auth.organizationId, patientId: review.patientId, recordedByUserId: auth.userId }) : null;
    review.reviewType = input.reviewType ?? 'CLINIC_REVIEW';
    review.questions = input.answers as never;
    review.answers = input.answers as never;
    if (vital) review.vitalsRecordId = vital._id;
    review.coordinatorIntakeAt = new Date();
    review.coordinatorIntakeByUserId = new mongoose.Types.ObjectId(auth.userId);
    review.status = 'IN_PROGRESS';
    review.workflowStage = input.reviewType === 'CLINIC_REVIEW' ? 'CLINICIAN_OPD' : 'LAB_FOLLOWUP';
    if (input.reviewType === 'CLINIC_REVIEW') review.clinicianHandoffAt = new Date();
    else review.clinicianHandoffAt = undefined;
    await review.save();
    if (input.reviewType === 'CLINIC_REVIEW') void generatePatientReviewSummary({ organizationId: auth.organizationId, patientId: String(review.patientId), reviewId: String(review._id) }).catch(() => console.error('Patient review summary generation failed.'));
    res.json({ data: review.toObject() });
  } catch (error) { next(error); }
});

protectedRouter.get('/clinician/patient-review-intakes', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patients = await Patient.find({ organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id name medicalRecordNumber conditions').lean();
    const patientIds = patients.map((patient) => patient._id);
    const reviews = await PatientReview.find({ organizationId: auth.organizationId, patientId: { $in: patientIds }, reviewType: 'CLINIC_REVIEW', clinicianHandoffAt: { $exists: true }, status: { $in: ['OPEN', 'IN_PROGRESS'] } }).sort({ clinicianHandoffAt: 1 }).limit(100).lean();
    const patientById = new Map(patients.map((patient) => [String(patient._id), patient]));
    const visits = await OpdVisit.find({ organizationId: auth.organizationId, patientId: { $in: patientIds }, _id: { $in: reviews.map((review) => review.opdVisitId).filter(Boolean) } }).select('_id patientId visitAt reason assessment status orderedInvestigations otherInvestigation planUpdateDraftId').sort({ visitAt: -1 }).lean();
    const vitals = await VitalRecord.find({ _id: { $in: reviews.map((review) => review.vitalsRecordId).filter(Boolean) }, organizationId: auth.organizationId }).select('_id bloodPressure weightKg bloodSugar').lean();
    const visitById = new Map(visits.map((visit) => [String(visit._id), visit]));
    const vitalById = new Map(vitals.map((vital) => [String(vital._id), vital]));
    const data = reviews.flatMap((review) => {
      const patient = patientById.get(String(review.patientId));
      if (!patient) return [];
      return [{
        _id: String(review._id), patientId: String(review.patientId), reviewType: review.reviewType,
        handedOffAt: review.clinicianHandoffAt, appointmentId: review.appointmentId ? String(review.appointmentId) : undefined, questions: review.questions, answers: review.answers,
        vitalsRecordId: review.vitalsRecordId ? String(review.vitalsRecordId) : undefined,
        vitals: review.vitalsRecordId && vitalById.has(String(review.vitalsRecordId)) ? (() => { const vital = vitalById.get(String(review.vitalsRecordId))!; return { bloodPressure: vital.bloodPressure ? { systolic: vital.bloodPressure.systolic, diastolic: vital.bloodPressure.diastolic } : undefined, weightKg: vital.weightKg, bloodSugar: vital.bloodSugar ? { value: vital.bloodSugar.value, unit: vital.bloodSugar.unit } : undefined }; })() : undefined,
        opdEncounter: review.opdVisitId ? visitById.get(String(review.opdVisitId)) : undefined,
        patient: { _id: String(patient._id), name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(), medicalRecordNumber: patient.medicalRecordNumber, condition: patient.conditions.find((item) => item.status !== 'INACTIVE')?.code },
      }];
    });
    res.json({ data: data.filter((item) => !item.opdEncounter || item.opdEncounter.status === 'OPEN') });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinician/patient-review-intakes/:reviewId/snapshot', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, clinicianHandoffAt: { $exists: true }, status: { $in: ['OPEN', 'IN_PROGRESS'] } }).select('patientId').lean();
    if (!review) { res.status(404).json({ error: { code: 'REVIEW_INTAKE_NOT_FOUND', message: 'Patient review intake not found.' } }); return; }
    const patient = await Patient.findOne({ _id: review.patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'This patient is not assigned to the clinician.' } }); return; }
    void generatePatientReviewSummary({ organizationId: auth.organizationId, patientId: String(review.patientId), reviewId: String(review._id) }).catch(() => console.error('Patient review snapshot generation failed.'));
    res.status(202).json({ data: { status: 'GENERATING' } });
  } catch (error) { next(error); }
});

protectedRouter.get('/clinician/patient-review-intakes/:reviewId/snapshot', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId }).select('patientId').lean();
    if (!review || !await Patient.exists({ _id: review.patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' })) { res.status(404).json({ error: { code: 'REVIEW_INTAKE_NOT_FOUND', message: 'Patient review intake not found.' } }); return; }
    const summary = await getPatientReviewSummary({ organizationId: auth.organizationId, patientId: String(review.patientId), reviewId });
    res.json({ data: summary });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinician/patient-review-intakes/:reviewId/complete', requireRoles('CLINICIAN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const input = z.object({
      decisionPath: z.enum(['AI_MEDICATION_SUGGESTION', 'APEXCARE_ESCALATION', 'MY_ASSESSMENT']),
      assessment: z.string().trim().min(3).max(5000),
      planAdjustment: z.string().trim().max(2000).optional(),
      medicationChanged: z.boolean().default(false),
      orderedInvestigations: z.array(z.enum(['LIPID_PROFILE', 'HBA1C', 'CBC', 'CRP', 'RFT', 'LFT', 'OTHER'])).max(7).default([]),
      otherInvestigation: z.string().trim().max(300).optional(),
      medicationChangeNotes: z.string().trim().max(2000).optional(),
      apexcareService: z.enum(['DIETITIAN', 'ENDOCRINOLOGY']).optional(),
      apexcareReason: z.string().trim().max(1000).optional(),
    }).superRefine((value, ctx) => {
      if (value.orderedInvestigations.includes('OTHER') && !value.otherInvestigation) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['otherInvestigation'], message: 'Name the other investigation.' });
      if (value.medicationChanged && !value.medicationChangeNotes?.trim()) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['medicationChangeNotes'], message: 'Explain the medication change for the coordinator handoff.' });
      if (value.decisionPath === 'APEXCARE_ESCALATION' && (!value.apexcareService || !value.apexcareReason?.trim())) ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['apexcareReason'], message: 'Select an ApexCare team and enter the reason for escalation.' });
    }).safeParse(req.body);
    if (!input.success) { res.status(422).json({ error: { code: 'INVALID_PATIENT_REVIEW_ASSESSMENT', message: 'Complete the clinical assessment and required handoff details.', details: input.error.flatten() } }); return; }

    const patientReview = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, reviewType: 'CLINIC_REVIEW', status: { $in: ['OPEN', 'IN_PROGRESS'] }, clinicianHandoffAt: { $exists: true }, coordinatorIntakeAt: { $exists: true }, opdVisitId: { $exists: false } });
    if (!patientReview) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_NOT_READY', message: 'This patient review is no longer waiting for clinician assessment.' } }); return; }
    const patient = await Patient.findOne({ _id: patientReview.patientId, organizationId: auth.organizationId, assignedClinicianId: auth.userId, status: 'ACTIVE' }).select('_id name assignedClinicianId').lean();
    if (!patient) { res.status(404).json({ error: { code: 'PATIENT_NOT_ASSIGNED', message: 'This patient is not assigned to the current clinician.' } }); return; }
    const appointment = patientReview.appointmentId ? await Appointment.findOne({ _id: patientReview.appointmentId, patientId: patient._id, organizationId: auth.organizationId, clinicianId: auth.userId, status: { $in: ['SCHEDULED', 'NEEDS_RESCHEDULE'] } }).select('_id careTaskId').lean() : null;
    if (!appointment) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_APPOINTMENT_REQUIRED', message: 'The confirmed appointment for this review is unavailable.' } }); return; }
    if (input.data.orderedInvestigations.includes('OTHER') && !input.data.otherInvestigation?.trim()) { res.status(422).json({ error: { code: 'OTHER_LAB_TEST_REQUIRED', message: 'Name the other laboratory test.' } }); return; }
    let apexcareOrganizationForEscalation: Awaited<ReturnType<typeof findApexCareOrganization>> = null;
    if (input.data.decisionPath === 'APEXCARE_ESCALATION') {
      apexcareOrganizationForEscalation = await findApexCareOrganization();
      const enrollment = apexcareOrganizationForEscalation ? await ApexCareEnrollment.findOne({ patientId: patient._id, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: apexcareOrganizationForEscalation._id, status: 'ACTIVE' }).select('_id').lean() : null;
      if (!apexcareOrganizationForEscalation || !enrollment) { res.status(409).json({ error: { code: 'APEXCARE_ENROLLMENT_REQUIRED', message: 'ApexCare escalation requires an active ApexCare enrollment.' } }); return; }
    }

    const now = new Date();
    const hasCoordinatorFollowup = input.data.orderedInvestigations.length > 0 || input.data.medicationChanged || Boolean(input.data.planAdjustment?.trim());
    const visit = await OpdVisit.create({
      organizationId: auth.organizationId,
      patientId: patient._id,
      appointmentId: appointment._id,
      visitAt: now,
      recordedByUserId: auth.userId,
      clinicianId: auth.userId,
      status: input.data.planAdjustment?.trim() ? 'PLAN_UPDATE_REQUESTED' : 'COMPLETED',
      reason: 'Scheduled patient review',
      ...(patientReview.vitalsRecordId ? { vitalsRecordId: patientReview.vitalsRecordId } : {}),
      coordinatorIntakeAnswers: patientReview.answers,
      assessment: input.data.assessment,
      outcome: input.data.planAdjustment?.trim() ? 'PLAN_UPDATE_REQUIRED' : 'NO_PLAN_CHANGE',
      planAdjustment: input.data.planAdjustment?.trim(),
      chronicPlanChangeConfirmed: Boolean(input.data.planAdjustment?.trim()),
      clinicianDecisionPath: input.data.decisionPath,
      medicationChanged: input.data.medicationChanged,
      medicationChangeNotes: input.data.medicationChangeNotes,
      orderedInvestigations: input.data.orderedInvestigations,
      otherInvestigation: input.data.otherInvestigation,
      clinicianReviewedAt: now,
    });

    let labOrder = null;
    if (input.data.orderedInvestigations.length) {
      labOrder = await LabOrder.create({ organizationId: auth.organizationId, patientId: patient._id, opdVisitId: visit._id, patientReviewId: patientReview._id, orderedByUserId: auth.userId, orderedAt: now, tests: input.data.orderedInvestigations, otherTest: input.data.otherInvestigation, status: 'ORDERED' });
      visit.labOrderIds = [labOrder._id];
      await visit.save();
    }

    if (input.data.decisionPath === 'APEXCARE_ESCALATION') {
      const apexcareOrganization = apexcareOrganizationForEscalation!;
      const serviceCase = await ServiceCase.create({ organizationId: auth.organizationId, clinicOrganizationId: auth.organizationId, apexcareOrganizationId: apexcareOrganization._id, patientId: patient._id, sourceOpdVisitId: visit._id, requestedByUserId: auth.userId, service: input.data.apexcareService, status: 'REQUESTED', reason: input.data.apexcareReason, handoffSummary: input.data.assessment });
      await enqueueOutboxEvent({ organizationId: String(apexcareOrganization._id), eventKey: `apexcare-service-case-requested:${serviceCase._id}`, eventType: 'APEXCARE_SERVICE_CASE_REQUESTED', aggregateType: 'ServiceCase', aggregateId: String(serviceCase._id), payload: { patientId: String(patient._id), patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last ?? ''}`.trim(), reason: serviceCase.reason } });
    }

    patientReview.opdVisitId = visit._id;
    patientReview.clinicianDecisionPath = input.data.decisionPath;
    patientReview.clinicianFollowupAt = now;
    patientReview.startedAt ??= now;
    patientReview.status = 'IN_PROGRESS';
    if (hasCoordinatorFollowup) {
      patientReview.reviewType = 'LAB_ONLY';
      patientReview.workflowStage = input.data.orderedInvestigations.length ? 'LAB_FOLLOWUP' : 'FINAL_HANDOFF';
      patientReview.clinicianHandoffAt = undefined;
      if (labOrder) patientReview.labOrderId = labOrder._id;
    } else {
      patientReview.workflowStage = 'COMPLETED';
    }
    await patientReview.save();
    if (!hasCoordinatorFollowup) await completePatientReview({ organizationId: auth.organizationId, patientId: String(patient._id), reviewId, actorUserId: auth.userId });
    const updatedAppointment = await Appointment.findOneAndUpdate({ _id: appointment._id, organizationId: auth.organizationId }, { $set: { status: 'COMPLETED', statusUpdatedByUserId: auth.userId, statusUpdatedAt: now } }).select('careTaskId').lean();
    if (updatedAppointment?.careTaskId) await CareTask.updateOne({ _id: updatedAppointment.careTaskId, status: 'PENDING' }, { $set: { status: 'COMPLETED', completedAt: now, completedByUserId: auth.userId } });
    res.status(201).json({ data: { reviewId, opdVisitId: String(visit._id), coordinatorFollowupRequired: hasCoordinatorFollowup, labOrderId: labOrder ? String(labOrder._id) : undefined } });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/reviews/:reviewId/contact', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const input = parseOrReply(coordinatorReviewContactSchema, req.body, res);
    if (!input) return;
    if (input.outcome === 'CONTACTED' && input.channel === 'WHATSAPP') { res.status(422).json({ error: { code: 'WHATSAPP_REPLY_VERIFICATION_REQUIRED', message: 'Record the patient’s WhatsApp reply and confirmed appointment date in the reply verification step.' } }); return; }
    const now = new Date();
    const contactFilter: Record<string, unknown> = { _id: reviewId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] } };
    if (input.channel === 'PHONE') {
      contactFilter.$or = [
        { contactStatus: { $ne: 'MESSAGE_QUEUED' } },
        { contactStatus: 'MESSAGE_QUEUED', whatsappReplyDeadlineAt: { $lte: now } },
        { contactStatus: 'MESSAGE_QUEUED', whatsappReplyReceivedAt: { $exists: true } },
      ];
    }
    const review = await PatientReview.findOneAndUpdate(
      contactFilter,
      {
        $set: {
          contactStatus: input.outcome,
          lastContactedAt: now,
          lastContactedByUserId: auth.userId,
          contactNotes: input.notes,
          status: 'IN_PROGRESS',
        },
        ...(input.outcome === 'CONTACTED' && input.channel === 'PHONE' ? { $unset: { whatsappReplyDeadlineAt: 1 } } : {}),
      },
      { new: true },
    ).lean();
    if (!review) { res.status(404).json({ error: { code: 'PATIENT_REVIEW_NOT_OPEN', message: 'Patient review is not open for contact update.' } }); return; }
    res.json({ data: review });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/reviews/:reviewId/whatsapp-reply', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const parsed = z.object({ appointmentStartsAt: z.string().datetime({ offset: true }) }).safeParse(req.body);
    if (!parsed.success) { res.status(422).json({ error: { code: 'WHATSAPP_APPOINTMENT_DATE_REQUIRED', message: 'Enter the appointment date and time the patient confirmed by WhatsApp.' } }); return; }
    const startsAt = new Date(parsed.data.appointmentStartsAt);
    if (startsAt.getTime() <= Date.now() || startsAt.getTime() % (30 * 60 * 1000) !== 0) { res.status(422).json({ error: { code: 'INVALID_APPOINTMENT_SLOT', message: 'Choose the future 30-minute appointment slot the patient confirmed.' } }); return; }
    const review = await PatientReview.findOneAndUpdate(
      { _id: reviewId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, contactStatus: 'MESSAGE_QUEUED', appointmentId: { $exists: false }, opdVisitId: { $exists: false } },
      { $set: { whatsappReplyReceivedAt: new Date(), whatsappReplyAppointmentAt: startsAt } },
      { new: true },
    ).lean();
    if (!review) { res.status(409).json({ error: { code: 'WHATSAPP_REPLY_NOT_EXPECTED', message: 'This review is no longer waiting for a WhatsApp reply.' } }); return; }
    res.json({ data: review });
  } catch (error) { next(error); }
});

protectedRouter.post('/coordinator/reviews/:reviewId/message', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] } }).lean();
    if (!review) { res.status(404).json({ error: { code: 'PATIENT_REVIEW_NOT_OPEN', message: 'Patient review is not open for messaging.' } }); return; }
    const execution = await CarePlan.findOne({ _id: review.carePlanId, organizationId: auth.organizationId, patientId: review.patientId, status: 'ACTIVE' }).select('condition').lean();
    if (!execution) { res.status(404).json({ error: { code: 'CARE_PLAN_NOT_FOUND', message: 'Care plan context not found.' } }); return; }
    const communication = await createPatientReviewReminderCommunication({
      organizationId: auth.organizationId,
      patientId: String(review.patientId),
      reviewId: String(review._id),
      carePlanId: String(review.carePlanId),
      dueAt: review.dueAt,
      condition: execution.condition,
    });
    if (!communication) { res.status(409).json({ error: { code: 'PATIENT_COMMUNICATION_NOT_AVAILABLE', message: 'Patient communication consent is not available or the patient cannot be contacted through the configured channel.' } }); return; }
    res.status(202).json({ data: communication.communication, prepared: true, idempotent: communication.idempotent });
  } catch (error) { next(error); }
});

protectedRouter.post('/coordinator/reviews/:reviewId/message-sent', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const reviewId = routeParam(req.params.reviewId, 'reviewId');
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: auth.organizationId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, appointmentId: { $exists: false }, opdVisitId: { $exists: false } });
    if (!review) { res.status(409).json({ error: { code: 'PATIENT_REVIEW_NOT_WAITING_FOR_MESSAGE', message: 'This review is no longer waiting for a patient message.' } }); return; }
    const communication = await PatientCommunication.findOne({ organizationId: auth.organizationId, patientId: review.patientId, purpose: 'PATIENT_REVIEW_REMINDER', idempotencyKey: `patient-review-reminder:${review._id}:v1` });
    if (!communication) { res.status(404).json({ error: { code: 'PATIENT_REVIEW_MESSAGE_NOT_PREPARED', message: 'Prepare the patient message before recording it as sent.' } }); return; }
    const now = new Date();
    communication.status = 'SENT';
    communication.sentAt = now;
    communication.sentByUserId = new mongoose.Types.ObjectId(auth.userId);
    await communication.save();
    review.contactStatus = 'MESSAGE_QUEUED';
    review.lastContactedAt = now;
    review.lastContactedByUserId = new mongoose.Types.ObjectId(auth.userId);
    review.status = 'IN_PROGRESS';
    review.whatsappReplyDeadlineAt = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    review.whatsappReplyReceivedAt = undefined;
    review.whatsappReplyAppointmentAt = undefined;
    await review.save();
    res.json({ data: review.toObject() });
  } catch (error) { next(error); }
});

