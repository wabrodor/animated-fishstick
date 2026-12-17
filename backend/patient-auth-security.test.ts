import { describe, expect, it } from 'vitest';
import {
  createPatientActivationCode,
  createPatientActivationId,
  createPatientOtp,
  hashPatientAuthValue,
  maskPatientPhone,
  normalizePatientPhoneE164,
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

  it('creates activation IDs with the expected prefix and 96 random bits', () => {
    const value = createPatientActivationId();
    expect(value).toMatch(/^APX-P-[A-F0-9]{24}$/);
  });

  it('creates one-time activation codes with sufficient length', () => {
    expect(createPatientActivationCode()).toMatch(/^[A-Z0-9_-]{12}$/);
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
