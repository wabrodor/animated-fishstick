import * as SecureStore from 'expo-secure-store';
import { DeviceEventEmitter } from 'react-native';
import type { ApiError } from './types';

const TOKEN_KEY = 'apexcare.patient.accessToken';
const REFRESH_TOKEN_KEY = 'apexcare.patient.refreshToken';
const API_URL = (process.env.EXPO_PUBLIC_API_URL ?? '').trim().replace(/\/$/, '');

export function getApiUrl() { return API_URL; }
export async function readAccessToken() { return SecureStore.getItemAsync(TOKEN_KEY); }
export async function writeAccessToken(token: string) { await SecureStore.setItemAsync(TOKEN_KEY, token); }
export async function readRefreshToken() { return SecureStore.getItemAsync(REFRESH_TOKEN_KEY); }
export async function writeRefreshToken(token: string) { await SecureStore.setItemAsync(REFRESH_TOKEN_KEY, token); }
export async function clearPatientTokens() {
  await Promise.all([SecureStore.deleteItemAsync(TOKEN_KEY), SecureStore.deleteItemAsync(REFRESH_TOKEN_KEY)]);
}

function apiError(message: string, code?: string, status?: number): ApiError {
  return Object.assign(new Error(message), { code, status });
}

function isPublicAuthPath(path: string) {
  return path.startsWith('/auth/login') || path.startsWith('/patient-auth/');
}

async function refreshPatientMobileSession(): Promise<string> {
  const refreshToken = await readRefreshToken();
  if (!refreshToken) throw apiError('Your session has expired. Please sign in again.', 'SESSION_INVALID', 401);
  const result = await apiRequest<{ accessToken: string; refreshToken: string; expiresAt: string }>(
    '/patient-auth/mobile/refresh',
    { method: 'POST', headers: { 'X-ApexCare-Client': 'mobile' }, body: JSON.stringify({ refreshToken }) },
    null,
    false,
  );
  await Promise.all([writeAccessToken(result.accessToken), writeRefreshToken(result.refreshToken)]);
  return result.accessToken;
}

export async function apiRequest<T>(path: string, options: RequestInit = {}, token?: string | null, allowRefresh = true): Promise<T> {
  if (!API_URL) throw apiError('API URL is not configured. Add EXPO_PUBLIC_API_URL to your .env file.', 'API_URL_MISSING');
  const headers = new Headers(options.headers);
  if (options.body && typeof options.body === 'string' && !headers.has('Content-Type')) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', `Bearer ${token}`);

  let response: Response;
  try { response = await fetch(`${API_URL}${path}`, { ...options, headers }); }
  catch { throw apiError('Unable to connect to ApexCare. Check your network and API URL.', 'API_UNAVAILABLE', 0); }

  const payload = await response.json().catch(() => ({} as Record<string, unknown>));
  if (!response.ok) {
    const root = payload as { error?: { message?: string; code?: string } };
    const code = root.error?.code;
    if (response.status === 401 && !isPublicAuthPath(path) && allowRefresh && token) {
      try {
        const refreshed = await refreshPatientMobileSession();
        return apiRequest<T>(path, options, refreshed, false);
      } catch {
        await clearPatientTokens();
        DeviceEventEmitter.emit('apexcare:auth-expired');
      }
    } else if (response.status === 401 && !isPublicAuthPath(path) && !allowRefresh) {
      await clearPatientTokens();
      DeviceEventEmitter.emit('apexcare:auth-expired');
    }
    const message = root.error?.message || (response.status === 401 ? 'Your session has expired. Please sign in again.' : 'The request could not be completed.');
    throw apiError(message, code, response.status);
  }
  return ((payload as { data?: T }).data ?? payload) as T;
}
