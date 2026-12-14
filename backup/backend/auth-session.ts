import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import { env } from './config.js';
import { allowedOrigins } from './config.js';
import { issueAccessToken } from './auth.js';
import { Organization, RefreshSession, User } from './models.js';
import type { Role } from './models.js';

const DAY = 24 * 60 * 60 * 1000;
export const refreshCookieName = env.REFRESH_COOKIE_NAME;

export function isTrustedAuthOrigin(req: Request) {
  const origin = req.get('origin');
  return Boolean(origin && allowedOrigins.includes(origin));
}

function hashToken(token: string) { return createHash('sha256').update(token).digest('hex'); }
function randomToken() { return randomBytes(48).toString('base64url'); }
function sessionExpiries(now: Date, absoluteExpiresAt?: Date) {
  const absolute = absoluteExpiresAt ?? new Date(now.getTime() + env.REFRESH_SESSION_ABSOLUTE_DAYS * DAY);
  const idle = new Date(Math.min(now.getTime() + env.REFRESH_SESSION_IDLE_DAYS * DAY, absolute.getTime()));
  return { expiresAt: idle, absoluteExpiresAt: absolute };
}

export function readRefreshCookie(req: Request): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0 || part.slice(0, index).trim() !== refreshCookieName) continue;
    const value = part.slice(index + 1).trim();
    try { return decodeURIComponent(value) || null; } catch { return null; }
  }
  return null;
}

function cookieBase() {
  const values = [
    'Path=/api/v1/auth',
    'HttpOnly',
    `SameSite=${env.REFRESH_COOKIE_SAME_SITE[0].toUpperCase()}${env.REFRESH_COOKIE_SAME_SITE.slice(1)}`,
  ];
  if (env.REFRESH_COOKIE_SECURE) values.push('Secure');
  if (env.REFRESH_COOKIE_DOMAIN) values.push(`Domain=${env.REFRESH_COOKIE_DOMAIN}`);
  return values;
}

export function setRefreshCookie(res: Response, token: string, expiresAt: Date) {
  const maxAge = Math.max(0, expiresAt.getTime() - Date.now());
  res.append('Set-Cookie', [`${refreshCookieName}=${encodeURIComponent(token)}`, ...cookieBase(), `Max-Age=${Math.floor(maxAge / 1000)}`, `Expires=${expiresAt.toUTCString()}`].join('; '));
}

export function clearRefreshCookie(res: Response) {
  res.append('Set-Cookie', [`${refreshCookieName}=`, ...cookieBase(), 'Max-Age=0', 'Expires=Thu, 01 Jan 1970 00:00:00 GMT'].join('; '));
}

export async function createRefreshSession(user: { _id: unknown; organizationId: unknown }) {
  const now = new Date();
  const rawToken = randomToken();
  const expiry = sessionExpiries(now);
  const session = await RefreshSession.create({
    userId: user._id,
    organizationId: user.organizationId,
    tokenHash: hashToken(rawToken),
    sessionId: randomUUID(),
    ...expiry,
    lastUsedAt: now,
  });
  return { session, rawToken };
}

export async function rotateRefreshSession(rawToken: string) {
  const now = new Date();
  const tokenHash = hashToken(rawToken);
  const session = await RefreshSession.findOne({ tokenHash }).lean();
  if (!session) {
    const rotated = await RefreshSession.findOne({ previousTokenHash: tokenHash }).lean();
    if (!rotated || rotated.revokedAt) return { error: 'INVALID' as const };
    if (rotated.previousTokenValidUntil && rotated.previousTokenValidUntil.getTime() >= now.getTime()
      && rotated.expiresAt.getTime() > now.getTime() && rotated.absoluteExpiresAt.getTime() > now.getTime()) {
      const [user, organization] = await Promise.all([
        User.findOne({ _id: rotated.userId, organizationId: rotated.organizationId, status: 'ACTIVE' }).lean(),
        Organization.findOne({ _id: rotated.organizationId, status: 'ACTIVE' }).select('_id').lean(),
      ]);
      if (!user || !organization) {
        await RefreshSession.updateOne({ _id: rotated._id, revokedAt: null }, { $set: { revokedAt: now, revocationReason: 'ACCOUNT_INACTIVE' } });
        return { error: 'INVALID' as const };
      }
      return { accessToken: issueAccessToken({ userId: String(user._id), organizationId: String(user.organizationId), roles: user.roles as Role[] }), session: rotated, concurrent: true as const };
    }
    await RefreshSession.updateOne({ _id: rotated._id, revokedAt: null }, { $set: { revokedAt: now, revocationReason: 'REFRESH_TOKEN_REUSE' } });
    return { error: 'REUSE' as const };
  }
  if (session.revokedAt || session.expiresAt.getTime() <= now.getTime() || session.absoluteExpiresAt.getTime() <= now.getTime()) {
    if (!session.revokedAt) await RefreshSession.updateOne({ _id: session._id, revokedAt: null }, { $set: { revokedAt: now, revocationReason: 'EXPIRED' } });
    return { error: 'INVALID' as const };
  }
  const [user, organization] = await Promise.all([
    User.findOne({ _id: session.userId, organizationId: session.organizationId, status: 'ACTIVE' }).lean(),
    Organization.findOne({ _id: session.organizationId, status: 'ACTIVE' }).select('_id').lean(),
  ]);
  if (!user || !organization) {
    await RefreshSession.updateOne({ _id: session._id, revokedAt: null }, { $set: { revokedAt: now, revocationReason: 'ACCOUNT_INACTIVE' } });
    return { error: 'INVALID' as const };
  }
  const nextToken = randomToken();
  const expiry = sessionExpiries(now, session.absoluteExpiresAt);
  const updated = await RefreshSession.findOneAndUpdate(
    { _id: session._id, tokenHash, revokedAt: null, expiresAt: { $gt: now }, absoluteExpiresAt: { $gt: now } },
    { $set: { previousTokenHash: tokenHash, previousTokenValidUntil: new Date(now.getTime() + env.REFRESH_ROTATION_GRACE_SECONDS * 1000), tokenHash: hashToken(nextToken), ...expiry, lastUsedAt: now } },
    { new: true },
  ).lean();
  if (!updated) {
    // Another refresh won the atomic rotation. Treat this request as a bounded race, not token theft.
    const current = await RefreshSession.findOne({ _id: session._id, previousTokenHash: tokenHash, previousTokenValidUntil: { $gte: now }, revokedAt: null, expiresAt: { $gt: now }, absoluteExpiresAt: { $gt: now } }).lean();
    if (!current) return { error: 'INVALID' as const };
    return { accessToken: issueAccessToken({ userId: String(user._id), organizationId: String(user.organizationId), roles: user.roles as Role[] }), session: current, concurrent: true as const };
  }
  return { accessToken: issueAccessToken({ userId: String(user._id), organizationId: String(user.organizationId), roles: user.roles as Role[] }), session: updated, rawToken: nextToken, concurrent: false as const };
}

export async function revokeRefreshSession(rawToken: string | null, reason = 'LOGOUT') {
  if (!rawToken) return;
  const tokenHash = hashToken(rawToken);
  await RefreshSession.updateOne({ $or: [{ tokenHash }, { previousTokenHash: tokenHash }], revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: reason } });
}

export async function revokeUserRefreshSessions(userId: string, reason: string) {
  await RefreshSession.updateMany({ userId, revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: reason } });
}
