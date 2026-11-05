# Current app data flow

Generated from the current source in `frontend/`, `backend/`, and `services/paddleocr/`. This maps the implemented architecture and persisted data fields; optional paths are marked as conditional. It does not treat the demo prescription OCR run as an app database write.

## End-to-end flow

```mermaid
flowchart LR
  subgraph UI[Next.js frontend]
    Clinic[Clinic workspaces\nAdmin · coordinator · clinician]
    Apex[ApexCare workspaces\nCoordinator · dietitian · doctor · specialist]
    Portal[Patient portal]
    APIClient[frontend/lib/api.ts\nJSON · bearer token · multipart/file requests]
    Clinic --> APIClient
    Apex --> APIClient
    Portal --> APIClient
  end

  APIClient -->|HTTP /api/v1| Express[Express API\nHelmet · CORS · rate limit · JSON 8 MB · request logging]
  Express --> Auth{Public or authenticated?}
  Auth -->|Public login / organization registration| AuthRoutes[Auth and organization routes]
  Auth -->|JWT + role + tenant checks| Routes[Protected route modules]
  AuthRoutes --> Mongo[(MongoDB / Mongoose)]
  Routes --> Mongo

  Routes -->|outbox event| Outbox[(OutboxEvent)]
  Outbox --> Dispatcher[Outbox dispatcher]
  Dispatcher --> Notify[(Notification)]
  Dispatcher --> Socket[Socket.IO realtime updates]
  Socket --> UI

  Routes -->|job ids + domain ids| Redis[(Redis / BullMQ)]
  Redis --> Workers[Reminder / operational / care-plan / prescription / lab workers]
  Workers --> Mongo
  Workers -->|prescription image + bearer token| Paddle[PaddleOCR service\nFastAPI · OCR text/boxes/scores]
  Workers -->|when enabled| LLM[Configured OpenAI-compatible / DeepSeek endpoint]
  Workers -->|document bytes| Storage[Local filesystem or S3-compatible storage]
  Routes -->|upload / authorized download| Storage

  Mongo --> Routes
  Routes --> APIClient
  APIClient -->|JSON result / status / file bytes| UI
```

## Application entry and access boundary

- Frontend pages and role workspaces call `frontend/lib/api.ts` (default API base `http://localhost:5000/api/v1`). The helper attaches the bearer access token, serializes JSON or multipart uploads, and handles API errors. Socket.IO connects to the API host.
- Backend `backend/app.ts` mounts public routes under `/api/v1`, then JWT-protected routes under `/api/v1`; rate limiting applies to login and organization registration. Protected routes additionally enforce roles, organization type, patient assignment, and tenant ownership in route logic.
- Roles: `PLATFORM_ADMIN`, `APEXCARE_COORDINATOR`, `APEXCARE_DIETITIAN`, `APEXCARE_SPECIALIST`, `APEXCARE_DOCTOR`, `CLINIC_ADMIN`, `CLINICIAN`, `CLINIC_COORDINATOR`, `PATIENT`.
- The API validates inputs at route boundaries, persists through Mongoose, and returns JSON `{ data: ... }`-style payloads or authorized document bytes. Passwords are hashed; `passwordHash` is excluded from normal reads. Authorization headers and request-body passwords are redacted in HTTP logs.

## Functional flows and data points

### Identity, clinic setup, patient registration

`/auth/register-organization`, `/auth/login`, `/me`, `/me/password`, `/clinic-team`.

- **Organization:** `name`, `type (CLINIC|APEXCARE)`, `status`, `adminUserId`, `subscriptionId`, timestamps.
- **User:** `organizationId`, `name`, `email`, `passwordHash`, `roles[]`, `status`, `mustChangePassword`, optional `patientId`, timestamps.
- **Patient:** `organizationId`, `medicalRecordNumber`, `name.first/last`, `dateOfBirth`, `ageAtRegistration`, `sexAtBirth`, `phone`, `whatsapp`, `preferredLanguage`, `preferredContactChannel`, `assignedClinicianId`, `enrolledByUserId`, `enrollmentStatus`, `conditions[{code,status,diagnosedAt}]`, `programmeConsent{acceptedAt,acceptedByUserId,communicationConsent}`, `status`, timestamps.
- **PatientClinicRelationship:** `patientId`, `clinicOrganizationId`, `relationshipType`, `status`, `startedAt`, `endedAt`, `endedReason`, timestamps.
- **Subscription:** `organizationId`, `planCode`, `status`, `activePatientLimit`, `activePatientCount`, `currentPeriodStart`, `currentPeriodEnd`, `billingInterval`.

### Clinical record intake and OPD

Patient detail and record endpoints support diagnoses, enrollment profile, vitals, OPD visits, prescription documents, lab documents/results, notifications, and referral queues.

- **Diagnosis:** `organizationId`, `patientId`, `condition`, `status`, `diagnosedAt`, `diagnosedByUserId`, `source`, `notes`, timestamps. Conditions: `HYPERTENSION`, `TYPE_2_DIABETES`, `DYSLIPIDEMIA`, `PCOS`.
- **ProgramConsent:** `organizationId`, `patientId`, `program`, `consentGiven`, `consentAt`, `method`, `recordedByUserId`, `consentVersion`, `communicationConsent`, `withdrawnAt`, timestamps.
- **VitalRecord:** `organizationId`, `patientId`, optional `opdVisitId`, `recordedAt`, `recordedByUserId`, `source`, `measurementContext`, optional `bloodPressure{systolic,diastolic,unit,pulse}`, optional `bloodSugar{value,type,unit}`, `weightKg`, `symptoms[]`, `notes`, timestamps. Blood sugar types: `FASTING`, `POST_PRANDIAL`, `RANDOM`, `HBA1C`.
- **OpdVisit:** `organizationId`, `patientId`, `visitAt`, `recordedByUserId`, `clinicianId`, `status`, `reason`, `onset`, `symptoms[]`, `assessment`, `planAdjustment`, `chronicPlanChangeConfirmed`, `outcome`, `clinicianReviewedAt`, optional `prescriptionDocumentId`, `planUpdateDraftId`, `carePlanId`, `vitalsRecordId`, timestamps.
- **VisitReview:** `organizationId`, `patientId`, `coordinatorUserId`, `visitAt`, `assistantRunAt`, `answers[]`, `completedAt`, timestamps. Each answer is schema-defined; see visit-assist flow in `backend/visit-assist.ts`.

### Prescription capture → OCR → clinician verification

Upload goes to private document storage and creates a metadata record. A BullMQ job carries the document id; the worker retrieves bytes, runs PaddleOCR when configured, optionally structures OCR into candidate medicine rows, then persists a draft for clinician review. Verified data becomes active medication records; uncertain or failed extraction becomes a clinical-review case. Image review/finalization is explicitly clinician-controlled.

- **PrescriptionDocument:** `patientId`, optional `opdVisitId`, `clinicOrganizationId`, `apexcareOrganizationId`, `source`, `status`, `fileName`, `mimeType`, `storageKey`, `storageProvider`, `originalFileName`, `sizeBytes`, `sha256`, `analysisStatus`, `ocrLines[{text,confidence,page,boundingBox}]`, `ocrFullText`, `ocrEngine`, `ocrEngineVersion`, `ocrProcessedAt`, `ocrWarningCode`, `processingVersion`, `processingStage`, `processingAttempts`, `safeLastErrorCode`, `structuringProvider`, `structuringModel`, `structuringPromptVersion`, `structuringSchemaVersion`, `clinicalReviewReason`, `capturedByUserId`, `capturedAt`, `verifiedByUserId`, `verifiedAt`, `staffSubmittedByUserId`, `staffSubmittedAt`, timestamps.
- **MedicationDraft:** `patientId`, clinic/ApexCare organization ids, `prescriptionDocumentId`, `extractionSource`, `status`, `rawText`, `medications[]`, `extractedByUserId`, `verifiedByUserId`, `verifiedAt`, `rejectionReason`, `clinicalReviewRequired`, `clinicalReviewReason`, `analysisVersion`, `staffSubmittedByUserId`, `staffSubmittedAt`, timestamps. Each medicine: `name`, `strength`, `dose`, `route`, `frequency`, `duration`, `instructions`, `confidence`, `sourceText`.
- **MedicationRecord:** patient/tenant ids, `prescriptionDocumentId`, `medicationDraftId`, medicine fields (`name`, `strength`, `dose`, `route`, `frequency`, `duration`, `instructions`), `status`, `startedAt`, `discontinuedAt`, `discontinuedReason`, `createdByUserId`, `updatedByUserId`, `medicationKey`, timestamps.
- **MedicationHistory:** patient/tenant ids, `medicationRecordId`, source document/draft ids, `version`, `action`, `snapshot{medicine fields,status}`, `reason`, `changedByUserId`, `changedAt`, timestamps.
- **ClinicalReviewCase:** patient/tenant ids, source prescription/draft ids, `clinicClinicianId`, optional `apexcareAssignedUserId`, `reasonCode`, `reason`, `status`, `decision`, `decisionReason`, clinic/ApexCare review timestamps and SLA (`clinicReviewDueAt`), `reviewedByUserId`, `reviewedAt`, timestamps. **ClinicalReviewEvent:** case/patient/tenant ids, `eventType`, `fromStatus`, `toStatus`, `actorUserId`, `actorType`, `decision`, `reason`, timestamps.
- **PaddleOCR line data:** `text`, optional `confidence` (0–1), `page`, `boundingBox`. The OCR service validates image/PDF size and page limits; it returns text, scores, and polygons. Text is unverified until a clinician checks the source image.

### Lab PDF → extraction → normalized results → interpretation

PDF upload is stored with idempotency and content-hash checks. Queue workers extract embedded PDF text or call PaddleOCR, structure test results through configured AI/rules, save normalized results, optionally generate clinician/patient interpretation, and mark clinician review status.

- **LabDocument:** patient/tenant ids, `source`, `status`, `fileName`, `mimeType`, `storageKey`, `sizeBytes`, `sha256`, `storageProvider`, `idempotencyKey`, `uploadedByUserId`, `uploadedAt`, `extractionStatus`, `extractionWarningCode`, `ocrLines[{text,confidence,page,boundingBox}]`, `ocrEngine`, `ocrEngineVersion`, `ocrProcessedAt`, `ocrWarningCode`, `processingVersion`, `processingStage`, `processingAttempts`, `safeLastErrorCode`, `extractionError`, `extractionStartedAt`, `extractedText`, `extractionVersion`, `structuringStatus`, `structuringProvider`, `structuringModel`, `structuringPromptVersion`, `structuringSchemaVersion`, `structuringError`, `structuringStartedAt`, `structuringVersion`, `structuredAt`, `structuredResultCount`, `interpretationStatus`, `interpretationError`, `interpretationStartedAt`, `interpretationVersion`, `interpretedAt`, timestamps.
- **LabResult:** organization/ApexCare/patient/document ids, `testName`, `normalizedTestName`, `valueNumber`, `valueText`, `unit`, `referenceLow`, `referenceHigh`, `referenceRangeText`, `abnormalFlag`, `specimen`, `sourceText`, `sourcePage`, `extractionConfidence`, `extractionMethod`, `extractionModel`, `reviewStatus`, `parserVersion`, `resultKey`, timestamps.
- **LabInterpretation:** organization/ApexCare/patient/document ids, `interpretationKey`, `interpretationVersion`, `provider`, `model`, `patientLanguage`, `clinicianSummary`, `patientSummary`, `suggestedDiscussionPoints[]`, `urgentReview`, `confidence`, `status`, `clinicianReviewStatus`, `clinicianReviewedByUserId`, `clinicianReviewedAt`, `clinicianApprovedSummary`, `patientApprovedSummary`, timestamps.

### Chronic-care referral → enrollment → assessment → plan → execution

Clinic referral creates an ApexCare work item. Staff SLA jobs escalate overdue referrals. Enrollment schedules coordinator contact and collects general history; dietitian assessment can enqueue plan generation. Drafts use configured AI or deterministic rules, require clinician approval, then approved care plans are executed against jurisdiction/versioned protocols with milestones and coordinator tasks.

- **ApexCareReferral:** patient, clinic/ApexCare organization ids, `referredByUserId`, `condition`, `status`, `referredAt`, `staffEscalationDueAt`, `staffEscalatedAt`, `enrolledAt`, `enrolledByUserId`, timestamps.
- **ApexCareEnrollment:** patient and clinic/ApexCare ids, `status`, `enrolledAt`, `endedAt`, `enrolledByUserId`, `coordinatorCallDueAt`, `coordinatorCallStatus`, `coordinatorCalledAt`, `generalHistoryId`, `generalHistoryStatus`, `generalHistoryUpdatedAt`, `generalHistoryRecordedAt`, legacy `generalHistoryCompletedAt`, `dietitianAssessmentStatus`, `carePlanDraftId`, `carePlanGenerationStatus`, `carePlanGenerationJobId`, `carePlanGenerationAttempt`, `carePlanGenerationError`, `carePlanGenerationAssessmentId`, timestamps.
- **ApexCareGeneralHistory:** enrollment/patient/clinic/ApexCare ids, `status`, `questionnaireVersion`, `answers[]`, `notes`, collector/updater ids, `collectedAt`, `recordedAt`, `events[]`, legacy review fields (`submittedAt`, `reviewedByUserId`, `reviewedAt`, `reviewNotes`, `reviewEvents[]`), timestamps. Answer: `questionId`, `section`, `question`, `answer`, `details`; section is past medical/family/social/allergies/reproductive/prior investigations; answer is yes/no/unknown/declined. Event: `eventType`, `actorUserId`, `actorRole`, `notes`, `createdAt`.
- **DietitianAssessment:** patient/tenant ids, `dietitianUserId`, optional `apexCareEnrollmentId`, `remarks`, arbitrary structured `assessmentData`, `completedAt`, timestamps.
- **CarePlanDraft:** organization/patient ids, `condition`, `status`, `draftType`, optional prior care plan/version, source assessment/OPD visit ids, `changeSummary`, generator/approver ids and timestamps, clinician notification/review/fallback SLA fields, rejection fields, `source (AI|RULES)`, `provider`, `model`, `inputSnapshot`, `plan{summary,goals[],tasks[],clinicalInterventionNeeded,confidence,safetyNotes[]}`, timestamps. Goal: `title`, `target`, `unit`, `rationale`; task: `type`, `title`, `dueDay`, `rationale`.
- **CarePlan:** organization/patient ids, `condition`, `status`, `startDate`, `endDate`, `summary`, `goals[]`, `version`, `sourceDraftId`, `versionHistory[]`, created/approved/last-adjusted user ids and dates, timestamps. Version snapshot carries `version`, `summary`, goals, task snapshots (`type,title,dueAt,status`), `sourceDraftId`, approver, approval/capture dates.
- **CareProtocol:** `protocolKey`, `version`, `condition`, `status`, `jurisdiction`, `durationDays`, `milestones[]`, timestamps. Milestone definition: `key`, `label`, `offsetDays`, `sequence`, `reviewRequired`.
- **CarePlanExecution:** organization/patient/plan ids, `condition`, `protocolKey`, `protocolVersion`, `status`, `startDate`, `endDate`, `activationKey`, timestamps.
- **CarePlanMilestone:** organization/patient/plan/execution ids, `key`, `offsetDays`, `day`, `dueAt`, `status`, `reviewRequired`, completion date/user, timestamps.
- **CareTask:** organization/patient/plan ids, optional execution/milestone ids, `taskKey`, `planVersion`, `type`, `title`, `dueAt`, `status`, completion date/user, `contactStatus`, last-contact date/user, `contactNotes`, timestamps.
- **ProgramConsent** is captured with program/method/version, consent and communication-consent booleans, recorder, and optional withdrawal date (listed above).

### Monitoring, patient follow-up, communication, review queues

- **PatientReview:** organization/patient/care-plan/execution/milestone ids, `reviewKey`, `status`, `dueAt`, `startedAt`, `completedAt`, `completedByUserId`, `contactStatus`, `lastContactedAt`, `lastContactedByUserId`, `contactNotes`, `questions[]`, optional `vitalsRecordId`, `notes`, optional `adherenceSnapshot`, timestamps. Question: `questionId`, `topic`, `question`, `answer`; topics are medication adherence, diet adherence, lifestyle adherence, labs, symptoms, care plan, patient concerns.
- **PatientReview adherenceSnapshot:** `periodStartAt`, `periodEndAt`, `totalDueTasks`, `completedTasks`, `skippedTasks`, `overdueTasks`, `pendingTasks`, `completionRate`, `actionedRate`, `byType` (mixed per-task-type detail), `generatedAt`.
- **PatientReviewSummary:** organization/patient/review/execution/milestone ids, `summaryKey`, `version`, `language`, `status`, `clinicianSummary`, `patientSummary`, `suggestedActions[]`, `clinicianReviewRequired`, `provider`, `model`, `generatedAt`, `generationStartedAt`, `attempts`, `lastError`, timestamps.
- **ClinicalSignal:** organization/patient ids, `sourceType`, `sourceId`, `signalKey`, `kind`, `priority`, `status`, `summary`, `evidence`, `reviewedByUserId`, `reviewedAt`, `reviewNotes`, `actionTaskId`, timestamps.
- **CoordinatorEscalation:** organization/patient/execution/review/milestone ids, `escalationKey`, `reason`, `priority`, `status`, `evidence`, `openedAt`, `resolvedAt`, `resolvedByUserId`, `outcome`, `resolutionNotes`, timestamps.
- **PatientCommunication:** organization/patient ids, optional `carePlanId`/`taskId`, `purpose`, `channel`, `language`, `message`, `status`, `idempotencyKey`, `sentAt`, `failureReason`, timestamps. Messages are queued through configured worker flow, not sent synchronously by every route.
- **ServiceCase:** organization/clinic/ApexCare/patient ids, `requestedByUserId`, `service (DIETITIAN|ENDOCRINOLOGY)`, `status`, optional `assignedApexcareUserId`, `reason`, `handoffSummary`, timestamps.
- **Notification:** `notificationKey`, `organizationId`, `recipientUserId`, `eventType`, `title`, `body`, optional `href`, `priority`, `aggregateType`, `aggregateId`, arbitrary `payload`, `readAt`, timestamps. Events originate through the durable outbox/dispatcher; socket events refresh clients.
- **OutboxEvent:** `organizationId`, `eventKey`, `eventType`, `aggregateType`, `aggregateId`, arbitrary `payload`, `status`, `attempts`, `availableAt`, `processingStartedAt`, `publishedAt`, `lastError`, timestamps.
- **VisitReview:** `organizationId`, `patientId`, `coordinatorUserId`, `visitAt`, `assistantRunAt`, `answers[]`, `completedAt`, timestamps. Each answer: `questionId`, `topic`, `question`, `answer`; topics include medication adherence, home BP, symptoms, labs, lifestyle, care plan, follow-up. Assistant prompts and extraction are in `backend/visit-assist.ts`.

## Async queues and state-changing jobs

Redis/BullMQ queue names from `backend/queues.ts`: `apexcare-reminders`, `apexcare-ai-care-plans`, `apexcare-prescription-analysis`, `apexcare-operational`, `apexcare-lab-processing`. Jobs carry domain IDs and tenant context, not full file payloads. They have stable job IDs, bounded retention, retries, and exponential backoff.

- **Prescription:** analyze `{documentId}`; verify `{documentId,draftId}`.
- **Lab:** extract and structure `{documentId,organizationId,patientId,apexcareOrganizationId,processingVersion}`.
- **AI care-plan:** generate `{patientId,clinicOrganizationId,apexcareOrganizationId,clinicianId,enrollmentId,assessmentId,attempt}`.
- **Operational/reminder:** referral/enrollment/review/draft/milestone/task ids and due times; reminders include task and optional organization/patient ids.
- Workers re-read and validate current database state before mutations, update per-document/per-plan processing states, and emit outbox notifications where appropriate.

## Configuration-sensitive paths

- Prescription OCR is disabled by default unless `PRESCRIPTION_OCR_ENABLED=true` with `PRESCRIPTION_OCR_BASE_URL` and `PRESCRIPTION_OCR_API_KEY`; the service uses an internal bearer token. Prescription structuring is separately gated (`PRESCRIPTION_STRUCTURING_ENABLED`) and uses its configured endpoint/model/key.
- Medical document structuring (labs) has a separate enable flag and endpoint/model/key, with fallback to prescription structuring credentials in `config.ts`.
- Storage selects local filesystem or S3-compatible settings. Lab PDFs default to `./storage/labs`; prescription storage defaults to `./storage/prescriptions`.
- AI care-plan generation depends on the configured provider/credentials and has a deterministic rules fallback in the care-plan generator. A feature being present in source does not prove it is enabled in the running environment.
- This is a source-derived view. Actual live traffic, environment secrets, cloud buckets, and production database contents are not inferred here.

## Source map

- API middleware and mount points: `backend/app.ts`, `backend/routes.ts`, `backend/routes/*.routes.ts`.
- Persisted entities: `backend/models.ts`.
- Runtime config: `backend/config.ts`.
- Queues and jobs: `backend/queues.ts`, `backend/workers/`, `backend/reminder.worker.ts`.
- Prescription/lab OCR and extraction: `backend/medical-document-ocr.ts`, `backend/prescription-analysis.ts`, `backend/lab-pdf-extraction.ts`, `backend/lab-result-structuring.ts`, `services/paddleocr/main.py`.
- Frontend API adapter: `frontend/lib/api.ts`.
