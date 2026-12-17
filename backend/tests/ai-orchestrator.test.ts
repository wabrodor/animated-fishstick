import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const buildSummaryMock = vi.hoisted(() => vi.fn());
const buildCoordinationNarrativeMock = vi.hoisted(() => vi.fn());
vi.mock('../ai.js', () => ({ buildHypertensionProgressSummary: buildSummaryMock, buildCareCoordinationNarrative: buildCoordinationNarrativeMock }));
vi.mock('../config.js', () => ({ env: { AI_PROVIDER: 'test-provider', AI_MODEL: 'test-model' } }));

import { AIAnalysis, Organization, Patient, User } from '../models.js';
import { runClinicalIntelligence } from '../ai-orchestrator.js';

let mongo: MongoMemoryServer;
let organizationId: mongoose.Types.ObjectId;
let clinicianId: mongoose.Types.ObjectId;
let patientId: mongoose.Types.ObjectId;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([AIAnalysis.init(), Organization.init(), Patient.init(), User.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  await Promise.all([AIAnalysis.deleteMany({}), Organization.deleteMany({}), Patient.deleteMany({}), User.deleteMany({})]);
  buildSummaryMock.mockReset();
  const organization = await Organization.create({ name: 'AI Orchestrator Clinic', type: 'CLINIC' });
  organizationId = organization._id;
  const clinician = await User.create({ organizationId, name: 'Clinician', email: `ai-orchestrator-${Date.now()}@example.test`, passwordHash: 'test-hash', roles: ['CLINICIAN'] });
  clinicianId = clinician._id;
  const patient = await Patient.create({
    organizationId,
    medicalRecordNumber: `AI-ORCH-${Date.now()}`,
    name: { first: 'Test', last: 'Patient' },
    assignedClinicianId: clinicianId,
    conditions: [{ code: 'HYPERTENSION', status: 'CONFIRMED' }],
  });
  patientId = patient._id;
});

describe('ApexCare AI orchestrator clinical slice', () => {
  it('runs the existing clinical summary capability and records an audit result', async () => {
    const expected = {
      patientId: String(patientId), generatedAt: new Date().toISOString(), dataWindow: { from: null, to: null },
      vitals: { bloodPressureReadings: 0, latestBloodPressure: null, averageBloodPressure: null, latestWeightKg: null, weightChangeKg: null },
      careTasks: { total: 0, completed: 0, overdue: 0, completionRate: 0 }, opdVisits: 0,
      observations: [], clinicianReviewRequired: false,
      ai: { enabled: false, provider: null, generatedText: null },
    };
    buildSummaryMock.mockResolvedValue(expected);

    const result = await runClinicalIntelligence({
      organizationId: String(organizationId), patientId: String(patientId), requestedByUserId: String(clinicianId),
      triggerEvent: 'CLINICIAN_REQUESTED_HYPERTENSION_PROGRESS_SUMMARY', idempotencyKey: 'test-request-001',
    });

    expect(result).toEqual(expected);
    expect(buildSummaryMock).toHaveBeenCalledOnce();
    const audit = await AIAnalysis.findOne({ organizationId, idempotencyKey: 'test-request-001' }).lean();
    expect(audit).toMatchObject({ agentType: 'CLINICAL', status: 'COMPLETED', provider: 'test-provider', model: 'test-model' });
    expect(audit?.result).toEqual(expected);
  });

  it('returns the completed result for a repeated idempotency key without calling the model path again', async () => {
    const expected = { patientId: String(patientId), ai: { enabled: false, provider: null, generatedText: null } };
    buildSummaryMock.mockResolvedValue(expected);
    const input = {
      organizationId: String(organizationId), patientId: String(patientId), requestedByUserId: String(clinicianId),
      triggerEvent: 'CLINICIAN_REQUESTED_HYPERTENSION_PROGRESS_SUMMARY', idempotencyKey: 'test-request-repeat',
    };

    await runClinicalIntelligence(input);
    const repeated = await runClinicalIntelligence(input);

    expect(repeated).toEqual(expected);
    expect(buildSummaryMock).toHaveBeenCalledOnce();
  });

  it('does not expose a patient outside the requesting clinician assignment', async () => {
    const otherClinician = await User.create({ organizationId, name: 'Other Clinician', email: 'other-ai-clinician@example.test', passwordHash: 'test-hash', roles: ['CLINICIAN'] });
    const result = await runClinicalIntelligence({
      organizationId: String(organizationId), patientId: String(patientId), requestedByUserId: String(otherClinician._id),
      triggerEvent: 'CLINICIAN_REQUESTED_HYPERTENSION_PROGRESS_SUMMARY', idempotencyKey: 'wrong-clinician-request',
    });
    expect(result).toBeNull();
    expect(buildSummaryMock).not.toHaveBeenCalled();
    expect(await AIAnalysis.countDocuments({ idempotencyKey: 'wrong-clinician-request' })).toBe(0);
  });
});
