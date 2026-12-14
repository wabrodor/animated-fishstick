'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, Mail, ShieldCheck } from 'lucide-react';
import { requestPasswordReset } from '@/lib/api';

const ALLOWED_LOGIN_PATHS = new Set([
  '/clinic/login',
  '/apex/login',
  '/patient/login',
  '/platform/login',
]);

function safeLoginPath(value: string | null): string {
  if (!value) return '/clinic/login';

  try {
    const parsed = new URL(value, window.location.origin);
    if (
      parsed.origin === window.location.origin &&
      ALLOWED_LOGIN_PATHS.has(parsed.pathname)
    ) {
      return parsed.pathname;
    }
  } catch {
    // Keep the default sign-in destination for malformed values.
  }

  return '/clinic/login';
}

export default function ForgotPasswordPage() {
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState('');
  const [returnPath, setReturnPath] = useState('/clinic/login');

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    setReturnPath(safeLoginPath(params.get('next')));
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    setBusy(true);

    try {
      await requestPasswordReset(email.trim());
      // The API intentionally returns the same response for known and unknown emails.
      setSubmitted(true);
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Unable to submit the request. Please try again.',
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="login login-experience page-enter auth-recovery-page">
      <section className="card glass auth-recovery-card">
        <div className="brand auth-recovery-brand">
          <div className="mark"><ShieldCheck size={20} /></div>
          <div>
            <b>ApexCare</b>
            <small>Account recovery</small>
          </div>
          <span className="auth-recovery-brand-label">SECURE ACCESS</span>
        </div>

        {!submitted ? (
          <>
            <div className="auth-recovery-icon" aria-hidden="true">
              <Mail size={21} />
            </div>

            <div className="auth-recovery-heading">
              <div className="eyebrow">Secure password recovery</div>
              <h1>Forgot your password?</h1>
              <p>
                Enter the email address linked to your ApexCare account. If an
                active account matches, we will send you a secure reset link.
              </p>
            </div>

            <form className="auth-recovery-form" onSubmit={submit}>
              <div className="field">
                <label htmlFor="forgot-password-email">Email address</label>
                <input
                  id="forgot-password-email"
                  name="email"
                  type="email"
                  autoComplete="email"
                  inputMode="email"
                  maxLength={254}
                  required
                  value={email}
                  onChange={(event) => setEmail(event.target.value)}
                  placeholder="name@example.com"
                  disabled={busy}
                />
              </div>

              {error && (
                <div className="alert alert-error auth-recovery-error" role="alert">
                  {error}
                </div>
              )}

              <button
                className="primary auth-recovery-submit"
                type="submit"
                disabled={busy || !email.trim()}
                aria-busy={busy}
              >
                {busy ? 'Sending reset link…' : 'Send reset link'}
              </button>
            </form>
          </>
        ) : (
          <div className="auth-recovery-result" role="status" aria-live="polite">
            <div className="auth-recovery-icon auth-recovery-icon--success" aria-hidden="true">
              <CheckCircle2 size={22} />
            </div>
            <div className="eyebrow">Request submitted</div>
            <h1>Check your email.</h1>
            <p>
              If an active ApexCare account exists for <strong>{email.trim()}</strong>,
              a password reset link has been sent. Check your inbox and spam folder.
            </p>
            <button
              type="button"
              className="secondary auth-recovery-secondary"
              onClick={() => {
                setSubmitted(false);
                setError('');
              }}
            >
              Try another email
            </button>
          </div>
        )}

        <Link className="auth-recovery-back" href={returnPath}>
          <ArrowLeft size={15} />
          Back to sign in
        </Link>

        <div className="auth-recovery-security">
          <ShieldCheck size={15} />
          <span>
            Reset links expire after 30 minutes and can only be used once.
          </span>
        </div>
      </section>
    </main>
  );
}
