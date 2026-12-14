'use client';

import { FormEvent, useEffect, useState } from 'react';
import Link from 'next/link';
import { ArrowLeft, CheckCircle2, KeyRound, ShieldCheck } from 'lucide-react';
import PasswordField from '@/components/PasswordField';
import { submitPasswordReset } from '@/lib/api';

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

export default function ResetPasswordPage() {
  const [token, setToken] = useState('');
  const [returnPath, setReturnPath] = useState('/clinic/login');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [complete, setComplete] = useState(false);
  const [tokenChecked, setTokenChecked] = useState(false);

  useEffect(() => {
    const fragment = window.location.hash.replace(/^#/, '');
    const params = new URLSearchParams(fragment);
    const receivedToken = params.get('token') || '';

    setToken(receivedToken);
    setReturnPath(safeLoginPath(params.get('next')));
    setTokenChecked(true);

    // Remove the bearer token from the visible URL and browser history entry.
    window.history.replaceState(
      null,
      document.title,
      `${window.location.pathname}${window.location.search}`,
    );
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');

    if (!token) {
      setError('This reset link is missing or invalid. Request a new password reset link.');
      return;
    }
    if (newPassword.length < 12) {
      setError('Your new password must contain at least 12 characters.');
      return;
    }
    if (newPassword.length > 128) {
      setError('Your new password must not exceed 128 characters.');
      return;
    }
    if (newPassword !== confirmPassword) {
      setError('The new passwords do not match.');
      return;
    }

    setBusy(true);
    try {
      await submitPasswordReset(token, newPassword);
      setComplete(true);
      setToken('');
      setNewPassword('');
      setConfirmPassword('');
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Unable to reset the password. Request a new link.',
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
            <small>Secure password reset</small>
          </div>
          <span className="auth-recovery-brand-label">SECURE ACCESS</span>
        </div>

        {complete ? (
          <div className="auth-recovery-result" role="status" aria-live="polite">
            <div className="auth-recovery-icon auth-recovery-icon--success" aria-hidden="true">
              <CheckCircle2 size={22} />
            </div>
            <div className="eyebrow">Password updated</div>
            <h1>You’re all set.</h1>
            <p>
              Your password has been reset. Existing sessions have been signed
              out for security. Sign in again with your new password.
            </p>
            <Link className="primary auth-recovery-submit auth-recovery-link-button" href={returnPath}>
              Continue to sign in
            </Link>
          </div>
        ) : (
          <>
            <div className="auth-recovery-icon" aria-hidden="true">
              <KeyRound size={21} />
            </div>

            <div className="auth-recovery-heading">
              <div className="eyebrow">Choose a new password</div>
              <h1>Reset your password.</h1>
              <p>
                Choose a strong password with at least 12 characters. You will
                use it for your ApexCare sign-in.
              </p>
            </div>

            {tokenChecked && !token && (
              <div className="auth-recovery-token-notice" role="alert">
                Reset token not found. Use the latest email link or request a new one.
                <Link href="/account/forgot-password">Request another reset link</Link>
              </div>
            )}

            <form className="auth-recovery-form" onSubmit={submit}>
              <PasswordField
                id="reset-new-password"
                label="New password"
                value={newPassword}
                onChange={setNewPassword}
                autoComplete="new-password"
                placeholder="At least 12 characters"
                minLength={12}
                disabled={busy || !token}
              />

              <PasswordField
                id="reset-confirm-password"
                label="Confirm new password"
                value={confirmPassword}
                onChange={setConfirmPassword}
                autoComplete="new-password"
                placeholder="Enter the new password again"
                minLength={12}
                disabled={busy || !token}
              />

              {error && (
                <div className="alert alert-error auth-recovery-error" role="alert">
                  {error}
                </div>
              )}

              <div className="auth-recovery-password-hint">
                Use at least 12 characters. Avoid reusing a password from another account.
              </div>

              <button
                className="primary auth-recovery-submit"
                type="submit"
                disabled={busy || !token || !newPassword || !confirmPassword}
                aria-busy={busy}
              >
                {busy ? 'Updating password…' : 'Set new password'}
              </button>
            </form>
          </>
        )}

        <Link className="auth-recovery-back" href="/">
          <ArrowLeft size={15} />
          Back to sign in
        </Link>

        <div className="auth-recovery-security">
          <ShieldCheck size={15} />
          <span>Never share your reset link or password with anyone.</span>
        </div>
      </section>
    </main>
  );
}
