import { UnrecoverableError, Worker } from 'bullmq';
import { redisConnection, scheduleCarePlanReviewSla, schedulePatientEngagementRefresh } from '../queues.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlanDraft, CareTask, ClinicalReviewCase, ClinicalReviewEvent, MedicationDraft, NutritionPlan, Patient, PatientReview, PrescriptionDocument, OpdVisit } from '../models.js';
import { createHypertensionOpdAmendmentDraft, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { analyzePrescriptionImage, verifySubmittedMedicationList } from '../prescription-analysis.js';
import { openMedicationClinicalReview } from '../clinical-review.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { medicalDocumentStructuring } from '../config.js';
import { PRESCRIPTION_STRUCTURING_PROMPT_VERSION, PRESCRIPTION_STRUCTURING_SCHEMA_VERSION } from '../prescription-analysis.js';

import { connectDatabase, disconnectDatabase } from '../db.js';
import { processOutboxBatch } from '../outbox-dispatcher.js';
import { createCareTaskReminderCommunication, queuePatientCommunications } from '../patient-communication.js';
import { processCarePlanMilestone } from '../milestone-orchestrator.js';
import { processLabDocumentExtraction } from '../lab-pdf-extraction.js';
import { processLabResultStructuring } from '../lab-result-structuring.js';
import { processLabInterpretation } from '../lab-interpretation.js';
import { processOpdTriageAcknowledgementEscalation } from '../opd-triage-escalation.js';
import { hostname } from 'node:os';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_SECONDS } from '../health.js';
import { processWhatsAppWebhookEvent, sendWhatsAppTemplate, whatsappTraceRef } from '../whatsapp-cloud-api.js';
import { PatientCommunication } from '../models.js';
import { runPatientEngagementIntelligence } from '../ai-orchestrator.js';

async function startWorkers() {
  await connectDatabase();

  console.log('[WORKER] MongoDB connected');
  console.log('[WORKER] Starting BullMQ workers...');

  const worker = new Worker(
    'apexcare-reminders',
    async (job) => {
      if (job.name === 'whatsapp-send') {
        const communicationId = String(job.data.communicationId);
        const communicationRef = whatsappTraceRef(communicationId);
        const writeJobDiagnostic = async (entry: Record<string, string | number | boolean | null | undefined>) => {
          try { await job.log(JSON.stringify(entry)); } catch { /* A Redis log failure must not change delivery behavior. */ }
        };
        try { await sendWhatsAppTemplate(communicationId, writeJobDiagnostic); }
        catch (error) {
          const permanent = error instanceof Error && (error as Error & { permanent?: boolean }).permanent === true;
          const safeErrorCode = error instanceof Error && /^WHATSAPP_[A-Z0-9_-]+$/.test(error.message) ? error.message : 'WHATSAPP_SEND_ERROR';
          const diagnostic = { type: 'WHATSAPP_SEND_DIAGNOSTIC', stage: 'worker', outcome: permanent ? 'permanent_failure' : 'retryable_failure', reason: safeErrorCode, attempt: job.attemptsMade + 1, maxAttempts: Number(job.opts.attempts ?? 1), communicationRef };
          console.error(JSON.stringify(diagnostic));
          await writeJobDiagnostic(diagnostic);
          if (permanent) throw new UnrecoverableError(safeErrorCode);
          const communication = await PatientCommunication.findById(job.data.communicationId);
          if (communication && job.attemptsMade + 1 >= Number(job.opts.attempts ?? 1)) {
            communication.status = 'FAILED'; communication.failureReason = error instanceof Error ? error.message.slice(0, 1000) : 'WHATSAPP_SEND_FAILED'; await communication.save();
          }
          throw error;
        }
        return;
      }
      if (job.name === 'whatsapp-webhook-event') { await processWhatsAppWebhookEvent(String(job.data.eventId)); return; }
      if (job.name === 'whatsapp-no-reply-check') {
        const reviewId = String(job.data.reviewId);
        const now = new Date();
        const review = await PatientReview.findOne({ _id: reviewId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, contactStatus: 'MESSAGE_QUEUED', whatsappReplyDeadlineAt: { $lte: now }, whatsappReplyReceivedAt: { $exists: false }, whatsappNoReplyNotifiedAt: { $exists: false } }).lean();
        if (!review) return;
        const patient = await Patient.findOne({ _id: review.patientId, organizationId: review.organizationId }).select('name').lean();
        await enqueueOutboxEvent({ organizationId: String(review.organizationId), eventKey: `patient-review-whatsapp-no-reply:${review._id}`, eventType: 'PATIENT_REVIEW_WHATSAPP_NO_REPLY', aggregateType: 'PatientReview', aggregateId: String(review._id), payload: { patientId: String(review.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), reviewId: String(review._id) } });
        await PatientReview.updateOne({ _id: review._id, whatsappReplyReceivedAt: { $exists: false } }, { $set: { whatsappNoReplyNotifiedAt: now } });
        return;
      }
      if (job.name !== 'care-task-due') return;

      const task = await CareTask.findOne({
        _id: job.data.taskId,
        organizationId: job.data.organizationId,
        patientId: job.data.patientId,
      }).lean();

      if (!task || !['PENDING', 'OVERDUE'].includes(task.status)) {
        return;
      }

      const communication = await createCareTaskReminderCommunication({
        organizationId: String(task.organizationId),
        taskId: String(task._id),
      });
      if (communication?.length) await queuePatientCommunications(communication);

      console.log(JSON.stringify({
        type: 'CARE_TASK_REMINDER_DUE',
        taskId: String(task._id),
        patientId: String(task.patientId),
        organizationId: String(task.organizationId),
        dueAt: task.dueAt,
        taskType: task.type,
        communicationIds: communication?.map((item) => String(item.communication._id)) ?? [],
        idempotent: communication?.every((item) => item.idempotent) ?? false,
      }));
    },
    { connection: redisConnection },
  );

  const prescriptionWorker = new Worker(
    'apexcare-prescription-analysis',
    async (job) => {
      if (job.name === 'analyze-prescription-image') {
        // Each OCR job is bound to the exact upload/processing version that created it.
        // A delayed job from an older upload must never read or overwrite a replacement image.
        const expectedProcessingVersion = Number(job.data.processingVersion ?? 1);
        if (!Number.isInteger(expectedProcessingVersion) || expectedProcessingVersion < 1) return;
        const document = await PrescriptionDocument.findOne({
          _id: job.data.documentId,
          source: 'IMAGE',
          analysisStatus: 'PENDING',
          status: 'ANALYZING',
          processingVersion: expectedProcessingVersion,
        });
        if (!document) return;
        document.processingStage = 'OCR';
        document.processingAttempts = (document.processingAttempts ?? 0) + 1;
        await document.save();

        const draft = await MedicationDraft.findOne({ prescriptionDocumentId: document._id }).sort({ createdAt: -1 });
        if (!draft) {
          throw new Error(`Medication draft missing for prescription document ${String(document._id)}`);
        }
        if (draft.status !== 'DRAFT') {
          document.analysisStatus = draft.clinicalReviewRequired ? 'FAILED' : 'COMPLETED';
          document.status = draft.clinicalReviewRequired ? 'NEEDS_CLINICAL_REVIEW' : 'VERIFICATION_REQUIRED';
          document.clinicalReviewReason = draft.clinicalReviewReason;
          await document.save();
          return;
        }

        const analysis = await analyzePrescriptionImage(document.storageKey, document.mimeType, document.storageProvider ?? undefined);
        // Re-check after the external OCR call before persisting results. This protects
        // against a document version/status change while OCR is running.
        const stillCurrent = await PrescriptionDocument.exists({
          _id: document._id,
          status: 'ANALYZING',
          analysisStatus: 'PENDING',
          processingVersion: expectedProcessingVersion,
        });
        if (!stillCurrent) return;
        draft.rawText = analysis.rawText;
        draft.set('medications', analysis.medications);
        draft.status = 'VERIFICATION_REQUIRED';
        draft.clinicalReviewRequired = true;
        draft.clinicalReviewReason = analysis.clinicalReviewRequired
          ? analysis.clinicalReviewReason
          : 'OCR extraction completed. Clinician verification is required before this prescription can become an active medication record.';
        await draft.save();

        document.analysisStatus = analysis.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
        document.status = analysis.status === 'COMPLETED' ? 'VERIFICATION_REQUIRED' : 'NEEDS_CLINICAL_REVIEW';
        document.clinicalReviewReason = draft.clinicalReviewReason;
        document.set('ocrLines', analysis.ocrLines ?? []);
        document.ocrFullText = analysis.rawText;
        document.ocrWarningCode = analysis.ocrWarningCode;
        document.ocrEngine = analysis.status === 'UNAVAILABLE' ? undefined : 'PADDLEOCR';
        document.ocrEngineVersion = analysis.status === 'UNAVAILABLE' ? undefined : '2.9.1';
        document.ocrProcessedAt = analysis.status === 'UNAVAILABLE' ? undefined : new Date();
        document.structuringProvider = medicalDocumentStructuring.enabled && Boolean(analysis.rawText) ? 'DEEPSEEK' : undefined;
        document.structuringModel = document.structuringProvider ? medicalDocumentStructuring.model : undefined;
        document.structuringPromptVersion = document.structuringProvider ? PRESCRIPTION_STRUCTURING_PROMPT_VERSION : undefined;
        document.structuringSchemaVersion = document.structuringProvider ? PRESCRIPTION_STRUCTURING_SCHEMA_VERSION : undefined;
        document.processingStage = analysis.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
        document.safeLastErrorCode = analysis.status === 'COMPLETED' ? undefined : 'OCR_OR_STRUCTURING_FAILED';
        await document.save();
        const analyzedPatient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId name').lean();
        if (analyzedPatient?.assignedClinicianId) {
          await enqueueOutboxEvent({
            organizationId: String(document.clinicOrganizationId),
            eventKey: `prescription-ocr-completed:${document._id}:${document.processingVersion ?? 1}`,
            eventType: 'PRESCRIPTION_OCR_COMPLETED',
            aggregateType: 'PrescriptionDocument',
            aggregateId: String(document._id),
            payload: { patientId: String(document.patientId), patientName: `${analyzedPatient.name?.first ?? 'Patient'} ${analyzedPatient.name?.last ?? ''}`.trim(), prescriptionDocumentId: String(document._id), clinicianId: String(analyzedPatient.assignedClinicianId), clinicalReviewRequired: draft.clinicalReviewRequired },
          });
        }
        if (analysis.status === 'COMPLETED' || draft.clinicalReviewRequired) {
          const patient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
          if (patient?.assignedClinicianId) {
            await openMedicationClinicalReview({
              patientId: String(document.patientId),
              clinicOrganizationId: String(document.clinicOrganizationId),
              apexcareOrganizationId: String(document.apexcareOrganizationId),
              prescriptionDocumentId: String(document._id),
              medicationDraftId: String(draft._id),
              clinicClinicianId: String(patient.assignedClinicianId),
              reasonCode: draft.reuploadAfterRejection ? 'OCR_REUPLOAD_VERIFICATION' : analysis.clinicalReviewRequired ? 'AI_DISCREPANCY' : 'AI_VERIFICATION_REQUIRED',
              reason: analysis.clinicalReviewReason || 'OCR extraction completed. Clinician verification is required before this prescription can become an active medication record.',
            });
          }
        }
        return;
      }

      if (job.name === 'verify-prescription-medications') {
        const document = await PrescriptionDocument.findOne({ _id: job.data.documentId, source: 'IMAGE' });
        const draft = await MedicationDraft.findOne({ _id: job.data.draftId, prescriptionDocumentId: job.data.documentId, status: 'VERIFYING' });
        if (!document || !draft) return;

        const verification = await verifySubmittedMedicationList(
          document.storageKey,
          document.mimeType,
          draft.medications.map((medication) => ({
            name: medication.name,
            strength: medication.strength ?? undefined,
            dose: medication.dose ?? undefined,
            route: medication.route ?? undefined,
            frequency: medication.frequency ?? undefined,
            duration: medication.duration ?? undefined,
            instructions: medication.instructions ?? undefined,
            confidence: medication.confidence ?? undefined,
            sourceText: medication.sourceText ?? undefined,
          })),
          document.storageProvider ?? undefined,
        );

        draft.clinicalReviewRequired = verification.clinicalReviewRequired || verification.status !== 'COMPLETED';
        draft.clinicalReviewReason = verification.clinicalReviewReason;
        if (draft.clinicalReviewRequired) {
          draft.status = 'VERIFICATION_REQUIRED';
        } else {
          draft.status = 'VERIFIED';
          draft.verifiedByUserId = draft.staffSubmittedByUserId;
          draft.verifiedAt = new Date();
        }
        await draft.save();

        document.status = draft.clinicalReviewRequired ? 'NEEDS_CLINICAL_REVIEW' : 'VERIFIED';
        document.analysisStatus = verification.status === 'COMPLETED' ? 'COMPLETED' : 'FAILED';
        document.clinicalReviewReason = verification.clinicalReviewReason;
        document.verifiedByUserId = draft.status === 'VERIFIED' ? draft.staffSubmittedByUserId : undefined;
        document.verifiedAt = draft.status === 'VERIFIED' ? new Date() : undefined;
        await document.save();
        if (document.opdVisitId) {
          const linkedVisit = await OpdVisit.findOne({ _id: document.opdVisitId, patientId: document.patientId, organizationId: document.clinicOrganizationId }).select('planUpdateDraftId').lean();
          if (linkedVisit?.planUpdateDraftId) {
            await CarePlanDraft.updateOne(
              { _id: linkedVisit.planUpdateDraftId, organizationId: document.clinicOrganizationId, patientId: document.patientId, sourceOpdVisitId: document.opdVisitId, status: 'CLINICIAN_REVIEW' },
              { $set: { 'inputSnapshot.latestPrescriptionDocumentId': String(document._id), 'inputSnapshot.latestPrescriptionStatus': document.status === 'VERIFIED' ? 'VERIFIED' : 'NEEDS_CLINICAL_REVIEW', 'inputSnapshot.verifiedPrescriptionMedications': document.status === 'VERIFIED' ? draft.medications.map((medication) => ({ name: medication.name, strength: medication.strength, dose: medication.dose, route: medication.route, frequency: medication.frequency, duration: medication.duration })) : [] } },
            );
          }
        }
        if (draft.clinicalReviewRequired) {
          const patient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
          if (patient?.assignedClinicianId) {
            await openMedicationClinicalReview({
              patientId: String(document.patientId),
              clinicOrganizationId: String(document.clinicOrganizationId),
              apexcareOrganizationId: String(document.apexcareOrganizationId),
              prescriptionDocumentId: String(document._id),
              medicationDraftId: String(draft._id),
              clinicClinicianId: String(patient.assignedClinicianId),
              reasonCode: verification.status === 'COMPLETED' ? 'AI_DISCREPANCY' : 'AI_VERIFICATION_FAILURE',
              reason: verification.clinicalReviewReason || 'AI verification identified a medication discrepancy requiring clinical review.',
            });
          }
        }
      }
    },
    { connection: redisConnection },
  );

  prescriptionWorker.on('completed', (job) => {
    console.log(`Prescription AI job completed: ${job.id}`);
  });

  prescriptionWorker.on('failed', async (job, error) => {
    console.error(`Prescription AI job failed: ${job?.id}`, error);
    if (!job || job.attemptsMade < (job.opts.attempts ?? 1)) return;

    try {
      if (job.name === 'analyze-prescription-image') {
        const expectedProcessingVersion = Number(job.data.processingVersion ?? 1);
        if (!Number.isInteger(expectedProcessingVersion) || expectedProcessingVersion < 1) return;
        const document = await PrescriptionDocument.findOne({
          _id: job.data.documentId,
          status: 'ANALYZING',
          analysisStatus: 'PENDING',
          processingVersion: expectedProcessingVersion,
        });
        if (!document) return; // stale failure event from an older upload version
        const reason = 'Prescription OCR processing failed after all retries. Clinic clinician review is required.';
        const documentUpdate = await PrescriptionDocument.updateOne(
          { _id: job.data.documentId, status: 'ANALYZING', analysisStatus: 'PENDING', processingVersion: expectedProcessingVersion },
          { $set: { analysisStatus: 'FAILED', status: 'NEEDS_CLINICAL_REVIEW', clinicalReviewReason: reason, processingStage: 'FAILED', safeLastErrorCode: 'OCR_PROCESSING_FAILED' } },
        );
        if (documentUpdate.modifiedCount !== 1) return;
        const draft = await MedicationDraft.findOne({ prescriptionDocumentId: job.data.documentId, status: 'DRAFT' }).sort({ createdAt: -1 });
        if (!draft) return;
        await MedicationDraft.updateOne(
          { _id: draft._id, status: 'DRAFT' },
          { $set: { status: 'VERIFICATION_REQUIRED', clinicalReviewRequired: true, clinicalReviewReason: reason } },
        );
        const failedPatient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId name').lean();
        if (failedPatient?.assignedClinicianId) {
          await enqueueOutboxEvent({
            organizationId: String(document.clinicOrganizationId),
            eventKey: `prescription-ocr-completed:${document._id}:failed`,
            eventType: 'PRESCRIPTION_OCR_COMPLETED',
            aggregateType: 'PrescriptionDocument',
            aggregateId: String(document._id),
            payload: { patientId: String(document.patientId), patientName: `${failedPatient.name?.first ?? 'Patient'} ${failedPatient.name?.last ?? ''}`.trim(), prescriptionDocumentId: String(document._id), clinicianId: String(failedPatient.assignedClinicianId), clinicalReviewRequired: true },
          });
        }
        const patient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
        if (patient?.assignedClinicianId) {
          await openMedicationClinicalReview({
            patientId: String(document.patientId),
            clinicOrganizationId: String(document.clinicOrganizationId),
            apexcareOrganizationId: String(document.apexcareOrganizationId),
            prescriptionDocumentId: String(document._id),
            medicationDraftId: String(draft._id),
            clinicClinicianId: String(patient.assignedClinicianId),
            // Re-upload OCR failures remain with the treating clinic clinician;
            // unrelated first-pass analysis failures retain the existing review path.
            reasonCode: draft.reuploadAfterRejection ? 'OCR_REUPLOAD_VERIFICATION' : 'AI_ANALYSIS_FAILURE',
            reason,
          });
        }
      }

      if (job.name === 'verify-prescription-medications') {
        const reason = 'Prescription verification failed after all retries. Manual clinical review is required.';
        const draft = await MedicationDraft.findOne({ _id: job.data.draftId, status: 'VERIFYING' });
        const document = await PrescriptionDocument.findOne({ _id: job.data.documentId });
        if (!draft || !document) return;
        await MedicationDraft.updateOne(
          { _id: draft._id, status: 'VERIFYING' },
          { $set: { status: 'VERIFICATION_REQUIRED', clinicalReviewRequired: true, clinicalReviewReason: reason } },
        );
        await PrescriptionDocument.updateOne(
          { _id: job.data.documentId },
          { $set: { status: 'NEEDS_CLINICAL_REVIEW', analysisStatus: 'FAILED', clinicalReviewReason: reason } },
        );
        const patient = await Patient.findOne({ _id: document.patientId, organizationId: document.clinicOrganizationId, status: 'ACTIVE' }).select('assignedClinicianId').lean();
        if (patient?.assignedClinicianId) {
          await openMedicationClinicalReview({
            patientId: String(document.patientId),
            clinicOrganizationId: String(document.clinicOrganizationId),
            apexcareOrganizationId: String(document.apexcareOrganizationId),
            prescriptionDocumentId: String(document._id),
            medicationDraftId: String(draft._id),
            clinicClinicianId: String(patient.assignedClinicianId),
            reasonCode: 'AI_VERIFICATION_FAILURE',
            reason,
          });
        }
      }
    } catch (finalizationError) {
      console.error('Prescription AI terminal-failure update failed.', finalizationError);
    }
  });

  const labWorker = new Worker(
    'apexcare-lab-processing',
    async (job) => {
      if (job.name === 'extract-lab-pdf') {
        return processLabDocumentExtraction(String(job.data.documentId), new Date(), Number(job.data.processingVersion ?? 1));
      }
      if (job.name === 'structure-lab-results') {
        return processLabResultStructuring(String(job.data.documentId), new Date(), Number(job.data.processingVersion ?? 1));
      }
      if (job.name === 'interpret-lab-results') {
        const jobContext = {
          organizationId: job.data.organizationId,
          patientId: job.data.patientId,
          apexcareOrganizationId: job.data.apexcareOrganizationId,
        };
        console.log('[Lab Interpretation] Step 1/4: Job received.', {
          jobId: String(job.id),
          documentId: String(job.data.documentId ?? ''),
          hasOrganizationId: Boolean(jobContext.organizationId),
          hasPatientId: Boolean(jobContext.patientId),
          hasApexCareOrganizationId: Boolean(jobContext.apexcareOrganizationId),
        });
        if (!job.data.documentId || !jobContext.organizationId || !jobContext.patientId || !jobContext.apexcareOrganizationId) {
          throw new UnrecoverableError('LAB_INTERPRETATION_JOB_CONTEXT_INVALID');
        }
        console.log('[Lab Interpretation] Step 2/4: Calling interpretation processor.', { jobId: String(job.id) });
        const result = await processLabInterpretation(String(job.data.documentId), {
          organizationId: String(jobContext.organizationId),
          patientId: String(jobContext.patientId),
          apexcareOrganizationId: String(jobContext.apexcareOrganizationId),
        });
        console.log('[Lab Interpretation] Step 3/4: Processor returned.', {
          jobId: String(job.id),
          processed: result.processed,
          idempotent: 'idempotent' in result ? result.idempotent : false,
          deferredReason: 'deferred' in result ? result.deferred : null,
          hasInterpretationId: 'interpretationId' in result ? Boolean(result.interpretationId) : false,
        });
        console.log('[Lab Interpretation] Step 4/4: Job handler finished.', { jobId: String(job.id) });
        return result;
      }
      return;
    },
    { connection: redisConnection },
  );

  labWorker.on('completed', (job) => {
    console.log(`Lab PDF extraction job completed: ${job.id}`);
  });

  labWorker.on('failed', (job, error) => {
    console.error(`Lab PDF extraction job failed: ${job?.id}`, error);
  });

  const operationalWorker = new Worker(
    'apexcare-operational',
    async (job) => {
      if (job.name === 'care-plan-milestone-due') {
        const result = await processCarePlanMilestone({
          organizationId: String(job.data.organizationId),
          patientId: String(job.data.patientId),
          executionId: String(job.data.executionId),
          milestoneId: String(job.data.milestoneId),
        });
        console.log(JSON.stringify({ type: 'CARE_PLAN_MILESTONE_ORCHESTRATED', jobId: String(job.id), ...result }));
        return result;
      }

      if (job.name === 'patient-engagement-task-due') {
        const organizationId = String(job.data.organizationId);
        const patientId = String(job.data.patientId);
        const task = await CareTask.findOne({
          _id: String(job.data.taskId),
          organizationId,
          patientId,
          status: 'PENDING',
          dueAt: new Date(String(job.data.dueAt)),
        }).select('_id').lean();
        if (!task) return;
        await schedulePatientEngagementRefresh({
          organizationId,
          patientId,
          event: 'CARE_TASK_BECAME_OVERDUE',
        });
        return;
      }

      if (job.name === 'patient-engagement-refresh') {
        const organizationId = String(job.data.organizationId);
        const patientId = String(job.data.patientId);
        const bucket = String(job.data.bucket);
        const event = String(job.data.event ?? 'PATIENT_RECORD_UPDATED');
        await runPatientEngagementIntelligence({
          organizationId,
          patientId,
          idempotencyKey: `patient-engagement:event:${patientId}:${bucket}`,
          triggerType: 'EVENT',
          triggerEvent: event,
        });
        console.log(JSON.stringify({ type: 'PATIENT_ENGAGEMENT_REFRESHED', patientId, event, bucket }));
        return;
      }

      if (job.name === 'nutrition-plan-review-due') {
        const nutritionPlan = await NutritionPlan.findOne({ _id: job.data.planId, status: 'ACTIVE', nextReviewAt: { $lte: new Date() } }).lean();
        if (!nutritionPlan || nutritionPlan.reviewDueNotifiedAt) return;
        const patient = await Patient.findOne({ _id: nutritionPlan.patientId, organizationId: nutritionPlan.clinicOrganizationId }).select('name').lean();
        await enqueueOutboxEvent({
          organizationId: String(nutritionPlan.apexcareOrganizationId),
          eventKey: `nutrition-plan-review-due:${nutritionPlan._id}:${nutritionPlan.nextReviewAt.toISOString()}`,
          eventType: 'NUTRITION_PLAN_REVIEW_DUE',
          aggregateType: 'NutritionPlan',
          aggregateId: String(nutritionPlan._id),
          payload: { patientId: String(nutritionPlan.patientId), patientName: `${patient?.name?.first ?? 'Patient'} ${patient?.name?.last ?? ''}`.trim(), recipientUserId: String(nutritionPlan.createdByUserId) },
        });
        await NutritionPlan.updateOne({ _id: nutritionPlan._id, status: 'ACTIVE', nextReviewAt: nutritionPlan.nextReviewAt, reviewDueNotifiedAt: { $exists: false } }, { $set: { reviewDueNotifiedAt: new Date() } });
        return;
      }

      if (job.name === 'referral-staff-sla') {
        const referral = await ApexCareReferral.findOne({ _id: job.data.referralId, status: 'PENDING_STAFF', staffEscalatedAt: { $exists: false } });
        if (!referral) return;
        referral.staffEscalatedAt = new Date();
        await referral.save();
        console.log(JSON.stringify({ type: 'APEXCARE_CLINIC_REFERRAL_ESCALATION', referralId: String(referral._id), clinicOrganizationId: String(referral.clinicOrganizationId), patientId: String(referral.patientId) }));
        return;
      }
      if (job.name === 'coordinator-call-sla') {
        const enrollment = await ApexCareEnrollment.findOne({ _id: job.data.enrollmentId, status: 'ACTIVE', coordinatorCallStatus: 'PENDING' });
        if (!enrollment) return;
        enrollment.coordinatorCallStatus = 'ESCALATED';
        await enrollment.save();
        console.log(JSON.stringify({ type: 'APEXCARE_COORDINATOR_CALL_ESCALATION', enrollmentId: String(enrollment._id), apexcareOrganizationId: String(enrollment.apexcareOrganizationId), patientId: String(enrollment.patientId) }));
        return;
      }
      if (job.name === 'care-plan-review-sla') {
        const draft = await CarePlanDraft.findOneAndUpdate(
          { _id: job.data.draftId, status: { $in: ['GENERATED', 'CLINICIAN_REVIEW'] }, fallbackEligibleAt: { $lte: new Date() }, reviewCallbackStatus: { $exists: false } },
          { $set: { reviewCallbackStatus: 'OPEN', reviewCallbackCreatedAt: new Date() } },
          { new: true },
        ).lean();
        if (!draft) return;
        console.log(JSON.stringify({ type: 'CARE_PLAN_REVIEW_CALLBACK_CREATED', draftId: String(draft._id), clinicOrganizationId: String(draft.organizationId), patientId: String(draft.patientId) }));
        return;
      }
      if (job.name === 'clinical-review-sla') {
        const reviewCase = await ClinicalReviewCase.findOneAndUpdate(
          { _id: job.data.reviewCaseId, status: 'CLINICIAN_REVIEW', clinicReviewDueAt: { $lte: new Date() } },
          { $set: { status: 'APEXCARE_REVIEW', decision: 'ESCALATED', decisionReason: 'Clinic clinician review window expired.', apexcareEscalatedAt: new Date() } },
          { new: true },
        );
        if (!reviewCase) return;
        await ClinicalReviewEvent.create({
          clinicalReviewCaseId: reviewCase._id,
          patientId: reviewCase.patientId,
          clinicOrganizationId: reviewCase.clinicOrganizationId,
          apexcareOrganizationId: reviewCase.apexcareOrganizationId,
          eventType: 'ESCALATED',
          fromStatus: 'CLINICIAN_REVIEW',
          toStatus: 'APEXCARE_REVIEW',
          actorType: 'SYSTEM',
          decision: 'ESCALATED',
          reason: 'Clinic clinician review window expired.',
        });
        console.log(JSON.stringify({ type: 'APEXCARE_CLINICAL_REVIEW_ESCALATED', reviewCaseId: String(reviewCase._id), apexcareOrganizationId: String(reviewCase.apexcareOrganizationId), patientId: String(reviewCase.patientId) }));
        return;
      }
      if (job.name === 'opd-triage-ack-sla') {
        await processOpdTriageAcknowledgementEscalation(String(job.data.visitId));
        return;
      }
    },
    { connection: redisConnection },
  );

  operationalWorker.on('completed', (job) => {
    console.log(`Operational job completed: ${job.id}`);
  });

  operationalWorker.on('failed', (job, error) => {
    console.error(`Operational job failed: ${job?.id}`, error);
  });

  worker.on('completed', (job) => {
    if (job.name === 'whatsapp-send') {
      console.info(JSON.stringify({ type: 'WHATSAPP_SEND_JOB_COMPLETED', communicationRef: whatsappTraceRef(String(job.data.communicationId)), attemptsMade: job.attemptsMade, returnValue: job.returnvalue ?? null }));
      return;
    }
    console.log(`Reminder job completed: ${job.id}`);
  });

  worker.on('failed', (job, error) => {
    if (job?.name === 'whatsapp-send') {
      const safeErrorCode = error instanceof Error && /^WHATSAPP_[A-Z0-9_-]+$/.test(error.message) ? error.message : 'WHATSAPP_SEND_ERROR';
      console.error(JSON.stringify({ type: 'WHATSAPP_SEND_JOB_FAILED', communicationRef: whatsappTraceRef(String(job.data.communicationId)), attemptsMade: job.attemptsMade, maxAttempts: Number(job.opts.attempts ?? 1), reason: safeErrorCode }));
      return;
    }
    console.error(`Reminder job failed: ${job?.id}`, error);
  });

  const aiWorker = new Worker(
    'apexcare-ai-care-plans',
    async (job) => {
      if (job.name === 'generate-review-care-plan-amendment') {
        const input = job.data as { organizationId: string; patientId: string; clinicianId: string; opdVisitId: string; assessment: string; planAdjustment: string };
        const visit = await OpdVisit.findOne({ _id: input.opdVisitId, organizationId: input.organizationId, patientId: input.patientId, clinicianId: input.clinicianId }).select('_id planUpdateDraftId carePlanGenerationStatus').lean();
        if (!visit) throw new UnrecoverableError('The patient review encounter is no longer available.');
        if (visit.planUpdateDraftId) {
          await OpdVisit.updateOne({ _id: visit._id, organizationId: input.organizationId }, { $set: { carePlanGenerationStatus: 'COMPLETED', carePlanGenerationError: null } });
          return;
        }
        await OpdVisit.updateOne({ _id: visit._id, organizationId: input.organizationId }, { $set: { carePlanGenerationStatus: 'PROCESSING', carePlanGenerationError: null } });
        const result = await createHypertensionOpdAmendmentDraft({ organizationId: input.organizationId, patientId: input.patientId, clinicianId: input.clinicianId, opdVisitId: input.opdVisitId, assessment: input.assessment, planAdjustment: input.planAdjustment });
        if ('error' in result) throw new UnrecoverableError(`Care-plan amendment generation failed: ${result.error}`);
        const updated = await OpdVisit.updateOne({ _id: visit._id, organizationId: input.organizationId, planUpdateDraftId: { $exists: false } }, { $set: { planUpdateDraftId: result._id, carePlanGenerationStatus: 'COMPLETED', carePlanGenerationError: null } });
        if (updated.modifiedCount === 0) {
          const current = await OpdVisit.findOne({ _id: visit._id, organizationId: input.organizationId }).select('planUpdateDraftId').lean();
          if (!current?.planUpdateDraftId) throw new Error('Generated care-plan amendment could not be linked to the encounter.');
          await OpdVisit.updateOne({ _id: visit._id, organizationId: input.organizationId }, { $set: { carePlanGenerationStatus: 'COMPLETED', carePlanGenerationError: null } });
        }
        await enqueueOutboxEvent({ organizationId: input.organizationId, eventKey: `review-care-plan-draft-ready:${result._id}`, eventType: 'CARE_PLAN_DRAFT_READY', aggregateType: 'CarePlanDraft', aggregateId: String(result._id), payload: { patientId: input.patientId, patientName: 'Patient', recipientUserId: input.clinicianId, href: `/patients/${input.patientId}/care-plan-drafts` } });
        return;
      }
      if (job.name !== 'generate-hypertension-draft') return;

      const {
        patientId,
        clinicOrganizationId,
        apexcareOrganizationId,
        clinicianId,
        enrollmentId,
        assessmentId,
        attempt,
      } = job.data as {
        patientId: string;
        clinicOrganizationId: string;
        apexcareOrganizationId: string;
        clinicianId: string;
        enrollmentId: string;
        assessmentId: string;
        attempt: number;
      };

      const enrollment = await ApexCareEnrollment.findOneAndUpdate(
        {
          _id: enrollmentId,
          patientId,
          clinicOrganizationId,
          apexcareOrganizationId,
          status: 'ACTIVE',
          carePlanGenerationAssessmentId: assessmentId,
          carePlanGenerationAttempt: attempt,
          carePlanGenerationJobId: String(job.id),
          carePlanGenerationStatus: { $in: ['QUEUED', 'PROCESSING'] },
        },
        { $set: { carePlanGenerationStatus: 'PROCESSING', carePlanGenerationError: null } },
        { new: true },
      ).lean();

      if (!enrollment) {
        const completed = await ApexCareEnrollment.findOne({
          _id: enrollmentId,
          patientId,
          clinicOrganizationId,
          apexcareOrganizationId,
          carePlanGenerationAssessmentId: assessmentId,
          carePlanGenerationAttempt: attempt,
          carePlanGenerationStatus: 'COMPLETED',
          carePlanDraftId: { $exists: true },
        }).select('carePlanDraftId').lean();
        if (completed?.carePlanDraftId) return;
        throw new UnrecoverableError('Care-plan generation context is no longer valid.');
      }

      const patient = await Patient.findOne({ _id: patientId, organizationId: clinicOrganizationId, status: 'ACTIVE', assignedClinicianId: clinicianId }).select('_id name').lean();
      if (!patient) throw new UnrecoverableError('Assigned clinician or patient context is no longer valid.');

      const result = await generateHypertensionCarePlanDraft(
        apexcareOrganizationId,
        clinicOrganizationId,
        patientId,
        clinicianId,
        enrollmentId,
        assessmentId,
      );
      if (!result || 'error' in result) {
        const failureCode = result && 'error' in result ? result.error : 'NOT_GENERATED';
        // Enrollment/history writes may become visible just after a queued job starts.
        // Keep the context gate strict, but let BullMQ's bounded retry policy re-check it.
        if (failureCode === 'CARE_PLAN_GENERATION_CONTEXT_INVALID') {
          throw new Error(`Care-plan generation failed: ${failureCode}`);
        }
        throw new UnrecoverableError(`Care-plan generation failed: ${failureCode}`);
      }

      const updated = await ApexCareEnrollment.updateOne(
        {
          _id: enrollmentId,
          patientId,
          clinicOrganizationId,
          apexcareOrganizationId,
          carePlanGenerationAssessmentId: assessmentId,
          carePlanGenerationAttempt: attempt,
          carePlanGenerationJobId: String(job.id),
          carePlanGenerationStatus: 'PROCESSING',
        },
        { $set: { carePlanDraftId: result._id, carePlanGenerationStatus: 'COMPLETED', carePlanGenerationError: null }, $unset: { returnedCarePlanDraftId: 1 } },
      );

      if (updated.modifiedCount === 0) {
        const current = await ApexCareEnrollment.findOne({ _id: enrollmentId, carePlanDraftId: result._id, carePlanGenerationStatus: 'COMPLETED' }).select('_id').lean();
        if (!current) throw new Error('Care-plan generation completion could not be persisted.');
      }
      await ApexCareGeneralHistory.updateOne({ _id: assessmentId, enrollmentId }, { $unset: { carePlanReturnReason: 1 } });

      await enqueueOutboxEvent({
        organizationId: clinicOrganizationId,
        eventKey: `care-plan-draft-ready:${result._id}`,
        eventType: 'CARE_PLAN_DRAFT_READY',
        aggregateType: 'CarePlanDraft',
        aggregateId: String(result._id),
        payload: { patientId, patientName: `${patient.name?.first ?? 'Patient'} ${patient.name?.last || ''}`.trim(), recipientUserId: clinicianId, href: `/patients/${patientId}/care-plan-drafts` },
      });

      await Patient.updateOne(
        { _id: patientId, organizationId: clinicOrganizationId, status: 'ACTIVE' },
        { $set: { enrollmentStatus: 'CARE_PLAN_REVIEW' } },
      );
      if (result.clinicianReviewDueAt) {
        await scheduleCarePlanReviewSla(String(result._id), result.clinicianReviewDueAt);
      }
    },
    { connection: redisConnection },
  );

  aiWorker.on('completed', (job) => {
    console.log(`AI care-plan job completed: ${job.id}`);
  });

  aiWorker.on('failed', async (job, error) => {
    console.error(`AI care-plan job failed: ${job?.id}`, error);
    if (!job) return;
    if (job.name === 'generate-review-care-plan-amendment') {
      if (!(error instanceof UnrecoverableError) && job.attemptsMade < (job.opts.attempts ?? 1)) return;
      const input = job.data as { organizationId?: string; patientId?: string; opdVisitId?: string };
      if (input.organizationId && input.patientId && input.opdVisitId) await OpdVisit.updateOne({ _id: input.opdVisitId, organizationId: input.organizationId, patientId: input.patientId, carePlanGenerationStatus: { $in: ['QUEUED', 'PROCESSING'] } }, { $set: { carePlanGenerationStatus: 'FAILED', carePlanGenerationError: 'Care-plan generation needs clinician review.' } });
      return;
    }
    if (job.name !== 'generate-hypertension-draft') return;
    if (!(error instanceof UnrecoverableError) && job.attemptsMade < (job.opts.attempts ?? 1)) return;
    const data = job.data as { enrollmentId?: string; assessmentId?: string; attempt?: number; patientId?: string; clinicOrganizationId?: string; apexcareOrganizationId?: string };
    if (!data.enrollmentId || !data.assessmentId || data.attempt === undefined) return;
    await ApexCareEnrollment.updateOne(
      {
        _id: data.enrollmentId,
        patientId: data.patientId,
        clinicOrganizationId: data.clinicOrganizationId,
        apexcareOrganizationId: data.apexcareOrganizationId,
        carePlanGenerationAssessmentId: data.assessmentId,
        carePlanGenerationAttempt: data.attempt,
        carePlanGenerationJobId: String(job.id),
        carePlanGenerationStatus: { $in: ['QUEUED', 'PROCESSING'] },
      },
      { $set: { carePlanGenerationStatus: 'FAILED', carePlanGenerationError: error.message.slice(0, 1000) } },
    );
  });

  let outboxStopped = false;
  let outboxTimer: ReturnType<typeof setTimeout> | undefined;
  let outboxDelayMs = 1000;

  const runOutboxCycle = async () => {
    if (outboxStopped) return;

    try {
      const processed = await processOutboxBatch();
      // Stay responsive while work exists; back off when the outbox is idle.
      outboxDelayMs = processed > 0 ? 1000 : Math.min(30_000, Math.max(5_000, outboxDelayMs * 2));
    } catch (error) {
      console.error('[OUTBOX] Dispatcher cycle failed:', error);
      outboxDelayMs = Math.min(30_000, Math.max(5_000, outboxDelayMs * 2));
    }

    if (!outboxStopped) {
      outboxTimer = setTimeout(() => void runOutboxCycle(), outboxDelayMs);
    }
  };

  void runOutboxCycle();

  const heartbeatId = `${hostname()}:${process.pid}`;
  await Promise.all([worker, operationalWorker, aiWorker, prescriptionWorker, labWorker].map((instance) => instance.waitUntilReady()));
  const updateHeartbeat = async () => {
    const now = Date.now();
    await redisConnection.zadd(WORKER_HEARTBEAT_KEY, now, heartbeatId);
    await redisConnection.expire(WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_SECONDS * 2);
  };
  await updateHeartbeat();
  const heartbeatTimer = setInterval(() => {
    void updateHeartbeat()
      .catch((error) => console.error('[WORKER] Heartbeat update failed:', error));
  }, 10_000);

  const shutdown = async () => {
    console.log('[WORKER] Shutting down...');
    outboxStopped = true;
    clearInterval(heartbeatTimer);
    if (outboxTimer) clearTimeout(outboxTimer);

    await redisConnection.zrem(WORKER_HEARTBEAT_KEY, heartbeatId);

    await worker.close();
    await operationalWorker.close();
    await aiWorker.close();
    await prescriptionWorker.close();
    await labWorker.close();
    await redisConnection.quit();
    await disconnectDatabase();

    process.exit(0);
  };

  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  console.log('[WORKER] Workers ready');
}

startWorkers().catch((error) => {
  console.error('[WORKER] Startup failed:', error);
  process.exit(1);
});
