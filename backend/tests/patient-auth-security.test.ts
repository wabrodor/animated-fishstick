import { describe, expect, it } from 'vitest';
import {
  createPatientActivationCode,
  createPatientActivationId,
  createPatientOtp,
  hashPatientAuthValue,
  maskPatientPhone,
  normalizePatientPhoneE164,
  normalizePatientActivationId,
  normalizePatientActivationCode,
  patientAuthHashMatches,
} from './patient-auth-security.js';

describe('patient auth security primitives', () => {
  const secret = 'test-only-secret-that-is-not-used-outside-unit-tests';

  it('hashes secrets with a scope and verifies without plain-text storage', () => {
    const hash = hashPatientAuthValue('123456', 'otp', secret);
    expect(hash).not.toContain('123456');
    expect(patientAuthHashMatches('123456', 'otp', hash, secret)).toBe(true);
    expect(patientAuthHashMatches('123456', 'activation', hash, secret)).toBe(false);
    expect(patientAuthHashMatches('654321', 'otp', hash, secret)).toBe(false);
  });

  it('creates eight-digit numeric Activation IDs and normalizes grouped input', () => {
    const id = createPatientActivationId();
    expect(id).toMatch(/^[1-9]\d{7}$/);
    expect(normalizePatientActivationId(`${id.slice(0, 4)} ${id.slice(4)}`)).toBe(id);
  });

  it('creates ten-digit numeric one-time activation codes and normalizes grouped input', () => {
    const code = createPatientActivationCode();
    expect(code).toMatch(/^[1-9]\d{9}$/);
    expect(normalizePatientActivationCode(`${code.slice(0, 4)} ${code.slice(4, 8)} ${code.slice(8)}`)).toBe(code);
  });

  it('continues accepting previously issued ID and activation-code formats', () => {
    const legacyObjectId = 'APX-P-0123456789ABCDEF01234567';
    const legacyShortId = 'APX-K7M4-9D2P-X6';
    const legacyBase32Code = 'H6Q9-X3PT';
    const legacyEightDigitCode = '71592846';
    const legacyTwelveCode = 'ABCD-EF_1234';

    expect(normalizePatientActivationId(legacyObjectId)).toBe(legacyObjectId);
    expect(normalizePatientActivationId(legacyShortId)).toBe(legacyShortId);
    expect(normalizePatientActivationCode(legacyBase32Code)).toBe('H6Q9X3PT');
    expect(normalizePatientActivationCode(legacyEightDigitCode)).toBe(legacyEightDigitCode);
    expect(normalizePatientActivationCode(legacyTwelveCode)).toBe(legacyTwelveCode);
  });

  it('creates six-digit numeric OTP values', () => {
    expect(createPatientOtp()).toMatch(/^\d{6}$/);
  });

  it('accepts only explicit international phone numbers and masks them', () => {
    expect(normalizePatientPhoneE164('+91 98765-43210')).toBe('+919876543210');
    expect(normalizePatientPhoneE164('9876543210')).toBeNull();
    expect(maskPatientPhone('+919876543210')).toBe('+91••••3210');
  });
});
