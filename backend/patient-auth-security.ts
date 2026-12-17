import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

export function hashPatientAuthValue(value: string, scope: string, secret: string): string {
  return createHmac('sha256', secret).update(`${scope}:${value}`).digest('hex');
}

export function patientAuthHashMatches(value: string, scope: string, expectedHash: string, secret: string): boolean {
  const actual = Buffer.from(hashPatientAuthValue(value, scope, secret), 'hex');
  const expected = Buffer.from(expectedHash, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function createPatientOtp(): string {
  return String(randomInt(100000, 1_000_000));
}

export function createPatientActivationId(): string {
  // Eight numeric digits (no leading zero) are easier to remember. The unique
  // MongoDB index and bounded collision retry in the activation route enforce uniqueness.
  return String(randomInt(10_000_000, 100_000_000));
}

export function createPatientActivationCode(): string {
  // Ten numeric digits provide a stronger one-time secret than the patient ID.
  // The route stores only a keyed hash, expires it after seven days and locks
  // after five failed attempts.
  return String(randomInt(1_000_000_000, 10_000_000_000));
}

/** Normalize numeric IDs while retaining credentials issued by older releases. */
export function normalizePatientActivationId(value: string): string {
  const input = value.trim().toUpperCase().replace(/\s+/g, '');
  const compact = input.replace(/-/g, '');

  if (/^\d{8}$/.test(compact)) return compact;

  // Original IDs generated from Mongo ObjectIds.
  if (/^APXP[A-F0-9]{24}$/.test(compact)) {
    return `APX-P-${compact.slice(4)}`;
  }

  // Short alphanumeric IDs issued before the numeric format.
  if (/^APX[A-HJ-NP-Z2-9]{10}$/.test(compact)) {
    const token = compact.slice(3);
    return `APX-${token.slice(0, 4)}-${token.slice(4, 8)}-${token.slice(8, 10)}`;
  }

  return '';
}

/** Normalize new ten-digit codes and preserve outstanding codes from older releases. */
export function normalizePatientActivationCode(value: string): string {
  const input = value.trim().toUpperCase().replace(/\s+/g, '');
  const compact = input.replace(/-/g, '');

  if (/^\d{10}$/.test(compact)) return compact;
  // Accept eight-digit numeric codes from an earlier development build.
  if (/^\d{8}$/.test(compact)) return compact;
  // Accept eight-character base-32 codes from the previous short-code release.
  if (/^[A-HJ-NP-Z2-9]{8}$/.test(compact)) return compact;
  // Accept the original 12-character base64url-style activation codes.
  if (/^[A-Z0-9_-]{12}$/.test(input)) return input;

  return '';
}

export function normalizePatientPhoneE164(phone: string): string | null {
  const value = phone.replace(/[\s()-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(value) ? value : null;
}

export function maskPatientPhone(phone: string): string {
  return `${phone.slice(0, 3)}••••${phone.slice(-4)}`;
}
