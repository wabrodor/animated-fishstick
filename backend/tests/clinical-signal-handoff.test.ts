import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

describe('clinical signal coordinator handoff', () => {
  let mongo: MongoMemoryServer;
  let disconnectDatabase: typeof import('../db.js')['disconnectDatabase'];
  let Organization: typeof import('../models.js')['Organization'];
  let User: typeof import('../models.js')['User'];
  let Patient: typeof import('../models.js')['Patient'];
  let CarePlan: typeof import('../models.js')['CarePlan'];
  let CareTask: typeof import('../models.js')['CareTask'];
  let ClinicalSignal: typeof import('../models.js')['ClinicalSignal'];
  let organizationId: string;
  let clinicianId: string;
  let patientId: string;
  let signalId: string;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGO_URI: mongo.getUri(), JWT_ACCESS_SECRET: 'clinical-signal-handoff-test-secret-32-chars',
      JWT_ACCESS_TTL: '15m', CORS_ORIGINS: 'http://localhost:3000', REDIS_URL: 'redis://localhost:6379', AI_ENABLED: 'false',
    });
    const models = await import('../models.js');
    ({ Organization, User, Patient, CarePlan, CareTask, ClinicalSignal } = models);
    const { connectDatabase, disconnectDatabase: disconnect } = await import('../db.js');
    disconnectDatabase = disconnect;
    await connectDatabase();

    const organization = await Organization.create({ name: 'Signal handoff clinic', type: 'CLINIC', status: 'ACTIVE' });
    organizationId = String(organization._id);
    const clinician = await User.create({ organizationId: organization._id, name: 'Clinician', email: 'signal-clinician@example.test', passwordHash: 'unused', roles: ['CLINICIAN'], status: 'ACTIVE' });
    clinicianId = String(clinician._id);
    const patient = await Patient.create({ organizationId: organization._id, medicalRecordNumber: 'SIGNAL-1', name: { first: 'Test', last: 'Patient' }, dateOfBirth: new Date('1980-01-01'), assignedClinicianId: clinician._id, status: 'ACTIVE' });
    patientId = String(patient._id);
    await CarePlan.create({ organizationId: organization._id, patientId: patient._id, condition: 'HYPERTENSION', status: 'ACTIVE', startDate: new Date(), endDate: new Date(Date.now() + 30 * 86400000), createdByUserId: clinician._id });
    const signal = await ClinicalSignal.create({ organizationId: organization._id, patientId: patient._id, sourceType: 'ADHERENCE_REVIEW', sourceId: clinician._id, signalKey: 'test-signal-handoff', kind: 'LOW_ADHERENCE', priority: 'HIGH', status: 'OPEN', summary: 'Care-plan adherence is zero.', evidence: { totalDueTasks: 2, completionRate: 0 } });
    signalId = String(signal._id);
  }, 60_000);

  afterAll(async () => { await disconnectDatabase?.(); await mongo?.stop(); });

  it('creates a coordinator-visible follow-up without an active execution and retries idempotently', async () => {
    const { reviewClinicalSignal } = await import('../clinical-signal.js');
    const first = await reviewClinicalSignal({ organizationId, signalId, clinicianUserId: clinicianId, decision: 'ACTION_REQUIRED', notes: 'Call patient to discuss adherence.' });
    expect(first?.task).toMatchObject({ patientId: expect.anything(), status: 'PENDING', title: 'Follow up on clinical signal' });
    const queueTask = await CareTask.findOne({ organizationId, patientId, taskKey: `CLINICAL_SIGNAL:${signalId}`, status: 'PENDING' }).lean();
    expect(queueTask?._id.toString()).toBe(String(first?.task?._id));

    const second = await reviewClinicalSignal({ organizationId, signalId, clinicianUserId: clinicianId, decision: 'ACTION_REQUIRED', notes: 'Repeat handoff.' });
    expect(second?.idempotent).toBe(true);
    expect(String(second?.task?._id)).toBe(String(first?.task?._id));
    expect(await CareTask.countDocuments({ organizationId, patientId, taskKey: `CLINICAL_SIGNAL:${signalId}` })).toBe(1);
  });
});
