'use client';

import { useEffect, useState } from 'react';
import { KeyRound, RefreshCw, ShieldCheck } from 'lucide-react';
import { createPatientAppActivation, getPatientAppActivationStatus, revokePatientAppAccess } from '@/lib/api';
import { PatientActivationCredentialDisplay } from '@/components/PatientActivationCredentialDisplay';

type Status = { hasIdentity: boolean; activationId?: string; status: 'NOT_CREATED' | 'INVITED' | 'ACTIVE' | 'SUSPENDED' | 'REVOKED'; activatedAt?: string; activationCodeExpiresAt?: string };

function displayActivationId(value?: string) {
  return value && /^\d{8}$/.test(value) ? `${value.slice(0, 4)} ${value.slice(4)}` : value || '—';
}

export function PatientAppActivationCard({ patientId }: { patientId: string }) {
  const [status, setStatus] = useState<Status | null>(null);
  const [credentials, setCredentials] = useState<{ activationId: string; activationCode: string; expiresAt: string; phoneForOtp: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [revoking, setRevoking] = useState(false);

  async function load() {
    try { setStatus(await getPatientAppActivationStatus(patientId)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not load patient app access.'); }
  }
  useEffect(() => { void load(); }, [patientId]);

  async function revoke() {
    if (!window.confirm('Revoke this patient’s app access? Their clinical record will remain unchanged.')) return;
    setRevoking(true); setError(''); setNotice(''); setCredentials(null);
    try { await revokePatientAppAccess(patientId); setNotice('Patient app access has been revoked. The patient record and clinical history are unchanged.'); await load(); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not revoke app access.'); }
    finally { setRevoking(false); }
  }

  async function generate() {
    setBusy(true); setError(''); setNotice(''); setCredentials(null);
    try {
      const result = await createPatientAppActivation(patientId);
      setCredentials(result);
      setNotice('Give these details directly to the patient. The activation code will not be shown again after leaving this screen.');
      await load();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Could not generate activation details.'); }
    finally { setBusy(false); }
  }

  return <section className="card glass" style={{ marginTop: 14 }}>
    <div className="section-head"><div><div className="eyebrow">Patient app access</div><h2>Activation status</h2><p className="muted">App access is optional and separate from clinical enrolment.</p></div><KeyRound size={20}/></div>
    {!status ? <p className="muted">Loading activation status…</p> : <>
      {status.status === 'ACTIVE' ? <><div className="inline-feedback"><ShieldCheck size={16}/> Patient app is active. Login ID: <b>{displayActivationId(status.activationId)}</b></div><button type="button" className="secondary" onClick={() => void revoke()} disabled={revoking}>{revoking ? 'Revoking…' : 'Revoke patient app access'}</button></> : <>
        <p className="muted">{status.status === 'INVITED' ? 'Activation has been created but the patient has not completed OTP verification and PIN setup.' : 'No active patient app account exists.'}</p>
        <button type="button" className="primary" onClick={() => void generate()} aria-busy={busy} disabled={busy}>{busy ? <><RefreshCw size={15} className="spin"/> Generating…</> : status.status === 'INVITED' ? 'Generate new activation code' : 'Generate patient activation ID'}</button>
      </>}
    </>}
    {credentials && <div className="enrol-next-state" style={{ display: 'block', marginTop: 14 }}>
      <b>Scan or hand the activation card to the patient</b>
      <PatientActivationCredentialDisplay activationId={credentials.activationId} activationCode={credentials.activationCode} expiresAt={credentials.expiresAt} phoneForOtp={credentials.phoneForOtp} />
    </div>}
    {notice && <p className="muted" style={{ marginTop: 8 }}>{notice}</p>}
    {error && <div className="alert alert-error" style={{ marginTop: 10 }}>{error}</div>}
  </section>;
}
