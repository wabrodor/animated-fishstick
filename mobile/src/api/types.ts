export type PatientUser = {
  id: string;
  name?: string;
  email?: string;
  roles: string[];
  organizationId?: string;
  mustChangePassword?: boolean;
  patientLoginId?: string;
};

export type PatientRecord = {
  _id: string;
  name?: { first?: string; last?: string } | string;
  phone?: string;
  whatsapp?: string;
  preferredLanguage?: string;
  communicationPreferences?: PatientCommunicationPreferences;
  medicalRecordNumber?: string;
  dateOfBirth?: string;
  sexAtBirth?: string;
  clinicContact?: { name?: string; phone?: string; whatsapp?: string };
};

export type PatientCommunicationPreferences = { phoneCalls: boolean; whatsappMessages: boolean; appNotifications: boolean; updatedSource?: 'PATIENT' | 'STAFF' | 'SYSTEM' };

export type PatientNotification = { _id: string; title: string; body: string; createdAt: string; readAt?: string | null; href?: string; priority?: 'HIGH' | 'MEDIUM' | 'LOW' };

export type PatientMeResponse = {
  patient: PatientRecord;
  account: { id: string; name?: string; email?: string };
  // Optional future-safe field. It is only used when the backend actually returns it.
  clinicContact?: { name?: string; phone?: string; whatsapp?: string };
};

export type CareTask = {
  _id: string;
  title: string;
  dueAt?: string;
  status?: string;
  type?: string;
  description?: string;
};

export type CareGoal = { title: string; target?: string; description?: string };
export type Medication = {
  _id: string;
  name: string;
  strength?: string;
  dose?: string;
  route?: string;
  frequency?: string;
  duration?: string;
  instructions?: string;
};

export type AdherenceSummary = {
  percentage: number;
  period?: string;
  label?: string;
};

export type PatientCareResponse = {
  patient: PatientRecord;
  plan?: { condition?: string; status?: string; goals?: CareGoal[] } | null;
  completedTasks: number;
  totalTasks: number;
  pendingTasks: CareTask[];
  tasks: CareTask[];
  medications: Medication[];
  labSummaries: Array<{ _id: string; patientApprovedSummary?: string; createdAt?: string }>;
  // Read-only only; do not synthesize this value from care-task completion.
  adherenceSummary?: AdherenceSummary;
};

export type VitalRecord = {
  _id: string;
  recordedAt?: string;
  source?: string;
  bloodPressure?: { systolic?: number; diastolic?: number; pulse?: number };
  weightKg?: number;
  pulse?: number;
};

export type Appointment = {
  _id: string;
  patientId: string | { _id: string };
  clinicianId?: string | { _id: string; name?: string };
  startsAt: string;
  endsAt?: string;
  type: 'FOLLOW_UP' | 'LAB_REVIEW' | 'GENERAL';
  reason?: string;
  status: 'SCHEDULED' | 'NEEDS_RESCHEDULE' | 'COMPLETED' | 'CANCELLED' | 'NO_SHOW' | string;
  source?: string;
};

export type LabDocument = {
  _id: string;
  fileName?: string;
  status?: string;
  extractionStatus?: string;
  structuringStatus?: string;
  interpretationStatus?: string;
  createdAt?: string;
  uploadedAt?: string;
};

export type LabResult = {
  _id: string;
  testName: string;
  valueText: string;
  valueNumber?: number;
  unit?: string;
  referenceRangeText?: string;
  abnormalFlag?: 'HIGH' | 'LOW' | 'NORMAL' | 'UNKNOWN';
  reviewStatus?: 'UNVERIFIED' | 'VERIFIED' | 'SUPERSEDED';
  sourceText?: string;
};

export type LabInterpretation = {
  patientSummary?: string;
  clinicianSummary?: string;
  patientApprovedSummary?: string;
  clinicianApprovedSummary?: string;
  clinicianReviewStatus?: 'PENDING' | 'APPROVED' | 'MODIFIED' | 'REJECTED';
  createdAt?: string;
};

export type ApiError = Error & { code?: string; status?: number };


export type PatientEngagementSummary = {
  patientId: string;
  generatedAt: string;
  scope: 'PATIENT_ENGAGEMENT';
  headline: string;
  narrative: string | null;
  metrics: {
    completedTasks: number;
    totalTasks: number;
    overdueTasks: number;
    dueSoonTasks: number;
    activeMedicationRecords: number;
    latestBloodPressure: { systolic: number; diastolic: number; recordedAt: string } | null;
    upcomingAppointment: { startsAt: string; status: 'REQUESTED' | 'SCHEDULED'; type: string } | null;
    latestApprovedLabSummary: string | null;
  };
  focusItems: Array<{ title: string; detail: string; type: 'CARE_TASK' | 'VITALS' | 'CARE_PLAN' }>;
  ai: { enabled: boolean; provider: string | null; model: string | null };
  limitations: string[];
};
