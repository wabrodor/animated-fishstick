import bcrypt from 'bcrypt';
import { Types } from 'mongoose';
import { type Request, type Response } from 'express';
import { z } from 'zod';
import { env } from '../config.js';
import { requireRoles } from '../auth.js';
import { createPatientSession, clearPatientRefreshCookie, revokePatientSession, revokePatientSessionToken, rotatePatientSession, rotatePatientSessionToken, setPatientRefreshCookie } from '../patient-auth-session.js';
import { sendPatientOtpSms } from '../patient-otp-sms.js';
import { createPatientActivationCode, createPatientActivationId, createPatientOtp, hashPatientAuthValue, maskPatientPhone, normalizePatientActivationCode, normalizePatientActivationId, normalizePatientPhoneE164, patientAuthHashMatches } from '../patient-auth-security.js';
import { Patient, PatientAuthRateLimit, PatientOtpChallenge, PatientPortalIdentity, PatientPortalSession, AuthAudit } from '../models.js';
import { authContext, isDuplicateKey, objectIdSchema, parseOrReply, protectedRouter, publicRouter, routeParam } from './shared.js';

const activationIdSchema = z.string().trim().min(8).max(40)
  .transform(normalizePatientActivationId)
  .refine((value) => value.length > 0, 'Enter a valid eight-digit Activation ID.');
const activationCodeSchema = z.string().trim().min(8).max(32)
  .transform(normalizePatientActivationCode)
  .refine((value) => value.length > 0, 'Enter a valid ten-digit activation code.');
const otpRequestSchema = z.object({ challengeId: objectIdSchema, otp: z.string().regex(/^\d{6}$/) }).strict();
const pinSchema = z.string().regex(/^\d{6}$/, 'PIN must contain exactly six digits.');
const activationRequestSchema = z.object({ activationId: activationIdSchema, activationCode: activationCodeSchema }).strict();
const loginRequestSchema = z.object({ activationId: activationIdSchema, pin: pinSchema }).strict();
const hashSecret = (value: string, scope: string) => hashPatientAuthValue(value, scope, env.JWT_ACCESS_SECRET);
const codeMatches = (provided: string, expectedHash: string) => {
  const normalized = normalizePatientActivationCode(provided);
  return Boolean(normalized) && patientAuthHashMatches(normalized, 'activation', expectedHash, env.JWT_ACCESS_SECRET);
};
const otpMatches = (provided: string, expectedHash: string, challengeId: string) => patientAuthHashMatches(`${challengeId}:${provided}`, 'otp', expectedHash, env.JWT_ACCESS_SECRET);
const normalizeE164 = normalizePatientPhoneE164;
const makeActivationId = createPatientActivationId;
const makeActivationCode = createPatientActivationCode;
const masked = maskPatientPhone;
function requestIp(req: Request) { return req.ip || req.socket.remoteAddress || 'unknown'; }
async function recordPatientLoginAudit(req: Request, input: { event: 'LOGIN_SUCCESS' | 'LOGIN_FAILURE'; organizationId?: any; identifierMasked: string; reasonCode?: string }) {
  await AuthAudit.create({ organizationId: input.organizationId, identifierMasked: input.identifierMasked, identityType: 'PATIENT', roles: ['PATIENT'], event: input.event, outcome: input.event === 'LOGIN_SUCCESS' ? 'SUCCESS' : 'FAILURE', reasonCode: input.reasonCode, ipAddress: requestIp(req).slice(0, 64), userAgent: req.get('user-agent')?.slice(0, 300) }).catch(() => undefined);
}
function maskActivationId(value: string) { return `******${value.slice(-4)}`; }

/** Mongo-backed fixed-window counters work across multiple API instances. */
async function consumeLimit(scope: string, value: string, limit: number, windowMs: number) {
  const now = Date.now();
  const window = Math.floor(now / windowMs);
  const key = hashSecret(`${scope}:${value}:${window}`, 'rate-limit');
  let counter;
  try {
    counter = await PatientAuthRateLimit.findOneAndUpdate(
      { _id: key },
      { $inc: { count: 1 }, $setOnInsert: { expiresAt: new Date((window + 2) * windowMs) } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
  } catch (error) {
    // Concurrent first requests can race to upsert the same _id. Retry as an update.
    if ((error as { code?: number })?.code !== 11000) throw error;
    counter = await PatientAuthRateLimit.findOneAndUpdate({ _id: key }, { $inc: { count: 1 } }, { new: true }).lean();
  }
  if ((counter?.count ?? 0) > limit) throw Object.assign(new Error('RATE_LIMITED'), { status: 429 });
}
async function applyOtpLimits(req: Request, identityId: string, phone: string, purpose: string) {
  await consumeLimit('otp-ip', requestIp(req), 20, 15 * 60_000);
  await consumeLimit(`otp-identity-${purpose}`, identityId, 5, 60 * 60_000);
  await consumeLimit('otp-phone', phone, 20, 60 * 60_000);

  // Atomically reserve the per-identity resend window so parallel requests cannot bypass cooldown.
  const now = new Date();
  const gate = await PatientPortalIdentity.findOneAndUpdate(
    { _id: identityId, status: { $in: ['INVITED', 'ACTIVE'] }, $or: [{ otpResendAfterAt: { $exists: false } }, { otpResendAfterAt: { $lte: now } }] },
    { $set: { otpResendAfterAt: new Date(now.getTime() + env.PATIENT_OTP_RESEND_COOLDOWN_SECONDS * 1000) } },
    { new: true },
  ).select('_id').lean();
  if (!gate) throw Object.assign(new Error('OTP_COOLDOWN'), { status: 429 });
}
async function createAndSendOtp(req: Request, identity: any, purpose: 'ACTIVATION' | 'LOGIN' | 'PIN_RESET') {
  const patient = await Patient.findOne({ _id: identity.patientId, organizationId: identity.organizationId, status: 'ACTIVE' }).select('phone').lean();
  const phone = patient?.phone ? normalizeE164(patient.phone) : null;
  if (!phone) throw Object.assign(new Error('PATIENT_PHONE_INVALID'), { status: 422 });
  await applyOtpLimits(req, String(identity._id), phone, purpose);
  const otp = createPatientOtp();
  // A newer challenge invalidates older, unconsumed codes for the same identity and purpose.
  await PatientOtpChallenge.updateMany(
    { identityId: identity._id, purpose, consumedAt: { $exists: false } },
    { $set: { consumedAt: new Date() } },
  );
  const challenge = await PatientOtpChallenge.create({
    identityId: identity._id, organizationId: identity.organizationId, patientId: identity.patientId,
    phone, purpose, codeHash: 'pending', attempts: 0,
    expiresAt: new Date(Date.now() + env.PATIENT_OTP_TTL_SECONDS * 1000), deliveryStatus: 'PENDING',
  });
  challenge.codeHash = hashSecret(`${challenge._id}:${otp}`, 'otp');
  await challenge.save();
  try {
    const delivery = await sendPatientOtpSms({ phoneE164: phone, otp, purpose });
    await PatientOtpChallenge.updateOne({ _id: challenge._id }, { $set: { deliveryStatus: 'SENT', ...(delivery.providerMessageId ? { providerMessageId: delivery.providerMessageId } : {}) } });
  } catch (error) {
    await Promise.all([
      PatientOtpChallenge.updateOne({ _id: challenge._id }, { $set: { deliveryStatus: 'FAILED', consumedAt: new Date() } }),
      PatientPortalIdentity.updateOne({ _id: identity._id }, { $unset: { otpResendAfterAt: 1 } }),
    ]);
    throw Object.assign(new Error('OTP_DELIVERY_FAILED'), { status: 503, cause: error });
  }
  return { challengeId: String(challenge._id), maskedPhone: masked(phone), expiresInSeconds: env.PATIENT_OTP_TTL_SECONDS, resendAfterSeconds: env.PATIENT_OTP_RESEND_COOLDOWN_SECONDS };
}
async function verifyChallenge(challengeId: string, otp: string, purpose: 'ACTIVATION' | 'LOGIN' | 'PIN_RESET') {
  const now = new Date();
  const challenge = await PatientOtpChallenge.findOne({ _id: challengeId, purpose, deliveryStatus: 'SENT', consumedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: env.PATIENT_OTP_MAX_ATTEMPTS } }).select('+codeHash').lean();
  if (!challenge) return null;
  const identity = await PatientPortalIdentity.findOne({ _id: challenge.identityId, organizationId: challenge.organizationId, patientId: challenge.patientId }).select('+activationCodeHash +pinHash').lean();
  if (!identity) return null;
  const valid = otpMatches(otp, challenge.codeHash, String(challenge._id));
  if (!valid) {
    // Compare-and-increment makes the attempt ceiling safe under concurrent requests.
    const failed = await PatientOtpChallenge.findOneAndUpdate(
      { _id: challenge._id, consumedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: env.PATIENT_OTP_MAX_ATTEMPTS } },
      { $inc: { attempts: 1 } },
      { new: true },
    ).select('attempts').lean();
    if ((failed?.attempts ?? 0) >= env.PATIENT_OTP_MAX_ATTEMPTS) {
      await PatientOtpChallenge.updateOne({ _id: challenge._id, consumedAt: { $exists: false } }, { $set: { consumedAt: now } });
    }
    return null;
  }
  // Only one concurrent request can consume a challenge; concurrent wrong attempts are atomically counted.
  const consumed = await PatientOtpChallenge.updateOne({ _id: challenge._id, consumedAt: { $exists: false }, expiresAt: { $gt: now }, attempts: { $lt: env.PATIENT_OTP_MAX_ATTEMPTS } }, { $set: { consumedAt: now } });
  if (consumed.modifiedCount !== 1) return null;
  return { challenge, identity };
}
function authError(res: Response, status: number, code: string, message: string) { res.status(status).json({ error: { code, message } }); }
// Staff-only: return non-secret patient app activation status for Patient 360.
protectedRouter.get('/patients/:patientId/patient-app', requireRoles('CLINIC_COORDINATOR', 'CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE' }).select('_id enrollmentStatus').lean();
    if (!patient) { authError(res, 404, 'PATIENT_NOT_FOUND', 'Patient not found.'); return; }
    const identity = await PatientPortalIdentity.findOne({ organizationId: auth.organizationId, patientId }).select('activationId status activatedAt activationCodeExpiresAt').lean();
    res.json({ data: identity ? { hasIdentity: true, activationId: identity.activationId, status: identity.status, activatedAt: identity.activatedAt, activationCodeExpiresAt: identity.activationCodeExpiresAt } : { hasIdentity: false, status: 'NOT_CREATED' } });
  } catch (error) { next(error); }
});

// Staff-only: revoke patient app access without deleting the patient record or clinical history.
protectedRouter.post('/patients/:patientId/patient-app/revoke', requireRoles('CLINIC_COORDINATOR', 'CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const identity = await PatientPortalIdentity.findOne({ organizationId: auth.organizationId, patientId });
    if (!identity) { authError(res, 404, 'PATIENT_APP_NOT_FOUND', 'No patient app identity exists for this patient.'); return; }
    const now = new Date();
    await Promise.all([
      PatientPortalIdentity.updateOne({ _id: identity._id }, { $set: { status: 'REVOKED' }, $unset: { pinHash: 1, activationCodeHash: 1, activationCodeExpiresAt: 1, verifiedPhone: 1, phoneVerifiedAt: 1, otpResendAfterAt: 1 } }),
      PatientPortalSession.updateMany({ identityId: identity._id, revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: 'REVOKED_BY_CLINIC' } }),
      PatientOtpChallenge.updateMany({ identityId: identity._id, consumedAt: { $exists: false } }, { $set: { consumedAt: now } }),
    ]);
    res.json({ data: { revoked: true, patientId } });
  } catch (error) { next(error); }
});

// Staff-only: coordinator initiates activation; the backend creates credentials.
protectedRouter.post('/patients/:patientId/patient-app/activation', requireRoles('CLINIC_COORDINATOR', 'CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const patientId = routeParam(req.params.patientId, 'patientId');
    const patient = await Patient.findOne({ _id: patientId, organizationId: auth.organizationId, status: 'ACTIVE', enrollmentStatus: { $in: ['ENROLLED', 'CARE_PLAN_REVIEW', 'ACTIVE_CARE'] } }).select('_id phone enrollmentStatus').lean();
    if (!patient) { authError(res, 404, 'ENROLLED_PATIENT_NOT_FOUND', 'An enrolled patient record is required before app activation.'); return; }
    const phone = patient.phone ? normalizeE164(patient.phone) : null;
    if (!phone) { authError(res, 422, 'PATIENT_PHONE_REQUIRED', 'Add a valid patient phone number before creating app access.'); return; }
    const now = new Date();
    let identity = await PatientPortalIdentity.findOne({ organizationId: auth.organizationId, patientId }).select('+activationCodeHash').lean();
    if (identity?.status === 'ACTIVE') { authError(res, 409, 'PATIENT_APP_ALREADY_ACTIVE', 'This patient already has active app access.'); return; }
    const activationCode = makeActivationCode();
    let activationId = identity?.activationId ?? makeActivationId();
    if (identity) {
      await Promise.all([
        PatientPortalIdentity.updateOne({ _id: identity._id }, { $set: { activationCodeHash: hashSecret(activationCode, 'activation'), activationCodeExpiresAt: new Date(now.getTime() + 7 * 86_400_000), activationCodeFailedAttempts: 0, pinFailedAttempts: 0, status: 'INVITED' }, $unset: { verifiedPhone: 1, phoneVerifiedAt: 1, pinHash: 1, activationLockedUntil: 1, pinLockedUntil: 1, otpResendAfterAt: 1 } }),
        PatientOtpChallenge.updateMany({ identityId: identity._id, consumedAt: { $exists: false } }, { $set: { consumedAt: now } }),
        PatientPortalSession.updateMany({ identityId: identity._id, revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: 'ACTIVATION_REISSUED' } }),
      ]);
    } else {
      let created = false;
      for (let attempt = 0; attempt < 5 && !created; attempt += 1) {
        activationId = makeActivationId();
        try {
          await PatientPortalIdentity.create({ organizationId: auth.organizationId, patientId, activationId, activationCodeHash: hashSecret(activationCode, 'activation'), activationCodeExpiresAt: new Date(now.getTime() + 7 * 86_400_000), status: 'INVITED' });
          created = true;
        } catch (error) {
          if (!isDuplicateKey(error)) throw error;
          const racedIdentity = await PatientPortalIdentity.findOne({ organizationId: auth.organizationId, patientId }).lean();
          if (racedIdentity) {
            identity = racedIdentity as any;
            if (!identity) throw new Error('PATIENT_ACTIVATION_IDENTITY_NOT_FOUND');
            activationId = identity.activationId;
            await Promise.all([
              PatientPortalIdentity.updateOne({ _id: identity._id }, { $set: { activationCodeHash: hashSecret(activationCode, 'activation'), activationCodeExpiresAt: new Date(now.getTime() + 7 * 86_400_000), activationCodeFailedAttempts: 0, status: 'INVITED' }, $unset: { verifiedPhone: 1, phoneVerifiedAt: 1, pinHash: 1, activationLockedUntil: 1, pinLockedUntil: 1, otpResendAfterAt: 1 } }),
              PatientOtpChallenge.updateMany({ identityId: identity._id, consumedAt: { $exists: false } }, { $set: { consumedAt: now } }),
              PatientPortalSession.updateMany({ identityId: identity._id, revokedAt: { $exists: false } }, { $set: { revokedAt: now, revocationReason: 'ACTIVATION_REISSUED' } }),
            ]);
            created = true;
          } else if (attempt === 4) throw error;
        }
      }
      if (!created) throw new Error('PATIENT_ACTIVATION_CREATE_FAILED');
    }
    res.status(201).json({ data: { patientId, activationId, activationCode, expiresAt: new Date(now.getTime() + 7 * 86_400_000), phoneForOtp: masked(phone), displayOnce: true, instructions: 'Give the activation ID and one-time code directly to the patient. Do not send the activation code by WhatsApp or SMS.' } });
  } catch (error) { next(error); }
});

// Public patient activation: activation credentials are validated before an OTP is sent.
publicRouter.post('/patient-auth/activation/request-otp', async (req, res, next) => {
  try {
    const input = parseOrReply(activationRequestSchema, req.body, res); if (!input) return;
    await consumeLimit('activation-request-ip', requestIp(req), 10, 15 * 60_000);
    const identity = await PatientPortalIdentity.findOne({ activationId: input.activationId, status: 'INVITED' }).select('+activationCodeHash').lean();
    if (!identity || identity.activationLockedUntil && identity.activationLockedUntil > new Date() || !identity.activationCodeHash || !identity.activationCodeExpiresAt || identity.activationCodeExpiresAt <= new Date()) { authError(res, 401, 'ACTIVATION_INVALID', 'Activation details are invalid or expired. Contact your clinic.'); return; }
    if (identity.activationLockedUntil && identity.activationLockedUntil <= new Date()) {
      await PatientPortalIdentity.updateOne({ _id: identity._id, activationLockedUntil: { $lte: new Date() } }, { $set: { activationCodeFailedAttempts: 0 }, $unset: { activationLockedUntil: 1 } });
    }
    if (!codeMatches(input.activationCode, identity.activationCodeHash)) {
      const failed = await PatientPortalIdentity.findOneAndUpdate(
        { _id: identity._id, status: 'INVITED', activationCodeFailedAttempts: { $lt: 5 } },
        { $inc: { activationCodeFailedAttempts: 1 } },
        { new: true },
      ).select('activationCodeFailedAttempts').lean();
      if ((failed?.activationCodeFailedAttempts ?? 0) >= 5) {
        await PatientPortalIdentity.updateOne({ _id: identity._id, status: 'INVITED' }, { $set: { activationLockedUntil: new Date(Date.now() + 30 * 60_000) } });
      }
      authError(res, 401, 'ACTIVATION_INVALID', 'Activation details are invalid or expired. Contact your clinic.'); return;
    }
    const result = await createAndSendOtp(req, identity, 'ACTIVATION');
    res.status(202).json({ data: result });
  } catch (error) { if ((error as any)?.status === 429) authError(res, 429, 'RATE_LIMITED', 'Too many attempts. Please try again later.'); else if ((error as any)?.status === 422) authError(res, 422, 'PATIENT_PHONE_INVALID', 'The patient phone number is invalid. Ask the clinic to update it.'); else if ((error as any)?.status === 503) authError(res, 503, 'OTP_DELIVERY_FAILED', 'We could not send a verification code. Please try again shortly.'); else next(error); }
});

publicRouter.post('/patient-auth/activation/verify-otp', async (req, res, next) => {
  try {
    const input = parseOrReply(otpRequestSchema.extend({ pin: pinSchema, confirmPin: pinSchema }).strict(), req.body, res); if (!input) return;
    if (input.pin !== input.confirmPin) { authError(res, 422, 'PIN_MISMATCH', 'The PIN entries do not match.'); return; }
    await consumeLimit('activation-verify-ip', requestIp(req), 20, 15 * 60_000);
    const verified = await verifyChallenge(input.challengeId, input.otp, 'ACTIVATION');
    if (!verified || verified.identity.status !== 'INVITED' || !verified.identity.activationCodeExpiresAt || verified.identity.activationCodeExpiresAt <= new Date()) { authError(res, 401, 'OTP_INVALID', 'The OTP is invalid, expired or already used. Request a new OTP.'); return; }
    const patient = await Patient.findOne({ _id: verified.identity.patientId, organizationId: verified.identity.organizationId, status: 'ACTIVE' }).select('phone').lean();
    const phone = patient?.phone ? normalizeE164(patient.phone) : null;
    if (!phone || phone !== verified.challenge.phone) { authError(res, 409, 'PATIENT_PHONE_CHANGED', 'The registered phone number changed. Ask your clinic to regenerate activation details.'); return; }
    const pinHash = await bcrypt.hash(input.pin, 12);
    const identity = await PatientPortalIdentity.findOneAndUpdate({ _id: verified.identity._id, status: 'INVITED' }, { $set: { status: 'ACTIVE', pinHash, verifiedPhone: phone, phoneVerifiedAt: new Date(), activatedAt: new Date(), lastLoginAt: new Date(), pinFailedAttempts: 0 }, $unset: { activationCodeHash: 1, activationCodeExpiresAt: 1, activationLockedUntil: 1 } }, { new: true }).lean();
    if (!identity) { authError(res, 409, 'ACTIVATION_ALREADY_USED', 'This activation has already been completed. Please log in.'); return; }
    const session = await createPatientSession(identity);
    if (req.get('x-apexcare-client') === 'mobile') res.json({ data: { accessToken: session.accessToken, refreshToken: session.rawToken, expiresAt: session.session.expiresAt, patient: { activationId: identity.activationId, patientId: String(identity.patientId) } } });
    else { setPatientRefreshCookie(res, session.rawToken, session.session.expiresAt); res.json({ data: { accessToken: session.accessToken, patient: { activationId: identity.activationId, patientId: String(identity.patientId) } } }); }
  } catch (error) { next(error); }
});

publicRouter.post('/patient-auth/login/request-otp', async (req, res, next) => {
  try {
    const input = parseOrReply(loginRequestSchema, req.body, res); if (!input) return;
    await consumeLimit('login-ip', requestIp(req), 15, 15 * 60_000);
    const identity = await PatientPortalIdentity.findOne({ activationId: input.activationId, status: 'ACTIVE' }).select('+pinHash').lean();
    if (!identity || identity.pinLockedUntil && identity.pinLockedUntil > new Date() || !identity.pinHash) { await recordPatientLoginAudit(req, { event: 'LOGIN_FAILURE', organizationId: identity?.organizationId, identifierMasked: identity?.verifiedPhone ? masked(identity.verifiedPhone) : maskActivationId(input.activationId), reasonCode: 'INVALID_PATIENT_LOGIN' }); authError(res, 401, 'LOGIN_INVALID', 'Login details are invalid.'); return; }
    if (identity.pinLockedUntil && identity.pinLockedUntil <= new Date()) {
      await PatientPortalIdentity.updateOne({ _id: identity._id, pinLockedUntil: { $lte: new Date() } }, { $set: { pinFailedAttempts: 0 }, $unset: { pinLockedUntil: 1 } });
      identity.pinFailedAttempts = 0;
    }
    await consumeLimit('login-identity', String(identity._id), 10, 15 * 60_000);
    const validPin = await bcrypt.compare(input.pin, identity.pinHash);
    if (!validPin) {
      const failed = await PatientPortalIdentity.findOneAndUpdate(
        { _id: identity._id, status: 'ACTIVE', pinFailedAttempts: { $lt: 6 } },
        { $inc: { pinFailedAttempts: 1 } },
        { new: true },
      ).select('pinFailedAttempts').lean();
      if ((failed?.pinFailedAttempts ?? 0) >= 6) {
        await PatientPortalIdentity.updateOne({ _id: identity._id, status: 'ACTIVE' }, { $set: { pinLockedUntil: new Date(Date.now() + 15 * 60_000) } });
      }
      await recordPatientLoginAudit(req, { event: 'LOGIN_FAILURE', organizationId: identity.organizationId, identifierMasked: identity.verifiedPhone ? masked(identity.verifiedPhone) : maskActivationId(input.activationId), reasonCode: 'INVALID_PATIENT_PIN' });
      authError(res, 401, 'LOGIN_INVALID', 'Login details are invalid.'); return;
    }
    await PatientPortalIdentity.updateOne({ _id: identity._id }, { $set: { pinFailedAttempts: 0 }, $unset: { pinLockedUntil: 1 } });
    const result = await createAndSendOtp(req, identity, 'LOGIN');
    res.status(202).json({ data: result });
  } catch (error) { if ((error as any)?.status === 429) authError(res, 429, 'RATE_LIMITED', 'Too many attempts. Please try again later.'); else if ((error as any)?.status === 422) authError(res, 422, 'PATIENT_PHONE_INVALID', 'The patient phone number is invalid. Ask the clinic to update it.'); else if ((error as any)?.status === 503) authError(res, 503, 'OTP_DELIVERY_FAILED', 'We could not send a verification code. Please try again shortly.'); else next(error); }
});

publicRouter.post('/patient-auth/login/verify-otp', async (req, res, next) => {
  try {
    const input = parseOrReply(otpRequestSchema, req.body, res); if (!input) return;
    await consumeLimit('login-verify-ip', requestIp(req), 20, 15 * 60_000);
    const verified = await verifyChallenge(input.challengeId, input.otp, 'LOGIN');
    if (!verified || verified.identity.status !== 'ACTIVE') { const challenge = await PatientOtpChallenge.findById(input.challengeId).select('organizationId phone').lean(); await recordPatientLoginAudit(req, { event: 'LOGIN_FAILURE', organizationId: challenge?.organizationId, identifierMasked: challenge?.phone ? masked(challenge.phone) : 'Unknown patient', reasonCode: 'INVALID_PATIENT_OTP' }); authError(res, 401, 'OTP_INVALID', 'The OTP is invalid, expired or already used.'); return; }
    const patient = await Patient.findOne({ _id: verified.identity.patientId, organizationId: verified.identity.organizationId, status: 'ACTIVE' }).select('phone').lean();
    const phone = patient?.phone ? normalizeE164(patient.phone) : null;
    if (!phone || phone !== verified.challenge.phone || phone !== verified.identity.verifiedPhone) { await recordPatientLoginAudit(req, { event: 'LOGIN_FAILURE', organizationId: verified.identity.organizationId, identifierMasked: verified.challenge.phone ? masked(verified.challenge.phone) : 'Unknown patient', reasonCode: 'PATIENT_PHONE_MISMATCH' }); authError(res, 401, 'PATIENT_PHONE_CHANGED', 'The registered phone has changed. Contact your clinic.'); return; }
    await PatientPortalIdentity.updateOne({ _id: verified.identity._id, status: 'ACTIVE' }, { $set: { lastLoginAt: new Date() } });
    const session = await createPatientSession(verified.identity);
    await recordPatientLoginAudit(req, { event: 'LOGIN_SUCCESS', organizationId: verified.identity.organizationId, identifierMasked: masked(phone), reasonCode: 'PATIENT_OTP_VERIFIED' });
    if (req.get('x-apexcare-client') === 'mobile') res.json({ data: { accessToken: session.accessToken, refreshToken: session.rawToken, expiresAt: session.session.expiresAt, patient: { activationId: verified.identity.activationId, patientId: String(verified.identity.patientId) } } });
    else { setPatientRefreshCookie(res, session.rawToken, session.session.expiresAt); res.json({ data: { accessToken: session.accessToken, patient: { activationId: verified.identity.activationId, patientId: String(verified.identity.patientId) } } }); }
  } catch (error) { next(error); }
});

publicRouter.post('/patient-auth/pin-reset/request-otp', async (req, res, next) => {
  try {
    const input = z.object({ activationId: loginRequestSchema.shape.activationId }).strict().safeParse(req.body);
    if (!input.success) { authError(res, 422, 'VALIDATION_ERROR', 'Enter a valid patient activation ID.'); return; }
    await consumeLimit('pin-reset-ip', requestIp(req), 5, 15 * 60_000);
    const identity = await PatientPortalIdentity.findOne({ activationId: input.data.activationId, status: 'ACTIVE' }).lean();
    if (!identity) {
      // Return the same response shape as a real account to avoid account enumeration.
      // No OTP is sent; the random challenge identifier cannot be verified.
      res.status(202).json({ data: { accepted: true, challengeId: new Types.ObjectId().toString(), maskedPhone: 'your registered phone', expiresInSeconds: env.PATIENT_OTP_TTL_SECONDS, resendAfterSeconds: env.PATIENT_OTP_RESEND_COOLDOWN_SECONDS } });
      return;
    }
    const result = await createAndSendOtp(req, identity, 'PIN_RESET');
    res.status(202).json({ data: { accepted: true, ...result, maskedPhone: 'your registered phone' } });
  } catch (error) { if ((error as any)?.status === 429) authError(res, 429, 'RATE_LIMITED', 'Too many attempts. Please try again later.'); else if ((error as any)?.status === 422) authError(res, 422, 'PATIENT_PHONE_INVALID', 'The patient phone number is invalid. Ask the clinic to update it.'); else if ((error as any)?.status === 503) authError(res, 503, 'OTP_DELIVERY_FAILED', 'We could not send a verification code. Please try again shortly.'); else next(error); }
});

publicRouter.post('/patient-auth/pin-reset/verify-otp', async (req, res, next) => {
  try {
    const input = parseOrReply(otpRequestSchema.extend({ newPin: pinSchema, confirmPin: pinSchema }).strict(), req.body, res); if (!input) return;
    if (input.newPin !== input.confirmPin) { authError(res, 422, 'PIN_MISMATCH', 'The PIN entries do not match.'); return; }
    await consumeLimit('pin-reset-verify-ip', requestIp(req), 10, 15 * 60_000);
    const verified = await verifyChallenge(input.challengeId, input.otp, 'PIN_RESET');
    if (!verified || verified.identity.status !== 'ACTIVE') { authError(res, 401, 'OTP_INVALID', 'The OTP is invalid, expired or already used.'); return; }
    const patient = await Patient.findOne({ _id: verified.identity.patientId, organizationId: verified.identity.organizationId, status: 'ACTIVE' }).select('phone').lean();
    const phone = patient?.phone ? normalizeE164(patient.phone) : null;
    if (!phone || phone !== verified.challenge.phone || phone !== verified.identity.verifiedPhone) { authError(res, 409, 'PATIENT_PHONE_CHANGED', 'The registered phone changed. Contact your clinic to re-verify it.'); return; }
    const changed = await PatientPortalIdentity.updateOne({ _id: verified.identity._id, status: 'ACTIVE' }, { $set: { pinHash: await bcrypt.hash(input.newPin, 12), pinFailedAttempts: 0 }, $unset: { pinLockedUntil: 1 } });
    if (changed.modifiedCount !== 1) { authError(res, 409, 'PATIENT_APP_INACTIVE', 'Patient app access is no longer active. Contact your clinic.'); return; }
    await Promise.all([
      PatientPortalSession.updateMany({ identityId: verified.identity._id, revokedAt: { $exists: false } }, { $set: { revokedAt: new Date(), revocationReason: 'PIN_RESET' } }),
      PatientOtpChallenge.updateMany({ identityId: verified.identity._id, _id: { $ne: verified.challenge._id }, consumedAt: { $exists: false } }, { $set: { consumedAt: new Date() } }),
    ]);
    res.json({ data: { reset: true, message: 'PIN reset successfully. Please log in again.' } });
  } catch (error) { next(error); }
});

publicRouter.post('/patient-auth/refresh', async (req, res, next) => {
  try {
    const rotated = await rotatePatientSession(req);
    if (!rotated) { clearPatientRefreshCookie(res); authError(res, 401, 'SESSION_INVALID', 'Your patient session has expired. Please log in again.'); return; }
    setPatientRefreshCookie(res, rotated.rawToken, rotated.expiresAt);
    res.json({ data: { accessToken: rotated.accessToken } });
  } catch (error) { next(error); }
});
publicRouter.post('/patient-auth/logout', async (req, res, next) => {
  try { await revokePatientSession(req); clearPatientRefreshCookie(res); res.json({ data: { loggedOut: true } }); }
  catch (error) { next(error); }
});

publicRouter.post('/patient-auth/mobile/refresh', async (req, res, next) => {
  try {
    const input = z.object({ refreshToken: z.string().min(40).max(200) }).strict().safeParse(req.body);
    if (!input.success) { authError(res, 422, 'REFRESH_TOKEN_REQUIRED', 'A valid refresh token is required.'); return; }
    await consumeLimit('mobile-refresh-ip', requestIp(req), 60, 15 * 60_000);
    const rotated = await rotatePatientSessionToken(input.data.refreshToken);
    if (!rotated) { authError(res, 401, 'SESSION_INVALID', 'Your patient session has expired. Please log in again.'); return; }
    res.json({ data: { accessToken: rotated.accessToken, refreshToken: rotated.rawToken, expiresAt: rotated.expiresAt } });
  } catch (error) { next(error); }
});
publicRouter.post('/patient-auth/mobile/logout', async (req, res, next) => {
  try {
    const token = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken : '';
    await revokePatientSessionToken(token);
    res.json({ data: { loggedOut: true } });
  } catch (error) { next(error); }
});
