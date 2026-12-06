import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../queues.js', async () => {
  const actual = await vi.importActual<typeof import('../queues.js')>('../queues.js');
  return { ...actual };
});

let mongo: MongoMemoryServer;
let app: (typeof import('../app.js'))['app'];
let connectDatabase: typeof import('../db.js')['connectDatabase'];
let disconnectDatabase: typeof import('../db.js')['disconnectDatabase'];
let issueAccessToken: typeof import('../auth.js')['issueAccessToken'];
let Organization: typeof import('../models.js')['Organization'];
let User: typeof import('../models.js')['User'];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  process.env.MONGO_URI = mongo.getUri();
  process.env.JWT_ACCESS_SECRET = 'platform-admin-test-secret-that-is-long-enough';
  process.env.JWT_REFRESH_SECRET = 'platform-admin-refresh-secret-that-is-long-enough';
  process.env.NODE_ENV = 'test';
  process.env.PRESCRIPTION_STORAGE_DIR = './test-prescriptions';
  ({ app } = await import('../app.js'));
  ({ connectDatabase, disconnectDatabase } = await import('../db.js'));
  ({ issueAccessToken } = await import('../auth.js'));
  ({ Organization, User } = await import('../models.js'));
  await connectDatabase();
});

afterAll(async () => { await disconnectDatabase(); await mongo.stop(); });
beforeEach(async () => { await Promise.all([Organization.deleteMany({}), User.deleteMany({})]); });

describe('Super Admin platform authorization', () => {
  it('blocks clinic and ApexCare roles, limits managed accounts, and enforces organization-role matching', async () => {
    const clinic = await Organization.create({ name: 'North Clinic', type: 'CLINIC' });
    const apex = await Organization.create({ name: 'ApexCare', type: 'APEXCARE' });
    const [platform, clinicAdmin, coordinator, mixedAdmin] = await User.create([
      { organizationId: apex._id, name: 'Platform Admin', email: 'platform@local.test', passwordHash: 'x', roles: ['PLATFORM_ADMIN'] },
      { organizationId: clinic._id, name: 'Clinic Admin', email: 'clinic@local.test', passwordHash: 'x', roles: ['CLINIC_ADMIN'] },
      { organizationId: apex._id, name: 'Coordinator', email: 'coord@local.test', passwordHash: 'x', roles: ['APEXCARE_COORDINATOR'] },
      { organizationId: clinic._id, name: 'Mixed Role', email: 'mixed@local.test', passwordHash: 'x', roles: ['PLATFORM_ADMIN', 'CLINIC_ADMIN'] },
    ]);
    const token = (user: typeof platform) => issueAccessToken({ userId: String(user._id), organizationId: String(user.organizationId), roles: user.roles as any });
    await request(app).get('/api/v1/platform/overview').set('Authorization', `Bearer ${token(clinicAdmin)}`).expect(403);
    await request(app).get('/api/v1/platform/overview').set('Authorization', `Bearer ${token(coordinator)}`).expect(403);
    await request(app).get('/api/v1/platform/overview').set('Authorization', `Bearer ${token(mixedAdmin)}`).expect(403);
    await request(app).get('/api/v1/platform/overview').set('Authorization', `Bearer ${token(platform)}`).expect(200);

    await request(app).patch(`/api/v1/platform/users/${platform.id}`).set('Authorization', `Bearer ${token(platform)}`).send({ role: 'CLINIC_ADMIN' }).expect(404);
    await request(app).post('/api/v1/platform/users').set('Authorization', `Bearer ${token(platform)}`).send({ organizationId: String(clinic._id), name: 'Wrong org', email: 'wrong@local.test', temporaryPassword: 'LongSecurePass@123', role: 'APEXCARE_COORDINATOR' }).expect(422);
    const created = await request(app).post('/api/v1/platform/users').set('Authorization', `Bearer ${token(platform)}`).send({ organizationId: String(apex._id), name: 'Dietitian', email: 'dietitian@local.test', temporaryPassword: 'LongSecurePass@123', role: 'APEXCARE_DIETITIAN' }).expect(201);
    expect(created.body.data.roles).toEqual(['APEXCARE_DIETITIAN']);
    expect(created.body.data.organizationId).toBe(String(apex._id));
    await User.create({ organizationId: clinic._id, name: 'Clinic Clinician', email: 'clinician@local.test', passwordHash: 'x', roles: ['CLINICIAN'] });
    const managedUsers = await request(app).get('/api/v1/platform/users').set('Authorization', `Bearer ${token(platform)}`).expect(200);
    expect(managedUsers.body.data.map((entry: { roles: string[] }) => entry.roles[0]).sort()).toEqual(['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'CLINIC_ADMIN']);
  });
});
