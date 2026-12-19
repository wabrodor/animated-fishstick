import { DeviceEventEmitter } from 'react-native';
import { apiRequest, clearPatientTokens, writeAccessToken, writeRefreshToken } from './client';
import type { PatientUser } from './types';

export type PatientOtpChallenge = { challengeId?: string; maskedPhone?: string; expiresInSeconds?: number; resendAfterSeconds?: number; accepted?: boolean };
export type PatientMobileSession = {
  accessToken: string;
  refreshToken: string;
  expiresAt: string;
  patient: { activationId: string; patientId: string };
};

async function authRequest<T>(path: string, body: Record<string, unknown>) {
  return apiRequest<T>(path, { method: 'POST', headers: { 'X-ApexCare-Client': 'mobile' }, body: JSON.stringify(body) }, null, false);
}

export function requestActivationOtp(activationId: string, activationCode: string) {
  return authRequest<PatientOtpChallenge>('/patient-auth/activation/request-otp', { activationId, activationCode });
}
export function verifyActivationOtp(input: { challengeId: string; otp: string; pin: string; confirmPin: string }) {
  return authRequest<PatientMobileSession>('/patient-auth/activation/verify-otp', input);
}
export function requestLoginOtp(activationId: string, pin: string) {
  return authRequest<PatientOtpChallenge>('/patient-auth/login/request-otp', { activationId, pin });
}
export function verifyLoginOtp(challengeId: string, otp: string) {
  return authRequest<PatientMobileSession>('/patient-auth/login/verify-otp', { challengeId, otp });
}
export function requestPinResetOtp(activationId: string) {
  return authRequest<PatientOtpChallenge>('/patient-auth/pin-reset/request-otp', { activationId });
}
export function verifyPinResetOtp(input: { challengeId: string; otp: string; newPin: string; confirmPin: string }) {
  return authRequest<{ reset: boolean; message: string }>('/patient-auth/pin-reset/verify-otp', input);
}

export async function persistPatientSession(session: PatientMobileSession) {
  await Promise.all([writeAccessToken(session.accessToken), writeRefreshToken(session.refreshToken)]);
  const user: PatientUser = { id: session.patient.patientId, name: 'Patient', email: '', roles: ['PATIENT'], patientLoginId: session.patient.activationId };
  DeviceEventEmitter.emit('apexcare:patient-session', user);
  return user;
}

export async function restorePatientSession() {
  try {
    const { readAccessToken, readRefreshToken } = await import('./client');
    const access = await readAccessToken();
    if (access) return access;
    const refreshToken = await readRefreshToken();
    if (!refreshToken) return null;
    const result = await authRequest<{ accessToken: string; refreshToken: string }>('/patient-auth/mobile/refresh', { refreshToken });
    await Promise.all([writeAccessToken(result.accessToken), writeRefreshToken(result.refreshToken)]);
    return result.accessToken;
  } catch {
    await clearPatientTokens();
    return null;
  }
}

export async function signOutPatientMobile() {
  try {
    const { readRefreshToken } = await import('./client');
    const refreshToken = await readRefreshToken();
    if (refreshToken) await authRequest<{ loggedOut: boolean }>('/patient-auth/mobile/logout', { refreshToken });
  } finally { await clearPatientTokens(); }
}
