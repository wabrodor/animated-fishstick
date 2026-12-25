'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { Activity, ArrowRight, ShieldCheck, Smartphone, KeyRound } from 'lucide-react';
import {
  requestPatientActivationOtp,
  requestPatientLoginOtp,
  requestPatientPinResetOtp,
  savePatientAuthSession,
  verifyPatientActivationOtp,
  verifyPatientLoginOtp,
  verifyPatientPinResetOtp,
} from '@/lib/api';

type Flow = 'login' | 'activate' | 'reset';
type Step = 'details' | 'otp';

export default function PatientAccessExperience({ initialFlow = 'login' }: { initialFlow?: Flow }) {
  const router = useRouter();
  const [flow, setFlow] = useState<Flow>(initialFlow);
  const [step, setStep] = useState<Step>('details');
  const [activationId, setActivationId] = useState('');
  const [activationCode, setActivationCode] = useState('');
  const [pin, setPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [otp, setOtp] = useState('');
  const [challengeId, setChallengeId] = useState('');
  const [maskedPhone, setMaskedPhone] = useState('');
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [legacyCredentialEntry, setLegacyCredentialEntry] = useState(false);

  function switchFlow(next: Flow) {
    setFlow(next); setStep('details'); setError(''); setMessage(''); setOtp(''); setChallengeId(''); setActivationCode(''); setPin(''); setConfirmPin(''); setLegacyCredentialEntry(false);
  }

  async function requestCode(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('');
    try {
      let result: { challengeId: string; maskedPhone: string; expiresInSeconds: number };
      if (flow === 'activate') {
        result = await requestPatientActivationOtp(activationId.trim().toUpperCase(), activationCode.trim());
      } else if (flow === 'login') {
        result = await requestPatientLoginOtp(activationId.trim().toUpperCase(), pin);
      } else {
        result = await requestPatientPinResetOtp(activationId.trim().toUpperCase());
        setMessage('If the account exists, a verification code was sent to its registered phone. If you do not receive one, check the Activation ID with your clinic.');
      }
      if (!result.challengeId || !result.maskedPhone || !result.expiresInSeconds) throw new Error('Unable to start verification. Please try again.');
      setChallengeId(result.challengeId); setMaskedPhone(result.maskedPhone); setStep('otp');
      if (flow !== 'reset') setMessage(`A verification code was sent to ${result.maskedPhone}. It expires in ${Math.ceil(result.expiresInSeconds / 60)} minutes.`);
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Unable to send verification code.'); }
    finally { setBusy(false); }
  }

  async function verifyCode(event: React.FormEvent) {
    event.preventDefault(); setBusy(true); setError(''); setMessage('');
    try {
      if (flow === 'activate') {
        if (pin !== confirmPin) throw new Error('PIN entries do not match.');
        const result = await verifyPatientActivationOtp({ challengeId, otp, pin, confirmPin });
        savePatientAuthSession(result); router.replace('/patient'); return;
      }
      if (flow === 'login') {
        const result = await verifyPatientLoginOtp(challengeId, otp);
        savePatientAuthSession(result); router.replace('/patient'); return;
      }
      if (pin !== confirmPin) throw new Error('New PIN entries do not match.');
      await verifyPatientPinResetOtp({ challengeId, otp, newPin: pin, confirmPin });
      switchFlow('login');
      setMessage('PIN reset successfully. Sign in with your new PIN.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'Verification failed.'); }
    finally { setBusy(false); }
  }

  const title = flow === 'activate' ? 'Activate your account' : flow === 'reset' ? 'Reset your PIN' : 'Welcome back.';
  const subtitle = flow === 'activate'
    ? 'Use the activation details provided by your clinic to set up your private ApexCare account.'
    : flow === 'reset'
      ? 'Verify your registered phone number and create a new PIN.'
      : 'Sign in to see your care plan, appointments and follow-up reminders.';

  return (
    <main className="login login-experience login-experience--patient page-enter">
      <section className="card glass login-card">
        <div className="brand login-brand"><div className="mark"><Activity size={20}/></div><div><b>ApexCare</b><small>Patient app</small></div><span className="login-workspace-label">PATIENT PORTAL</span></div>
        <div className="login-hero-icon glass-subtle"><Smartphone size={20}/></div>
        <div style={{ marginTop: 16 }}><div className="eyebrow">Secure patient access</div><h1 className="login-title">{title}</h1><p className="muted login-subtitle">{subtitle}</p></div>

        {step === 'details' ? (
          <form onSubmit={requestCode}>
            <label className="field"><span>Patient Activation ID (8 digits)</span><input required autoComplete="username" inputMode={legacyCredentialEntry ? 'text' : 'numeric'} value={activationId} onChange={(e) => setActivationId(legacyCredentialEntry ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, '').slice(0, 8))} placeholder="4827 3164" maxLength={legacyCredentialEntry ? 40 : 8}/></label>
            {flow === 'activate' && <label className="field"><span>One-time activation code (10 digits)</span><input required autoComplete="one-time-code" inputMode={legacyCredentialEntry ? 'text' : 'numeric'} value={activationCode} onChange={(e) => setActivationCode(legacyCredentialEntry ? e.target.value.toUpperCase() : e.target.value.replace(/\D/g, '').slice(0, 10))} placeholder="7159 2846 31" maxLength={legacyCredentialEntry ? 32 : 10}/></label>}
            <button type="button" className="text-button" onClick={() => setLegacyCredentialEntry((value) => !value)}>{legacyCredentialEntry ? 'Use new numeric activation details' : 'Using an older activation card with letters?'}</button>
            {flow === 'login' && <label className="field"><span>Personal 6-digit PIN</span><input required type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="current-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="6-digit PIN"/></label>}
            {flow === 'reset' && <p className="muted">We'll send an OTP to the phone number registered by your clinic.</p>}
            {error && <div className="alert alert-error page-enter" role="alert">{error}</div>}
            <button className="primary login-submit" aria-busy={busy} disabled={busy}>{busy ? 'Please wait…' : flow === 'activate' ? 'Verify activation details' : flow === 'reset' ? 'Send reset OTP' : 'Continue'} <ArrowRight size={15}/></button>
          </form>
        ) : (
          <form onSubmit={verifyCode}>
            <div className="alert">{message || `Enter the OTP sent to ${maskedPhone}.`}</div>
            <label className="field"><span>6-digit OTP</span><input required inputMode="numeric" autoComplete="one-time-code" pattern="[0-9]{6}" maxLength={6} value={otp} onChange={(e) => setOtp(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Enter OTP"/></label>
            {flow !== 'login' && <>
              <label className="field"><span>{flow === 'activate' ? 'Create your 6-digit PIN' : 'New 6-digit PIN'}</span><input required type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="new-password" value={pin} onChange={(e) => setPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Create a private PIN"/></label>
              <label className="field"><span>Confirm PIN</span><input required type="password" inputMode="numeric" pattern="[0-9]{6}" maxLength={6} autoComplete="new-password" value={confirmPin} onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, '').slice(0, 6))} placeholder="Re-enter PIN"/></label>
            </>}
            {error && <div className="alert alert-error page-enter" role="alert">{error}</div>}
            <button className="primary login-submit" aria-busy={busy} disabled={busy || otp.length !== 6 || (flow !== 'login' && (pin.length !== 6 || confirmPin.length !== 6))}>{busy ? 'Verifying…' : flow === 'activate' ? 'Activate ApexCare' : flow === 'reset' ? 'Save new PIN' : 'Verify and sign in'} <ArrowRight size={15}/></button>
            <button type="button" className="secondary full-action" disabled={busy} onClick={() => { setStep('details'); setOtp(''); setError(''); setMessage(''); }}>Back</button>
          </form>
        )}

        {step === 'details' && <div className="login-flow-links">
          {flow === 'login' ? <><button type="button" className="text-button" onClick={() => switchFlow('activate')}>Activate account</button><button type="button" className="text-button" onClick={() => switchFlow('reset')}>Forgot PIN?</button></> : <button type="button" className="text-button" onClick={() => switchFlow('login')}>Back to patient login</button>}
        </div>}
        <div className="login-security muted"><ShieldCheck size={15}/><span>Your account is linked to one patient record. Your phone number may be shared with family members, but your activation ID and PIN are personal.</span></div>
        <Link href="/clinic/login" className="text-button">Clinic staff login</Link>
      </section>
    </main>
  );
}
