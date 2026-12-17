'use client';

import { useEffect, useState } from 'react';
import { toDataURL } from 'qrcode';

type Props = {
  activationId: string;
  activationCode: string;
  expiresAt?: string;
  phoneForOtp?: string;
  compact?: boolean;
};

function displayNumber(value: string) {
  if (/^\d{8}$/.test(value)) return `${value.slice(0, 4)} ${value.slice(4)}`;
  if (/^\d{10}$/.test(value)) return `${value.slice(0, 4)} ${value.slice(4, 8)} ${value.slice(8)}`;
  return value;
}

/** Generates the QR locally in the browser. The payload contains only the
 * one-time activation ID/code pair; it never sends credentials to a QR service. */
export function PatientActivationCredentialDisplay({ activationId, activationCode, expiresAt, phoneForOtp, compact = false }: Props) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrError, setQrError] = useState('');

  useEffect(() => {
    let cancelled = false;
    setQrDataUrl('');
    setQrError('');
    const payload = `APEXCARE-ACTIVATE|${activationId}|${activationCode}`;
    toDataURL(payload, { errorCorrectionLevel: 'M', margin: 2, width: 260 })
      .then((value: string) => { if (!cancelled) setQrDataUrl(value); })
      .catch(() => { if (!cancelled) setQrError('QR could not be generated. Use the numeric credentials below.'); });
    return () => { cancelled = true; };
  }, [activationId, activationCode]);

  return (
    <div style={{ display: 'grid', gridTemplateColumns: compact ? '112px 1fr' : 'minmax(150px, 210px) 1fr', gap: 16, alignItems: 'center', marginTop: 12 }}>
      <div style={{ background: '#fff', borderRadius: 12, padding: 8, width: '100%', maxWidth: compact ? 128 : 220, textAlign: 'center' }}>
        {qrDataUrl ? <img src={qrDataUrl} alt="Patient activation QR code" style={{ display: 'block', width: '100%', height: 'auto' }} /> : <div style={{ minHeight: 112, display: 'grid', placeItems: 'center', color: '#555', fontSize: 12 }}>Preparing QR…</div>}
        <small style={{ color: '#333' }}>Scan in ApexCare Patient app</small>
      </div>
      <div style={{ minWidth: 0 }}>
        <div><small>Patient Activation ID</small><div className="activation-code-value" style={{ fontSize: 22, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{displayNumber(activationId)}</div></div>
        <div style={{ marginTop: 9 }}><small>One-time activation code (10 digits)</small><div className="activation-code-value" style={{ fontSize: 22, letterSpacing: 2, fontVariantNumeric: 'tabular-nums' }}>{displayNumber(activationCode)}</div></div>
        {phoneForOtp && <small style={{ display: 'block', marginTop: 9 }}>OTP will be sent to {phoneForOtp}.</small>}
        {expiresAt && <small style={{ display: 'block', marginTop: 4 }}>Expires {new Date(expiresAt).toLocaleString()}.</small>}
        <p className="muted" style={{ marginTop: 8, marginBottom: 0 }}>Keep this card private. The activation code is single-use. Do not send it through WhatsApp or SMS.</p>
        {qrError && <p className="muted" role="status">{qrError}</p>}
      </div>
    </div>
  );
}
