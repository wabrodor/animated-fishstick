import bcrypt from 'bcrypt';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../queues.js', async () => {
  const actual = await vi.importActual<typeof import('../queues.js')>('../queues.js');
  return { ...actual, scheduleOpdTriageAcknowledgementSla: vi.fn().mockResolvedValue(undefined) };
});

describe('adult hypertension OPD workflow end to end', () => {
  let mongo: MongoMemoryServer;
  let app: (typeof import('../app.js'))['app'];
  let connectDatabase: typeof import('../db.js')['connectDatabase'];
  let disconnectDatabase: typeof import('../db.js')['disconnectDatabase'];
  let issueAccessToken: typeof import('../auth.js')['issueAccessToken'];
  let Organization: typeof import('../models.js')['Organization'];
  let User: typeof import('../models.js')['User'];
  let Patient: typeof import('../models.js')['Patient'];
  let OpdVisit: typeof import('../models.js')['OpdVisit'];
  let VitalRecord: typeof import('../models.js')['VitalRecord'];
  let OpdTriageEvent: typeof import('../models.js')['OpdTriageEvent'];
  let clinicianToken: string;
  let coordinatorToken: string;
  let patientId: string;
  let organizationId: string;

  beforeAll(async () => {
    mongo = await MongoMemoryServer.create();
    Object.assign(process.env, {
      NODE_ENV: 'test', MONGO_URI: mongo.getUri(), JWT_ACCESS_SECRET: 'hypertension-opd-e2e-secret-at-least-32-characters',
      JWT_ACCESS_TTL: '15m', CORS_ORIGINS: 'http://localhost:3000', REDIS_URL: 'redis://localhost:6379',
      OPD_HTN_TRIAGE_ENABLED: 'true', AI_ENABLED: 'false',
    });
    ({ app } = await import('../app.js'));
    ({ connectDatabase, disconnectDatabase } = await import('../db.js'));
    ({ issueAccessToken } = await import('../auth.js'));
    ({ Organization, User, Patient, OpdVisit, VitalRecord, OpdTriageEvent } = await import('../models.js'));
    await connectDatabase();

    const org = await Organization.create({ name: 'OPD E2E clinic', type: 'CLINIC', status: 'ACTIVE', opdEscalation: {
      emergencyRouteName: 'Emergency department', emergencyContact: 'Clinic emergency desk',
      paediatricRouteName: 'Paediatric service', paediatricContact: 'Paediatric desk',
      obstetricRouteName: 'Obstetric service', obstetricContact: 'Obstetric desk',
      backupClinicianId: undefined, redAcknowledgementTimeoutSeconds: 1, orangeAcknowledgementTimeoutSeconds: 2,
    } });
    organizationId = String(org._id);
    const passwordHash = await bcrypt.hash('NotUsed@12345', 4);
    const clinician = await User.create({ organizationId: org._id, name: 'Assigned Clinician', email: 'opd-clinician@example.test', passwordHash, roles: ['CLINICIAN'], status: 'ACTIVE' });
    const coordinator = await User.create({ organizationId: org._id, name: 'OPD Coordinator', email: 'opd-coordinator@example.test', passwordHash, roles: ['CLINIC_COORDINATOR'], status: 'ACTIVE' });
    await Organization.updateOne({ _id: org._id }, { $set: { 'opdEscalation.backupClinicianId': clinician._id } });
    const patient = await Patient.create({ organizationId: org._id, medicalRecordNumber: 'OPD-E2E-1', name: { first: 'Test', last: 'Patient' }, dateOfBirth: new Date('1980-01-01'), assignedClinicianId: clinician._id, conditions: [{ code: 'HYPERTENSION', status: 'CONFIRMED' }], status: 'ACTIVE' });
    patientId = String(patient._id);
    clinicianToken = issueAccessToken({ userId: String(clinician._id), organizationId, roles: ['CLINICIAN'] });
    coordinatorToken = issueAccessToken({ userId: String(coordinator._id), organizationId, roles: ['CLINIC_COORDINATOR'] });
  }, 60_000);

  afterAll(async () => { await disconnectDatabase?.(); await mongo?.stop(); });

  it('records structured intake, routes RED deterministically, acknowledges it, and closes the OPD lifecycle', async () => {
    const allNo = { focalNeurologicalDeficit: 'NO', alteredConsciousness: 'NO', seizure: 'NO', suddenSevereHeadache: 'NO', acuteVisualLoss: 'NO', chestPain: 'YES', severeBreathlessness: 'NO', aorticSyndromeConcern: 'NO', syncopeOrInstability: 'NO' };
    const readings = [[184, 124], [182, 120], [180, 120]].map(([systolic, diastolic]) => ({ systolic, diastolic, arm: 'LEFT', position: 'SEATED', cuffSize: 'Adult', deviceIdentifier: 'BP-01', deviceType: 'Validated automated cuff', quality: 'VALID' }));
    const opened = await request(app)
      .post(`/api/v1/patients/${patientId}/opd-visits`)
      .set('Authorization', `Bearer ${coordinatorToken}`)
      .send({ reason: 'Hypertension review', triageIntake: { pregnancyStatus: 'NO', postpartumWithinSixWeeks: 'NO', emergencyScreen: allNo, nonRedSymptoms: {}, repeatReadings: readings, medicationContext: { currentListConfirmed: 'YES', missedDoses: 'NO', recentTreatmentChange: 'NO', suspectedAdverseEffect: 'NO' } } });

    expect(opened.status).toBe(201);
    expect(opened.body.data.status).toBe('OPEN');
    expect(opened.body.data.triageEvaluations.at(-1)).toMatchObject({ triageLevel: 'RED', assignedQueue: 'EMERGENCY', requiresImmediateAcknowledgement: true });
    expect(await VitalRecord.countDocuments({ opdVisitId: opened.body.data._id })).toBe(3);
    expect(await OpdTriageEvent.countDocuments({ opdVisitId: opened.body.data._id })).toBe(2);

    const worklist = await request(app).get('/api/v1/opd-triage/worklist').set('Authorization', `Bearer ${clinicianToken}`);
    expect(worklist.status).toBe(200);
    expect(worklist.body.data.some((item: { _id: string }) => item._id === opened.body.data._id)).toBe(true);

    const { processOpdTriageAcknowledgementEscalation } = await import('../opd-triage-escalation.js');
    expect(await processOpdTriageAcknowledgementEscalation(opened.body.data._id)).toBe(true);
    expect(await OpdTriageEvent.countDocuments({ opdVisitId: opened.body.data._id, eventType: 'ACKNOWLEDGEMENT_ESCALATED' })).toBe(1);
    expect(await processOpdTriageAcknowledgementEscalation(opened.body.data._id)).toBe(false);
    expect(await OpdTriageEvent.countDocuments({ opdVisitId: opened.body.data._id, eventType: 'ACKNOWLEDGEMENT_ESCALATED' })).toBe(1);

    const ack = await request(app)
      .patch(`/api/v1/patients/${patientId}/opd-visits/${opened.body.data._id}/triage/acknowledge`)
      .set('Authorization', `Bearer ${clinicianToken}`)
      .send({ comment: 'Emergency pathway initiated' });
    expect(ack.status).toBe(200);
    expect(ack.body.data.triageAcknowledgedAt).toBeTruthy();

    const closed = await request(app)
      .patch(`/api/v1/patients/${patientId}/opd-visits/${opened.body.data._id}/complete`)
      .set('Authorization', `Bearer ${clinicianToken}`)
      .send({ assessment: 'Clinician reviewed and initiated emergency handoff.', outcome: 'NO_PLAN_CHANGE', disposition: 'REFER_OR_TRANSFER', referralDestination: 'Emergency department', handoverAt: new Date().toISOString() });
    expect(closed.status).toBe(200);
    expect(closed.body.data.status).toBe('COMPLETED');
    expect(closed.body.data.clinicianDisposition).toBe('REFER_OR_TRANSFER');
    expect(await OpdTriageEvent.countDocuments({ opdVisitId: opened.body.data._id, eventType: { $in: ['ACKNOWLEDGED', 'DISPOSITION_RECORDED', 'TRANSFER_RECORDED'] } })).toBe(3);
    expect(String((await OpdVisit.findById(opened.body.data._id).lean())?.organizationId)).toBe(organizationId);
  });
});
