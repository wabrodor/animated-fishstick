import { LabDocument, OutboxEvent, PatientReview, CarePlan } from './models.js';
import { scheduleCarePlanMilestone, scheduleCareTaskReminder, scheduleLabDocumentExtraction, scheduleLabResultStructuring, scheduleLabInterpretation } from './queues.js';
import { claimOutboxEvent, markOutboxFailed, markOutboxPublished, OUTBOX_PROCESSING_LEASE_MS } from './outbox.js';
import { createCarePlanActivationCommunication, createPatientReviewReminderCommunication, queuePatientCommunications } from './patient-communication.js';

const NOTIFICATION_ONLY_OUTBOX_EVENTS = new Set([
  'PATIENT_REFERRAL_CREATED',
  'APEXCARE_PATIENT_ENROLLED',
  'CARE_PLAN_DRAFT_REJECTED',
  'CARE_PLAN_DRAFT_READY',
  'APEXCARE_SERVICE_CASE_REQUESTED',
  'APEXCARE_SERVICE_CASE_ASSIGNED',
  'APEXCARE_SERVICE_CASE_COMPLETED',
  'APEXCARE_EXPERT_OPINION_REQUESTED',
  'APEXCARE_EXPERT_OPINION_RETURNED',
  'NUTRITION_PLAN_REVIEW_DUE',
  'PRESCRIPTION_UPLOADED',
  'PRESCRIPTION_OCR_COMPLETED',
  'CLINICAL_REVIEW_OPENED',
  'CLINICAL_REVIEW_DECIDED',
  'PRESCRIPTION_REUPLOAD_REQUESTED',
  'CLINICAL_REVIEW_ESCALATED_TO_APEXCARE',
  'MEDICINE_CATALOGUE_RESEARCH_REQUESTED',
  'MEDICINE_CATALOGUE_RESEARCH_PUBLISHED',
  'MEDICINE_CATALOGUE_RESEARCH_REJECTED',
  'PATIENT_REVIEW_READY',
  'PATIENT_REVIEW_WHATSAPP_NO_REPLY',
  'OPD_TRIAGE_ACTION_REQUIRED',
  'OPD_TRIAGE_BACKUP_ESCALATION',
  'COORDINATOR_ESCALATION_OPENED',
]);

export async function dispatchOutboxEvent(event: { eventType: string; payload: Record<string, unknown> }): Promise<string> {
  if (event.eventType === 'CARE_PLAN_ACTIVATED') {
    const result = await createCarePlanActivationCommunication({ organizationId: String(event.payload.organizationId), patientId: String(event.payload.patientId), carePlanId: String(event.payload.carePlanId) });
    await queuePatientCommunications(result);
    return result.length ? result.map((item) => String(item.communication._id)).join(',') : 'NO_COMMUNICATION';
  }

  if (event.eventType === 'PATIENT_REVIEW_WHATSAPP_DUE') {
    const review = await PatientReview.findOne({ _id: String(event.payload.reviewId), organizationId: String(event.payload.organizationId), patientId: String(event.payload.patientId), status: { $in: ['OPEN', 'IN_PROGRESS'] } }).lean();
    if (!review || review.contactStatus !== 'NOT_CONTACTED') return 'REVIEW_NOT_ELIGIBLE';
    const plan = await CarePlan.findOne({ _id: review.carePlanId, organizationId: review.organizationId, patientId: review.patientId, status: 'ACTIVE' }).select('condition').lean();
    if (!plan) return 'CARE_PLAN_NOT_ACTIVE';
    const result = await createPatientReviewReminderCommunication({ organizationId: String(review.organizationId), patientId: String(review.patientId), reviewId: String(review._id), carePlanId: String(review.carePlanId), dueAt: review.dueAt, condition: plan.condition });
    if (!result.length) return 'NO_ELIGIBLE_CHANNEL';
    await queuePatientCommunications(result);
    return result.map((item) => String(item.communication._id)).join(',');
  }

  if (event.eventType === 'CARE_TASK_DUE') {
    const payload = event.payload;
    await scheduleCareTaskReminder(String(payload.taskId), new Date(String(payload.dueAt)), { organizationId: String(payload.organizationId), patientId: String(payload.patientId) });
    return String(payload.taskId);
  }

  if (event.eventType === 'LAB_DOCUMENT_UPLOADED') {
    const payload = event.payload;
    const documentId = String(payload.documentId);
    const claimedForQueue = await LabDocument.updateOne(
      {
        _id: documentId,
        clinicOrganizationId: String(payload.clinicOrganizationId),
        patientId: String(payload.patientId),
        extractionStatus: 'NOT_STARTED',
      },
      { $set: { extractionStatus: 'QUEUED' } },
    );
    if (claimedForQueue.matchedCount === 0) {
      const current = await LabDocument.findOne({ _id: documentId, clinicOrganizationId: String(payload.clinicOrganizationId), patientId: String(payload.patientId) }).select('extractionStatus').lean();
      if (!current) throw new Error('LAB_DOCUMENT_NOT_FOUND_FOR_EXTRACTION');
      if (current.extractionStatus === 'COMPLETED') return documentId;
    }
    return scheduleLabDocumentExtraction({
      documentId,
      organizationId: String(payload.clinicOrganizationId),
      patientId: String(payload.patientId),
      apexcareOrganizationId: String(payload.apexcareOrganizationId),
      processingVersion: Number(payload.processingVersion ?? 1),
    });
  }

  if (event.eventType === 'LAB_DOCUMENT_EXTRACTED') {
    const payload = event.payload;
    const documentId = String(payload.documentId);
    const document = await LabDocument.findOne({ _id: documentId, clinicOrganizationId: String(payload.clinicOrganizationId), patientId: String(payload.patientId), extractionStatus: 'COMPLETED' }).select('structuringStatus processingVersion').lean();
    if (!document) throw new Error('LAB_DOCUMENT_NOT_READY_FOR_STRUCTURING');
    if (document.structuringStatus === 'COMPLETED') return documentId;
    return scheduleLabResultStructuring({
      documentId,
      organizationId: String(payload.clinicOrganizationId),
      patientId: String(payload.patientId),
      apexcareOrganizationId: String(payload.apexcareOrganizationId),
      processingVersion: Number(payload.processingVersion ?? document.processingVersion ?? 1),
    });
  }

  if (event.eventType === 'LAB_RESULTS_STRUCTURED') {
    const payload = event.payload;
    const documentId = String(payload.documentId);
    const processingVersion = Number(payload.processingVersion ?? 1);
    const document = await LabDocument.findOne({ _id: documentId, clinicOrganizationId: String(payload.clinicOrganizationId), patientId: String(payload.patientId), ...(processingVersion === 1 ? { $or: [{ processingVersion: 1 }, { processingVersion: { $exists: false } }] } : { processingVersion }), extractionStatus: 'COMPLETED', structuringStatus: 'COMPLETED' }).select('interpretationStatus').lean();
    if (!document) throw new Error('LAB_DOCUMENT_NOT_READY_FOR_INTERPRETATION');
    if (document.interpretationStatus === 'COMPLETED') return documentId;
    return scheduleLabInterpretation({
      documentId,
      organizationId: String(payload.clinicOrganizationId),
      patientId: String(payload.patientId),
      apexcareOrganizationId: String(payload.apexcareOrganizationId),
      processingVersion,
    });
  }

  if (event.eventType === 'CLINICAL_SIGNAL_OPENED' || event.eventType === 'CLINICAL_SIGNAL_ACTION_REQUIRED' || event.eventType === 'CLINICAL_SIGNAL_COORDINATOR_OUTCOME_RECORDED') {
    return String(event.payload.signalId ?? event.payload.sourceId ?? event.payload.signalKey ?? 'CLINICAL_SIGNAL');
  }

  if (event.eventType === 'CARE_PLAN_MILESTONE_DUE') {
    const payload = event.payload;
    return scheduleCarePlanMilestone({
      organizationId: String(payload.organizationId),
      patientId: String(payload.patientId),
      executionId: String(payload.executionId),
      milestoneId: String(payload.milestoneId),
      day: Number(payload.day),
      offsetDays: Number(payload.offsetDays ?? payload.day),
      milestoneKey: String(payload.milestoneKey ?? `DAY_${payload.day}`),
      dueAt: new Date(String(payload.dueAt)),
    });
  }

  if (NOTIFICATION_ONLY_OUTBOX_EVENTS.has(event.eventType)) {
    return String(event.payload.patientId ?? event.eventType);
  }

  throw new Error(`OUTBOX_EVENT_TYPE_UNSUPPORTED:${event.eventType}`);
}

export async function processOutboxBatch(limit = 50, now = new Date()): Promise<number> {
  const staleBefore = new Date(now.getTime() - OUTBOX_PROCESSING_LEASE_MS);
  const candidates = await OutboxEvent.find({
    $or: [
      { status: 'PENDING', availableAt: { $lte: now } },
      { status: 'PROCESSING', processingStartedAt: { $lte: staleBefore } },
    ],
  })
    .sort({ createdAt: 1 })
    .limit(limit)
    .select('_id')
    .lean();

  let processed = 0;
  for (const candidate of candidates) {
    const event = await claimOutboxEvent(String(candidate._id), now);
    if (!event) continue;

    try {
      await dispatchOutboxEvent({ eventType: event.eventType, payload: event.payload as Record<string, unknown> });
      await markOutboxPublished(String(event._id));
      processed += 1;
    } catch (error) {
      const retryAt = new Date(now.getTime() + Math.min(60_000, 1_000 * 2 ** Math.min(event.attempts, 6)));
      await markOutboxFailed(String(event._id), error, retryAt);
    }
  }

  return processed;
}
