import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const buildCoordinationNarrativeMock = vi.hoisted(() => vi.fn());
vi.mock('../ai.js', () => ({ buildCareCoordinationNarrative: buildCoordinationNarrativeMock, buildHypertensionProgressSummary: vi.fn() }));

import { AIAnalysis, CareTask, Organization, Patient, User } from '../models.js';
import { runCareCoordinationIntelligence } from '../ai-orchestrator.js';

let mongo: MongoMemoryServer;
let organizationId: mongoose.Types.ObjectId;
let coordinatorId: mongoose.Types.ObjectId;
let patientId: mongoose.Types.ObjectId;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([AIAnalysis.init(), CareTask.init(), Organization.init(), Patient.init(), User.init()]);
});

afterAll(async () => {
  await mongoose.disconnect();
  await mongo.stop();
});

beforeEach(async () => {
  buildCoordinationNarrativeMock.mockReset();
  buildCoordinationNarrativeMock.mockResolvedValue(null);
  await Promise.all([
    AIAnalysis.deleteMany({}), CareTask.deleteMany({}), Organization.deleteMany({}),
    Patient.deleteMany({}), User.deleteMany({}),
  ]);
  const organization = await Organization.create({ name: 'Coordination Test Clinic', type: 'CLINIC' });
  organizationId = organization._id;
  const coordinator = await User.create({
    organizationId,
    name: 'Coordinator',
    email: `coordination-${Date.now()}@example.test`,
    passwordHash: 'test-hash',
    roles: ['CLINIC_COORDINATOR'],
  });
  coordinatorId = coordinator._id;
  const patient = await Patient.create({
    organizationId,
    medicalRecordNumber: `COORD-${Date.now()}`,
    name: { first: 'Test', last: 'Patient' },
    conditions: [{ code: 'HYPERTENSION', status: 'CONFIRMED' }],
  });
  patientId = patient._id;
});

describe('Care Coordination Intelligence', () => {
  it('prioritises overdue work and masks signal-linked task details', async () => {
    const now = new Date();
    await CareTask.create({
      organizationId, patientId, carePlanId: new mongoose.Types.ObjectId(),
      type: 'FOLLOW_UP', title: 'Sensitive signal follow-up title',
      dueAt: new Date(now.getTime() - 9 * 86400000), status: 'PENDING',
      clinicalSignalId: new mongoose.Types.ObjectId(),
    });

    const result = await runCareCoordinationIntelligence({
      organizationId: String(organizationId), patientId: String(patientId),
      requestedByUserId: String(coordinatorId), triggerEvent: 'TEST_COORDINATION_REVIEW',
      idempotencyKey: 'coordination-overdue-test',
    });

    expect(result?.counts.overdueTasks).toBe(1);
    expect(result?.attentionItems[0]).toMatchObject({
      category: 'OVERDUE_TASK', operationalPriority: 'HIGH',
      title: 'Patient follow-up', requiresCoordinatorClaim: true,
    });
    expect(JSON.stringify(result)).not.toContain('Sensitive signal follow-up title');
    const audit = await AIAnalysis.findOne({ organizationId, idempotencyKey: 'coordination-overdue-test' }).lean();
    expect(audit).toMatchObject({ agentType: 'COORDINATION', status: 'COMPLETED' });
  });

  it('returns the saved result for a repeated idempotency key', async () => {
    const input = {
      organizationId: String(organizationId), patientId: String(patientId),
      requestedByUserId: String(coordinatorId), triggerEvent: 'TEST_COORDINATION_REVIEW',
      idempotencyKey: 'coordination-repeat-test',
    };
    const first = await runCareCoordinationIntelligence(input);
    const second = await runCareCoordinationIntelligence(input);
    expect(second).toEqual(first);
    expect(await AIAnalysis.countDocuments({ organizationId, idempotencyKey: input.idempotencyKey })).toBe(1);
  });

  it('does not analyse inactive or non-hypertension patients', async () => {
    await Patient.updateOne({ _id: patientId }, { $set: { status: 'INACTIVE' } });
    const result = await runCareCoordinationIntelligence({
      organizationId: String(organizationId), patientId: String(patientId),
      requestedByUserId: String(coordinatorId), triggerEvent: 'TEST_COORDINATION_REVIEW',
      idempotencyKey: 'coordination-inactive-test',
    });
    expect(result).toBeNull();
    expect(await AIAnalysis.countDocuments({ idempotencyKey: 'coordination-inactive-test' })).toBe(0);
  });
});
