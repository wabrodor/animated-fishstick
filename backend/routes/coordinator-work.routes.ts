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
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, schedulePrescriptionAnalysis, schedulePrescriptionVerification, schedulePatientEngagementRefresh } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { runCareCoordinationIntelligence } from '../ai-orchestrator.js';
import { generateHypertensionVisitAssist } from '../visit-assist.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate } from '../prescription-analysis.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, queuePatientCommunications } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { claimClinicalSignalFollowUp, recordClinicalSignalCoordinatorOutcome, releaseClinicalSignalFollowUp } from '../clinical-signal.js';
import { readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlan, CarePlanDraft, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

import * as Common from './shared.js';
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

// Coordinator APIs expose an operational view only. Never return signal identifiers,
// internal task keys, or signal-specific task titles in task mutation responses.
function serializeCoordinatorTask(task: unknown) {
  if (!task || typeof task !== 'object') return task;
  const { clinicalSignalId, taskKey, ...safeTask } = task as Record<string, unknown>;
  return clinicalSignalId
    ? { ...safeTask, title: 'Patient follow-up', requiresCoordinatorClaim: true }
    : safeTask;
}



protectedRouter.get('/patients/:patientId/ai-coordination-summary', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const result = await runCareCoordinationIntelligence({
      organizationId: auth.organizationId,
      patientId,
      requestedByUserId: auth.userId,
      triggerEvent: 'COORDINATOR_REQUESTED_PATIENT_CARE_SUMMARY',
      idempotencyKey: req.header('x-idempotency-key') ?? `coordination-${patientId}-${Math.floor(Date.now() / 60000)}`,
    });
    if (!result) {
      res.status(404).json({ error: { code: 'PATIENT_NOT_FOUND', message: 'Active hypertension patient not found.' } });
      return;
    }
    res.json({ data: result });
  } catch (error) { next(error); }
});

protectedRouter.get('/care-queue', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const now = new Date();
    await CareTask.updateMany(
      { organizationId: auth.organizationId, status: 'PENDING', dueAt: { $lt: now } },
      { $set: { status: 'OVERDUE' } },
    );
    const rawTasks = await CareTask.find({
      organizationId: auth.organizationId,
      status: { $in: ['OVERDUE', 'PENDING', 'SKIPPED'] },
    }).sort({ dueAt: 1 }).limit(200).lean();

    const patientIds = rawTasks.map((task) => String(task.patientId));
    const patients = await Patient.find({
      organizationId: auth.organizationId,
      _id: { $in: patientIds },
      status: 'ACTIVE',
    }).select('_id name medicalRecordNumber enrollmentStatus conditions assignedClinicianId phone whatsapp communicationPreferences').lean();
    const patientById = new Map(patients.map((patient) => [String(patient._id), patient]));
    const coordinatorIds = [...new Set(rawTasks.map((task) => task.assignedCoordinatorUserId).filter(Boolean).map(String))];
    const coordinatorUsers = coordinatorIds.length ? await User.find({ _id: { $in: coordinatorIds }, organizationId: auth.organizationId }).select('_id name').lean() : [];
    const coordinatorNameById = new Map(coordinatorUsers.map((user) => [String(user._id), user.name]));

    const tasks = rawTasks
      .map((task) => {
        const { clinicalSignalId, taskKey, ...coordinatorTask } = task;
        const requiresCoordinatorClaim = Boolean(clinicalSignalId);
        const patient = patientById.get(String(task.patientId));
        return {
          ...coordinatorTask,
          // Keep the signal relationship server-side. Coordinators receive only
          // an operational claim requirement, never a signal identifier or details.
          requiresCoordinatorClaim,
          title: requiresCoordinatorClaim ? 'Patient follow-up' : task.title,
          assignedCoordinatorUserId: task.assignedCoordinatorUserId ? String(task.assignedCoordinatorUserId) : null,
          assignedCoordinatorName: task.assignedCoordinatorUserId ? coordinatorNameById.get(String(task.assignedCoordinatorUserId)) ?? null : null,
          isClaimedByCurrentUser: Boolean(task.assignedCoordinatorUserId && String(task.assignedCoordinatorUserId) === auth.userId),
          priority: careTaskPriority(task, now),
          contactStatus: task.contactStatus ?? 'NOT_CONTACTED',
          lastContactedAt: task.lastContactedAt ?? null,
          contactNotes: task.contactNotes ?? null,
          patient: patient ? {
            _id: patient._id,
            name: patient.name,
            medicalRecordNumber: patient.medicalRecordNumber,
            enrollmentStatus: patient.enrollmentStatus,
            condition: patient.conditions?.[0]?.code ?? null,
            phone: patient.phone ?? null,
            whatsapp: patient.whatsapp ?? null,
            communicationPreferences: patient.communicationPreferences ?? { phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM' },
          } : null,
        };
      })
      .filter((task) => task.patient);

    const priorityRank = { HIGH: 0, MEDIUM: 1, LOW: 2 } as const;
    tasks.sort((a, b) => priorityRank[a.priority] - priorityRank[b.priority] || new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime());

    const reviewRows = await PatientReview.find({
      organizationId: auth.organizationId,
      status: { $in: ['OPEN', 'IN_PROGRESS'] },
    }).sort({ dueAt: 1 }).limit(100).lean();
    const reviewPatientIds = reviewRows.map((review) => String(review.patientId));
    const reviewPatients = await Patient.find({
      _id: { $in: reviewPatientIds },
      organizationId: auth.organizationId,
      status: 'ACTIVE',
    }).select('_id name medicalRecordNumber enrollmentStatus conditions phone whatsapp communicationPreferences').lean();
    const reviewPatientMap = new Map(reviewPatients.map((patient) => [String(patient._id), patient]));
    const reviews = reviewRows.map((review) => {
      const patient = reviewPatientMap.get(String(review.patientId));
      if (!patient) return null;
      const dueAt = new Date(review.dueAt);
      const hoursUntilDue = (dueAt.getTime() - now.getTime()) / (60 * 60 * 1000);
      return {
        ...review,
        priority: hoursUntilDue <= 24 ? 'HIGH' : hoursUntilDue <= 72 ? 'MEDIUM' : 'LOW',
        daysOverdue: dueAt.getTime() < now.getTime() ? Math.max(1, Math.ceil((now.getTime() - dueAt.getTime()) / 86400000)) : 0,
        patient: {
          _id: String(patient._id),
          name: `${patient.name?.first ?? ''}${patient.name?.last ? ` ${patient.name.last}` : ''}`.trim(),
          medicalRecordNumber: patient.medicalRecordNumber,
          enrollmentStatus: patient.enrollmentStatus,
          condition: patient.conditions?.[0]?.code ?? null,
          phone: patient.phone ?? null,
          whatsapp: patient.whatsapp ?? null,
          communicationPreferences: patient.communicationPreferences ?? { phoneCalls: false, whatsappMessages: false, appNotifications: false, updatedSource: 'SYSTEM' },
        },
      };
    }).filter(Boolean);

    const overdueVisits = tasks.filter((task) => task.type === 'OPD_VISIT' && task.status === 'OVERDUE');
    const incompleteLabs = tasks.filter((task) => task.type === 'LAB' && task.status !== 'COMPLETED');
    const missedCareTasks = tasks.filter((task) => task.status === 'OVERDUE' || task.status === 'SKIPPED');
    res.json({
      data: {
        canClaimCoordinatorFollowUps: auth.roles.includes('CLINIC_COORDINATOR'),
        counts: { overdueVisits: overdueVisits.length, incompleteLabs: incompleteLabs.length, missedCareTasks: missedCareTasks.length, pendingReviews: reviews.length },
        overdueVisits,
        incompleteLabs,
        missedCareTasks,
        tasks,
        reviews,
      },
    });
  } catch (error) { next(error); }
});

const carePlanCallbackAttemptSchema = z.object({
  outcome: z.enum(['REACHED', 'NO_ANSWER', 'LEFT_MESSAGE', 'RETRY_SCHEDULED', 'ESCALATED']),
  notes: z.string().trim().max(1000).optional(),
  nextAction: z.string().trim().min(1).max(500),
  nextActionDueAt: z.coerce.date().optional(),
});

protectedRouter.get('/coordinator/care-plan-callbacks', requireRoles('CLINIC_ADMIN', 'CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const drafts = await CarePlanDraft.find({ organizationId: auth.organizationId, status: { $in: ['GENERATED', 'CLINICIAN_REVIEW'] }, reviewCallbackStatus: { $in: ['OPEN', 'RETRY', 'ESCALATED'] } }).sort({ reviewCallbackCreatedAt: 1 }).limit(200).lean();
    const patients = await Patient.find({ organizationId: auth.organizationId, status: 'ACTIVE', _id: { $in: drafts.map((draft) => draft.patientId) } }).select('_id name medicalRecordNumber assignedClinicianId').lean();
    const byId = new Map(patients.map((patient) => [String(patient._id), patient]));
    res.json({ data: drafts.flatMap((draft) => {
      const patient = byId.get(String(draft.patientId));
      if (!patient) return [];
      const latestAttempt = draft.reviewCallbackAttempts?.at(-1);
      return [{ ...draft, patient, reason: 'Clinician care-plan review exceeded its configured SLA.', priority: 'HIGH', owner: 'CLINIC_COORDINATOR', dueAt: draft.reviewCallbackCreatedAt ?? draft.clinicianReviewDueAt, outcome: latestAttempt?.outcome ?? 'NOT_ATTEMPTED', nextAction: latestAttempt?.nextAction ?? 'Contact the clinic clinician and record the outcome.' }];
    }) });
  } catch (error) { next(error); }
});

protectedRouter.post('/coordinator/care-plan-callbacks/:draftId/attempts', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(carePlanCallbackAttemptSchema, req.body, res);
    if (!input) return;
    const draftId = routeParam(req.params.draftId, 'draftId');
    const draft = await CarePlanDraft.findOneAndUpdate(
      { _id: draftId, organizationId: auth.organizationId, status: { $in: ['GENERATED', 'CLINICIAN_REVIEW'] }, reviewCallbackStatus: { $in: ['OPEN', 'RETRY', 'ESCALATED'] } },
      { $set: { reviewCallbackStatus: input.outcome === 'ESCALATED' ? 'ESCALATED' : input.outcome === 'RETRY_SCHEDULED' || input.outcome === 'NO_ANSWER' ? 'RETRY' : 'OPEN' }, $push: { reviewCallbackAttempts: { attemptedAt: new Date(), attemptedByUserId: auth.userId, ...input } } },
      { new: true, runValidators: true },
    ).lean();
    if (!draft) { res.status(404).json({ error: { code: 'CARE_PLAN_CALLBACK_NOT_FOUND', message: 'An open callback for this patient was not found.' } }); return; }
    res.json({ data: draft });
  } catch (error) { next(error); }
});

const coordinatorFollowUpOutcomeSchema = z.object({
  outcome: z.enum(['REACHED', 'NO_ANSWER', 'APPOINTMENT_SCHEDULED', 'PATIENT_DECLINED', 'ESCALATED', 'OTHER']),
  notes: z.string().trim().max(1000).optional(),
});

protectedRouter.patch('/coordinator/tasks/:taskId/claim', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const taskId = routeParam(req.params.taskId, 'taskId');
    const result = await claimClinicalSignalFollowUp({ organizationId: auth.organizationId, taskId, coordinatorUserId: auth.userId });
    if ('errorCode' in result) {
      const status = result.errorCode === 'COORDINATOR_TASK_ALREADY_CLAIMED' ? 409 : 404;
      res.status(status).json({ error: { code: result.errorCode, message: result.errorCode === 'COORDINATOR_TASK_ALREADY_CLAIMED' ? 'Another coordinator has already claimed this follow-up.' : 'This follow-up is no longer available to claim.' } });
      return;
    }
    res.json({ data: serializeCoordinatorTask(result.task) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/tasks/:taskId/release', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const taskId = routeParam(req.params.taskId, 'taskId');
    const result = await releaseClinicalSignalFollowUp({ organizationId: auth.organizationId, taskId, coordinatorUserId: auth.userId });
    if ('errorCode' in result) { res.status(409).json({ error: { code: result.errorCode, message: 'Only the coordinator who claimed this follow-up can release it.' } }); return; }
    res.json({ data: serializeCoordinatorTask(result.task) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/tasks/:taskId/outcome', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const taskId = routeParam(req.params.taskId, 'taskId');
    const input = parseOrReply(coordinatorFollowUpOutcomeSchema, req.body, res);
    if (!input) return;
    const result = await recordClinicalSignalCoordinatorOutcome({ organizationId: auth.organizationId, taskId, coordinatorUserId: auth.userId, outcome: input.outcome, notes: input.notes });
    if ('errorCode' in result) { res.status(409).json({ error: { code: result.errorCode, message: 'Claim this follow-up before recording its outcome.' } }); return; }
    res.json({ data: serializeCoordinatorTask(result.task) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/tasks/:taskId/contact', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const taskId = routeParam(req.params.taskId, 'taskId');
    const input = parseOrReply(coordinatorReviewContactSchema, req.body, res);
    if (!input) return;
    const existingTask = await CareTask.findOne({ _id: taskId, organizationId: auth.organizationId, status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] } }).select('clinicalSignalId assignedCoordinatorUserId').lean();
    if (!existingTask) { res.status(404).json({ error: { code: 'COORDINATOR_TASK_NOT_FOUND', message: 'Task is not available for contact update.' } }); return; }
    if (existingTask.clinicalSignalId && String(existingTask.assignedCoordinatorUserId ?? '') !== auth.userId) { res.status(409).json({ error: { code: 'COORDINATOR_TASK_NOT_CLAIMED', message: 'Claim this follow-up before recording contact.' } }); return; }
    const task = await CareTask.findOneAndUpdate(
      { _id: taskId, organizationId: auth.organizationId, status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] }, ...(existingTask.clinicalSignalId ? { assignedCoordinatorUserId: auth.userId } : {}) },
      { $set: { contactStatus: input.outcome, lastContactedAt: new Date(), lastContactedByUserId: auth.userId, contactNotes: input.notes } },
      { new: true },
    ).lean();
    if (!task) { res.status(404).json({ error: { code: 'COORDINATOR_TASK_NOT_FOUND', message: 'Task is not available for contact update.' } }); return; }
    res.json({ data: serializeCoordinatorTask(task) });
  } catch (error) { next(error); }
});

protectedRouter.post('/coordinator/tasks/:taskId/message', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const taskId = routeParam(req.params.taskId, 'taskId');
    const task = await CareTask.findOne({ _id: taskId, organizationId: auth.organizationId, status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] } }).select('clinicalSignalId assignedCoordinatorUserId').lean();
    if (!task) { res.status(404).json({ error: { code: 'COORDINATOR_TASK_NOT_FOUND', message: 'Task is not available for messaging.' } }); return; }
    if (task.clinicalSignalId && String(task.assignedCoordinatorUserId ?? '') !== auth.userId) {
      res.status(409).json({ error: { code: 'COORDINATOR_TASK_NOT_CLAIMED', message: 'Claim this follow-up before sending a patient message.' } });
      return;
    }
    if (task.clinicalSignalId) {
      res.status(409).json({ error: { code: 'COORDINATOR_FOLLOW_UP_REMINDER_DISABLED', message: 'Use direct patient contact and record the outcome for this follow-up. Automated reminders are not enabled for this task.' } });
      return;
    }
    const communication = await createCareTaskReminderCommunication({ organizationId: auth.organizationId, taskId });
    if (!communication.length) { res.status(409).json({ error: { code: 'PATIENT_COMMUNICATION_NOT_AVAILABLE', message: 'No enabled communication channel is available for this patient.' } }); return; }
    await queuePatientCommunications(communication);
    await CareTask.updateOne({ _id: task._id, organizationId: auth.organizationId }, { $set: { contactStatus: 'MESSAGE_QUEUED', lastContactedAt: new Date(), lastContactedByUserId: auth.userId } });
    res.status(202).json({ data: communication.map((item) => item.communication), queued: true, idempotent: communication.every((item) => item.idempotent) });
  } catch (error) { next(error); }
});

protectedRouter.patch('/coordinator/tasks/:taskId', requireRoles('CLINIC_COORDINATOR'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(taskCompleteSchema, req.body, res);
    if (!input) return;
    const taskId = routeParam(req.params.taskId, 'taskId');
    const existingTask = await CareTask.findOne({
      _id: taskId,
      organizationId: auth.organizationId,
      status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] },
      type: { $in: ['FOLLOW_UP', 'VITALS'] },
    }).select('clinicalSignalId assignedCoordinatorUserId coordinatorOutcome').lean();
    if (!existingTask) {
      res.status(404).json({ error: { code: 'COORDINATOR_TASK_NOT_FOUND', message: 'This task is not available for coordinator completion.' } });
      return;
    }
    if (existingTask.clinicalSignalId && String(existingTask.assignedCoordinatorUserId ?? '') !== auth.userId) {
      res.status(409).json({ error: { code: 'COORDINATOR_TASK_NOT_CLAIMED', message: 'Claim this follow-up before completing it.' } });
      return;
    }
    if (existingTask.clinicalSignalId && !existingTask.coordinatorOutcome) {
      res.status(409).json({ error: { code: 'COORDINATOR_OUTCOME_REQUIRED', message: 'Record the contact outcome before completing this follow-up.' } });
      return;
    }
    const task = await CareTask.findOneAndUpdate(
      {
        _id: taskId,
        organizationId: auth.organizationId,
        status: { $in: ['PENDING', 'OVERDUE', 'SKIPPED'] },
        type: { $in: ['FOLLOW_UP', 'VITALS'] },
        ...(existingTask.clinicalSignalId ? { assignedCoordinatorUserId: auth.userId, coordinatorOutcome: { $exists: true } } : {}),
      },
      {
        $set: {
          status: input.status,
          ...(input.status === 'COMPLETED' ? { completedAt: new Date(), completedByUserId: auth.userId } : {}),
        },
      },
      { new: true },
    ).lean();
    if (!task) {
      res.status(404).json({ error: { code: 'COORDINATOR_TASK_NOT_FOUND', message: 'This task is not available for coordinator completion.' } });
      return;
    }
    await schedulePatientEngagementRefresh({ organizationId: auth.organizationId, patientId: String(task.patientId), event: 'CARE_TASK_UPDATED' });
    res.json({ data: serializeCoordinatorTask(task) });
  } catch (error) { next(error); }
});

