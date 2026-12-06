import bcrypt from 'bcrypt';
import jwt from 'jsonwebtoken';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../models.js';

const trustedOrigin = 'http://localhost:3000';
const password = 'Example-Password-123!';

describe('JWT access and rotating refresh sessions', () => {
  let mongo: MongoMemoryServer;
  let app: (typeof import('../app.js'))['app'];
  let connectDatabase: typeof import('../db.js')['connectDatabase'];
  let disconnectDatabase: typeof import('../db.js')['disconnectDatabase'];
  let Organization: typeof import('../models.js')['Organization'];
  let User: typeof import('../models.js')['User'];
  let RefreshSession: typeof import('../models.js')['RefreshSession'];
  let issueAccessToken: typeof import('../auth.js')['issueAccessToken'];

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGO_URI: mongo.getUri(), JWT_ACCESS_SECRET: 'auth-refresh-test-secret-with-at-least-32-characters',
      JWT_ACCESS_TTL: '2s', REFRESH_SESSION_IDLE_DAYS: '30', REFRESH_SESSION_ABSOLUTE_DAYS: '90',
      REFRESH_ROTATION_GRACE_SECONDS: '1', REFRESH_COOKIE_NAME: 'apexcare_refresh', REFRESH_COOKIE_SECURE: 'false',
      REFRESH_COOKIE_SAME_SITE: 'lax', CORS_ORIGINS: trustedOrigin, REDIS_URL: 'redis://localhost:6379', AI_ENABLED: 'false',
    });
    ({ app } = await import('../app.js'));
    ({ connectDatabase, disconnectDatabase } = await import('../db.js'));
    ({ Organization, User, RefreshSession } = await import('../models.js'));
    ({ issueAccessToken } = await import('../auth.js'));
    await connectDatabase();
  }, 60_000);

  afterAll(async () => { await disconnectDatabase?.(); await mongo?.stop(); });

  async function account(input: { email: string; roles?: string[]; type?: 'CLINIC' | 'APEXCARE'; mustChangePassword?: boolean }) {
    const organization = await Organization.create({ name: `${input.email} org`, type: input.type ?? 'CLINIC', status: 'ACTIVE' });
    const user = await User.create({ organizationId: organization._id, name: 'Refresh Test User', email: input.email, passwordHash: await bcrypt.hash(password, 4), roles: input.roles ?? ['CLINICIAN'], status: 'ACTIVE', mustChangePassword: input.mustChangePassword ?? false });
    return { organization, user };
  }

  async function login(email: string) {
    return request(app).post('/api/v1/auth/login').set('Origin', trustedOrigin).send({ email, password });
  }

  function cookieFrom(response: { headers: Record<string, unknown> }) {
    const setCookie = response.headers['set-cookie'] as string[] | undefined;
    const pair = setCookie?.find((item) => item.startsWith('apexcare_refresh='));
    expect(pair).toBeTruthy();
    return pair!.split(';')[0];
  }

  it('logs in with a short lived access JWT and an HttpOnly refresh cookie', async () => {
    const { user } = await account({ email: 'login-refresh@example.test' });
    const response = await login(user.email);
    expect(response.status).toBe(200);
    expect(response.body.data.accessToken).toBeTruthy();
    const claims = jwt.decode(response.body.data.accessToken) as jwt.JwtPayload;
    expect(claims.exp! - claims.iat!).toBe(2);
    const cookie = cookieFrom(response);
    expect(cookie).not.toMatch(/HttpOnly/i);
    expect((response.headers['set-cookie'] as string[]).join(';')).toMatch(/HttpOnly/);
    expect(JSON.stringify(response.body)).not.toContain(cookie.split('=')[1]);
    const session = await RefreshSession.findOne({ userId: user._id }).lean();
    expect(session?.tokenHash).toBeTruthy();
    expect(session?.tokenHash).not.toBe(cookie.split('=')[1]);
    expect(session?.absoluteExpiresAt.getTime()).toBeGreaterThan(session!.expiresAt.getTime());
    await new Promise((resolve) => setTimeout(resolve, 2100));
    expect((await request(app).get('/api/v1/me').set('Authorization', `Bearer ${response.body.data.accessToken}`)).status).toBe(401);
  }, 15_000);

  it('rotates refresh credentials and detects reuse outside the race grace period', async () => {
    const { user } = await account({ email: 'rotation-refresh@example.test' });
    const first = await login(user.email);
    const oldCookie = cookieFrom(first);
    const oldToken = first.body.data.accessToken;
    const rotated = await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', oldCookie);
    expect(rotated.status).toBe(200);
    expect(rotated.body.data.accessToken).not.toBe(oldToken);
    const newCookie = cookieFrom(rotated);
    expect(newCookie).not.toBe(oldCookie);
    await new Promise((resolve) => setTimeout(resolve, 1100));
    const reuse = await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', oldCookie);
    expect(reuse.status).toBe(401);
    const session = await RefreshSession.findOne({ userId: user._id }).lean();
    expect(session?.revocationReason).toBe('REFRESH_TOKEN_REUSE');
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', newCookie)).status).toBe(401);
  });

  it('does not revoke a session when two tabs refresh the same cookie concurrently', async () => {
    const { user } = await account({ email: 'parallel-refresh@example.test' });
    const first = await login(user.email);
    const cookie = cookieFrom(first);
    const responses = await Promise.all([
      request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', cookie),
      request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', cookie),
    ]);
    expect(responses.map((response) => response.status)).toEqual([200, 200]);
    const session = await RefreshSession.findOne({ userId: user._id }).lean();
    expect(session?.revokedAt).toBeFalsy();
    expect(session?.previousTokenHash).toBeTruthy();
  });

  it('rejects expired and revoked sessions', async () => {
    const expired = await account({ email: 'expired-refresh@example.test' });
    const expiredLogin = await login(expired.user.email);
    const expiredCookie = cookieFrom(expiredLogin);
    await RefreshSession.updateOne({ userId: expired.user._id }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', expiredCookie)).status).toBe(401);

    const revoked = await account({ email: 'revoked-refresh@example.test' });
    const revokedLogin = await login(revoked.user.email);
    const revokedCookie = cookieFrom(revokedLogin);
    await RefreshSession.updateOne({ userId: revoked.user._id }, { $set: { revokedAt: new Date(), revocationReason: 'TEST' } });
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', revokedCookie)).status).toBe(401);
  });

  it('revokes sessions on logout even without an access authorization header', async () => {
    const { user } = await account({ email: 'logout-refresh@example.test' });
    const signedIn = await login(user.email);
    const cookie = cookieFrom(signedIn);
    const loggedOut = await request(app).post('/api/v1/auth/logout').set('Origin', trustedOrigin).set('Cookie', cookie);
    expect(loggedOut.status).toBe(200);
    expect(loggedOut.body.data.success).toBe(true);
    expect((loggedOut.headers['set-cookie'] as string[]).join(';')).toMatch(/Max-Age=0/);
    expect((await RefreshSession.findOne({ userId: user._id }).lean())?.revocationReason).toBe('LOGOUT');
  });

  it('rejects refresh for suspended accounts and inactive organizations', async () => {
    const suspended = await account({ email: 'suspended-refresh@example.test' });
    const suspendedLogin = await login(suspended.user.email);
    await User.updateOne({ _id: suspended.user._id }, { $set: { status: 'SUSPENDED' } });
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', cookieFrom(suspendedLogin))).status).toBe(401);

    const inactive = await account({ email: 'inactive-org-refresh@example.test' });
    const inactiveLogin = await login(inactive.user.email);
    await Organization.updateOne({ _id: inactive.organization._id }, { $set: { status: 'SUSPENDED' } });
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', trustedOrigin).set('Cookie', cookieFrom(inactiveLogin))).status).toBe(401);
  });

  it('rejects untrusted origins and does not grant CORS access to unknown origins', async () => {
    const { user } = await account({ email: 'origin-refresh@example.test' });
    const signedIn = await login(user.email);
    const cookie = cookieFrom(signedIn);
    expect((await request(app).post('/api/v1/auth/refresh').set('Origin', 'https://attacker.example').set('Cookie', cookie)).status).toBe(403);
    expect((await request(app).post('/api/v1/auth/logout').set('Origin', 'https://attacker.example').set('Cookie', cookie)).status).toBe(403);
    const preflight = await request(app).options('/api/v1/auth/refresh').set('Origin', 'https://attacker.example').set('Access-Control-Request-Method', 'POST');
    expect(preflight.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('preserves the temporary-password route restriction and supports every existing role', async () => {
    const temporary = await account({ email: 'temporary-refresh@example.test', mustChangePassword: true });
    const signedIn = await login(temporary.user.email);
    const token = signedIn.body.data.accessToken;
    expect((await request(app).get('/api/v1/me').set('Authorization', `Bearer ${token}`)).status).toBe(200);
    expect((await request(app).get('/api/v1/patients').set('Authorization', `Bearer ${token}`)).status).toBe(403);
    expect((await request(app).patch('/api/v1/me/password').set('Authorization', `Bearer ${token}`).send({ currentPassword: password, newPassword: 'Permanent-Password-456!' })).status).toBe(200);

    const roleCases: Array<{ role: string; type: 'CLINIC' | 'APEXCARE' }> = [
      { role: 'CLINIC_ADMIN', type: 'CLINIC' }, { role: 'CLINICIAN', type: 'CLINIC' }, { role: 'CLINIC_COORDINATOR', type: 'CLINIC' },
      { role: 'APEXCARE_COORDINATOR', type: 'APEXCARE' }, { role: 'APEXCARE_DIETITIAN', type: 'APEXCARE' }, { role: 'APEXCARE_SPECIALIST', type: 'APEXCARE' },
      { role: 'PATIENT', type: 'CLINIC' }, { role: 'PLATFORM_ADMIN', type: 'APEXCARE' },
    ];
    for (const [index, item] of roleCases.entries()) {
      const { organization, user } = await account({ email: `role-${index}@example.test`, roles: [item.role], type: item.type });
      const tokenForRole = issueAccessToken({ userId: String(user._id), organizationId: String(organization._id), roles: [item.role as Role] });
      const meResponse = await request(app).get('/api/v1/me').set('Authorization', `Bearer ${tokenForRole}`);
      expect(meResponse.status, item.role).toBe(200);
      expect(meResponse.body.data.roles).toContain(item.role);
    }
  });
});
