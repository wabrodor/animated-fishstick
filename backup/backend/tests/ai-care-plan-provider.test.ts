import { MongoMemoryServer } from 'mongodb-memory-server';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

let mongo: MongoMemoryServer;
let disconnectDatabase: typeof import('../db.js')['disconnectDatabase'];
let Organization: typeof import('../models.js')['Organization'];
let User: typeof import('../models.js')['User'];
let Patient: typeof import('../models.js')['Patient'];
let ApexCareEnrollment: typeof import('../models.js')['ApexCareEnrollment'];
let ApexCareGeneralHistory: typeof import('../models.js')['ApexCareGeneralHistory'];
let Diagnosis: typeof import('../models.js')['Diagnosis'];
let ProgramConsent: typeof import('../models.js')['ProgramConsent'];
let MedicationRecord: typeof import('../models.js')['MedicationRecord'];
let generateHypertensionCarePlanDraft: typeof import('../ai-care-plan.js')['generateHypertensionCarePlanDraft'];

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  Object.assign(process.env, {
    NODE_ENV: 'test', MONGO_URI: mongo.getUri(), JWT_ACCESS_SECRET: 'test-secret-that-is-at-least-32-characters-long',
    AI_ENABLED: 'true', EXTERNAL_AI_PROCESSING_ENABLED: 'true', AI_PROVIDER: 'test-provider',
    AI_API_KEY: 'test-api-key', AI_BASE_URL: 'https://provider.example/v1', AI_MODEL: 'test-model', REDIS_URL: 'redis://localhost:6379',
  });
  vi.resetModules();
  ({ disconnectDatabase } = await import('../db.js'));
  ({ Organization, User, Patient, ApexCareEnrollment, ApexCareGeneralHistory, Diagnosis, ProgramConsent, MedicationRecord } = await import('../models.js'));
  ({ generateHypertensionCarePlanDraft } = await import('../ai-care-plan.js'));
  const { connectDatabase } = await import('../db.js');
  await connectDatabase();
});

afterAll(async () => {
  await disconnectDatabase();
  await mongo.stop();
});

describe('ApexCare care-plan provider request', () => {
  it('sends concise recorded history and only this clinic’s active medicines', async () => {
    const [apex, clinic, otherClinic] = await Promise.all([
      Organization.create({ name: 'ApexCare', type: 'APEXCARE', status: 'ACTIVE' }),
      Organization.create({ name: 'Clinic', type: 'CLINIC', status: 'ACTIVE' }),
      Organization.create({ name: 'Other clinic', type: 'CLINIC', status: 'ACTIVE' }),
    ]);
    const clinician = await User.create({ organizationId: clinic._id, name: 'Clinician', email: 'provider-test-clinician@example.test', passwordHash: 'unused', roles: ['CLINICIAN'] });
    const patient = await Patient.create({
      organizationId: clinic._id, medicalRecordNumber: 'AI-TEST-001', name: { first: 'Private', last: 'Patient' },
      assignedClinicianId: clinician._id, enrollmentStatus: 'ENROLLED', ageAtRegistration: 56, sexAtBirth: 'FEMALE',
      conditions: [{ code: 'HYPERTENSION', status: 'CONFIRMED', diagnosedAt: new Date('2022-01-01') }],
    });
    const enrollment = await ApexCareEnrollment.create({
      patientId: patient._id, clinicOrganizationId: clinic._id, apexcareOrganizationId: apex._id,
      status: 'ACTIVE', generalHistoryStatus: 'RECORDED',
    });
    const history = await ApexCareGeneralHistory.create({
      enrollmentId: enrollment._id, patientId: patient._id, clinicOrganizationId: clinic._id, apexcareOrganizationId: apex._id,
      status: 'RECORDED', questionnaireVersion: 'test-v1', collectedByUserId: clinician._id, lastUpdatedByUserId: clinician._id,
      answers: [
        { questionId: 'kidney-disease', section: 'PAST_MEDICAL', question: 'Kidney disease?', answer: 'YES', details: 'Stage 2 reported in 2023.' },
        { questionId: 'tobacco-use', section: 'SOCIAL', question: 'Tobacco use?', answer: 'NO' },
      ],
    });
    enrollment.generalHistoryId = history._id;
    await enrollment.save();
    const placeholder = new (await import('mongoose')).default.Types.ObjectId();
    await MedicationRecord.create({
      patientId: patient._id, clinicOrganizationId: clinic._id, apexcareOrganizationId: apex._id,
      prescriptionDocumentId: placeholder, medicationDraftId: new (await import('mongoose')).default.Types.ObjectId(),
      name: 'Amlodipine', strength: '5 mg', dose: '1 tablet', route: 'oral', frequency: 'once daily',
      status: 'ACTIVE', createdByUserId: clinician._id, updatedByUserId: clinician._id, medicationKey: 'amlodipine-5mg',
    });
    await MedicationRecord.create({
      patientId: patient._id, clinicOrganizationId: otherClinic._id, apexcareOrganizationId: apex._id,
      prescriptionDocumentId: placeholder, medicationDraftId: new (await import('mongoose')).default.Types.ObjectId(),
      name: 'Other-clinic medicine', status: 'ACTIVE', createdByUserId: clinician._id, updatedByUserId: clinician._id,
      medicationKey: 'other-clinic-medicine',
    });
    await Diagnosis.create({ organizationId: clinic._id, patientId: patient._id, condition: 'HYPERTENSION', status: 'CONFIRMED', diagnosedAt: new Date('2022-01-01'), diagnosedByUserId: clinician._id });
    await ProgramConsent.create({ organizationId: clinic._id, patientId: patient._id, program: 'APEXCARE_CHRONIC_CARE', consentGiven: true, consentAt: new Date(), method: 'WRITTEN', recordedByUserId: clinician._id, consentVersion: 'test-v1', communicationConsent: true });

    const providerPlan = { summary: 'Draft for clinician review.', goals: [], tasks: [], clinicalInterventionNeeded: true, confidence: 0.7, safetyNotes: ['Clinician review required.'] };
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify(providerPlan) } }] }), { status: 200, headers: { 'x-request-id': 'request-test-123' } }));
    try {
      const result = await generateHypertensionCarePlanDraft(String(apex._id), String(clinic._id), String(patient._id), String(clinician._id), String(enrollment._id), String(history._id));
      expect(result && 'error' in result).toBe(false);
      expect(result?.source).toBe('AI');
      const requestBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body)) as { messages: Array<{ role: string; content: string }> };
      const serializedSnapshot = requestBody.messages.find((message) => message.role === 'user')?.content || '';
      expect(serializedSnapshot).toContain('kidney disease (Stage 2 reported in 2023.)');
      expect(serializedSnapshot).toContain('Amlodipine · 5 mg · 1 tablet · oral · once daily');
      expect(serializedSnapshot).not.toContain('Other-clinic medicine');
      expect(serializedSnapshot).not.toContain('Private Patient');
    } finally {
      fetchMock.mockRestore();
    }
  }, 30_000);
});
