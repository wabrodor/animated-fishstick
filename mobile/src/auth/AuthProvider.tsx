import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { DeviceEventEmitter } from 'react-native';
import { clearPatientTokens } from '../api/client';
import { persistPatientSession, restorePatientSession, signOutPatientMobile, type PatientMobileSession } from '../api/patient-auth';
import type { PatientUser } from '../api/types';

type AuthContextValue = {
  token: string | null;
  user: PatientUser | null;
  ready: boolean;
  acceptSession: (session: PatientMobileSession) => Promise<void>;
  logout: () => Promise<void>;
};
const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PatientUser | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const expired = DeviceEventEmitter.addListener('apexcare:auth-expired', () => { setToken(null); setUser(null); });
    const activated = DeviceEventEmitter.addListener('apexcare:patient-session', (nextUser: PatientUser) => setUser(nextUser));
    let alive = true;
    restorePatientSession().then((saved) => { if (alive) setToken(saved); })
      .catch(() => { if (alive) { setToken(null); setUser(null); } })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; expired.remove(); activated.remove(); };
  }, []);

  const acceptSession = useCallback(async (session: PatientMobileSession) => {
    const nextUser = await persistPatientSession(session);
    setUser(nextUser);
    setToken(session.accessToken);
  }, []);

  const logout = useCallback(async () => {
    setToken(null); setUser(null);
    try { await signOutPatientMobile(); } catch { await clearPatientTokens(); }
  }, []);

  const value = useMemo(() => ({ token, user, ready, acceptSession, logout }), [token, user, ready, acceptSession, logout]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth() {
  const value = useContext(AuthContext);
  if (!value) throw new Error('useAuth must be used inside AuthProvider.');
  return value;
}
