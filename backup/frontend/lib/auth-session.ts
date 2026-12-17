const API = (process.env.NEXT_PUBLIC_API_URL || 'http://localhost:5000/api/v1').replace(/\/$/, '');
const LOCK_KEY = 'apexcare_refresh_lock';
const LOCK_NAME = 'apexcare-refresh-session';
const LOCK_MS = 8_000;

let accessToken: string | null = null;
let refreshFlight: Promise<string> | null = null;
let sharedToken: string | null = null;
let sharedAt = 0;
let channel: BroadcastChannel | null = null;

function getChannel() {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return null;
  if (!channel) {
    channel = new BroadcastChannel('apexcare-auth-session');
    channel.onmessage = (event: MessageEvent) => {
      if (event.data?.type === 'token' && typeof event.data.token === 'string') {
        accessToken = event.data.token;
        sharedToken = event.data.token;
        sharedAt = Number(event.data.at) || Date.now();
        window.dispatchEvent(new CustomEvent('apexcare:token-refreshed', { detail: { token: event.data.token } }));
      } else if (event.data?.type === 'logout') {
        accessToken = null;
        window.dispatchEvent(new Event('apexcare:auth-expired'));
      }
    };
  }
  return channel;
}

export function setAccessToken(token: string | null) {
  accessToken = token;
  if (token) {
    sharedToken = token;
    sharedAt = Date.now();
  }
}

export function getAccessToken() { return accessToken; }

function isPatientSession() {
  if (typeof window === 'undefined') return false;
  try { return (JSON.parse(localStorage.getItem('apexcare_user') || '{}') as { roles?: string[] }).roles?.includes('PATIENT') === true; } catch { return false; }
}
function sessionEndpoint(kind: 'refresh' | 'logout') { return `${API}/${isPatientSession() ? 'patient-auth' : 'auth'}/${kind}`; }

export function clearAuthState() {
  accessToken = null;
  sharedToken = null;
  sharedAt = 0;
  if (typeof window !== 'undefined') {
    localStorage.removeItem('apexcare_user');
    getChannel()?.postMessage({ type: 'logout' });
    window.dispatchEvent(new Event('apexcare:auth-expired'));
  }
}

function publishToken(token: string) {
  setAccessToken(token);
  getChannel()?.postMessage({ type: 'token', token, at: sharedAt });
  if (typeof window !== 'undefined') window.dispatchEvent(new CustomEvent('apexcare:token-refreshed', { detail: { token } }));
}

async function performRefresh(): Promise<string> {
  const response = await fetch(sessionEndpoint('refresh'), { method: 'POST', credentials: 'include', cache: 'no-store' });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body?.data?.accessToken !== 'string') {
    const error = Object.assign(new Error(body?.error?.message || 'Your session has expired.'), { code: body?.error?.code || 'AUTH_INVALID', status: response.status });
    throw error;
  }
  publishToken(body.data.accessToken);
  return body.data.accessToken;
}

async function withFallbackLease(): Promise<string> {
  const started = Date.now();
  const owner = `${started}:${Math.random().toString(36).slice(2)}`;
  while (Date.now() - started < LOCK_MS) {
    if (sharedToken && sharedAt >= started) return sharedToken;
    let owns = false;
    try {
      const existing = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null') as { owner?: string; expires?: number } | null;
      if (!existing || !existing.expires || existing.expires < Date.now()) {
        localStorage.setItem(LOCK_KEY, JSON.stringify({ owner, expires: Date.now() + LOCK_MS }));
        const confirmed = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null') as { owner?: string } | null;
        owns = confirmed?.owner === owner;
      }
    } catch { owns = true; }
    if (owns) {
      try {
        if (sharedToken && sharedAt >= started) return sharedToken;
        return await performRefresh();
      } finally {
        try {
          const current = JSON.parse(localStorage.getItem(LOCK_KEY) || 'null') as { owner?: string } | null;
          if (current?.owner === owner) localStorage.removeItem(LOCK_KEY);
        } catch {}
      }
    }
    await new Promise((resolve) => setTimeout(resolve, 80));
  }
  throw new Error('Session refresh is busy. Please retry.');
}

async function refreshAcrossTabs(): Promise<string> {
  const started = Date.now();
  getChannel();
  if (typeof navigator !== 'undefined' && navigator.locks?.request) {
    return navigator.locks.request(LOCK_NAME, { mode: 'exclusive' }, async () => {
      if (sharedToken && sharedAt >= started) return sharedToken;
      return performRefresh();
    });
  }
  if (typeof window !== 'undefined') return withFallbackLease();
  return performRefresh();
}

export function refreshAccessToken(): Promise<string> {
  if (refreshFlight) return refreshFlight;
  refreshFlight = refreshAcrossTabs().catch((error) => {
    clearAuthState();
    throw error;
  }).finally(() => { refreshFlight = null; });
  return refreshFlight;
}

export async function logoutSession(): Promise<void> {
  try {
    await fetch(sessionEndpoint('logout'), { method: 'POST', credentials: 'include', cache: 'no-store' });
  } finally {
    clearAuthState();
  }
}

export function clearCachedUser() {
  if (typeof window !== 'undefined') localStorage.removeItem('apexcare_user');
}

