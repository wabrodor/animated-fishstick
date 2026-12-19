import { apiRequest } from './client';
import type {
  Appointment, LabDocument, LabInterpretation, LabResult, PatientCareResponse,
  PatientMeResponse, PatientUser, VitalRecord, PatientCommunicationPreferences, PatientNotification,
} from './types';

export async function signIn(email: string, password: string) {
  return apiRequest<{ accessToken: string; user: PatientUser }>('/auth/login', {
    method: 'POST', body: JSON.stringify({ email, password }),
  });
}

export async function signOut(token: string) {
  try { await apiRequest('/auth/logout', { method: 'POST' }, token); } catch { /* local sign-out must still complete */ }
}

export const getPatientMe = (token: string) => apiRequest<PatientMeResponse>('/patient/me', {}, token);
export const getPatientCare = (token: string) => apiRequest<PatientCareResponse>('/patient/care', {}, token);
export const getPatientVitals = (patientId: string, token: string) =>
  apiRequest<VitalRecord[]>(`/patients/${encodeURIComponent(patientId)}/vitals`, {}, token);
export const getPatientAppointments = (patientId: string, token: string) =>
  apiRequest<Appointment[]>(`/patients/${encodeURIComponent(patientId)}/appointments`, {}, token);

export function requestAppointment(patientId: string, token: string, input: {
  startsAt: string;
  type: Appointment['type'];
  reason?: string;
}) {
  return apiRequest<Appointment>(`/patients/${encodeURIComponent(patientId)}/appointments`, {
    method: 'POST', body: JSON.stringify(input),
  }, token);
}

export const getLabDocuments = (patientId: string, token: string) =>
  apiRequest<LabDocument[]>(`/patients/${encodeURIComponent(patientId)}/lab-documents`, {}, token);
export const getLabResults = (patientId: string, documentId: string, token: string) =>
  apiRequest<{ document: LabDocument; results: LabResult[] }>(
    `/patients/${encodeURIComponent(patientId)}/lab-documents/${encodeURIComponent(documentId)}/results`, {}, token,
  );
export const getLabInterpretation = (patientId: string, documentId: string, token: string) =>
  apiRequest<LabInterpretation>(
    `/patients/${encodeURIComponent(patientId)}/lab-documents/${encodeURIComponent(documentId)}/interpretation`, {}, token,
  );

export function updatePatientCommunicationPreferences(token: string, preferences: Pick<PatientCommunicationPreferences, 'phoneCalls' | 'whatsappMessages' | 'appNotifications'>) {
  return apiRequest<{ patientId: string; communicationPreferences: PatientCommunicationPreferences; whatsappConsentStatus: 'GRANTED' | 'OPTED_OUT'; whatsappBlockedReason?: 'WHATSAPP_NUMBER_REQUIRED' | 'WHATSAPP_NUMBER_INVALID' | 'WHATSAPP_NUMBER_OPTED_OUT' }>('/patient/communication-preferences', { method: 'PATCH', body: JSON.stringify(preferences) }, token);
}

export async function getPatientNotifications(token: string) {
  return apiRequest<{ items: PatientNotification[]; unreadCount: number }>('/notifications?limit=5', {}, token);
}

export function markPatientNotificationRead(notificationId: string, token: string) {
  return apiRequest<PatientNotification>(`/notifications/${encodeURIComponent(notificationId)}/read`, { method: 'PATCH', body: JSON.stringify({}) }, token);
}


export type MedicationDocumentRequest = { id: string; requestedTypes: Array<'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING'>; status: 'REQUESTED' | 'NOTIFIED' | 'COMPLETED'; createdAt?: string; completedAt?: string };

export function getMedicationDocumentRequests(token: string) {
  return apiRequest<MedicationDocumentRequest[]>('/patient/medication-document-requests', {}, token);
}

export function uploadMedicationDocument(token: string, input: {
  documentType: 'CURRENT_PRESCRIPTION' | 'PREVIOUS_PRESCRIPTION' | 'MEDICINE_PACKAGING';
  fileName: string;
  mimeType: 'image/jpeg' | 'image/png' | 'image/webp';
  imageBase64: string;
  patientNote?: string;
}) {
  return apiRequest<{ _id: string; documentType: string; status: string; createdAt?: string }>('/patient/medication-documents', {
    method: 'POST', body: JSON.stringify(input),
  }, token);
}
