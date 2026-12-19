import type { NextFunction, Request, Response } from 'express';
import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { env } from './config.js';
import type { AuthContext, AuthenticatedRequest, OrganizationType } from './auth.js';
import { Organization, Patient, PatientPortalIdentity, PatientPortalSession } from './models.js';
import { normalizePatientPhoneE164 } from './patient-auth-security.js';

const JWT_ISSUER = 'apexcare-api';
const JWT_AUDIENCE = 'apexcare-client';

type PatientTokenContext = {
  identityId: string;
  patientId: string;
  organizationId: string;
  sessionId: string;
};

type PatientRequestAuth = AuthContext & {
  principalType: 'PATIENT';
  patientId: string;
  patientIdentityId: string;
};

/**
 * Patient access tokens are issued and verified independently from staff auth.
 * Keep staff JWT issuance and requireAuth in auth.ts unchanged.
 */
export function issuePatientAccessToken(context: PatientTokenContext): string {
  return jwt.sign(
    {
      principalType: 'PATIENT',
      patientIdentityId: context.identityId,
      patientSessionId: context.sessionId,
      patientId: context.patientId,
      organizationId: context.organizationId,
      roles: ['PATIENT'],
    },
    env.JWT_ACCESS_SECRET,
    {
      expiresIn: env.PATIENT_AUTH_ACCESS_TTL as jwt.SignOptions['expiresIn'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
      algorithm: 'HS256',
      jwtid: randomUUID(),
    },
  );
}

function isPatientPortalPath(method: string, path: string): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'GET' && ['/patient/me', '/patient/care', '/notifications'].includes(path)) return true;
  if (upperMethod === 'GET' && path === '/patient/engagement-summary') return true;
  if (upperMethod === 'PATCH' && path === '/patient/communication-preferences') return true;
  if (upperMethod === 'POST' && path === '/patient/medication-documents') return true;
  if (upperMethod === 'GET' && path === '/patient/medication-document-requests') return true;
  if (upperMethod === 'PATCH' && /^\/patient\/tasks\/[a-f\d]{24}$/i.test(path)) return true;
  if (upperMethod === 'PATCH' && path === '/notifications/read-all') return true;
  if (upperMethod === 'PATCH' && /^\/notifications\/[a-f\d]{24}\/read$/i.test(path)) return true;
  if (upperMethod === 'POST' && /^\/patients\/[a-f\d]{24}\/appointments$/i.test(path)) return true;
  return upperMethod === 'GET' && /^\/patients\/[a-f\d]{24}\/(?:vitals|appointments|lab-documents(?:\/[a-f\d]{24}\/(?:results|interpretation|file))?)$/i.test(path);
  
}

/**
 * Router middleware for patient tokens. It runs before the staff protected
 * router. A valid staff token (or no token) skips this router so the existing
 * auth.ts middleware remains the sole staff authentication authority.
 */
export async function requirePatientAuth(req: Request, res: Response, next: NextFunction): Promise<void> {
  const authorization = req.header('authorization');
  const token = authorization?.match(/^Bearer\s+([^\s]+)$/i)?.[1];
  if (!token) {
    next('router');
    return;
  }

  let payload: jwt.JwtPayload;
  try {
    const verified = jwt.verify(token, env.JWT_ACCESS_SECRET, {
      algorithms: ['HS256'],
      issuer: JWT_ISSUER,
      audience: JWT_AUDIENCE,
    });
    if (typeof verified === 'string' || verified.principalType !== 'PATIENT') {
      next('router');
      return;
    }
    payload = verified;
  } catch {
    // Let the unchanged staff middleware return its normal invalid-token response.
    next('router');
    return;
  }

  if (
    typeof payload.patientIdentityId !== 'string' ||
    typeof payload.patientSessionId !== 'string' ||
    typeof payload.patientId !== 'string' ||
    typeof payload.organizationId !== 'string' ||
    !Array.isArray(payload.roles) || payload.roles.length !== 1 || payload.roles[0] !== 'PATIENT'
  ) {
    res.status(401).json({ error: { code: 'AUTH_INVALID', message: 'Invalid patient access token.' } });
    return;
  }

  if (!isPatientPortalPath(req.method, req.path)) {
    res.status(403).json({ error: { code: 'PATIENT_ROUTE_FORBIDDEN', message: 'Patient accounts cannot access this workspace route.' } });
    return;
  }

  try {
    const now = new Date();
    const [identity, session] = await Promise.all([
      PatientPortalIdentity.findOne({
        _id: payload.patientIdentityId,
        organizationId: payload.organizationId,
        patientId: payload.patientId,
        status: 'ACTIVE',
        phoneVerifiedAt: { $exists: true },
      }).lean(),
      PatientPortalSession.findOne({
        identityId: payload.patientIdentityId,
        organizationId: payload.organizationId,
        sessionId: payload.patientSessionId,
        revokedAt: { $exists: false },
        expiresAt: { $gt: now },
        absoluteExpiresAt: { $gt: now },
      }).select('_id').lean(),
    ]);

    if (!identity || !session) {
      res.status(401).json({ error: { code: 'AUTH_INVALID', message: 'Patient access is inactive. Please sign in again.' } });
      return;
    }

    const [patient, organization] = await Promise.all([
      Patient.findOne({ _id: identity.patientId, organizationId: identity.organizationId, status: 'ACTIVE' }).select('_id phone').lean(),
      Organization.findOne({ _id: identity.organizationId, status: 'ACTIVE' }).select('_id type').lean(),
    ]);
    const currentPatientPhone = patient?.phone ? normalizePatientPhoneE164(patient.phone) : null;

    if (!patient || !organization || !currentPatientPhone || currentPatientPhone !== identity.verifiedPhone) {
      res.status(401).json({ error: { code: 'AUTH_INVALID', message: 'Patient access is inactive. Contact your clinic.' } });
      return;
    }

    const auth: PatientRequestAuth = {
      userId: String(identity._id),
      organizationId: String(identity.organizationId),
      organizationType: organization.type as OrganizationType,
      roles: ['PATIENT'],
      principalType: 'PATIENT',
      patientId: String(identity.patientId),
      patientIdentityId: String(identity._id),
    };
    (req as AuthenticatedRequest).auth = auth;
    next();
  } catch {
    res.status(401).json({ error: { code: 'AUTH_INVALID', message: 'Invalid or expired patient access token.' } });
  }
}
