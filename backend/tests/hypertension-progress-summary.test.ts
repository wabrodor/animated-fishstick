import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config.js', () => ({ env: { AI_ENABLED: false } }));
import { CarePlan, CareTask, OpdVisit, Organization, Patient, User, VitalRecord } from '../models.js';
import { buildHypertensionProgressSummary } from '../ai.js';

let mongo: MongoMemoryServer;
let organizationId: mongoose.Types.ObjectId;
let patientId: mongoose.Types.ObjectId;
let userId: mongoose.Types.ObjectId;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Organization.init(), User.init(), Patient.init(), CarePlan.init(), CareTask.init(), OpdVisit.init(), VitalRecord.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([Organization.deleteMany({}), User.deleteMany({}), Patient.deleteMany({}), CarePlan.deleteMany({}), CareTask.deleteMany({}), OpdVisit.deleteMany({}), VitalRecord.deleteMany({})]);
  const organization = await Organization.create({ name: 'Progress Summary Test Clinic', type: 'CLINIC' });
  organizationId = organization._id;
  const user = await User.create({ organizationId, name: 'Assigned Clinician', email: `progress-${Date.now()}@example.test`, passwordHash: 'test-hash', roles: ['CLINICIAN'] });
  userId = user._id;
  const patient = await Patient.create({ organizationId, medicalRecordNumber: `PROGRESS-${Date.now()}`, name: { first: 'Pilot', last: 'Patient' }, assignedClinicianId: userId });
  patientId = patient._id;
  await CarePlan.create({ organizationId, patientId, condition: 'HYPERTENSION', status: 'ACTIVE', startDate: new Date('2026-01-01T00:00:00.000Z'), endDate: new Date('2026-04-01T00:00:00.000Z'), goals: [], createdByUserId: userId });
  await VitalRecord.create([
    { organizationId, patientId, recordedAt: new Date('2026-01-03T08:00:00.000Z'), recordedByUserId: userId, source: 'HOME', bloodPressure: { systolic: 145, diastolic: 95 }, weightKg: 76 },
    { organizationId, patientId, recordedAt: new Date('2026-01-01T08:00:00.000Z'), recordedByUserId: userId, source: 'OPD', bloodPressure: { systolic: 130, diastolic: 80 }, weightKg: 73 },
  ]);
});

describe('hypertension progress summary safety', () => {
  it('reports measurements without applying unconfigured BP or weight thresholds', async () => {
    const summary = await buildHypertensionProgressSummary(String(organizationId), String(patientId));

    expect(summary?.vitals.latestBloodPressure).toMatchObject({ systolic: 145, diastolic: 95 });
    expect(summary?.vitals.averageBloodPressure).toEqual({ systolic: 138, diastolic: 88 });
    expect(summary?.vitals.weightChangeKg).toBe(3);
    expect(summary?.observations).toEqual([]);
    expect(summary?.clinicianReviewRequired).toBe(false);
    expect(summary?.ai.generatedText).toBeNull();
  });
});
