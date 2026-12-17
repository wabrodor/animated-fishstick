import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from './config.js';
import { issuePatientAccessToken } from './patient-auth.js';
import { Organization, Patient, PatientPortalIdentity, PatientPortalSession } from './models.js';
import { normalizePatientPhoneE164 } from './patient-auth-security.js';

const DAY = 86_400_000;
export const PATIENT_REFRESH_COOKIE = 'apexcare_patient_refresh';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const randomToken = () => randomBytes(48).toString('base64url');

function cookieParts() {
  const parts = ['Path=/api/v1/patient-auth', 'HttpOnly', `SameSite=${env.REFRESH_COOKIE_SAME_SITE[0].toUpperCase()}${env.REFRESH_COOKIE_SAME_SITE.slice(1)}`];
  if (env.REFRESH_COOKIE_SECURE) parts.push('Secure');
  if (env.REFRESH_COOKIE_DOMAIN) parts.push(`Domain=${env.REFRESH_COOKIE_DOMAIN}`);
  return parts;
}
function readCookie(req: Request): string | null {
  const cookie = req.headers.cookie;
  if (!cookie) return null;
  for (const piece of cookie.split(';')) {
    const [name, ...rest] = piece.trim().split('=');
    if (name === PATIENT_REFRESH_COOKIE) {
      try { return decodeURIComponent(rest.join('=')) || null; } catch { return null; }
    }
  }
  return null;
}
export function setPatientRefreshCookie(res: Response, raw: string, expiresAt: Date) {
  const maxAge = Math.max(0, expiresAt.getTime() - Date.now());
  res.append('Set-Cookie', [`${PATIENT_REFRESH_COOKIE}=${encodeURIComponent(raw)}`, ...cookieParts(), `Max-Age=${Math.floor(maxAge / 1000)}`, `Expires=${expiresAt.toUTCString()}`].join('; '));
}
export function clearPatientRefreshCookie(res: Response) {
  res.append('Set-Cookie', [`${PATIENT_REFRESH_COOKIE}=`, ...cookieParts(), 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'].join('; '));
}

export async function createPatientSession(identity: { _id: unknown; patientId: unknown; organizationId: unknown }) {
  const now = new Date();
  const rawToken = randomToken();
  const absoluteExpiresAt = new Date(now.getTime() + env.PATIENT_AUTH_REFRESH_ABSOLUTE_DAYS * DAY);
  const expiresAt = new Date(Math.min(now.getTime() + env.PATIENT_AUTH_REFRESH_IDLE_DAYS * DAY, absoluteExpiresAt.getTime()));
  const session = await PatientPortalSession.create({ identityId: identity._id, organizationId: identity.organizationId, tokenHash: hash(rawToken), sessionId: randomUUID(), expiresAt, absoluteExpiresAt, lastUsedAt: now });
  const accessToken = issuePatientAccessToken({ identityId: String(identity._id), patientId: String(identity.patientId), organizationId: String(identity.organizationId), sessionId: session.sessionId });
  return { rawToken, session, accessToken };
}

export async function rotatePatientSessionToken(raw: string) {
  if (!raw || raw.length < 40 || raw.length > 200) return null;
  const now = new Date();
  const session = await PatientPortalSession.findOne({ tokenHash: hash(raw), revokedAt: { $exists: false }, expiresAt: { $gt: now }, absoluteExpiresAt: { $gt: now } }).lean();
  if (!session) return null;
  const identity = await PatientPortalIdentity.findOne({ _id: session.identityId, organizationId: session.organizationId, status: 'ACTIVE', phoneVerifiedAt: { $exists: true } }).lean();
  const [patient, organization] = identity ? await Promise.all([
    Patient.findOne({ _id: identity.patientId, organizationId: session.organizationId, status: 'ACTIVE' }).select('_id phone').lean(),
    Organization.findOne({ _id: session.organizationId, status: 'ACTIVE' }).select('_id').lean(),
  ]) : [null, null];
  const currentPatientPhone = patient?.phone ? normalizePatientPhoneE164(patient.phone) : null;
  if (!identity || !patient || !organization || !currentPatientPhone || currentPatientPhone !== identity.verifiedPhone) {
    await PatientPortalSession.updateOne({ _id: session._id }, { $set: { revokedAt: now, revocationReason: 'ACCOUNT_INACTIVE' } });
    return null;
  }
  const nextRaw = randomToken();
  const absoluteExpiresAt = session.absoluteExpiresAt;
  const expiresAt = new Date(Math.min(now.getTime() + env.PATIENT_AUTH_REFRESH_IDLE_DAYS * DAY, absoluteExpiresAt.getTime()));
  const updated = await PatientPortalSession.findOneAndUpdate(
    { _id: session._id, tokenHash: hash(raw), revokedAt: { $exists: false }, expiresAt: { $gt: now } },
    { $set: { tokenHash: hash(nextRaw), expiresAt, lastUsedAt: now } },
    { new: true },
  ).lean();
  if (!updated) return null;
  return { rawToken: nextRaw, session: updated, expiresAt, accessToken: issuePatientAccessToken({ identityId: String(identity._id), patientId: String(identity.patientId), organizationId: String(identity.organizationId), sessionId: updated.sessionId }) };
}

export async function rotatePatientSession(req: Request) {
  const raw = readCookie(req);
  return raw ? rotatePatientSessionToken(raw) : null;
}

export async function revokePatientSessionToken(raw: string) {
  if (raw) await PatientPortalSession.updateOne({ tokenHash: hash(raw), revokedAt: { $exists: false } }, { $set: { revokedAt: new Date(), revocationReason: 'LOGOUT' } });
}
export async function revokePatientSession(req: Request) {
  const raw = readCookie(req);
  if (raw) await revokePatientSessionToken(raw);
}
