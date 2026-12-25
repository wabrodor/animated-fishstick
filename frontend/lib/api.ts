import type {
  CarePlan,
  CareQueue,
  CareQueueTask,
  Diagnosis,
  Me,
  OpdVisit,
  Patient,
  Role,
  ServiceCase,
  VitalRecord,
  VisitAssist,
  VisitReview,
  VisitReviewAnswer,
  CreatePatientInput,
  NewDiagnosisQueueItem,
  ClinicalSignal,
  SubscriptionSummary,
  ClinicTeamMember,
  ApexCareReferral,
  ApexCareEnrollment,
  DietitianServiceCase,
  CoordinatorReview,
  PatientReviewAnswer,
  ApexCareCoordinatorCallOutcome,
  ApexCareGeneralHistory,
  ApexCareGeneralHistoryPatientSnapshot,
  SaveApexCareGeneralHistoryInput,
  ApexCareDietitianOverview,
  ApexCareActiveNutritionPlanPage,
  ApexCareReferralFollowUp
  
} from "@/types/api";
import {
  getAccessToken,
  refreshAccessToken,
  setAccessToken,
} from "@/lib/auth-session";

export const API = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api/v1"
).replace(/\/$/, "");
export const SOCKET_URL = (
  process.env.NEXT_PUBLIC_API_URL || "http://localhost:5000/api/v1"
).replace(/\/api\/v1\/?$/, "");
const MOCK = process.env.NEXT_PUBLIC_USE_MOCK_DATA === "true";

const mockPatient: Patient = {
  _id: "demo-patient",
  medicalRecordNumber: "APX-00128",
  name: { first: "Arun", last: "Kumar" },
  phone: "+91 98765 43210",
  enrollmentStatus: "ACTIVE_CARE",
  status: "ACTIVE",
  assignedClinicianId: "demo-clinician",
  conditions: [
    {
      code: "HYPERTENSION",
      status: "CONFIRMED",
      diagnosedAt: "2026-08-10T10:00:00Z",
    },
  ],
};

const mockVitals: VitalRecord[] = [
  {
    _id: "v1",
    recordedAt: "2026-08-18T08:30:00Z",
    source: "OPD",
    bloodPressure: { systolic: 132, diastolic: 84, pulse: 76 },
    weightKg: 74.2,
  },
  {
    _id: "v2",
    recordedAt: "2026-08-11T09:15:00Z",
    source: "OPD",
    bloodPressure: { systolic: 138, diastolic: 88, pulse: 80 },
    weightKg: 74.8,
  },
  {
    _id: "v3",
    recordedAt: "2026-08-04T08:50:00Z",
    source: "HOME",
    bloodPressure: { systolic: 142, diastolic: 91, pulse: 82 },
    weightKg: 75.1,
  },
];

const mockCases: ServiceCase[] = [
  {
    _id: "sc1",
    patientId: mockPatient._id,
    requestedByUserId: "demo",
    service: "DIETITIAN",
    status: "REQUESTED",
    reason: "Dietary counselling for blood pressure control.",
  },
  {
    _id: "sc2",
    patientId: mockPatient._id,
    requestedByUserId: "demo",
    service: "ENDOCRINOLOGY",
    status: "SCHEDULED",
    reason: "Specialist review requested.",
  },
];

const mockPlan: CarePlan = {
  _id: "cp1",
  condition: "HYPERTENSION",
  status: "ACTIVE",
  startDate: "2026-08-12T18:04:13Z",
  endDate: "2026-11-10T18:04:13Z",
  goals: [
    {
      title: "Monitor blood pressure",
      target: "Record BP according to the clinician-approved schedule",
    },
    {
      title: "Complete scheduled follow-up",
      target: "Attend planned OPD review",
    },
  ],
  version: 1,
};

async function wait<T>(value: T, delay = 150) {
  await new Promise((resolve) => setTimeout(resolve, delay));
  return value;
}


function isPublicAuthPath(path: string) {
  return (
    path.startsWith('/auth/login') ||
    path.startsWith('/auth/invite-login') ||
    path.startsWith('/auth/register-organization') ||
    path.startsWith('/auth/forgot-password') ||
    path.startsWith('/auth/reset-password') ||
    path.startsWith('/patient-auth/')
  )};
function canReplay(init?: RequestInit) {
  if (!init?.body) return true;
  return (
    typeof ReadableStream === "undefined" ||
    !(init.body instanceof ReadableStream)
  );
}
async function fetchOnce(
  path: string,
  init: RequestInit | undefined,
  token?: string,
) {
  const headers = new Headers(init?.headers);
  if (
    init?.body &&
    typeof init.body === "string" &&
    !headers.has("Content-Type")
  )
    headers.set("Content-Type", "application/json");
  if (token) headers.set("Authorization", `Bearer ${token}`);
  else headers.delete("Authorization");
  return fetch(`${API}${path}`, { ...init, headers, credentials: "include" });
}

export async function authenticatedFetch(
  path: string,
  init?: RequestInit,
): Promise<Response> {
  if (isPublicAuthPath(path)) return fetchOnce(path, init);
  let token = getAccessToken();
  if (!token) token = await refreshAccessToken();
  let response = await fetchOnce(path, init, token);
  if (
    response.status !== 401 ||
    !canReplay(init) ||
    (init?.method?.toUpperCase() === "GET" && path.startsWith("/auth/"))
  )
    return response;
  const authError = await response
    .clone()
    .json()
    .catch(() => ({}));
  if (!["AUTH_INVALID", "AUTH_REQUIRED"].includes(authError?.error?.code))
    return response;
  token = await refreshAccessToken();
  response = await fetchOnce(path, init, token);
  return response;
}

export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const isMutation = Boolean(
    init?.method &&
    !["GET", "HEAD", "OPTIONS"].includes(init.method.toUpperCase()),
  );
  const notify = (ok: boolean) => {
    if (isMutation && typeof window !== "undefined")
      window.dispatchEvent(
        new CustomEvent("apexcare:feedback", { detail: { ok } }),
      );
  };
  let response: Response;
  try {
    response = await authenticatedFetch(path, init);
  } catch (cause) {
    notify(false);
    if ((cause as { code?: string })?.code) throw cause;
    const error = new Error(
      "Unable to connect to the ApexCare server. Please try again after sometime.",
    ) as Error & { code?: string; status?: number };
    error.code = "API_UNAVAILABLE";
    error.status = 0;
    throw error;
  }
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    notify(false);
    const error = body?.error;
    if (
      typeof window !== "undefined" &&
      error?.code === "PASSWORD_CHANGE_REQUIRED"
    ) {
      window.location.replace("/account/password");
      throw new Error("PASSWORD_CHANGE_REQUIRED");
    }
    const err = new Error(error?.message || "Request failed.") as Error & {
      code?: string;
      status?: number;
      warnings?: string[];
      details?: unknown;
    };
    err.code = error?.code;
    err.status = response.status;
    if (Array.isArray(error?.warnings)) err.warnings = error.warnings.filter((item: unknown): item is string => typeof item === "string");
    if (error?.details !== undefined) err.details = error.details;
    throw err;
  }
  notify(true);
  return body.data as T;
}

export async function login(email: string, password: string) {
 
  const result = await request<{ accessToken: string; user: Me }>(
    "/auth/login",
    { method: "POST", body: JSON.stringify({ email, password }) },
  );
  setAccessToken(result.accessToken);
  return result;
}

export async function loginWithInviteToken(token: string) {
  const result = await request<{ accessToken: string; user: Me }>(
    "/auth/invite-login",
    { method: "POST", body: JSON.stringify({ token }) },
  );
  setAccessToken(result.accessToken);
  return result;
}

// Request a password reset email.
export async function requestPasswordReset(email: string) {
  return request<{
    success: boolean;
    message: string;
  }>('/auth/forgot-password', {
    method: 'POST',
    body: JSON.stringify({ email: email.trim() }),
  });
}

// Submit a new password using the reset token.
export async function submitPasswordReset(
  token: string,
  newPassword: string,
) {
  return request<{
    success: boolean;
    message: string;
  }>('/auth/reset-password', {
    method: 'POST',
    body: JSON.stringify({ token, newPassword }),
  });
}
export async function updateEnrollmentProfile(
  patientId: string,
  input: {
    phone: string;
    dateOfBirth: string;
    whatsapp?: string;
    preferredLanguage?: string;
  },
) {
  return request<
    Pick<
      Patient,
      | "_id"
      | "name"
      | "phone"
      | "whatsapp"
      | "preferredLanguage"
      | "communicationPreferences"
      | "enrollmentStatus"
    >
  >(`/patients/${encodeURIComponent(patientId)}/enrollment-profile`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function enrolPatient(
  patientId: string,
  input: {
    communicationConsent: true;
    consentMethod: "VERBAL" | "WRITTEN" | "DIGITAL";
    consentVersion: string;
    whatsappConsentGiven: boolean;
  },
) {
  return request<{
    patientId: string;
    enrollmentStatus: "CARE_PLAN_REVIEW" | "ENROLLED";
    assignedClinicianId?: string;
    whatsappConsentStatus?: 'GRANTED' | 'DECLINED' | 'OPTED_OUT';
  }>(`/patients/${encodeURIComponent(patientId)}/enrol`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export type PatientAuthOtpResponse = { challengeId: string; maskedPhone: string; expiresInSeconds: number; resendAfterSeconds: number; accepted?: boolean };
export type PatientAuthSessionResponse = { accessToken: string; patient: { activationId: string; patientId: string } };

export async function getPatientAppActivationStatus(patientId: string) {
  return request<{ hasIdentity: boolean; activationId?: string; status: 'NOT_CREATED' | 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED'; activatedAt?: string; activationCodeExpiresAt?: string }>(`/patients/${encodeURIComponent(patientId)}/patient-app`);
}
export async function createPatientAppActivation(patientId: string) {
  return request<{ patientId: string; activationId: string; activationCode: string; expiresAt: string; phoneForOtp: string; displayOnce: true; instructions: string }>(`/patients/${encodeURIComponent(patientId)}/patient-app/activation`, { method: 'POST', body: JSON.stringify({}) });
}
export async function revokePatientAppAccess(patientId: string) {
  return request<{ revoked: boolean; patientId: string }>(`/patients/${encodeURIComponent(patientId)}/patient-app/revoke`, { method: 'POST', body: JSON.stringify({}) });
}
export async function requestPatientActivationOtp(activationId: string, activationCode: string) {
  return request<PatientAuthOtpResponse>('/patient-auth/activation/request-otp', { method: 'POST', body: JSON.stringify({ activationId, activationCode }) });
}
export async function verifyPatientActivationOtp(input: { challengeId: string; otp: string; pin: string; confirmPin: string }) {
  return request<PatientAuthSessionResponse>('/patient-auth/activation/verify-otp', { method: 'POST', body: JSON.stringify(input) });
}
export async function requestPatientLoginOtp(activationId: string, pin: string) {
  return request<PatientAuthOtpResponse>('/patient-auth/login/request-otp', { method: 'POST', body: JSON.stringify({ activationId, pin }) });
}
export async function verifyPatientLoginOtp(challengeId: string, otp: string) {
  return request<PatientAuthSessionResponse>('/patient-auth/login/verify-otp', { method: 'POST', body: JSON.stringify({ challengeId, otp }) });
}
export async function requestPatientPinResetOtp(activationId: string) {
  return request<PatientAuthOtpResponse & { accepted: boolean }>('/patient-auth/pin-reset/request-otp', { method: 'POST', body: JSON.stringify({ activationId }) });
}
export async function verifyPatientPinResetOtp(input: { challengeId: string; otp: string; newPin: string; confirmPin: string }) {
  return request<{ reset: boolean; message: string }>('/patient-auth/pin-reset/verify-otp', { method: 'POST', body: JSON.stringify(input) });
}
export function savePatientAuthSession(result: PatientAuthSessionResponse) {
  setAccessToken(result.accessToken);
  if (typeof window !== 'undefined') localStorage.setItem('apexcare_user', JSON.stringify({ id: result.patient.patientId, name: 'Patient', email: '', roles: ['PATIENT'], mustChangePassword: false, patientLoginId: result.patient.activationId }));
}

export async function me() {
  if (typeof window !== 'undefined') {
    try {
      const cached = JSON.parse(localStorage.getItem('apexcare_user') || '{}') as { roles?: string[] };
      if (cached.roles?.includes('PATIENT')) {
        const result = await patientMe();
        return { id: result.account.id, name: result.account.name, email: result.account.email || '', roles: ['PATIENT'] as Role[], organizationId: result.patient.organizationId || '', mustChangePassword: false };
      }
    } catch { /* Fall through to normal session endpoint so callers receive the auth error. */ }
  }
  if (MOCK)
    return wait<Me>({
      id: "demo-clinician",
      name: "Dr. Maya Nair",
      email: "maya@clinic.test",
      roles: ["CLINICIAN"],
      organizationId: "demo-org",
      mustChangePassword: false,
    });
  return request<Me>("/me");
}

export async function patientMe() {
  return request<{
    patient: import("@/types/api").Patient;
    account: { id: string; name: string; email: string; loginId?: string };
  }>("/patient/me");
}

export async function updatePatientCommunicationPreferences(
  input: Pick<import("@/types/api").PatientCommunicationPreferences, 'phoneCalls' | 'whatsappMessages' | 'appNotifications'>,
) {
  return request<{
    patientId: string;
    communicationPreferences: import("@/types/api").PatientCommunicationPreferences;
    whatsappConsentStatus: 'GRANTED' | 'OPTED_OUT';
  }>("/patient/communication-preferences", {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function patientCare() {
  return request<import("@/types/api").PatientPortalData>("/patient/care");
}

export async function completePatientTask(
  taskId: string,
  status: "COMPLETED" | "SKIPPED" = "COMPLETED",
) {
  return request<import("@/types/api").PatientPortalData["tasks"][number]>(
    `/patient/tasks/${encodeURIComponent(taskId)}`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    },
  );
}

export async function subscription() {
  return request<SubscriptionSummary>("/subscription");
}

export async function clinicTeam() {
  return request<ClinicTeamMember[]>("/clinic-team");
}

export async function createClinicTeamMember(input: {
  name: string;
  email: string;
  role: "CLINICIAN" | "CLINIC_COORDINATOR";
  autoGeneratePassword?: boolean;
  temporaryPassword?: string;
}) {
  const created = await request<
    Omit<ClinicTeamMember, "_id"> & {
      id: string;
      emailNotificationSent?: boolean;
    }
  >("/clinic-team", { method: "POST", body: JSON.stringify(input) });
  return { ...created, _id: created.id };
}

export async function updateClinicTeamMemberStatus(
  userId: string,
  status: "ACTIVE" | "SUSPENDED",
) {
  return request<ClinicTeamMember>(
    `/clinic-team/${encodeURIComponent(userId)}/status`,
    { method: "PATCH", body: JSON.stringify({ status }) },
  );
}

export async function apexCoordinatorQueue(clinicId?: string, limit?: number) {
  const params = new URLSearchParams();
  if (clinicId) params.set("clinicId", clinicId);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  return request<ApexCareEnrollment[]>(
    `/apexcare/coordinator-queue${query ? `?${query}` : ""}`,
  );
}

export async function reviseReturnedCarePlan(
  enrollmentId: string,
  draftId: string,
  input: Record<string, unknown>,
) {
  return request<{ status: string; jobId: string }>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/care-plan-drafts/${encodeURIComponent(draftId)}/revise`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function apexDietitianQueue() {
  return request<ApexCareEnrollment[]>("/apexcare/dietitian-queue");
}

export async function apexDietitianOverview() {
  return request<ApexCareDietitianOverview>("/apexcare/dietitian-overview");
}

export async function searchApexDietitianActivePlans(
  search: string,
  page = 1,
  limit = 20,
) {
  const params = new URLSearchParams({
    search,
    page: String(page),
    limit: String(limit),
  });
  return request<ApexCareActiveNutritionPlanPage>(
    `/apexcare/dietitian-active-plans?${params.toString()}`,
  );
}

export async function apexCarePlanFallbackQueue() {
  return request<import("@/types/api").ApexCareFallbackDraft[]>(
    "/apexcare/care-plan-review-queue",
  );
}

export async function fallbackApproveCarePlan(
  patientId: string,
  draftId: string,
) {
  return request(
    `/apexcare/patients/${encodeURIComponent(patientId)}/hypertension/care-plan-drafts/${encodeURIComponent(draftId)}/fallback-approve`,
    { method: "PATCH" },
  );
}

export async function apexClinicalReviewQueue() {
  return request<import("@/types/api").ApexCareMedicationReviewCase[]>(
    "/apexcare/clinical-review-queue",
  );
}

export async function claimApexClinicalReview(caseId: string) {
  return request<import("@/types/api").ApexCareMedicationReviewCase>(
    `/apexcare/clinical-review-cases/${encodeURIComponent(caseId)}/claim`,
    { method: "PATCH" },
  );
}

export async function apexClinicalReviewCase(caseId: string) {
  return request<import("@/types/api").ApexCareMedicationReviewDetail>(
    `/apexcare/clinical-review-cases/${encodeURIComponent(caseId)}`,
  );
}

export async function decideApexClinicalReview(
  caseId: string,
  input: { decision: "APPROVE" | "REJECT"; reason?: string },
) {
  return request(
    `/apexcare/clinical-review-cases/${encodeURIComponent(caseId)}/decision`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function fetchApexCarePrescriptionImage(
  patientId: string,
  documentId: string,
): Promise<Blob> {
  const response = await authenticatedFetch(
    `/apexcare/patients/${encodeURIComponent(patientId)}/prescription-documents/${encodeURIComponent(documentId)}/image`,
    {
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(
      payload?.error?.message || "Unable to open the prescription image.",
    );
  }
  return response.blob();
}

export async function submitDietitianAssessment(
  patientId: string,
  input: {
    remarks: string;
    assessmentData?: Record<string, unknown>;
    reviewReason?: "ROUTINE_90_DAY" | "CLINICIAN_REFERRAL";
    referralCaseId?: string;
  },
) {
  return request<{
    assessment: {
      _id: string;
      remarks: string;
      assessmentData?: Record<string, unknown>;
    };
    nutritionPlan: import("@/types/api").NutritionPlan;
    carePlanAttached: boolean;
  }>(`/apexcare/patients/${encodeURIComponent(patientId)}/nutrition-plan`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export async function apexReferrals(clinicId?: string, limit?: number) {
  const params = new URLSearchParams();
  if (clinicId) params.set("clinicId", clinicId);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  return request<ApexCareReferral[]>(
    `/apexcare/referrals${query ? `?${query}` : ""}`,
  );
}

export async function recordApexCareReferralFollowUp(
  referralId: string,
  input: {
    channel: ApexCareReferralFollowUp['channel'];
    outcome: ApexCareReferralFollowUp['outcome'];
    notes: string;
  },
): Promise<ApexCareReferralFollowUp> {
  return request<ApexCareReferralFollowUp>(
    `/apexcare/referrals/${encodeURIComponent(referralId)}/follow-ups`,
    {
      method: 'POST',
      body: JSON.stringify(input),
    },
  );
}

export async function apexcareReferrals() {
  return request<ApexCareReferral[]>("/care-queue/apexcare-referrals");
}

export async function apexServiceCases(clinicId?: string, limit?: number) {
  const params = new URLSearchParams();
  if (clinicId) params.set("clinicId", clinicId);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  return request<DietitianServiceCase[]>(
    `/apexcare/service-cases${query ? `?${query}` : ""}`,
  );
}

export async function apexCoordinatorClinicOverview() {
  return request<import("@/types/api").ApexCareClinicOverview>(
    "/apexcare/clinics/overview",
  );
}

export async function apexCoordinatorPatients(
  input: {
    clinicId?: string;
    q?: string;
    status?: "ALL" | "PENDING" | "ACTIVE" | "PAUSED" | "ENDED";
    page?: number;
    limit?: number;
  } = {},
) {
  const params = new URLSearchParams();
  if (input.clinicId) params.set("clinicId", input.clinicId);
  if (input.q?.trim()) params.set("q", input.q.trim());
  if (input.status) params.set("status", input.status);
  if (input.page) params.set("page", String(input.page));
  if (input.limit) params.set("limit", String(input.limit));
  const query = params.toString();
  return request<import("@/types/api").ApexCareCoordinatorPatientPage>(
    `/apexcare/patients${query ? `?${query}` : ""}`,
  );
}

export async function apexCareEnrollmentCoordinationSummary(
  enrollmentId: string,
) {
  return request<import("@/types/api").ApexCareEnrollmentCoordinationSummary>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/coordination-summary`,
  );
}

export async function careCoordinationSummary(patientId: string) {
  return request<{
    generatedAt?: string;
    counts: {
      overdueTasks: number;
      skippedTasks: number;
      dueSoonTasks: number;
      unclaimedFollowUps: number;
      openEscalations: number;
    };
    ai: {
      narrative?: string | null;
    };
    recommendations: string[];
    attentionItems: Array<{
      source: string;
      sourceId: string;
      operationalPriority: "HIGH" | "MEDIUM" | "LOW";
      title: string;
      reason: string;
      suggestedNextStep: string;
    }>;
  }>(`/patients/${encodeURIComponent(patientId)}/ai-coordination-summary`);
}

export async function apexCoordinatorNutritionReviews(
  input: {
    clinicId?: string;
    scope?: "ALL" | "DUE" | "UPCOMING";
    page?: number;
    limit?: number;
    windowDays?: number;
  } = {},
) {
  const params = new URLSearchParams();
  if (input.clinicId) params.set("clinicId", input.clinicId);
  if (input.scope) params.set("scope", input.scope);
  if (input.page) params.set("page", String(input.page));
  if (input.limit) params.set("limit", String(input.limit));
  if (input.windowDays) params.set("windowDays", String(input.windowDays));
  const query = params.toString();
  return request<import("@/types/api").ApexCareCoordinatorNutritionReviewPage>(
    `/apexcare/nutrition-review-tracking${query ? `?${query}` : ""}`,
  );
}

export async function updateCoordinatorCall(
  enrollmentId: string,
  status: ApexCareCoordinatorCallOutcome,
) {
  return request<ApexCareEnrollment>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/coordinator-call`,
    {
      method: "PATCH",
      body: JSON.stringify({ status }),
    },
  );
}

/** Read the saved general medical history attached to an ApexCare enrollment. */
export async function apexGeneralMedicalHistory(enrollmentId: string) {
  return request<ApexCareGeneralHistory | null>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/general-history`,
  );
}

/** Save a draft or record the coordinator-collected history. No clinician approval is involved. */
export async function saveApexGeneralMedicalHistory(
  enrollmentId: string,
  input: SaveApexCareGeneralHistoryInput,
) {
  return request<ApexCareGeneralHistory>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/general-history`,
    {
      method: "PUT",
      body: JSON.stringify(input),
    },
  );
}

export async function requestApexCareMedicationDocuments(enrollmentId: string, requestedTypes: Array<'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING'>) {
  return request<{ requestId: string; channel: 'APP' | 'WHATSAPP' | 'MANUAL'; channelReason?: string; status: string; requestedTypes: string[] }>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/medication-document-requests`,
    { method: 'POST', body: JSON.stringify({ requestedTypes }) },
  );
}

export async function apexCareMedicationDocuments(enrollmentId: string) {
  return request<import("@/types/api").PatientMedicationDocument[]>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/medication-documents`,
  );
}

export async function reviewApexCareMedicationDocument(
  enrollmentId: string,
  documentId: string,
  status: 'REVIEWED' | 'NEEDS_CLARIFICATION',
  reviewNote?: string,
) {
  return request<import("@/types/api").PatientMedicationDocument>(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/medication-documents/${encodeURIComponent(documentId)}/review`,
    { method: 'PATCH', body: JSON.stringify({ status, reviewNote }) },
  );
}

export async function fetchApexCareMedicationDocumentImage(enrollmentId: string, documentId: string): Promise<Blob> {
  const response = await authenticatedFetch(
    `/apexcare/enrollments/${encodeURIComponent(enrollmentId)}/medication-documents/${encodeURIComponent(documentId)}/image`,
    { cache: 'no-store' },
  );
  if (!response.ok) throw new Error('Unable to open the patient-submitted document.');
  return response.blob();
}

export async function uploadPatientMedicationDocument(input: {
  documentType: 'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING';
  file: File;
  patientNote?: string;
}) {
  const imageBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Unable to read the selected image.'));
    reader.readAsDataURL(input.file);
  });
  return request<import('@/types/api').PatientMedicationDocument>('/patient/medication-documents', {
    method: 'POST',
    body: JSON.stringify({
      documentType: input.documentType,
      fileName: input.file.name || 'medication-document.jpg',
      mimeType: input.file.type,
      imageBase64,
      patientNote: input.patientNote,
    }),
  });
}

/** Read the latest recorded coordinator-collected history in Patient 360. */
export async function patientApexGeneralHistory(patientId: string) {
  return request<ApexCareGeneralHistoryPatientSnapshot | null>(
    `/patients/${encodeURIComponent(patientId)}/apexcare/general-history`,
  );
}

export async function updateApexServiceCase(
  caseId: string,
  status: "SCHEDULED" | "COMPLETED" | "CANCELLED",
  handoffSummary?: string,
) {
  return request<DietitianServiceCase>(
    `/apexcare/service-cases/${encodeURIComponent(caseId)}/status`,
    {
      method: "PATCH",
      body: JSON.stringify({ status, handoffSummary }),
    },
  );
}

export async function patients() {
  if (MOCK) return wait([mockPatient]);
  return request<Patient[]>("/patients");
}

export async function createPatient(input: CreatePatientInput) {
  return request<Patient>("/patients", {
    method: "POST",

    body: JSON.stringify(input),
  });
}

export async function newDiagnosisQueue() {
  return request<NewDiagnosisQueueItem[]>("/care-queue/new-diagnoses");
}

export async function visitAssist(patientId: string) {
  if (MOCK) {
    return wait<VisitAssist>({
      patientId,
      generatedAt: new Date().toISOString(),

      missingInformation: [
        {
          key: "MEDICATION_ADHERENCE",
          label: "Medication-taking pattern since the last visit",
          importance: "HIGH",
        },
        {
          key: "HOME_BP",
          label: "Home blood-pressure monitoring frequency",
          importance: "HIGH",
        },
        {
          key: "SYMPTOMS",
          label: "Current symptoms or new concerns",
          importance: "HIGH",
        },
      ],

      questions: [
        {
          id: "medication-adherence",
          topic: "MEDICATION_ADHERENCE",
          question:
            "Have you missed any prescribed medicines since your last visit?",
          answerType: "CHOICE",
          choices: ["No", "1–2 doses", "Several doses", "Not sure"],
          reason:
            "Medication-taking information is not present in the available visit context.",
        },
        {
          id: "home-bp-frequency",
          topic: "HOME_BP",
          question:
            "How often have you checked your blood pressure at home since the last visit?",
          answerType: "CHOICE",
          choices: [
            "Daily",
            "2–3 times a week",
            "Occasionally",
            "Not checking",
          ],
          reason:
            "Home-monitoring frequency is not reliably captured in the current record.",
        },
        {
          id: "current-symptoms",
          topic: "SYMPTOMS",
          question:
            "Have you had any new symptoms or concerns since your last visit?",
          answerType: "YES_NO",
          choices: ["Yes", "No"],
          reason:
            "Current symptom information is not available in the structured visit data.",
        },
      ],
    });
  }

  return request<VisitAssist>(
    `/patients/${encodeURIComponent(patientId)}/hypertension/visit-assist`,
    {
      method: "POST",
      body: "{}",
    },
  );
}

export async function patientById(id: string) {
  if (MOCK) return wait(mockPatient);
  return request<Patient>(`/patients/${encodeURIComponent(id)}`);
}

export async function diagnoses(id: string) {
  if (MOCK)
    return wait<Diagnosis[]>([
      {
        _id: "d1",
        condition: "HYPERTENSION",
        status: "CONFIRMED",
        diagnosedAt: "2026-08-10T10:00:00Z",
        source: "CLINICIAN",
      },
    ]);
  return request<Diagnosis[]>(`/patients/${encodeURIComponent(id)}/diagnoses`)};


export async function carePlanCommunications(id: string) {
  return request<Array<Record<string, unknown>>>(
    `/patients/${encodeURIComponent(id)}/care-plan-communications`,
  );
}

export async function plans(id: string) {
  if (MOCK) return wait([mockPlan]);
  return request<CarePlan[]>(`/patients/${encodeURIComponent(id)}/care-plans`);
}

export async function patientVitals(id: string) {
  if (MOCK) return wait(mockVitals);
  return request<VitalRecord[]>(`/patients/${encodeURIComponent(id)}/vitals`);
}

export async function opd(id: string) {
  if (MOCK)
    return wait<OpdVisit[]>([
      {
        _id: "o1",
        visitAt: "2026-08-18T09:00:00Z",
        reason: "Hypertension follow-up",
        notes: "BP improving; continue current plan.",
      },
    ]);
  return request<OpdVisit[]>(`/patients/${encodeURIComponent(id)}/opd-visits`);
}

export async function opdEncounterQueue() {
  return request<
    Array<
      OpdVisit & {
        patient: {
          _id: string;
          name: string;
          medicalRecordNumber?: string;
          condition?: string;
        };
      }
    >
  >("/opd/encounters");
}

export async function opdTriageStatus() {
  if (MOCK)
    return {
      enabled: false,
      configured: false,
      protocolId: "APEX_HTN_OPD_ADULT",
      protocolVersion: "1.1",
    };
  return request<{
    enabled: boolean;
    configured: boolean;
    protocolId: string;
    protocolVersion: string;
  }>("/opd-triage/status");
}

export type OpdRoutingConfig = {
  backupClinicianId: string;
  redAcknowledgementTimeoutSeconds: number;
  orangeAcknowledgementTimeoutSeconds: number;
};

export async function opdTriageRouting() {
  return request<OpdRoutingConfig>("/opd-triage/routing");
}

export async function updateOpdTriageRouting(input: OpdRoutingConfig) {
  return request<{
    configured: boolean;
    protocolId: string;
    protocolVersion: string;
    approvalReferencePresent: boolean;
  }>("/opd-triage/routing", { method: "PATCH", body: JSON.stringify(input) });
}

export async function acknowledgeOpdTriage(patientId: string, visitId: string) {
  return request(
    `/patients/${encodeURIComponent(patientId)}/opd-visits/${encodeURIComponent(visitId)}/triage/acknowledge`,
    { method: "PATCH", body: JSON.stringify({}) },
  );
}

export async function overrideOpdTriage(
  patientId: string,
  visitId: string,
  triageLevel: string,
  reason: string,
) {
  return request(
    `/patients/${encodeURIComponent(patientId)}/opd-visits/${encodeURIComponent(visitId)}/triage/override`,
    { method: "PATCH", body: JSON.stringify({ triageLevel, reason }) },
  );
}

export async function createOpdVisit(
  patientId: string,
  input: {
    reason: string;
    appointmentId?: string;
    reviewHandoffId?: string;
    patientReviewId?: string;
    openOnly?: boolean;
    onset?: string;
    symptoms?: string[];
    vitals?: {
      source: "OPD";
      recordedAt: string;
      bloodPressure?: {
        systolic: number;
        diastolic: number;
        pulse?: number;
        unit: "MMHG";
      };
      measurementContext?: string;
    };
    triageIntake?: Record<string, unknown>;
  },
) {
  return request<{ _id: string; status: string }>(
    `/patients/${encodeURIComponent(patientId)}/opd-visits`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function completeOpdVisit(
  patientId: string,
  visitId: string,
  input: {
    assessment: string;
    outcome: "NO_PLAN_CHANGE" | "PLAN_UPDATE_REQUIRED";
    planAdjustment?: string;
    clinicianSuspectsAcuteOrganInjury?: "YES" | "NO" | "UNKNOWN";
    clinicianSignificantRise?: boolean;
    clinicianApprovedPriorityModifier?: boolean;
    clinicianPriorityReason?: string;
    disposition?:
      | "NO_CHRONIC_PLAN_CHANGE"
      | "REQUEST_CARE_PLAN_REVISION"
      | "REFER_OR_TRANSFER";
    referralDestination?: string;
    referralMethod?: string;
    receivingFacilityContact?: string;
    handoverAt?: string;
    orderedInvestigations?: Array<
      "LIPID_PROFILE" | "HBA1C" | "CBC" | "CRP" | "RFT" | "LFT" | "OTHER"
    >;
    otherInvestigation?: string;
    medicationChanged?: boolean;
  },
) {
  return request(
    `/patients/${encodeURIComponent(patientId)}/opd-visits/${encodeURIComponent(visitId)}/complete`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function patientCases(id: string) {
  if (MOCK) return wait(mockCases);
  return request<ServiceCase[]>(
    `/patients/${encodeURIComponent(id)}/service-cases`,
  );
}

export async function createPatientServiceCase(
  patientId: string,
  input: {
    service: "DIETITIAN" | "ENDOCRINOLOGY";
    reason: string;
    sourceOpdVisitId?: string;
  },
) {
  return request<import("@/types/api").ServiceCase>(
    `/patients/${encodeURIComponent(patientId)}/service-cases`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function coordinatorReviews(
  status: "OPEN" | "IN_PROGRESS" | "COMPLETED" = "OPEN",
) {
  if (MOCK) {
    return wait<CoordinatorReview[]>([]);
  }
  return request<CoordinatorReview[]>(`/coordinator/reviews?status=${status}`);
}

export async function coordinatorLabOrders() {
  if (MOCK)
    return wait<
      Array<{
        _id: string;
        patientId: string;
        patientReviewId?: string;
        opdVisitId?: string;
        orderedAt: string;
        tests: string[];
        otherTest?: string;
        status: string;
        followupKind?: "LAB" | "PRESCRIPTION";
        patient: {
          _id: string;
          name: string;
          medicalRecordNumber?: string;
          condition?: string;
          phone?: string;
          whatsapp?: string;
        };
        encounter?: {
          _id: string;
          visitAt: string;
          reason?: string;
          assessment?: string;
        };
      }>
    >([]);
  return request<
    Array<{
      _id: string;
      patientId: string;
      patientReviewId?: string;
      opdVisitId?: string;
      orderedAt: string;
      tests: string[];
      otherTest?: string;
      status: string;
      followupKind?: "LAB" | "PRESCRIPTION";
      patient: {
        _id: string;
        name: string;
        medicalRecordNumber?: string;
        condition?: string;
        phone?: string;
        whatsapp?: string;
      };
      encounter?: {
        _id: string;
        visitAt: string;
        reason?: string;
        assessment?: string;
      };
    }>
  >("/coordinator/lab-orders");
}

export async function updateCoordinatorReviewContact(
  reviewId: string,
  outcome: "CONTACTED" | "UNANSWERED",
  notes?: string,
) {
  if (MOCK)
    return wait<CoordinatorReview>({
      _id: reviewId,
      patientId: mockPatient._id,
      carePlanId: mockPlan._id,
      executionId: "demo-execution",
      milestoneId: "demo-milestone",
      reviewKey: `demo-${reviewId}`,
      status: "IN_PROGRESS",
      dueAt: new Date().toISOString(),
      priority: "HIGH",
      daysOverdue: 0,
      contactStatus: outcome,
      questions: [],
      milestone: {
        key: "DAY_30_MAJOR_CHECKPOINT",
        day: 30,
        dueAt: new Date().toISOString(),
        status: "DUE",
      },
      patient: {
        _id: mockPatient._id,
        name: "Arun Kumar",
        medicalRecordNumber: mockPatient.medicalRecordNumber,
        enrollmentStatus: mockPatient.enrollmentStatus,
        condition: "HYPERTENSION",
        phone: mockPatient.phone,
      },
    });
  return request<CoordinatorReview>(
    `/coordinator/reviews/${encodeURIComponent(reviewId)}/contact`,
    { method: "PATCH", body: JSON.stringify({ outcome, notes }) },
  );
}

export async function recordCoordinatorReviewWhatsappReply(
  reviewId: string,
  appointmentStartsAt: string,
) {
  if (MOCK) {
    const current = await updateCoordinatorReviewContact(reviewId, "CONTACTED");
    return wait<CoordinatorReview>({
      ...current,
      contactStatus: "MESSAGE_QUEUED",
      whatsappReplyReceivedAt: new Date().toISOString(),
      whatsappReplyAppointmentAt: appointmentStartsAt,
    });
  }
  return request<CoordinatorReview>(
    `/coordinator/reviews/${encodeURIComponent(reviewId)}/whatsapp-reply`,
    { method: "PATCH", body: JSON.stringify({ appointmentStartsAt }) },
  );
}

export async function coordinatorReviewWhatsAppMessages(reviewId: string) {
  if (MOCK) return wait({ messages: [], communication: null });
  return request<{ messages: Array<{ text?: string; receivedAt: string; matchStatus: string; isOptOut: boolean }>; communication: { status: string; templateName?: string; sentAt?: string; deliveredAt?: string; readAt?: string; failureReason?: string } | null }>(
    `/coordinator/reviews/${encodeURIComponent(reviewId)}/whatsapp-messages`,
  );
}

export async function recordPatientWhatsAppConsent(patientId: string, source: 'VERBAL' | 'WRITTEN' | 'DIGITAL') {
  return request<{ patientId: string; whatsappConsentStatus: 'GRANTED' }>(`/patients/${encodeURIComponent(patientId)}/whatsapp-consent`, { method: 'PATCH', body: JSON.stringify({ consentGiven: true, source }) });
}

export async function recordCoordinatorVitals(
  patientId: string,
  input: {
    recordedAt?: string;
    source?: "OPD" | "HOME" | "OTHER";
    bloodPressure?: { systolic?: number; diastolic?: number; pulse?: number };
    weightKg?: number;
    symptoms?: string[];
    notes?: string;
  },
) {
  if (MOCK)
    return wait({
      _id: `v-${Date.now()}`,
      recordedAt: new Date().toISOString(),
      ...input,
    });
  return request<VitalRecord>(
    `/patients/${encodeURIComponent(patientId)}/vitals`,
    {
      method: "POST",
      body: JSON.stringify(input),
    },
  );
}

export async function completeCoordinatorReview(
  patientId: string,
  reviewId: string,
  input: {
    answers?: PatientReviewAnswer[];
    notes?: string;
    vitalsRecordId?: string;
  },
) {
  if (MOCK)
    return wait({
      _id: reviewId,
      patientId,
      completedAt: new Date().toISOString(),
      ...input,
    });
  return request<CoordinatorReview>(
    `/patients/${encodeURIComponent(patientId)}/care-plan-reviews/${encodeURIComponent(reviewId)}/complete`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

export async function saveCoordinatorReviewIntake(
  reviewId: string,
  input: {
    reviewType: "CLINIC_REVIEW" | "LAB_ONLY";
    answers: Array<{
      questionId: string;
      topic: string;
      question: string;
      answer: string;
    }>;
    vitals?: {
      source: "OPD";
      recordedAt: string;
      bloodPressure?: {
        systolic: number;
        diastolic: number;
        pulse?: number;
        unit: "MMHG";
      };
      weightKg?: number;
    };
  },
) {
  return request<CoordinatorReview>(
    `/coordinator/reviews/${encodeURIComponent(reviewId)}/intake`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function clinicianPatientReviewIntakes() {
  return request<
    Array<{
      _id: string;
      patientId: string;
      reviewType: "CLINIC_REVIEW" | "LAB_ONLY";
      handedOffAt: string;
      appointmentId?: string;
      answers: PatientReviewAnswer[];
      vitalsRecordId?: string;
      vitals?: {
        bloodPressure?: { systolic: number; diastolic: number };
        weightKg?: number;
        bloodSugar?: { value: number; unit: string };
      };
      opdEncounter?: {
        _id: string;
        visitAt: string;
        reason?: string;
        assessment?: string;
        status: string;
        orderedInvestigations?: string[];
        otherInvestigation?: string;
        planUpdateDraftId?: string;
      };
      patient: {
        _id: string;
        name: string;
        medicalRecordNumber?: string;
        condition?: string;
      };
    }>
  >("/clinician/patient-review-intakes");
}

export async function requestPatientReviewSnapshot(reviewId: string) {
  return request<{ status: string }>(
    `/clinician/patient-review-intakes/${encodeURIComponent(reviewId)}/snapshot`,
    { method: "POST", body: "{}" },
  );
}

export async function patientReviewSnapshot(reviewId: string) {
  return request<{
    status: string;
    clinicianSummary?: string;
    patientSummary?: string;
    suggestedActions?: string[];
    lastError?: string;
  } | null>(
    `/clinician/patient-review-intakes/${encodeURIComponent(reviewId)}/snapshot`,
  );
}

export async function completeClinicianPatientReview(
  reviewId: string,
  input: {
    decisionPath:
      | "AI_MEDICATION_SUGGESTION"
      | "APEXCARE_ESCALATION"
      | "MY_ASSESSMENT";
    assessment: string;
    planAdjustment?: string;
    medicationChanged: boolean;
    orderedInvestigations: Array<
      "LIPID_PROFILE" | "HBA1C" | "CBC" | "CRP" | "RFT" | "LFT" | "OTHER"
    >;
    otherInvestigation?: string;
    medicationChangeNotes?: string;
    apexcareService?: "DIETITIAN" | "ENDOCRINOLOGY";
    apexcareReason?: string;
  },
) {
  return request<{
    reviewId: string;
    opdVisitId: string;
    coordinatorFollowupRequired: boolean;
    labOrderId?: string;
    carePlanDraftId?: string;
  }>(
    `/clinician/patient-review-intakes/${encodeURIComponent(reviewId)}/complete`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function queue() {
  if (MOCK)
    return wait<CareQueue>({
      counts: {
        overdueVisits: 3,
        incompleteLabs: 5,
        missedCareTasks: 2,
        pendingReviews: 2,
      },
      overdueVisits: [],
      incompleteLabs: [],
      missedCareTasks: [],
      tasks: [],
      reviews: [],
    });
  return request<CareQueue>("/care-queue");
}

export type CarePlanCallback = {
  _id: string;
  patientId: string;
  status: string;
  reviewCallbackStatus: "OPEN" | "RETRY" | "ESCALATED" | "CLOSED";
  reviewCallbackCreatedAt?: string;
  reviewCallbackAttempts: Array<{
    attemptedAt: string;
    outcome: string;
    nextAction: string;
    nextActionDueAt?: string;
    notes?: string;
  }>;
  clinicianReviewDueAt?: string;
  patient: {
    _id: string;
    name: { first: string; last?: string };
    medicalRecordNumber?: string;
  };
};

export async function carePlanCallbacks() {
  if (MOCK) return wait<CarePlanCallback[]>([]);
  return request<CarePlanCallback[]>("/coordinator/care-plan-callbacks");
}

export async function recordCarePlanCallback(
  draftId: string,
  input: {
    outcome:
      | "REACHED"
      | "NO_ANSWER"
      | "LEFT_MESSAGE"
      | "RETRY_SCHEDULED"
      | "ESCALATED";
    nextAction: string;
    notes?: string;
    nextActionDueAt?: string;
  },
) {
  return request<CarePlanCallback>(
    `/coordinator/care-plan-callbacks/${encodeURIComponent(draftId)}/attempts`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

/**
 * Claim a clinical-signal follow-up for the signed-in clinic coordinator.
 * Backend: PATCH /coordinator/tasks/:taskId/claim
 */
export async function claimCoordinatorFollowUpTask(taskId: string) {
  if (MOCK)
    return wait<CareQueueTask>({
      _id: taskId,
      patientId: mockPatient._id,
      carePlanId: mockPlan._id,
      type: "FOLLOW_UP",
      title: "Patient follow-up",
      dueAt: new Date().toISOString(),
      status: "PENDING",
      contactStatus: "NOT_CONTACTED",
      priority: "MEDIUM",
      requiresCoordinatorClaim: true,
      assignedCoordinatorUserId: "demo-coordinator",
      assignedCoordinatorName: "Demo Coordinator",
      isClaimedByCurrentUser: true,
      claimedAt: new Date().toISOString(),
      patient: {
        _id: mockPatient._id,
        name: mockPatient.name,
        medicalRecordNumber: mockPatient.medicalRecordNumber,
        enrollmentStatus: mockPatient.enrollmentStatus,
        condition: "HYPERTENSION",
        phone: mockPatient.phone,
      },
    });
  return request<CareQueueTask>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}/claim`,
    {
      method: "PATCH",
    },
  );
}

/**
 * Record the result of contacting a patient on a claimed clinical-signal follow-up.
 * Backend: PATCH /coordinator/tasks/:taskId/outcome
 */
export async function recordCoordinatorFollowUpOutcome(
  taskId: string,
  input: {
    outcome:
      | "REACHED"
      | "NO_ANSWER"
      | "APPOINTMENT_SCHEDULED"
      | "PATIENT_DECLINED"
      | "ESCALATED"
      | "OTHER";
    notes?: string;
  },
) {
  if (MOCK)
    return wait<CareQueueTask>({
      _id: taskId,
      patientId: mockPatient._id,
      carePlanId: mockPlan._id,
      type: "FOLLOW_UP",
      title: "Patient follow-up",
      dueAt: new Date().toISOString(),
      status: "PENDING",
      contactStatus:
        input.outcome === "REACHED" || input.outcome === "APPOINTMENT_SCHEDULED"
          ? "CONTACTED"
          : "UNANSWERED",
      priority: "MEDIUM",
      requiresCoordinatorClaim: true,
      assignedCoordinatorUserId: "demo-coordinator",
      assignedCoordinatorName: "Demo Coordinator",
      isClaimedByCurrentUser: true,
      claimedAt: new Date().toISOString(),
      coordinatorOutcome: input.outcome,
      coordinatorOutcomeNotes: input.notes ?? null,
      coordinatorOutcomeAt: new Date().toISOString(),
      coordinatorOutcomeByUserId: "demo-coordinator",
      patient: {
        _id: mockPatient._id,
        name: mockPatient.name,
        medicalRecordNumber: mockPatient.medicalRecordNumber,
        enrollmentStatus: mockPatient.enrollmentStatus,
        condition: "HYPERTENSION",
        phone: mockPatient.phone,
      },
    });
  return request<CareQueueTask>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}/outcome`,
    {
      method: "PATCH",
      body: JSON.stringify(input),
    },
  );
}

/** Release a claimed clinical-signal follow-up so it returns to the available coordinator queue. */
export async function releaseCoordinatorFollowUpTask(taskId: string) {
  if (MOCK)
    return wait<CareQueueTask>({
      _id: taskId,
      patientId: mockPatient._id,
      carePlanId: mockPlan._id,
      type: "FOLLOW_UP",
      title: "Patient follow-up",
      dueAt: new Date().toISOString(),
      status: "PENDING",
      contactStatus: "NOT_CONTACTED",
      priority: "MEDIUM",
      requiresCoordinatorClaim: true,
      assignedCoordinatorUserId: null,
      assignedCoordinatorName: null,
      isClaimedByCurrentUser: false,
      claimedAt: null,
      patient: {
        _id: mockPatient._id,
        name: mockPatient.name,
        medicalRecordNumber: mockPatient.medicalRecordNumber,
        enrollmentStatus: mockPatient.enrollmentStatus,
        condition: "HYPERTENSION",
        phone: mockPatient.phone,
      },
    });
  return request<CareQueueTask>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}/release`,
    {
      method: "PATCH",
    },
  );
}

export async function completeCoordinatorTask(taskId: string) {
  if (MOCK)
    return wait<CareQueueTask>({
      _id: taskId,
      patientId: mockPatient._id,
      carePlanId: mockPlan._id,
      type: "FOLLOW_UP",
      title: "Coordinator follow-up",
      dueAt: new Date().toISOString(),
      status: "COMPLETED",
      contactStatus: "CONTACTED",
      priority: "MEDIUM",
      patient: {
        _id: mockPatient._id,
        name: mockPatient.name,
        medicalRecordNumber: mockPatient.medicalRecordNumber,
        enrollmentStatus: mockPatient.enrollmentStatus,
        condition: "HYPERTENSION",
      },
    });
  return request<CareQueueTask>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}`,
    { method: "PATCH", body: JSON.stringify({ status: "COMPLETED" }) },
  );
}

export async function updateCoordinatorTaskContact(
  taskId: string,
  outcome: "CONTACTED" | "UNANSWERED",
  notes?: string,
) {
  if (MOCK)
    return wait({
      _id: taskId,
      contactStatus: outcome,
      lastContactedAt: new Date().toISOString(),
      contactNotes: notes,
    });
  return request<CareQueueTask>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}/contact`,
    { method: "PATCH", body: JSON.stringify({ outcome, notes }) },
  );
}

export async function sendCoordinatorTaskMessage(taskId: string) {
  if (MOCK)
    return wait({
      _id: `msg-${taskId}`,
      status: "READY",
      purpose: "CARE_TASK_REMINDER",
      queued: true,
    });
  return request<Record<string, unknown>>(
    `/coordinator/tasks/${encodeURIComponent(taskId)}/message`,
    { method: "POST", body: "{}" },
  );
}

export async function serviceCases() {
  if (MOCK) return wait(mockCases);
  return request<ServiceCase[]>("/service-cases");
}

export async function serviceCaseById(id: string) {
  if (MOCK)
    return wait(mockCases.find((item) => item._id === id) || mockCases[0]);
  return request<ServiceCase>(`/service-cases/${encodeURIComponent(id)}`);
}

export async function progressSummary(id: string) {
  if (MOCK)
    return wait({
      latestBloodPressure: mockVitals[0].bloodPressure,
      recentReadings: mockVitals,
      trend: "IMPROVING",
      attention: [],
    });
  return request<Record<string, unknown>>(
    `/patients/${encodeURIComponent(id)}/hypertension/progress-summary`,
  );
}

export async function generateDraft(id: string) {
  if (MOCK) return wait({ _id: "draft-demo", status: "QUEUED" });
  return request(
    `/patients/${encodeURIComponent(id)}/hypertension/care-plan-drafts`,
    { method: "POST", body: "{}" },
  );
}

export async function drafts(id: string) {
  if (MOCK)
    return wait([
      {
        _id: "draft-demo",
        status: "CLINICIAN_REVIEW",
        source: "RULES",
        createdAt: new Date().toISOString(),
        clinicianReviewDueAt: new Date(Date.now() + 86400000).toISOString(),
        inputSnapshot: {
          ageYears: 58,
          sexAtBirth: "UNKNOWN",
          latestBloodPressure: {
            systolic: 138,
            diastolic: 86,
            recordedAt: new Date().toISOString(),
          },
          dataCompleteness: {
            score: 62,
            known: ["diagnosis", "bloodPressure", "coordinatorGeneralHistory"],
            missing: ["weight", "laboratoryResults", "medicationAdherence"],
          },
        },
        plan: {
          summary:
            "Synthetic example only. Review patient-specific facts and adjust this draft before approval.",
          goals: [
            {
              title: "Track blood pressure",
              target: "Record measurements using the clinic-approved schedule",
              rationale: "Trend data supports clinician review.",
            },
            {
              title: "Attend scheduled review",
              target: "Complete the planned OPD review",
              rationale: "Clinician to assess progress.",
            },
          ],
          tasks: [
            {
              type: "VITALS",
              title: "Record blood pressure and weight",
              dueDay: 0,
              rationale: "Refresh baseline measurements.",
            },
            {
              type: "OPD_VISIT",
              title: "Clinician review",
              dueDay: 30,
              rationale: "Review symptoms, measurements and current treatment.",
            },
            {
              type: "FOLLOW_UP",
              title: "Coordinator check-in",
              dueDay: 14,
              rationale: "Check access and appointment barriers.",
            },
          ],
          clinicalInterventionNeeded: true,
          confidence: 0.62,
          safetyNotes: [
            "Synthetic mock data. Not for clinical care.",
            "Medication and laboratory details are unknown and must be verified.",
          ],
        },
      },
    ]);
  return request<Array<Record<string, unknown>>>(
    `/patients/${encodeURIComponent(id)}/hypertension/care-plan-drafts`,
  );
}

export async function carePlanHistory(id: string) {
  if (MOCK) return wait({ drafts: [], plans: [], previousVersions: [] });
  return request<{
    drafts: Array<Record<string, unknown>>;
    plans: import("@/types/api").CarePlan[];
    previousVersions: Array<Record<string, unknown>>;
  }>(`/patients/${encodeURIComponent(id)}/hypertension/care-plan-history`);
}

export async function updateDraftPlan(
  patientId: string,
  draftId: string,
  plan: Record<string, unknown>,
) {
  if (MOCK) return wait({ _id: draftId, status: "CLINICIAN_REVIEW", plan });
  return request<Record<string, unknown>>(
    `/patients/${encodeURIComponent(patientId)}/hypertension/care-plan-drafts/${encodeURIComponent(draftId)}`,
    { method: "PATCH", body: JSON.stringify(plan) },
  );
}

export async function approveDraft(patientId: string, draftId: string) {
  if (MOCK) return wait(mockPlan);
  return request<CarePlan>(
    `/patients/${encodeURIComponent(patientId)}/hypertension/care-plan-drafts/${encodeURIComponent(draftId)}/approve`,
    { method: "PATCH", body: "{}" },
  );
}

export async function rejectDraft(
  patientId: string,
  draftId: string,
  reason: string,
) {
  if (MOCK) return wait({ status: "REJECTED" });
  return request(
    `/patients/${encodeURIComponent(patientId)}/hypertension/care-plan-drafts/${encodeURIComponent(draftId)}/reject`,
    { method: "PATCH", body: JSON.stringify({ reason }) },
  );
}

export async function patientNutritionPlans(patientId: string) {
  return request<import("@/types/api").NutritionPlan[]>(
    `/patients/${encodeURIComponent(patientId)}/nutrition-plans`,
  );
}

export async function saveVisitReview(
  patientId: string,
  review: {
    visitAt?: string;
    answers: PatientReviewAnswer[];
  },
) {
  return request<VisitReview>(
    `/patients/${encodeURIComponent(patientId)}/hypertension/visit-reviews`,
    {
      method: "POST",
      body: JSON.stringify(review),
    },
  );
}

export async function getVisitReviews(patientId: string) {
  return request<VisitReview[]>(
    `/patients/${encodeURIComponent(patientId)}/hypertension/visit-reviews`,
  );
}

export async function labDocuments(id: string) {
  return request<import("@/types/api").LabDocument[]>(
    `/patients/${encodeURIComponent(id)}/lab-documents`,
  );
}

export async function updateLabAiConsent(
  patientId: string,
  status: "GRANTED" | "DECLINED",
) {
  return request<
    NonNullable<import("@/types/api").Patient["labAiProcessingConsent"]>
  >(`/patients/${encodeURIComponent(patientId)}/lab-ai-consent`, {
    method: "PATCH",
    body: JSON.stringify({ status }),
  });
}

export async function patientAppointments(patientId: string) {
  if (MOCK) return wait<import("@/types/api").Appointment[]>([]);
  return request<import("@/types/api").Appointment[]>(
    `/patients/${encodeURIComponent(patientId)}/appointments`,
  );
}

export async function todayAppointments(from: string, to: string) {
  if (MOCK) return wait<import("@/types/api").Appointment[]>([]);
  return request<import("@/types/api").Appointment[]>(
    `/appointments/today?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
  );
}

export async function opdTriageWorklist() {
  return request<import("@/types/api").OpdTriageWorklistItem[]>(
    "/opd-triage/worklist",
  );
}

export async function bookPatientAppointment(
  patientId: string,
  input: {
    startsAt: string;
    type: import("@/types/api").Appointment["type"];
    reason?: string;
    patientReviewId?: string;
  },
) {
  if (MOCK)
    return wait<import("@/types/api").Appointment>({
      _id: crypto.randomUUID(),
      patientId,
      clinicianId: "demo-clinician",
      startsAt: input.startsAt,
      endsAt: new Date(
        new Date(input.startsAt).getTime() + 30 * 60_000,
      ).toISOString(),
      type: input.type,
      reason: input.reason,
      patientReviewId: input.patientReviewId,
      status: "SCHEDULED",
    });
  return request<import("@/types/api").Appointment>(
    `/patients/${encodeURIComponent(patientId)}/appointments`,
    { method: "POST", body: JSON.stringify(input) },
  );
}

export async function updatePatientAppointment(
  patientId: string,
  appointmentId: string,
  input: {
    startsAt?: string;
    status?: "SCHEDULED" | "CANCELLED" | "NO_SHOW";
    rescheduleNote?: string;
  },
) {
  if (MOCK)
    return wait<import("@/types/api").Appointment>({
      _id: appointmentId,
      patientId,
      clinicianId: "demo-clinician",
      startsAt: new Date().toISOString(),
      endsAt: new Date(Date.now() + 30 * 60_000).toISOString(),
      type: "FOLLOW_UP",
      status: input.status || "SCHEDULED",
    });
  return request<import("@/types/api").Appointment>(
    `/patients/${encodeURIComponent(patientId)}/appointments/${encodeURIComponent(appointmentId)}`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function uploadLabDocument(
  patientId: string,
  file: File,
  reviewId?: string,
  labOrderId?: string,
) {
  return uploadBinary<{
    document: import("@/types/api").LabDocument;
    idempotent: boolean;
  }>(`/patients/${encodeURIComponent(patientId)}/lab-documents`, file, {
    "Content-Type": "application/pdf",
    "Idempotency-Key": crypto.randomUUID(),
    "X-File-Name": (file.name || "lab-report.pdf").replace(/[^\x20-\x7E]/g, "_"),
    ...(reviewId ? { "X-Patient-Review-Id": reviewId } : {}),
    ...(labOrderId ? { "X-Lab-Order-Id": labOrderId } : {}),
  });
}

export async function retryLabDocument(
  patientId: string,
  documentId: string,
  stage?: "OCR" | "AI_EXTRACTION" | "INTERPRETATION",
) {
  return request<{
    documentId: string;
    processingVersion: number;
    stage: string;
    jobId: string;
  }>(
    `/patients/${encodeURIComponent(patientId)}/lab-documents/${encodeURIComponent(documentId)}/retry`,
    { method: "POST", body: JSON.stringify(stage ? { stage } : {}) },
  );
}

export async function fetchLabDocumentFile(
  patientId: string,
  documentId: string,
): Promise<Blob> {
  const response = await authenticatedFetch(
    `/patients/${encodeURIComponent(patientId)}/lab-documents/${encodeURIComponent(documentId)}/file`,
    {
      cache: "no-store",
    },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(
      payload?.error?.message || "Unable to open the lab report.",
    );
  }
  return response.blob();
}

export async function labResults(id: string, documentId: string) {
  return request<{
    document: import("@/types/api").LabDocument;
    results: import("@/types/api").LabResult[];
  }>(
    `/patients/${encodeURIComponent(id)}/lab-documents/${encodeURIComponent(documentId)}/results`,
  );
}

export async function labInterpretation(id: string, documentId: string) {
  return request<import("@/types/api").LabInterpretation>(
    `/patients/${encodeURIComponent(id)}/lab-documents/${encodeURIComponent(documentId)}/interpretation`,
  );
}

export async function reviewLabInterpretation(
  id: string,
  documentId: string,
  input: {
    decision: "APPROVED" | "MODIFIED" | "REJECTED";
    clinicianApprovedSummary?: string;
  },
) {
  return request<import("@/types/api").LabInterpretation>(
    `/patients/${encodeURIComponent(id)}/lab-documents/${encodeURIComponent(documentId)}/interpretation/review`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function clinicalSignals(patientId?: string) {
  const query = patientId ? `?patientId=${encodeURIComponent(patientId)}` : "";
  return request<import("@/types/api").ClinicalSignal[]>(
    `/clinical-signals${query}`,
  );
}

export async function reviewClinicalSignal(
  signalId: string,
  input: {
    decision: "ACTION_REQUIRED" | "REVIEWED" | "DISMISSED";
    notes?: string;
  },
) {
  return request<{
    signal: import("@/types/api").ClinicalSignal;
    task: import("@/types/api").CareQueueTask | null;
  }>(`/clinical-signals/${encodeURIComponent(signalId)}/review`, {
    method: "PATCH",
    body: JSON.stringify(input),
  });
}

export async function requestApexCareExpertOpinion(
  patientId: string,
  documentId: string,
  clinicalSignalId: string,
) {
  return request<import("@/types/api").ApexCareExpertOpinion>(
    `/patients/${encodeURIComponent(patientId)}/lab-documents/${encodeURIComponent(documentId)}/expert-opinions`,
    { method: "POST", body: JSON.stringify({ clinicalSignalId }) },
  );
}

export async function patientExpertOpinions(patientId: string) {
  return request<import("@/types/api").ApexCareExpertOpinion[]>(
    `/patients/${encodeURIComponent(patientId)}/expert-opinions`,
  );
}

export async function decideApexCareExpertOpinion(
  patientId: string,
  caseId: string,
  input: { decision: "ACCEPTED" | "MODIFIED" | "DECLINED"; notes?: string },
) {
  return request<{
    opinion: import("@/types/api").ApexCareExpertOpinion;
    carePlanDraft: Record<string, unknown> | null;
  }>(
    `/patients/${encodeURIComponent(patientId)}/expert-opinions/${encodeURIComponent(caseId)}/decision`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function apexCareExpertOpinions(
  clinicId?: string,
  limit?: number,
) {
  const params = new URLSearchParams();
  if (clinicId) params.set("clinicId", clinicId);
  if (limit) params.set("limit", String(limit));
  const query = params.toString();
  return request<import("@/types/api").ApexCareExpertOpinion[]>(
    `/apexcare/expert-opinions${query ? `?${query}` : ""}`,
  );
}

export async function submitApexCareExpertOpinion(
  caseId: string,
  input: { verdict: string; recommendations: string[] },
) {
  return request<import("@/types/api").ApexCareExpertOpinion>(
    `/apexcare/expert-opinions/${encodeURIComponent(caseId)}/verdict`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function fetchApexCareExpertOpinionFile(
  caseId: string,
): Promise<Blob> {
  const response = await authenticatedFetch(
    `/apexcare/expert-opinions/${encodeURIComponent(caseId)}/file`,
    { cache: "no-store" },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(
      payload?.error?.message || "Unable to open the referred report.",
    );
  }
  return response.blob();
}

export async function fetchMedicationSafetyReview(id: string) {
  return request<Record<string, unknown>>(`/patients/${encodeURIComponent(id)}/medication-safety-review`);
}

export async function runMedicationSafetyAssessment(id: string) {
  return request<Record<string, unknown>>(`/patients/${encodeURIComponent(id)}/medication-safety-review/analyze`, { method: "POST" });
}

export async function recordMedicationClinicalDecision(id: string, analysisId: string, findingId: string, input: {
  clinicalAction: string; findingAssessment: string; rationale: string; monitoringPlan?: string; reviewDueAt?: string;
  requestedInformation?: string; specialistType?: string; referralReason?: string; intendedMedicationChange?: string;
}) {
  return request<Record<string, unknown>>(`/patients/${encodeURIComponent(id)}/medication-safety-review/${encodeURIComponent(analysisId)}/findings/${encodeURIComponent(findingId)}/verdict`, {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
}

export type MedicineCatalogueCandidate = {
  catalogueId: string;
  sourceId: string;
  brandName: string;
  manufacturerName?: string;
  productType?: string;
  dosageForm?: string;
  releaseType?: string;
  discontinued: boolean;
  ingredients: Array<{ ingredientName: string; normalizedIngredient?: string; strengthText?: string; strengthValue?: number; strengthUnit?: string }>;
  score: number;
  matchLevel: "EXACT" | "HIGH" | "POSSIBLE" | "LOW";
  matchReasons: string[];
  requiresHumanVerification: true;
  autoConfirmEligible: false;
};

export async function searchMedicineCatalogue(input: { medicineName: string; strength?: string; limit?: number }) {
  return request<{ candidates: MedicineCatalogueCandidate[]; result: string; notice: string }>("/medicine-catalogue/match", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input),
  });
}

export async function confirmMedicationCatalogueMatch(patientId: string, medicationRecordId: string, input: { catalogueId: string; acknowledgeWarnings?: boolean; note?: string }) {
  return request<{ medicationRecordId: string; catalogueMatch: { status: "CONFIRMED"; brandName: string; ingredients: MedicineCatalogueCandidate["ingredients"]; identityWarnings: string[]; confirmedAt: string }; message: string }>(
    `/patients/${encodeURIComponent(patientId)}/medications/${encodeURIComponent(medicationRecordId)}/catalogue-match`,
    { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
  );
}

export async function medications(id: string) {
  return request<import("@/types/api").Medication[]>(
    `/patients/${encodeURIComponent(id)}/medications`,
  );
}

export async function medicationHistory(id: string) {
  return request<import("@/types/api").MedicationHistoryRecord[]>(
    `/patients/${encodeURIComponent(id)}/medication-history`,
  );
}

export async function carePlanExecution(id: string, carePlanId: string) {
  return request<import("@/types/api").CarePlanExecution>(
    `/patients/${encodeURIComponent(id)}/care-plans/${encodeURIComponent(carePlanId)}/execution`,
  );
}

export async function transitionMilestone(
  id: string,
  carePlanId: string,
  milestoneId: string,
  action: "COMPLETE" | "SKIP",
) {
  return request<Record<string, unknown>>(
    `/patients/${encodeURIComponent(id)}/care-plans/${encodeURIComponent(carePlanId)}/execution/milestones/${encodeURIComponent(milestoneId)}`,
    { method: "PATCH", body: JSON.stringify({ action }) },
  );
}

export async function prescriptionDocuments(id: string) {
  return request<import("@/types/api").PrescriptionDocument[]>(
    `/patients/${encodeURIComponent(id)}/prescription-documents`,
  );
}

export async function medicationDrafts(id: string, documentId: string) {
  return request<import("@/types/api").MedicationDraft[]>(
    `/patients/${encodeURIComponent(id)}/prescription-documents/${encodeURIComponent(documentId)}/medication-drafts`,
  );
}

async function uploadBinary<T>(
  path: string,
  body: BodyInit,
  headers: Record<string, string> = {},
): Promise<T> {
  let response: Response;
  try {
    response = await authenticatedFetch(path, {
      method: "POST",
      body,
      headers,
    });
  } catch {
    const error = new Error(
      "Unable to connect to the ApexCare server.",
    ) as Error & { code?: string; status?: number };
    error.code = "API_UNAVAILABLE";
    error.status = 0;
    throw error;
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const err = new Error(
      payload?.error?.message || "Request failed.",
    ) as Error & { code?: string; status?: number };
    err.code = payload?.error?.code;
    err.status = response.status;
    throw err;
  }
  return payload.data as T;
}

export async function uploadPrescription(
  patientId: string,
  file: File,
  opdVisitId?: string,
) {
  const dataUrl = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () =>
      reject(new Error("Unable to read the prescription image."));
    reader.readAsDataURL(file);
  });
  return request<{
    prescriptionDocument: import("@/types/api").PrescriptionDocument;
    medicationDraft: import("@/types/api").MedicationDraft;
    analysisStatus: string;
    jobId: string;
  }>(
    `/patients/${encodeURIComponent(patientId)}/prescription-documents/upload`,
    {
      method: "POST",
      body: JSON.stringify({
        source: "IMAGE",
        fileName: file.name || "prescription.jpg",
        mimeType: file.type,
        imageBase64: dataUrl,
        ...(opdVisitId ? { opdVisitId } : {}),
      }),
    },
  );
}

export async function reuploadPrescription(
  patientId: string,
  documentId: string,
  file: File,
) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
    throw new Error('Choose a JPG, PNG or WebP prescription image.');
  }
  const imageBase64 = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Unable to read the corrected prescription image.'));
    reader.readAsDataURL(file);
  });
  return request<{
    prescriptionDocument: import('@/types/api').PrescriptionDocument;
    medicationDraft: import('@/types/api').MedicationDraft;
    analysisStatus: string;
    uploadVersion: number;
    jobId: string;
  }>(
    `/patients/${encodeURIComponent(patientId)}/prescription-documents/${encodeURIComponent(documentId)}/reupload`,
    {
      method: 'POST',
      body: JSON.stringify({
        fileName: file.name || 'corrected-prescription.jpg',
        mimeType: file.type,
        imageBase64,
      }),
    },
  );
}

export async function submitMedicationDraft(
  patientId: string,
  documentId: string,
  draftId: string,
  medications: NonNullable<
    import("@/types/api").MedicationDraft["medications"]
  >,
) {
  return request(
    `/patients/${encodeURIComponent(patientId)}/prescription-documents/${encodeURIComponent(documentId)}/medication-drafts/${encodeURIComponent(draftId)}/submit`,
    { method: "POST", body: JSON.stringify({ medications }) },
  );
}

export async function finalizeMedicationDraft(
  patientId: string,
  documentId: string,
  draftId: string,
  reason?: string,
) {
  return request(
    `/patients/${encodeURIComponent(patientId)}/prescription-documents/${encodeURIComponent(documentId)}/medication-drafts/${encodeURIComponent(draftId)}/finalize`,
    { method: "POST", body: JSON.stringify({ reason }) },
  );
}

export async function clinicalReviewQueue() {
  return request<import("@/types/api").ClinicalReviewCase[]>(
    "/clinical-review-queue",
  );
}

export async function clinicalReviewCase(caseId: string) {
  return request<import("@/types/api").ClinicalReviewDetail>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}`,
  );
}

export async function fetchClinicPrescriptionImage(
  patientId: string,
  documentId: string,
): Promise<Blob> {
  const response = await authenticatedFetch(
    `/patients/${encodeURIComponent(patientId)}/prescription-documents/${encodeURIComponent(documentId)}/image`,
    { cache: "no-store" },
  );
  if (!response.ok) {
    const payload = await response.json().catch(() => ({}));
    throw new Error(
      payload?.error?.message || "Unable to open the prescription image.",
    );
  }
  return response.blob();
}

export async function suggestClinicalReviewMedicationNames(caseId: string) {
  return request<{ suggestions: Array<{ index: number; suggestedName: string; reason: string; confidence: number }>; catalogueQueried: false; notice: string }>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/medication-name-suggestions`,
    { method: "POST", body: JSON.stringify({}) },
  );
}

export async function decideClinicalReview(
  caseId: string,
  input: {
    decision: "APPROVE" | "REJECT" | "ESCALATE_TO_APEXCARE";
    reason?: string;
    medications?: NonNullable<import("@/types/api").MedicationDraft["medications"]>;
  },
) {
  return request(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/decision`,
    { method: "PATCH", body: JSON.stringify(input) },
  );
}

export async function matchClinicalReviewMedicine(caseId: string, medicationItemId: string) {
  return request<{
    candidates: MedicineCatalogueCandidate[];
    suggestions: Array<{ index: number; suggestedName: string; reason: string; confidence: number }>;
    autoConfirmed: false;
    notice: string;
  }>(`/clinical-review-cases/${encodeURIComponent(caseId)}/medications/${encodeURIComponent(medicationItemId)}/match`, {
    method: 'POST', body: JSON.stringify({}),
  });
}

export async function updateClinicalReviewMedicine(caseId: string, medicationItemId: string, input: {
  name?: string; strength?: string; dose?: string; route?: string; frequency?: string; duration?: string; instructions?: string;
}) {
  return request<{ medication: NonNullable<import('@/types/api').MedicationDraft['medications']>[number]; matchingReset: boolean }>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/medications/${encodeURIComponent(medicationItemId)}`,
    { method: 'PATCH', body: JSON.stringify(input) },
  );
}

export async function confirmClinicalReviewMedicine(caseId: string, medicationItemId: string, input: { catalogueId: string; acknowledgeWarnings?: boolean; note?: string }) {
  return request<{ medication: NonNullable<import('@/types/api').MedicationDraft['medications']>[number]; warnings: string[]; confirmed: boolean }>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/medications/${encodeURIComponent(medicationItemId)}/confirm`,
    { method: 'POST', body: JSON.stringify(input) },
  );
}

export async function requestClinicalCatalogueResearch(caseId: string, medicationItemId: string, reason: string) {
  return request<{ requestId: string; status: string }>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/medications/${encodeURIComponent(medicationItemId)}/request-catalogue-research`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export async function completeClinicalIdentityReview(caseId: string) {
  return request<{ reviewCase: import('@/types/api').ClinicalReviewCase; readyToFinalize: boolean }>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/complete-identity-review`,
    { method: 'POST', body: JSON.stringify({}) },
  );
}

export async function returnClinicalReviewToCoordinator(caseId: string, reason: string) {
  return request<import('@/types/api').ClinicalReviewCase>(
    `/clinical-review-cases/${encodeURIComponent(caseId)}/return-to-coordinator`,
    { method: 'POST', body: JSON.stringify({ reason }) },
  );
}

export type MedicineCatalogueResearchRequest = {
  _id: string; patientId: string; clinicOrganizationId: string; medicationDraftItemId: string;
  requestedName: string; requestedStrength?: string; requestedDose?: string; requestedRoute?: string;
  requestedFrequency?: string; reason: string; status: 'OPEN' | 'CLAIMED' | 'PENDING_APPROVAL' | 'PUBLISHED' | 'REJECTED' | 'CANCELLED';
  assignedToUserId?: string; researchNotes?: string;
  proposedProduct?: { brandName: string; manufacturerName?: string; dosageForm: string; releaseType?: string; ingredients: Array<{ ingredientName: string; strengthText: string }> };
  evidenceSources?: Array<{ label: string; url?: string; notes?: string }>;
  createdAt?: string;
};

export async function apexMedicineCatalogueResearchQueue(status?: MedicineCatalogueResearchRequest['status']) {
  const query = status ? `?status=${encodeURIComponent(status)}` : '';
  return request<MedicineCatalogueResearchRequest[]>(`/apexcare/medicine-catalogue-research-queue${query}`);
}

export async function claimApexMedicineResearch(requestId: string) {
  return request<MedicineCatalogueResearchRequest>(`/apexcare/medicine-catalogue-research/${encodeURIComponent(requestId)}/claim`, { method: 'PATCH', body: JSON.stringify({}) });
}

export async function submitApexMedicineResearch(requestId: string, input: {
  researchNotes: string;
  proposedProduct: { brandName: string; manufacturerName?: string; dosageForm: string; releaseType?: string; ingredients: Array<{ ingredientName: string; strengthText: string }> };
  evidenceSources: Array<{ label: string; url?: string; notes?: string }>;
}) {
  return request<MedicineCatalogueResearchRequest>(`/apexcare/medicine-catalogue-research/${encodeURIComponent(requestId)}/research`, { method: 'PATCH', body: JSON.stringify(input) });
}

export async function publishApexMedicineResearch(requestId: string) {
  return request<{ request: MedicineCatalogueResearchRequest; catalogueId: string; identityStatus: 'PENDING_CONFIRMATION' }>(`/apexcare/medicine-catalogue-research/${encodeURIComponent(requestId)}/publish`, { method: 'PATCH', body: JSON.stringify({}) });
}

export async function rejectApexMedicineResearch(requestId: string, reason: string) {
  return request<MedicineCatalogueResearchRequest>(`/apexcare/medicine-catalogue-research/${encodeURIComponent(requestId)}/reject`, { method: 'PATCH', body: JSON.stringify({ reason }) });
}

export async function coordinatorEscalations(
  status: "OPEN" | "RESOLVED" = "OPEN",
) {
  return request<import("@/types/api").CoordinatorEscalation[]>(
    `/coordinator/escalations?status=${status}&limit=100`,
  );
}

export async function resolveCoordinatorEscalation(
  caseId: string,
  outcome: string,
  notes?: string,
) {
  return request(
    `/coordinator/escalations/${encodeURIComponent(caseId)}/resolve`,
    { method: "PATCH", body: JSON.stringify({ outcome, notes }) },
  );
}

export async function notifications(unreadOnly = false, limit = 30) {
  return request<import("@/types/api").NotificationList>(
    `/notifications?unreadOnly=${unreadOnly ? "true" : "false"}&limit=${limit}`,
  );
}

export async function markNotificationRead(notificationId: string) {
  return request<import("@/types/api").AppNotification>(
    `/notifications/${encodeURIComponent(notificationId)}/read`,
    { method: "PATCH" },
  );
}

export async function markAllNotificationsRead() {
  return request<{ modified: number }>("/notifications/read-all", {
    method: "PATCH",
  });
}

export type MedicationReconciliationDecisionInput = {
  discrepancyIndex: number;
  decision: "CONFIRMED_DISCREPANCY" | "NOT_A_DISCREPANCY" | "PATIENT_CLARIFICATION_REQUIRED" | "CLINIC_ACTION_RECORDED";
  note: string;
};

export async function fetchMedicationReconciliation(patientId: string) {
  return request<Record<string, unknown> | null>(`/patients/${encodeURIComponent(patientId)}/medication-reconciliation`);
}

export async function recordMedicationReconciliationDecision(
  patientId: string,
  reconciliationId: string,
  input: MedicationReconciliationDecisionInput,
) {
  return request<Record<string, unknown>>(
    `/patients/${encodeURIComponent(patientId)}/medication-reconciliation/${encodeURIComponent(reconciliationId)}/decision`,
    { method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(input) },
  );
}
