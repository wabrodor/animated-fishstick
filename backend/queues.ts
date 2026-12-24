import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { env } from './config.js';


export const redisConnection = new Redis(env.REDIS_URL, {
  maxRetriesPerRequest: null,
});

export const reminderQueue = new Queue('apexcare-reminders', { connection: redisConnection });

export async function scheduleWhatsAppSend(communicationId: string): Promise<void> {
  await reminderQueue.add('whatsapp-send', { communicationId }, {
    jobId: `whatsapp-send-${communicationId}`, removeOnComplete: 1000, removeOnFail: 5000,
    attempts: 4, backoff: { type: 'exponential', delay: 5000 },
  });
}

export async function scheduleWhatsAppWebhookEvent(eventId: string): Promise<void> {
  await reminderQueue.add('whatsapp-webhook-event', { eventId }, {
    jobId: `whatsapp-webhook-${eventId}`, removeOnComplete: 1000, removeOnFail: 5000,
    attempts: 5, backoff: { type: 'exponential', delay: 2000 },
  });
}

export async function scheduleWhatsAppNoReplyCheck(reviewId: string, dueAt: Date): Promise<void> {
  await reminderQueue.add('whatsapp-no-reply-check', { reviewId }, {
    jobId: `whatsapp-no-reply-${reviewId}`, delay: Math.max(0, dueAt.getTime() - Date.now()),
    removeOnComplete: 1000, removeOnFail: 5000, attempts: 4, backoff: { type: 'exponential', delay: 5000 },
  });
}

export const aiCarePlanQueue = new Queue('apexcare-ai-care-plans', { connection: redisConnection });
export const prescriptionAnalysisQueue = new Queue('apexcare-prescription-analysis', { connection: redisConnection });
export const apexcareOperationalQueue = new Queue('apexcare-operational', { connection: redisConnection });
export const labProcessingQueue = new Queue('apexcare-lab-processing', { connection: redisConnection });

export async function scheduleCareTaskReminder(taskId: string, dueAt: Date, context?: { organizationId?: string; patientId?: string }): Promise<void> {
  const reminderAt = new Date(dueAt);
  reminderAt.setHours(reminderAt.getHours() - 24);
  const delay = Math.max(0, reminderAt.getTime() - Date.now());

  await reminderQueue.add(
    'care-task-due',
    { taskId, ...(context?.organizationId ? { organizationId: context.organizationId } : {}), ...(context?.patientId ? { patientId: context.patientId } : {}) },
    {
      delay,
      jobId: `care-task-${taskId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );

  if (context?.organizationId && context.patientId) {
    const overdueAt = new Date(dueAt.getTime() + 5 * 60 * 1000);
    try {
      await apexcareOperationalQueue.add(
        'patient-engagement-task-due',
        { taskId, organizationId: context.organizationId, patientId: context.patientId, dueAt: dueAt.toISOString() },
        {
          delay: Math.max(0, overdueAt.getTime() - Date.now()),
          jobId: `patient-engagement-task-due-${taskId}-${dueAt.getTime()}`,
          removeOnComplete: 1000,
          removeOnFail: 5000,
          attempts: 3,
          backoff: { type: 'exponential', delay: 5000 },
        },
      );
    } catch (error) {
      console.warn(JSON.stringify({ type: 'PATIENT_ENGAGEMENT_OVERDUE_JOB_ENQUEUE_FAILED', taskId, reason: error instanceof Error ? error.message : 'QUEUE_ERROR' }));
    }
  }
}

export async function scheduleHypertensionDraftGeneration(input: {
  patientId: string;
  clinicOrganizationId: string;
  apexcareOrganizationId: string;
  clinicianId: string;
  enrollmentId: string;
  assessmentId: string;
  attempt: number;
}): Promise<string> {
  const jobId = hypertensionDraftGenerationJobId(input);
  const job = await aiCarePlanQueue.add(
    'generate-hypertension-draft',
    input,
    {
      jobId,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
  return String(job.id);
}

export function hypertensionDraftGenerationJobId(input: { enrollmentId: string; assessmentId: string; attempt: number }) {
  return `hypertension-draft-${input.enrollmentId}-${input.assessmentId}-${input.attempt}`;
}

export async function scheduleReviewCarePlanAmendment(input: { organizationId: string; patientId: string; clinicianId: string; opdVisitId: string; assessment: string; planAdjustment: string }): Promise<string> {
  const job = await aiCarePlanQueue.add('generate-review-care-plan-amendment', input, {
    jobId: `review-care-plan-amendment-${input.opdVisitId}`,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 3,
    backoff: { type: 'exponential', delay: 3000 },
  });
  return String(job.id);
}

export async function scheduleNutritionPlanReview(planId: string, dueAt: Date): Promise<void> {
  const delay = Math.max(0, dueAt.getTime() - Date.now());
  await apexcareOperationalQueue.add('nutrition-plan-review-due', { planId }, {
    delay,
    jobId: `nutrition-plan-review-${planId}-${dueAt.getTime()}`,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
  });
}



export async function schedulePrescriptionAnalysis(documentId: string, processingVersion = 1): Promise<string> {
  const job = await prescriptionAnalysisQueue.add(
    'analyze-prescription-image',
    { documentId, processingVersion },
    {
      jobId: `prescription-analysis-${documentId}-${processingVersion}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  );
  return String(job.id);
}

export async function schedulePrescriptionVerification(documentId: string, draftId: string): Promise<string> {
  const job = await prescriptionAnalysisQueue.add(
    'verify-prescription-medications',
    { documentId, draftId },
    {
      jobId: `prescription-verification-${draftId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  );
  return String(job.id);
}


export async function scheduleApexCareReferralEscalation(referralId: string, dueAt: Date): Promise<void> {
  const delay = Math.max(0, dueAt.getTime() - Date.now());
  await apexcareOperationalQueue.add(
    'referral-staff-sla',
    { referralId },
    {
      delay,
      jobId: `apexcare-referral-sla-${referralId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
}

export async function scheduleCoordinatorCallSla(enrollmentId: string, dueAt: Date): Promise<void> {
  const delay = Math.max(0, dueAt.getTime() - Date.now());
  await apexcareOperationalQueue.add(
    'coordinator-call-sla',
    { enrollmentId },
    {
      delay,
      jobId: `apexcare-coordinator-sla-${enrollmentId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
}


export async function scheduleClinicalReviewSla(reviewCaseId: string, dueAt: Date): Promise<void> {
  const delay = Math.max(0, dueAt.getTime() - Date.now());
  await apexcareOperationalQueue.add(
    'clinical-review-sla',
    { reviewCaseId },
    {
      delay,
      jobId: `apexcare-clinical-review-sla-${reviewCaseId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
}

export async function scheduleOpdTriageAcknowledgementSla(visitId: string, dueAt: Date): Promise<void> {
  await apexcareOperationalQueue.add('opd-triage-ack-sla', { visitId }, {
    delay: Math.max(0, dueAt.getTime() - Date.now()),
    jobId: `opd-triage-ack-sla-${visitId}`,
    removeOnComplete: 1000,
    removeOnFail: 5000,
    attempts: 3,
    backoff: { type: 'exponential', delay: 2000 },
  });
}

export async function scheduleCarePlanReviewSla(draftId: string, dueAt: Date): Promise<void> {
  const delay = Math.max(0, dueAt.getTime() - Date.now());
  await apexcareOperationalQueue.add(
    'care-plan-review-sla',
    { draftId },
    {
      delay,
      jobId: `apexcare-care-plan-review-sla-${draftId}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
}


export async function scheduleCarePlanMilestone(input: {
  organizationId: string;
  patientId: string;
  executionId: string;
  milestoneId: string;
  day: number;
  offsetDays: number;
  milestoneKey: string;
  dueAt: Date;
}): Promise<string> {
  const jobId = `care-plan-milestone-${input.executionId}-${input.milestoneId}`;
  const delay = Math.max(0, input.dueAt.getTime() - Date.now());
  const job = await apexcareOperationalQueue.add(
    'care-plan-milestone-due',
    input,
    {
      delay,
      jobId,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 2000 },
    },
  );
  return String(job.id);
}


export async function scheduleLabDocumentExtraction(input: {
  documentId: string;
  organizationId: string;
  patientId: string;
  apexcareOrganizationId: string;
  processingVersion?: number;
}): Promise<string> {
  const processingVersion = input.processingVersion ?? 1;
  const job = await labProcessingQueue.add(
    'extract-lab-pdf',
    { ...input, processingVersion },
    {
      jobId: `lab-extraction-${input.documentId}-v${processingVersion}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  );
  return String(job.id);
}


export async function scheduleLabResultStructuring(input: { documentId: string; organizationId: string; patientId: string; apexcareOrganizationId: string; processingVersion?: number }): Promise<string> {
  const processingVersion = input.processingVersion ?? 1;
  const job = await labProcessingQueue.add(
    'structure-lab-results',
    { ...input, processingVersion },
    {
      jobId: `lab-structure-${input.documentId}-v${processingVersion}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  );
  return String(job.id);
}


export async function scheduleLabInterpretation(input: { documentId: string; organizationId: string; patientId: string; apexcareOrganizationId: string; processingVersion?: number }): Promise<string> {
  const processingVersion = input.processingVersion ?? 1;
  const job = await labProcessingQueue.add(
    'interpret-lab-results',
    { ...input, processingVersion },
    {
      jobId: `lab-interpretation-${input.documentId}-v${processingVersion}`,
      removeOnComplete: 1000,
      removeOnFail: 5000,
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
    },
  );
  return String(job.id);
}


/**
 * Coalesces repeated patient record updates into one patient-engagement refresh.
 * Events for the same patient within a five-minute bucket share a BullMQ job.
 */
export async function schedulePatientEngagementRefresh(input: {
  organizationId: string;
  patientId: string;
  event: 'VITALS_RECORDED' | 'CARE_TASK_UPDATED' | 'CARE_TASK_BECAME_OVERDUE' | 'LAB_RESULT_APPROVED' | 'APPOINTMENT_UPDATED' | 'CARE_PLAN_UPDATED';
}): Promise<void> {
  const bucket = Math.floor(Date.now() / (5 * 60 * 1000));
  const jobId = `patient-engagement-${input.patientId}-${bucket}`;
  try {
    await apexcareOperationalQueue.add(
      'patient-engagement-refresh',
      { ...input, bucket },
      {
        jobId,
        delay: 30_000,
        removeOnComplete: 1000,
        removeOnFail: 5000,
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      },
    );
  } catch (error) {
    // An AI refresh must never roll back or fail the underlying clinical workflow.
    console.warn(JSON.stringify({
      type: 'PATIENT_ENGAGEMENT_REFRESH_ENQUEUE_FAILED',
      patientId: input.patientId,
      event: input.event,
      reason: error instanceof Error ? error.message : 'QUEUE_ERROR',
    }));
  }
}
