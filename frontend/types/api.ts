export type PatientCommunicationPreferences = {
  phoneCalls: boolean;
  whatsappMessages: boolean;
  appNotifications: boolean;
  updatedSource?: 'PATIENT' | 'STAFF' | 'SYSTEM';
};

export type Patient = {
  _id: string;
  organizationId?: string;
  medicalRecordNumber?: string;
  name: { first: string; last?: string };
  dateOfBirth?: string;
  ageAtRegistration?: number;
  sexAtBirth?: 'FEMALE' | 'MALE' | 'INTERSEX' | 'NOT_RECORDED';
  phone?: string;
  whatsapp?: string;
  preferredLanguage?: string;
  communicationPreferences?: PatientCommunicationPreferences;
  whatsappConsent?: { status?: 'GRANTED' | 'DECLINED' | 'OPTED_OUT'; purpose?: string };
  assignedClinicianId?: string;
  enrollmentStatus?: string;
  programmeConsent?: { acceptedAt?: string | number };
  labAiProcessingConsent?: { status?: 'GRANTED' | 'DECLINED'; policyVersion?: string; recordedAt?: string; recordedByUserId?: string };
  status?: string;
  conditions?: Array<{ code: string; status?: string; diagnosedAt?: string }>;
};

export type CreatePatientInput = {
  name: {
    first: string;
    last?: string;
  };

  ageAtRegistration: number;
  sexAtBirth?: 'FEMALE' | 'MALE' | 'INTERSEX' | 'NOT_RECORDED';

  assignedClinicianId: string;

  diagnosis: {
    condition: 'HYPERTENSION';
    diagnosedAt?: string;
    notes?: string;
  };
};

export type Diagnosis = {
  _id: string;
  condition: string;
  status: string;
  diagnosedAt: string;
  source?: string;
};

export type PatientReviewAnswer = {
  questionId: string;
  topic: string;
  question: string;
  answer?: string;
};

export type VisitReviewAnswer = {
  questionId: string;
  topic:
    | 'MEDICATION_ADHERENCE'
    | 'HOME_BP'
    | 'SYMPTOMS'
    | 'LABS'
    | 'LIFESTYLE'
    | 'CARE_PLAN'
    | 'FOLLOW_UP';
  question: string;
  answer?: string;
};

export type VisitReview = {
  _id: string;
  patientId: string;
  coordinatorUserId: string;
  visitAt: string;
  assistantRunAt: string;
  completedAt?: string;
  answers: VisitReviewAnswer[];
};

export type CarePlan = {
  _id: string;
  condition: string;
  status: string;
  startDate: string;
  endDate?: string;
  summary?: string;
  goals: Array<{ title: string; target: string; unit?: string }>;
  version: number;
  approvedAt?: string;
};
export type VitalRecord = {
  _id: string;
  recordedAt: string;
  source?: string;
  bloodPressure?: { systolic?: number; diastolic?: number; pulse?: number };
  weightKg?: number;
};
export type OpdVisit = {
  _id: string;
  appointmentId?: string;
  patientReviewId?: string;
  coordinatorIntakeAnswers?: Array<{ questionId: string; topic: string; question: string; answer?: string }>;
  visitAt: string;
  status?: 'OPEN' | 'COMPLETED' | 'PLAN_UPDATE_REQUESTED';
  reason?: string;
  onset?: string;
  symptoms?: string[];
  assessment?: string;
  outcome?: 'NO_PLAN_CHANGE' | 'PLAN_UPDATE_REQUIRED';
  clinicianId?: string;
  vitalsRecordId?: string;
  prescriptionDocumentId?: string;
  planUpdateDraftId?: string;
  carePlanGenerationStatus?: 'NOT_REQUIRED' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  carePlanGenerationError?: string;
  medicationChanged?: boolean;
  notes?: string;
  orderedInvestigations?: string[];
  otherInvestigation?: string;
  triageOverrideLevel?: string;
  triageAcknowledgedAt?: string;
  triageEvaluations?: Array<{ protocolId: string; protocolVersion: string; triageLevel: string; reasonCodes: string[]; pathwayStatus: string; measurementQuality: string; meanSystolic?: number; meanDiastolic?: number; requiresImmediateAcknowledgement: boolean; assignedQueue: string }>;
};
export type OpdTriageWorklistItem = {
  _id: string;
  visitAt: string;
  reason?: string;
  effectiveTriageLevel?: string;
  triageOverrideLevel?: string;
  triageEvaluations?: Array<{ triageLevel: string; assignedQueue: string; reasonCodes: string[] }>;
  patientId: string | { _id: string; name: { first: string; last?: string }; medicalRecordNumber?: string };
};
export type ServiceCase = {
  _id: string;
  service: "DIETITIAN" | "ENDOCRINOLOGY";
  status: "REQUESTED" | "ASSIGNED" | "SCHEDULED" | "COMPLETED" | "CANCELLED";
  reason: string;
  patientId: string;
  requestedByUserId: string;
  assignedApexcareUserId?: string;
  createdAt?: string;
};
export type CoordinatorReview = {
  _id: string;
  patientId: string;
  carePlanId: string;
  executionId: string;
  milestoneId: string;
  reviewKey: string;
  opdVisitId?: string;
  appointmentId?: string;
  appointmentStartsAt?: string;
  appointmentStatus?: Appointment['status'];
  opdVisitStatus?: 'OPEN' | 'COMPLETED' | 'PLAN_UPDATE_REQUESTED';
  opdVisitOutcome?: 'NO_PLAN_CHANGE' | 'PLAN_UPDATE_REQUIRED';
  medicationChanged?: boolean;
  opdAssessment?: string;
  orderedInvestigations?: string[];
  otherInvestigation?: string;
  prescriptionDocumentId?: string;
  planUpdateDraftId?: string;
  carePlanGenerationStatus?: 'NOT_REQUIRED' | 'QUEUED' | 'PROCESSING' | 'COMPLETED' | 'FAILED';
  status: 'OPEN' | 'IN_PROGRESS' | 'COMPLETED' | 'SKIPPED' | 'CANCELLED';
  dueAt: string;
  startedAt?: string;
  completedAt?: string;
  contactStatus: 'NOT_CONTACTED' | 'CONTACTED' | 'UNANSWERED' | 'MESSAGE_QUEUED';
  lastContactedAt?: string;
  contactNotes?: string;
  whatsappReplyDeadlineAt?: string;
  whatsappReplyReceivedAt?: string;
  whatsappReplyAppointmentAt?: string;
  whatsappCallRequired?: boolean;
  reviewType?: 'CLINIC_REVIEW' | 'LAB_ONLY';
  coordinatorIntakeAt?: string;
  clinicianHandoffAt?: string;
  labDocumentId?: string;
  vitalsRecordId?: string;
  labOrderId?: string;
  workflowStage?: 'CONTACT' | 'APPOINTMENT' | 'INTAKE' | 'CLINICIAN_OPD' | 'LAB_FOLLOWUP' | 'CLINICIAN_LAB_REVIEW' | 'FINAL_HANDOFF' | 'COMPLETED';
  vitals?: { bloodPressure?: { systolic: number; diastolic: number }; weightKg?: number; bloodSugar?: { value: number; unit: string } };
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  daysOverdue: number;
  questions: Array<{
    questionId: string;
    topic: string;
    question: string;
    answer?: string;
  }>;
  answers?: PatientReviewAnswer[];
  milestone: {
    key: string;
    day: number;
    dueAt: string;
    status: string;
  };
  patient: {
    _id: string;
    name: string;
    medicalRecordNumber?: string;
    enrollmentStatus?: string;
    condition?: string | null;
    phone?: string | null;
    whatsapp?: string | null;
    communicationPreferences?: PatientCommunicationPreferences;
    whatsappConsentStatus?: 'GRANTED' | 'DECLINED' | 'OPTED_OUT' | null;
  };
};

export type CoordinatorReviewContactStatus = CoordinatorReview['contactStatus'];

export type CareQueueTask = {
  _id: string;
  patientId: string;
  carePlanId: string;
  executionId?: string;
  milestoneId?: string;
  taskKey?: string;
  requiresCoordinatorClaim?: boolean;
  assignedCoordinatorUserId?: string | null;
  assignedCoordinatorName?: string | null;
  isClaimedByCurrentUser?: boolean;
  claimedAt?: string | null;
  coordinatorOutcome?: ClinicalSignalCoordinatorOutcome | null;
  coordinatorOutcomeNotes?: string | null;
  coordinatorOutcomeAt?: string | null;
  coordinatorOutcomeByUserId?: string | null;
  type: 'OPD_VISIT' | 'VITALS' | 'LAB' | 'MEDICATION' | 'DIETITIAN_SESSION' | 'FOLLOW_UP';
  title: string;
  dueAt: string;
  status: 'PENDING' | 'COMPLETED' | 'SKIPPED' | 'OVERDUE';
  completedAt?: string;
  contactStatus: 'NOT_CONTACTED' | 'CONTACTED' | 'UNANSWERED' | 'MESSAGE_QUEUED';
  lastContactedAt?: string;
  contactNotes?: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  patient: {
    _id: string;
    name: { first: string; last?: string };
    medicalRecordNumber?: string;
    enrollmentStatus?: string;
    condition?: string | null;
    phone?: string | null;
    whatsapp?: string | null;
    communicationPreferences?: PatientCommunicationPreferences;
  };
};

export type CareQueue = {
  canClaimCoordinatorFollowUps?: boolean;
  counts: {
    overdueVisits: number;
    incompleteLabs: number;
    missedCareTasks: number;
    pendingReviews: number;
  };
  overdueVisits: CareQueueTask[];
  incompleteLabs: CareQueueTask[];
  missedCareTasks: CareQueueTask[];
  tasks: CareQueueTask[];
  reviews: CoordinatorReview[];
};

export type NewDiagnosisQueueItem = {
  patientId: string;

  medicalRecordNumber?: string;

  patientName: string;

  diagnosedAt: string | null;

  enrollmentStatus:
    | 'NOT_ENROLLED'
    | 'ENROLLED'
    | 'CARE_PLAN_REVIEW'
    | 'ACTIVE_CARE'
    | 'INACTIVE';

  assignedClinicianId?: string;
  assignedClinicianName?: string | null;
  condition?: string;
  referralId?: string;
  referredAt?: string;
  staffEscalationDueAt?: string;
  staffEscalatedAt?: string | null;
};

export type VisitAssistQuestion = {
  id: string;
  topic:
    | 'MEDICATION_ADHERENCE'
    | 'HOME_BP'
    | 'SYMPTOMS'
    | 'LABS'
    | 'LIFESTYLE'
    | 'CARE_PLAN'
    | 'FOLLOW_UP';

  question: string;
  answerType: 'TEXT' | 'YES_NO' | 'CHOICE';
  choices?: string[];
  reason: string;
};

export type VisitAssist = {
  patientId: string;
  generatedAt: string;

  missingInformation: Array<{
    key: string;
    label: string;
    importance: 'LOW' | 'MEDIUM' | 'HIGH';
  }>;

  questions: VisitAssistQuestion[];
};


export type Role =
  | "CLINIC_ADMIN"
  | "CLINICIAN"
  | "CLINIC_COORDINATOR"
  | "APEXCARE_COORDINATOR"
  | "APEXCARE_DIETITIAN"
  | "APEXCARE_SPECIALIST"
  | "PLATFORM_ADMIN"
  | "PATIENT";
export type Me = {
  id: string;
  name: string;
  email: string;
  roles: Role[];
  organizationId: string;
  organization?: {
    id: string;
    name: string;
    type?: string;
    status?: string;
    phone?: string | null;
    addressLine1?: string | null;
    addressLine2?: string | null;
    city?: string | null;
    district?: string | null;
    state?: string | null;
    postalCode?: string | null;
  } | null;
  organizationName?: string | null;
  clinicAdminUser?: { id: string; name: string; username: string } | null;
  mustChangePassword?: boolean;
};


export type LabDocument = {
  _id: string;
  fileName: string;
  status?: string;
  extractionStatus?: string;
  structuringStatus?: string;
  structuringError?: string;
  interpretationStatus?: string;
  interpretationError?: string;
  processingStage?: string;
  processingVersion?: number;
  processingAttempts?: number;
  safeLastErrorCode?: string;
  extractionWarningCode?: string;
  ocrEngine?: string;
  ocrEngineVersion?: string;
  ocrWarningCode?: string;
  structuredResultCount?: number;
  uploadedAt?: string;
  createdAt?: string;
};

export type LabResult = {
  _id: string;
  testName: string;
  valueNumber?: number;
  valueText: string;
  unit?: string;
  referenceLow?: number;
  referenceHigh?: number;
  referenceRangeText?: string;
  abnormalFlag: 'HIGH' | 'LOW' | 'NORMAL' | 'UNKNOWN';
  extractionConfidence?: number;
  reviewStatus?: 'UNVERIFIED' | 'VERIFIED' | 'SUPERSEDED';
  sourceText?: string;
  sourcePage?: number;
  extractionMethod?: string;
};

export type LabInterpretation = {
  _id: string;
  clinicianSummary: string;
  patientSummary: string;
  suggestedDiscussionPoints?: string[];
  urgentReview?: boolean;
  confidence?: number;
  status?: string;
  clinicianReviewStatus: 'PENDING' | 'APPROVED' | 'MODIFIED' | 'REJECTED';
  clinicianApprovedSummary?: string;
  patientApprovedSummary?: string;
  patientLanguage?: string;
  provider?: string;
  model?: string;
  createdAt?: string;
};

export type Appointment = {
  _id: string;
  patientId: string | { _id: string; name: { first: string; last?: string }; medicalRecordNumber?: string };
  clinicianId: string | { _id: string; name: string };
  startsAt: string;
  endsAt: string;
  type: 'FOLLOW_UP' | 'LAB_REVIEW' | 'GENERAL';
  reason?: string;
  status: 'REQUESTED' | 'SCHEDULED' | 'NEEDS_RESCHEDULE' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW';
  source?: 'MANUAL' | 'CARE_PLAN';
  patientReviewId?: string;
  rescheduleNote?: string;
  createdAt?: string;
};

export type ClinicalSignalCoordinatorOutcome = 'REACHED' | 'NO_ANSWER' | 'APPOINTMENT_SCHEDULED' | 'PATIENT_DECLINED' | 'ESCALATED' | 'OTHER';

export type ClinicalSignalCoordinatorFollowUp = {
  taskId: string;
  carePlanId: string;
  status: 'PENDING' | 'COMPLETED' | 'SKIPPED' | 'OVERDUE';
  dueAt: string;
  assignedCoordinatorUserId?: string | null;
  assignedCoordinatorName?: string | null;
  claimedAt?: string | null;
  outcome?: ClinicalSignalCoordinatorOutcome | null;
  outcomeNotes?: string | null;
  outcomeAt?: string | null;
  outcomeByUserId?: string | null;
  outcomeByName?: string | null;
  completedAt?: string | null;
};

export type ClinicalSignal = {
  _id: string;
  patientId: string;
  sourceType: 'LAB_INTERPRETATION' | 'ADHERENCE_REVIEW';
  kind: 'URGENT_LAB' | 'ABNORMAL_LAB' | 'LOW_ADHERENCE' | 'REPEATED_MISSED_TASKS';
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  status: 'OPEN' | 'REVIEWED' | 'ACTION_REQUIRED' | 'DISMISSED';
  summary: string;
  evidence?: unknown;
  coordinatorFollowUp?: ClinicalSignalCoordinatorFollowUp | null;
  createdAt?: string;
};

export type ApexCareExpertOpinion = {
  _id: string;
  clinic?: { _id: string; name: string } | null;
  patientId: string;
  labDocumentId: string;
  clinicalSignalId: string;
  requestedAt: string;
  status: 'APEXCARE_REVIEW' | 'CLINICIAN_REVIEW' | 'CLOSED';
  verdict?: string;
  recommendations?: string[];
  clinicianDecision?: 'ACCEPTED' | 'MODIFIED' | 'DECLINED';
  clinicianDecisionNotes?: string;
  carePlanDraftId?: string;
  patient?: { _id: string; name: { first?: string; last?: string }; medicalRecordNumber?: string };
  document?: { _id: string; fileName: string; uploadedAt?: string; structuringStatus?: string } | null;
  results?: LabResult[];
  interpretation?: LabInterpretation;
};

export type Medication = {
  _id: string;
  name: string;
  strength?: string;
  dose?: string;
  route?: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
  status: 'ACTIVE' | 'DISCONTINUED';
  startedAt?: string;
  discontinuedAt?: string;
  catalogueMatch?: {
    status?: "NOT_MATCHED" | "PENDING_CONFIRMATION" | "CONFIRMED" | "REJECTED";
    confirmationSource?: "SYSTEM_AUTO_MATCH" | "CLINICIAN";
    medicineCatalogueId?: string;
    sourceId?: string;
    brandName?: string;
    dosageForm?: string;
    releaseType?: string;
    confirmedAt?: string;
    confirmationNote?: string;
    identityWarnings?: string[];
    ingredients?: Array<{ ingredientName: string; normalizedIngredient: string; strengthText?: string; strengthValue?: number; strengthUnit?: string }>
  };
};

export type MedicationHistoryRecord = {
  _id: string;
  medicationRecordId: string;
  prescriptionDocumentId: string;
  version: number;
  action: 'CREATED' | 'UPDATED' | 'DISCONTINUED' | 'CATALOGUE_MATCH_CONFIRMED' | 'CATALOGUE_MATCH_AUTO_CONFIRMED' | 'CATALOGUE_MATCH_REJECTED';
  snapshot: Medication;
  reason?: string;
  changedByUserId: string;
  changedAt: string;
};

export type CarePlanExecution = {
  execution: Record<string, any>;
  milestones: Array<Record<string, any>>;
  tasks: Array<Record<string, any>>;
};


export type PrescriptionDocument = {
  _id: string;
  fileName?: string;
  status?: string;
  analysisStatus?: string;
  clinicalReviewReason?: string;
  capturedAt?: string;
  createdAt?: string;
};

export type MedicationDraft = {
  _id: string;
  status?: string;
  clinicalReviewRequired?: boolean;
  medications?: Array<{ _id?: string; name: string; strength?: string; dose?: string; route?: string; frequency?: string; duration?: string; instructions?: string; sourceText?: string; catalogueIdentity?: { status: 'PENDING_CONFIRMATION' | 'CONFIRMED' | 'RESEARCH_REQUESTED'; medicineCatalogueId?: string; brandName?: string; researchRequestId?: string } }>;
  createdAt?: string;
};


export type ClinicalReviewCase = {
  _id: string;
  patientId: string;
  prescriptionDocumentId: string;
  medicationDraftId: string;
  clinicClinicianId: string;
  status: 'CLINICIAN_REVIEW' | 'APEXCARE_REVIEW' | 'APPROVED' | 'REJECTED' | string;
  reviewStage?: 'PRESCRIPTION_VERIFICATION' | 'MEDICINE_IDENTITY_REVIEW';
  reason?: string;
  reasonCode?: string;
  clinicReviewDueAt?: string;
  createdAt?: string;
};

export type ClinicalReviewDetail = {
  reviewCase: ClinicalReviewCase;
  draft?: MedicationDraft | null;
  document?: PrescriptionDocument | null;
  events: Array<{ _id: string; eventType: string; actorType: string; reason?: string; createdAt?: string; medicationEdits?: Array<{ index: number; before?: Record<string, unknown>; after?: Record<string, unknown> }> }>;
};

export type CoordinatorEscalation = {
  _id: string;
  patientId?: string;
  reason?: string;
  status?: 'OPEN' | 'RESOLVED' | string;
  createdAt?: string;
  escalationType?: string;
  outcome?: string;
};


export type SubscriptionSummary = {
  planCode: string;
  status: string;
  activePatientLimit: number;
  activePatientCount: number;
  availablePatientSlots: number;
  currentPeriodStart?: string;
  currentPeriodEnd?: string;
};

export type ClinicTeamMember = {
  _id: string;
  name: string;
  email: string;
  roles: Role[];
  status: string;
  mustChangePassword?: boolean;
  createdAt?: string;
};

export type ApexCareReferralFollowUp = {
  _id: string;
  channel: 'PHONE' | 'EMAIL' | 'WHATSAPP' | 'OTHER';
  outcome: 'CONTACTED' | 'NO_RESPONSE' | 'LEFT_MESSAGE' | 'OTHER';
  notes: string;
  createdByUserId: string;
  createdByName: string;
  createdAt?: string;
  updatedAt?: string;
};

export type ApexCareReferralContact = {
  name: string;
  email: string;
};

export type ApexCareReferral = {
  _id: string;
  clinic?: { _id: string; name: string } | null;

  clinicContacts?: {
    referringClinician?: ApexCareReferralContact | null;
    clinicAdmin?: ApexCareReferralContact | null;
  };

  patientId: string;
  condition?: string;
  status?: string;
  referredAt?: string;
  staffEscalationDueAt?: string;
  staffEscalatedAt?: string | null;

  followUpHistory?: ApexCareReferralFollowUp[];

  patient?: Pick<
    Patient,
    '_id' | 'name' | 'medicalRecordNumber' | 'phone'
  > | null;
};

export type ApexCareCoordinatorCallStatus =
  | 'PENDING'
  | 'CONTACTED'
  | 'NO_ANSWER'
  | 'ESCALATED';

/** Outcomes a coordinator is allowed to submit to the call-outcome endpoint. */
export type ApexCareCoordinatorCallOutcome = Exclude<
  ApexCareCoordinatorCallStatus,
  'PENDING'
>;

export type ApexCareGeneralHistoryStatus =
  | 'NOT_STARTED'
  | 'IN_PROGRESS'
  | 'RECORDED';

export type ApexCareGeneralHistorySection =
  | 'PAST_MEDICAL'
  | 'FAMILY'
  | 'SOCIAL'
  | 'ALLERGIES'
  | 'REPRODUCTIVE'
  | 'PRIOR_INVESTIGATIONS';

/**
 * Yes / No / Unknown / Declined is intentionally explicit. Do not use a
 * boolean here: Unknown and Declined are clinically and operationally distinct.
 */
export type ApexCareGeneralHistoryAnswerValue =
  | 'YES'
  | 'NO'
  | 'UNKNOWN'
  | 'DECLINED';

export type ApexCareGeneralHistoryAnswer = {
  questionId: string;
  section: ApexCareGeneralHistorySection;
  question: string;
  answer: ApexCareGeneralHistoryAnswerValue;
  /** Conditional details collected only when the question requires follow-up. */
  details?: string;
};

export type CoordinatorMedicationHistoryEntry = {
  name: string;
  strength?: string;
  dose?: string;
  route?: string;
  frequency?: string;
  duration?: string;
  status: 'CURRENT' | 'PREVIOUS' | 'UNSURE';
  source: 'CLINICIAN_INTERVIEW' | 'PATIENT_REPORTED' | 'PACKAGING_REPORTED' | 'DOCUMENT_SUPPORTED';
  verificationStatus: 'REPORTED_BY_CLINICIAN' | 'DOCUMENT_REVIEWED' | 'CLINICIAN_VERIFIED' | 'NEEDS_CLARIFICATION';
  notes?: string;
};

export type CoordinatorAllergyHistoryEntry = {
  substance: string;
  reactionType: 'ALLERGY' | 'SIDE_EFFECT' | 'UNKNOWN';
  reaction?: string;
  severity: 'MILD' | 'MODERATE' | 'SEVERE' | 'UNKNOWN';
  source: 'CLINICIAN_INTERVIEW' | 'PATIENT_REPORTED' | 'DOCUMENT_SUPPORTED';
  verificationStatus: 'REPORTED_BY_CLINICIAN' | 'DOCUMENT_REVIEWED' | 'CLINICIAN_VERIFIED' | 'NEEDS_CLARIFICATION';
};

export type PatientMedicationDocument = {
  _id: string;
  patientId: string;
  documentType: 'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING';
  fileName: string;
  mimeType: string;
  patientNote?: string;
  status: 'PENDING_COORDINATOR_REVIEW' | 'REVIEWED' | 'NEEDS_CLARIFICATION';
  reviewNote?: string;
  createdAt?: string;
};

export type ApexCareGeneralHistory = {
  _id: string;
  enrollmentId: string;
  patientId: string;
  status: 'IN_PROGRESS' | 'RECORDED';
  questionnaireVersion: string;
  answers: ApexCareGeneralHistoryAnswer[];
  medicationEntries?: CoordinatorMedicationHistoryEntry[];
  medicationHistoryCompleteness?: 'COMPLETE_AS_REPORTED' | 'PARTIAL' | 'PATIENT_UNABLE_TO_RECALL' | 'DOCUMENT_REQUESTED' | 'NOT_ASSESSED';
  allergyStatus?: 'KNOWN_ALLERGY' | 'NO_KNOWN_ALLERGIES_REPORTED' | 'UNKNOWN' | 'NOT_ASSESSED';
  allergyEntries?: CoordinatorAllergyHistoryEntry[];
  notes?: string;
  carePlanReturnReason?: string;
  collectedByUserId?: string;
  collectedAt?: string;
  recordedAt?: string;
  events?: Array<{
    eventType: 'DRAFT_SAVED' | 'RECORDED' | 'RETURNED_FOR_CLARIFICATION';
    actorUserId: string;
    actorRole: 'APEXCARE_COORDINATOR' | 'CLINICIAN';
    createdAt: string;
  }>;
  createdAt?: string;
  updatedAt?: string;
};

/** Read-only history snapshot returned to the assigned clinic clinician. */
export type ApexCareGeneralHistoryPatientSnapshot = {
  _id: string;
  patientId: string;
  status: 'RECORDED';
  source: 'APEXCARE_COORDINATOR';
  questionnaireVersion: string;
  answers: ApexCareGeneralHistoryAnswer[];
  medicationEntries?: CoordinatorMedicationHistoryEntry[];
  medicationHistoryCompleteness?: 'COMPLETE_AS_REPORTED' | 'PARTIAL' | 'PATIENT_UNABLE_TO_RECALL' | 'DOCUMENT_REQUESTED' | 'NOT_ASSESSED';
  allergyStatus?: 'KNOWN_ALLERGY' | 'NO_KNOWN_ALLERGIES_REPORTED' | 'UNKNOWN' | 'NOT_ASSESSED';
  allergyEntries?: CoordinatorAllergyHistoryEntry[];
  notes?: string;
  collectedAt?: string;
  collectedByName?: string;
  recordedAt?: string;
  updatedAt?: string;
};

/** Client input; collector identity and persisted status are assigned by the API. */
export type SaveApexCareGeneralHistoryInput = {
  questionnaireVersion: string;
  answers: ApexCareGeneralHistoryAnswer[];
  medicationEntries?: CoordinatorMedicationHistoryEntry[];
  medicationHistoryCompleteness?: 'COMPLETE_AS_REPORTED' | 'PARTIAL' | 'PATIENT_UNABLE_TO_RECALL' | 'DOCUMENT_REQUESTED' | 'NOT_ASSESSED';
  allergyStatus?: 'KNOWN_ALLERGY' | 'NO_KNOWN_ALLERGIES_REPORTED' | 'UNKNOWN' | 'NOT_ASSESSED';
  allergyEntries?: CoordinatorAllergyHistoryEntry[];
  notes?: string;
  /** True when the coordinator is recording the completed intake as history. */
  record?: boolean;
};

export type ApexCareEnrollment = {
  _id: string;
  clinic?: { _id: string; name: string } | null;
  patientId: string;
  clinicOrganizationId?: string;
  coordinatorCallStatus?: ApexCareCoordinatorCallStatus;
  coordinatorCallDueAt?: string;
  coordinatorCalledAt?: string;
  generalHistoryId?: string | null;
  generalHistoryStatus?: ApexCareGeneralHistoryStatus;
  generalHistoryUpdatedAt?: string | null;
  generalHistoryRecordedAt?: string | null;
  generalHistoryCompletedAt?: string | null; // legacy compatibility only
  dietitianAssessmentStatus?: 'PENDING' | 'COMPLETED';
  nutritionPlanId?: string;
  carePlanGenerationStatus?: string;
  carePlanGenerationJobId?: string | null;
  carePlanGenerationError?: string | null;
  carePlanDraftId?: string;
  status?: 'PENDING' | 'ACTIVE' | 'PAUSED' | 'ENDED';
  enrolledAt?: string;
  createdAt?: string;
  updatedAt?: string;
  patient?: Pick<Patient, '_id' | 'name' | 'conditions' | 'medicalRecordNumber' | 'phone' | 'communicationPreferences' | 'preferredLanguage'>;
  assessment?: { _id?: string; remarks?: string; assessmentData?: Record<string, unknown>; completedAt?: string } | null;
  nutritionPlan?: NutritionPlan | null;
  dietitianReferrals?: Array<{ _id: string; reason: string; status: string; createdAt?: string }>;
  dietitianWorkReasons?: Array<'INITIAL_ASSESSMENT' | 'REVIEW_DUE' | 'CLINICIAN_REFERRAL'>;
  returnedCarePlanDraft?: ApexCareReturnedPlan | null;
};

export type ApexCareReturnedPlan = {
  _id: string;
  rejectionReason?: string;
  rejectedAt?: string;
  plan: {
    summary: string;
    goals: Array<{ title: string; target?: string; unit?: string; rationale?: string }>;
    tasks: Array<{ type: string; title: string; dueDay: number; rationale?: string }>;
    clinicalInterventionNeeded: boolean;
    confidence: number;
    safetyNotes: string[];
  };
};

export type NutritionPlan = {
  _id: string;
  patientId: string;
  enrollmentId: string;
  carePlanId?: string;
  version: number;
  status: 'READY' | 'ACTIVE' | 'SUPERSEDED';
  reviewReason: 'ROUTINE_90_DAY' | 'CLINICIAN_REFERRAL';
  summary: string;
  dietaryPattern?: string;
  foodPreferences?: string;
  allergiesOrIntolerances?: string;
  activityLevel?: string;
  nutritionGoals?: string;
  nextReviewAt: string;
  createdAt?: string;
};

export type ApexCareDietitianOverview = {
  pendingAssessments: number;
  assignedReferrals: number;
  reviewsDue: number;
  activePlans: number;
};

export type ApexCareActiveNutritionPlan = NutritionPlan & {
  patient: Pick<Patient, '_id' | 'name' | 'conditions' | 'medicalRecordNumber' | 'phone'> | null;
};

export type ApexCareActiveNutritionPlanPage = {
  data: ApexCareActiveNutritionPlan[];
  pagination: { page: number; limit: number; total: number; pages: number };
  searchRequired?: boolean;
};

export type ApexCareFallbackDraft = {
  _id: string;
  patientId: string;
  patient?: Pick<Patient, '_id' | 'name' | 'medicalRecordNumber'> | null;
  clinic?: { _id: string; name: string } | null;
  condition: string;
  status: 'CLINICIAN_REVIEW' | 'GENERATED' | 'APPROVED' | 'REJECTED' | 'EXPIRED';
  draftType?: 'INITIAL' | 'AMENDMENT';
  basedOnVersion?: number;
  fallbackEligibleAt?: string;
  changeSummary?: string;
  plan: {
    summary: string;
    goals: Array<{ title: string; target?: string; rationale?: string }>;
    tasks: Array<{ type: string; title: string; dueDay: number; rationale?: string }>;
    clinicalInterventionNeeded: boolean;
    confidence: number;
    safetyNotes: string[];
  };
};

export type ApexCareMedicationReviewCase = {
  _id: string;
  patientId: string;
  patient?: Pick<Patient, '_id' | 'name' | 'medicalRecordNumber'> | null;
  clinic?: { _id: string; name: string } | null;
  prescriptionDocumentId: string;
  medicationDraftId: string;
  status: string;
  reason?: string;
  reasonCode?: string;
  apexcareAssignedUserId?: string | null;
  clinicReviewDueAt?: string;
  createdAt?: string;
};

export type ApexCareMedicationReviewDetail = {
  reviewCase: ApexCareMedicationReviewCase;
  draft?: { _id: string; status: string; medications?: Array<{ name: string; strength?: string; dose?: string; route?: string; frequency?: string; duration?: string; instructions?: string; confidence?: number; sourceText?: string }> } | null;
  document?: { _id: string; fileName?: string; mimeType?: string; status?: string; analysisStatus?: string; clinicalReviewReason?: string; createdAt?: string } | null;
  events: Array<{ _id: string; eventType: string; actorType: string; reason?: string; createdAt?: string; medicationEdits?: Array<{ index: number; before?: Record<string, unknown>; after?: Record<string, unknown> }> }>;
};

export type DietitianServiceCase = {
  _id: string;
  clinic?: { _id: string; name: string } | null;
  patient?: Pick<Patient, '_id' | 'name' | 'medicalRecordNumber'> | null;
  patientId: string;
  service: 'DIETITIAN' | 'ENDOCRINOLOGY' | string;
  status: 'REQUESTED' | 'ASSIGNED' | 'SCHEDULED' | 'COMPLETED' | 'CANCELLED' | string;
  reason?: string;
  assignedApexcareUserId?: string;
  createdAt?: string;
};


export type PatientPortalData = {
  patient: Patient;
  plan: CarePlan | null;
  tasks: Array<{ _id: string; type: string; title: string; dueAt: string; status: 'PENDING' | 'COMPLETED' | 'SKIPPED' | 'OVERDUE'; completedAt?: string }>;
  pendingTasks: Array<{ _id: string; type: string; title: string; dueAt: string; status: 'PENDING' | 'OVERDUE' }>;
  completedTasks: number;
  totalTasks: number;
  medications: Medication[];
  labSummaries: Array<{ _id: string; labDocumentId: string; patientApprovedSummary: string; patientLanguage?: string; clinicianReviewStatus: string; createdAt?: string }>;
  services: ServiceCase[];
};


export type AppNotification = {
  _id: string;
  notificationKey: string;
  organizationId: string;
  recipientUserId: string;
  eventType: string;
  title: string;
  body: string;
  href?: string;
  priority: 'HIGH' | 'MEDIUM' | 'LOW';
  aggregateType: string;
  aggregateId: string;
  payload?: Record<string, unknown>;
  readAt?: string | null;
  createdAt: string;
};

export type NotificationList = {
  items: AppNotification[];
  unreadCount: number;
};

/** Clinic-level workload summary for clinics linked to the authenticated ApexCare organization. */
export type ApexCareClinicOverviewItem = {
  _id: string;
  name: string;
  status: 'ACTIVE' | 'SUSPENDED' | string;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  district?: string | null;
  state?: string | null;
  postalCode?: string | null;
  phone?: string | null;
  activeEnrollments: number;
  pendingReferrals: number;
  contactPending: number;
  historyIncomplete: number;
  carePlanFailed: number;
  returnedCarePlans: number;
  serviceBacklog: number;
  clinicianRequests: number;
  nutritionReviewsDue: number;
  /** Sum of workflow items; a patient may have more than one open item. */
  openWorkItems: number;
};

export type ApexCareClinicOverview = {
  clinics: ApexCareClinicOverviewItem[];
  totals: {
    clinics: number;
    activeEnrollments: number;
    pendingReferrals: number;
    contactPending: number;
    historyIncomplete: number;
    carePlanFailed: number;
    returnedCarePlans: number;
    serviceBacklog: number;
    clinicianRequests: number;
    nutritionReviewsDue: number;
  };
  generatedAt: string;
};

export type ApexCareCoordinatorNutritionReview = {
  _id: string;
  enrollmentId: string;
  patientId: string;
  clinic: { _id: string; name: string };
  patient: { _id: string; name: { first: string; last?: string }; medicalRecordNumber?: string };
  dietitianName: string | null;
  version: number;
  planStatus: 'ACTIVE';
  reviewReason: 'ROUTINE_90_DAY' | 'CLINICIAN_REFERRAL';
  carePlanAttached: boolean;
  nextReviewAt: string;
  reviewStatus: 'DUE' | 'UPCOMING';
  daysOverdue: number;
  createdAt?: string;
};

export type ApexCareCoordinatorNutritionReviewPage = {
  items: ApexCareCoordinatorNutritionReview[];
  summary: { due: number; upcoming: number; windowDays: number };
  pagination: { page: number; limit: number; total: number; pages: number };
};

export type ApexCareCoordinatorPatientItem = {
  enrollmentId: string;
  patientId: string;
  clinic: { _id: string; name: string; status?: string };
  patient: {
    _id: string;
    name: { first: string; last?: string };
    medicalRecordNumber?: string;
    phone?: string;
    whatsapp?: string;
    preferredLanguage?: string;
    communicationPreferences?: PatientCommunicationPreferences;
    enrollmentStatus?: string;
    conditions?: Array<{ code: string; status?: string; diagnosedAt?: string }>;
    status?: string;
  };
  enrollment: {
    status: 'PENDING' | 'ACTIVE' | 'PAUSED' | 'ENDED' | string;
    enrolledAt?: string;
    coordinatorCallStatus?: string;
    coordinatorCallDueAt?: string;
    generalHistoryStatus?: string;
    carePlanGenerationStatus?: string;
    returnedCarePlanDraftId: string | null;
    dietitianAssessmentStatus?: string;
  };
  nutritionPlan: {
    _id: string;
    version: number;
    status: 'READY' | 'ACTIVE' | 'SUPERSEDED';
    carePlanAttached: boolean;
    nextReviewAt: string;
  } | null;
  updatedAt?: string;
};

export type ApexCareCoordinatorPatientPage = {
  items: ApexCareCoordinatorPatientItem[];
  pagination: { page: number; limit: number; total: number; pages: number };
};

export type ApexCareEnrollmentCoordinationSummary = {
  enrollment: {
    _id: string;
    status: string;
    enrolledAt?: string;
    coordinatorCallStatus?: string;
    coordinatorCallDueAt?: string;
    generalHistoryStatus?: string;
    carePlanGenerationStatus?: string;
    carePlanGenerationError?: string;
    returnedCarePlanDraftId: string | null;
    dietitianAssessmentStatus?: string;
  };
  clinic: { _id: string; name: string; status?: string };
  patient: ApexCareCoordinatorPatientItem['patient'];
  nutritionPlan: ApexCareCoordinatorPatientItem['nutritionPlan'];
  serviceCases: Array<{ _id: string; service: string; status: string; reason?: string; assignedApexcareUserId: string | null; createdAt?: string; updatedAt?: string }>;
  clinicianRequests: Array<{ _id: string; status: string; requestedAt?: string; verdict?: string; clinicianDecision?: string }>;
  returnedCarePlan: { _id: string; status: string; rejectionReason?: string; rejectedAt?: string } | null;
};
