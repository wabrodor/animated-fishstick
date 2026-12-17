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
  let Notification: typeof import('../models.js')['Notification'];
  let organizationId: string;
  let clinicianId: string;
  let coordinatorId: string;
  let otherCoordinatorId: string;
  let patientId: string;
  let carePlanId: string;
  let signalId: string;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test',
      MONGO_URI: mongo.getUri(),
      JWT_ACCESS_SECRET: 'clinical-signal-handoff-test-secret-32-chars',
      JWT_ACCESS_TTL: '15m',
      CORS_ORIGINS: 'http://localhost:3000',
      REDIS_URL: 'redis://localhost:6379',
      AI_ENABLED: 'false',
    });

    const models = await import('../models.js');
    ({ Organization, User, Patient, CarePlan, CareTask, ClinicalSignal, Notification } = models);
    const { connectDatabase, disconnectDatabase: disconnect } = await import('../db.js');
    disconnectDatabase = disconnect;
    await connectDatabase();

    const organization = await Organization.create({ name: 'Signal handoff clinic', type: 'CLINIC', status: 'ACTIVE' });
    organizationId = String(organization._id);

    const clinician = await User.create({
      organizationId: organization._id,
      name: 'Clinician',
      email: 'signal-clinician@example.test',
      passwordHash: 'unused',
      roles: ['CLINICIAN'],
      status: 'ACTIVE',
    });
    clinicianId = String(clinician._id);

    const coordinator = await User.create({
      organizationId: organization._id,
      name: 'Coordinator One',
      email: 'signal-coordinator-one@example.test',
      passwordHash: 'unused',
      roles: ['CLINIC_COORDINATOR'],
      status: 'ACTIVE',
    });
    coordinatorId = String(coordinator._id);

    const otherCoordinator = await User.create({
      organizationId: organization._id,
      name: 'Coordinator Two',
      email: 'signal-coordinator-two@example.test',
      passwordHash: 'unused',
      roles: ['CLINIC_COORDINATOR'],
      status: 'ACTIVE',
    });
    otherCoordinatorId = String(otherCoordinator._id);

    const patient = await Patient.create({
      organizationId: organization._id,
      medicalRecordNumber: 'SIGNAL-1',
      name: { first: 'Test', last: 'Patient' },
      dateOfBirth: new Date('1980-01-01'),
      assignedClinicianId: clinician._id,
      status: 'ACTIVE',
    });
    patientId = String(patient._id);

    const carePlan = await CarePlan.create({
      organizationId: organization._id,
      patientId: patient._id,
      condition: 'HYPERTENSION',
      status: 'ACTIVE',
      startDate: new Date(),
      endDate: new Date(Date.now() + 30 * 86400000),
      createdByUserId: clinician._id,
    });
    carePlanId = String(carePlan._id);

    const signal = await ClinicalSignal.create({
      organizationId: organization._id,
      patientId: patient._id,
      sourceType: 'ADHERENCE_REVIEW',
      sourceId: clinician._id,
      signalKey: 'test-signal-handoff',
      kind: 'LOW_ADHERENCE',
      priority: 'HIGH',
      status: 'OPEN',
      summary: 'Care-plan adherence is zero.',
      evidence: { totalDueTasks: 2, completionRate: 0 },
    });
    signalId = String(signal._id);
  }, 60_000);

  afterAll(async () => {
    await disconnectDatabase?.();
    await mongo?.stop();
  });

  it('creates a care-plan-linked FOLLOW_UP, supports claim/outcome, and leaves signal resolution to the clinician', async () => {
    const {
      reviewClinicalSignal,
      claimClinicalSignalFollowUp,
      recordClinicalSignalCoordinatorOutcome,
    } = await import('../clinical-signal.js');

    const first = await reviewClinicalSignal({
      organizationId,
      signalId,
      clinicianUserId: clinicianId,
      decision: 'ACTION_REQUIRED',
      notes: 'Call patient to discuss adherence.',
    });
    expect(first && 'task' in first ? first.task : null).toMatchObject({
      patientId: expect.anything(),
      carePlanId: expect.anything(),
      type: 'FOLLOW_UP',
      status: 'PENDING',
      title: 'Patient follow-up',
      clinicalSignalId: expect.anything(),
    });
    if (!first || !('task' in first)) throw new Error('Expected a coordinator follow-up task.');
    expect(String(first.task.carePlanId)).toBe(carePlanId);
    expect(String(first.task.clinicalSignalId)).toBe(signalId);

    const second = await reviewClinicalSignal({
      organizationId,
      signalId,
      clinicianUserId: clinicianId,
      decision: 'ACTION_REQUIRED',
      notes: 'Repeat handoff.',
    });
    expect(second && 'idempotent' in second ? second.idempotent : false).toBe(true);
    expect(second && 'task' in second ? String(second.task._id) : null).toBe(String(first.task._id));
    expect(await CareTask.countDocuments({ organizationId, clinicalSignalId: signalId })).toBe(1);
    const coordinatorNotifications = await Notification.find({ organizationId, eventType: 'COORDINATOR_FOLLOW_UP_REQUESTED' }).lean();
    expect(coordinatorNotifications).toHaveLength(2);
    expect(coordinatorNotifications[0]?.body).toContain('Test Patient');
    expect(coordinatorNotifications[0]?.body).not.toContain('adherence');
    expect(coordinatorNotifications[0]?.aggregateType).toBe('CareTask');
    expect(String(coordinatorNotifications[0]?.aggregateId)).toBe(String(first.task._id));
    expect(coordinatorNotifications[0]?.payload).toMatchObject({ patientId, taskId: String(first.task._id) });
    const serializedCoordinatorNotifications = JSON.stringify(coordinatorNotifications);
    expect(serializedCoordinatorNotifications).not.toContain(signalId);
    expect(serializedCoordinatorNotifications).not.toContain('Care-plan adherence is zero.');
    expect(serializedCoordinatorNotifications).not.toContain('LOW_ADHERENCE');

    const claim = await claimClinicalSignalFollowUp({ organizationId, taskId: String(first.task._id), coordinatorUserId: coordinatorId });
    expect(claim && 'task' in claim ? String(claim.task.assignedCoordinatorUserId) : null).toBe(coordinatorId);

    const secondClaim = await claimClinicalSignalFollowUp({ organizationId, taskId: String(first.task._id), coordinatorUserId: otherCoordinatorId });
    expect(secondClaim && 'errorCode' in secondClaim ? secondClaim.errorCode : null).toBe('COORDINATOR_TASK_ALREADY_CLAIMED');

    const outcome = await recordClinicalSignalCoordinatorOutcome({
      organizationId,
      taskId: String(first.task._id),
      coordinatorUserId: coordinatorId,
      outcome: 'APPOINTMENT_SCHEDULED',
      notes: 'Patient reached and follow-up appointment arranged.',
    });
    expect(outcome && 'task' in outcome ? outcome.task.coordinatorOutcome : null).toBe('APPOINTMENT_SCHEDULED');
    const clinicianNotification = await Notification.findOne({ organizationId, eventType: 'CLINICAL_SIGNAL_COORDINATOR_OUTCOME_RECORDED', recipientUserId: clinicianId }).lean();
    expect(clinicianNotification?.href).toContain(`?section=signals`);

    const signalAfterCoordinatorOutcome = await ClinicalSignal.findById(signalId).lean();
    expect(signalAfterCoordinatorOutcome?.status).toBe('ACTION_REQUIRED');

    const prematureResolution = await reviewClinicalSignal({
      organizationId,
      signalId,
      clinicianUserId: clinicianId,
      decision: 'REVIEWED',
    });
    expect(prematureResolution && 'errorCode' in prematureResolution ? prematureResolution.errorCode : null).toBe('COORDINATOR_FOLLOW_UP_PENDING');

    await CareTask.updateOne({ _id: first.task._id, organizationId }, { $set: { status: 'COMPLETED', completedAt: new Date(), completedByUserId: coordinatorId } });
    const clinicianResolution = await reviewClinicalSignal({
      organizationId,
      signalId,
      clinicianUserId: clinicianId,
      decision: 'REVIEWED',
      notes: 'Coordinator outcome reviewed by clinician.',
    });
    expect(clinicianResolution && 'signal' in clinicianResolution ? clinicianResolution.signal.status : null).toBe('REVIEWED');
  });

  it('rejects handoff without an existing care plan and does not create a task', async () => {
    const { reviewClinicalSignal } = await import('../clinical-signal.js');
    const patientWithoutPlan = await Patient.create({
      organizationId,
      medicalRecordNumber: 'SIGNAL-NO-PLAN',
      name: { first: 'No', last: 'Plan' },
      dateOfBirth: new Date('1985-01-01'),
      assignedClinicianId: clinicianId,
      status: 'ACTIVE',
    });
    const signalWithoutPlan = await ClinicalSignal.create({
      organizationId,
      patientId: patientWithoutPlan._id,
      sourceType: 'ADHERENCE_REVIEW',
      sourceId: clinicianId,
      signalKey: 'test-signal-no-care-plan',
      kind: 'LOW_ADHERENCE',
      priority: 'HIGH',
      status: 'OPEN',
      summary: 'Care-plan adherence requires review.',
      evidence: { totalDueTasks: 2, completionRate: 0 },
    });

    const result = await reviewClinicalSignal({
      organizationId,
      signalId: String(signalWithoutPlan._id),
      clinicianUserId: clinicianId,
      decision: 'ACTION_REQUIRED',
    });

    expect(result && 'errorCode' in result ? result.errorCode : null).toBe('CARE_PLAN_REQUIRED');
    expect(await CareTask.countDocuments({ organizationId, clinicalSignalId: signalWithoutPlan._id })).toBe(0);
    const unchangedSignal = await ClinicalSignal.findById(signalWithoutPlan._id).lean();
    expect(unchangedSignal?.status).toBe('OPEN');
  });
});
