import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { ensureCarePlanExecution, attachCarePlanTasksToExecution, getCarePlanExecution, getMilestoneDay, transitionCarePlanMilestone } from '../care-plan-execution.js';
import { createHash, randomBytes } from 'node:crypto';
import { Router, raw, type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import { env } from '../config.js';
import { issueAccessToken, requireOrganizationType, requireRoles, type AuthenticatedRequest, type AuthContext as StaffAuthContext } from '../auth.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../notifications.js';
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, schedulePrescriptionAnalysis, schedulePrescriptionVerification } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { generateHypertensionVisitAssist } from '../visit-assist.js';
import { approveHypertensionCarePlanDraft, approveHypertensionCarePlanDraftAsApexCare, generateHypertensionCarePlanDraft } from '../ai-care-plan.js';
import { type MedicationCandidate } from '../prescription-analysis.js';
import { approveMedicationClinicalReview, escalateMedicationClinicalReview, openMedicationClinicalReview, rejectMedicationClinicalReview } from '../clinical-review.js';
import { completePatientReview, getPatientReview } from '../patient-review.js';
import { createCareTaskReminderCommunication, createPatientReviewReminderCommunication } from '../patient-communication.js';
import { listCoordinatorEscalations, resolveCoordinatorEscalation } from '../coordinator-escalation.js';
import { ensureLabClinicalSignals, listClinicalSignals, reviewClinicalSignal } from '../clinical-signal.js';
import { readPrescriptionImage, savePrescriptionImage } from '../storage.js';
import { createLabDocument } from '../lab-document.js';
import { ApexCareEnrollment, ApexCareGeneralHistory, ApexCareReferral, CarePlan, CarePlanDraft, CarePlanMilestone, CareTask, PatientCommunication, Diagnosis, DietitianAssessment, Organization, Patient, PatientClinicRelationship, PrescriptionDocument, MedicationDraft, MedicationRecord, MedicationHistory, ClinicalReviewCase, ClinicalReviewEvent, LabResult, ProgramConsent, Subscription, User, VitalRecord, OpdVisit, ServiceCase, VisitReview, PatientReview, LabDocument, LabInterpretation, type Role } from '../models.js';
import { APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION, APEX_GENERAL_HISTORY_QUESTIONS } from '../apexcare-general-history-questionnaire.js';

export const conditionCodes = ['HYPERTENSION', 'TYPE_2_DIABETES', 'DYSLIPIDEMIA', 'PCOS'] as const;
export const objectIdSchema = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid identifier.');

export const registerSchema = z.object({
  organizationName: z.string().trim().min(2).max(160),
  adminName: z.string().trim().min(2).max(120),
  email: z.string().email(),
  password: z.string().min(12).max(128),
});
export const visitReviewSchema = z.object({
  visitAt: z.coerce.date().default(() => new Date()),

  answers: z.array(
    z.object({
      questionId: z.string().trim().min(1).max(80),
      topic: z.enum([
        'MEDICATION_ADHERENCE',
        'HOME_BP',
        'SYMPTOMS',
        'LABS',
        'LIFESTYLE',
        'CARE_PLAN',
        'FOLLOW_UP',
      ]),
      question: z.string().trim().min(1).max(300),
      answer: z.string().trim().max(1000).optional(),
    }),
  ).max(20),
});

export const patientReviewCompletionSchema = z.object({
  answers: z.array(
    z.object({
      questionId: z.string().trim().min(1).max(80),
      topic: z.string().trim().min(1).max(80),
      question: z.string().trim().min(1).max(300),
      answer: z.string().trim().max(1000).optional(),
    }),
  ).max(20).optional(),
  notes: z.string().trim().max(3000).optional(),
  vitalsRecordId: objectIdSchema.optional(),
});

export const coordinatorEscalationResolutionSchema = z.object({ outcome: z.string().trim().min(1).max(500), notes: z.string().trim().max(2000).optional() });
export const coordinatorReviewContactSchema = z.object({
  outcome: z.enum(['CONTACTED', 'UNANSWERED']),
  channel: z.enum(['PHONE', 'WHATSAPP']).default('PHONE'),
  notes: z.string().trim().max(1000).optional(),
});
export const loginSchema = z.object({ email: z.string().email(), password: z.string().min(1) });
export const passwordChangeSchema = z.object({ currentPassword: z.string().min(1), newPassword: z.string().min(12).max(128) });
export const clinicianPatientSchema = z.object({
  name: z.object({ first: z.string().trim().min(1).max(80), last: z.string().trim().max(80).optional() }),
  ageAtRegistration: z.number().int().min(0).max(130),
  sexAtBirth: z.enum(['FEMALE', 'MALE', 'INTERSEX', 'NOT_RECORDED']).default('NOT_RECORDED'),
  assignedClinicianId: objectIdSchema.optional(),
  diagnosis: z.object({
    condition: z.enum(['HYPERTENSION', 'TYPE_2_DIABETES', 'DYSLIPIDEMIA', 'PCOS']),
    diagnosedAt: z.coerce.date().optional(),
    notes: z.string().trim().max(2000).optional(),
  }),
});

export const enrolPatientSchema = z.object({
  communicationConsent: z.literal(true),
  consentMethod: z.enum(['VERBAL', 'WRITTEN', 'DIGITAL']),
  consentVersion: z.string().trim().min(1).max(40),
  whatsappConsentGiven: z.boolean().default(false),
});

export const enrollmentProfileSchema = z.object({
  phone: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Enter a valid phone number in international format.'),
  whatsapp: z.string().trim().regex(/^\+[1-9]\d{7,14}$/, 'Enter a valid WhatsApp number in international format.').optional(),
  dateOfBirth: z.coerce.date(),
  preferredLanguage: z.string().trim().min(2).max(20).optional(),
});

export const medicationDraftItemSchema = z.object({
  name: z.string().trim().min(1).max(160),
  strength: z.string().trim().max(80).optional(),
  dose: z.string().trim().max(80).optional(),
  route: z.string().trim().max(40).optional(),
  frequency: z.string().trim().max(80).optional(),
  duration: z.string().trim().max(80).optional(),
  instructions: z.string().trim().max(500).optional(),
  confidence: z.number().min(0).max(1).optional(),
  sourceText: z.string().trim().max(1000).optional(),
});

export const prescriptionDocumentSchema = z.object({
  source: z.enum(['IMAGE', 'PAPER_IMAGE', 'EMR_DOCUMENT']).default('IMAGE'),
  opdVisitId: objectIdSchema.optional(),
  fileName: z.string().trim().min(1).max(255),
  mimeType: z.enum(['image/jpeg', 'image/png', 'image/webp']),
  imageBase64: z.string().min(1).max(8_000_000),
});

export const medicationSubmitSchema = z.object({
  medications: z.array(medicationDraftItemSchema).max(50),
});


export const medicationFinalizeSchema = z.object({
  reason: z.string().trim().max(1000).optional(),
});

export const clinicalReviewDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT', 'ESCALATE_TO_APEXCARE']),
  reason: z.string().trim().min(1).max(1000).optional(),
  // Only applied on clinician approval; these are the clinician's final edited prescription fields.
  medications: z.array(medicationDraftItemSchema).max(50).optional(),
}).superRefine((value, context) => {
  if (value.medications && value.decision !== 'APPROVE') context.addIssue({ code: z.ZodIssueCode.custom, message: 'Medication edits can only be submitted with approval.', path: ['medications'] });
  if (value.decision === 'APPROVE' && value.medications && value.medications.length === 0) context.addIssue({ code: z.ZodIssueCode.custom, message: 'At least one medication is required when replacing the extracted medication list.', path: ['medications'] });
});

export const identityMedicationEditSchema = z.object({
  name: z.string().trim().min(1).max(160).optional(),
  strength: z.string().trim().max(80).optional(),
  dose: z.string().trim().max(80).optional(),
  route: z.string().trim().max(40).optional(),
  frequency: z.string().trim().max(80).optional(),
  duration: z.string().trim().max(80).optional(),
  instructions: z.string().trim().max(500).optional(),
}).strict();

export const catalogueIdentityConfirmSchema = z.object({
  catalogueId: objectIdSchema,
  acknowledgeWarnings: z.boolean().optional().default(false),
  note: z.string().trim().max(500).optional(),
});

export const catalogueResearchRequestSchema = z.object({
  reason: z.string().trim().min(10).max(1000),
});

export const returnPrescriptionForCorrectionSchema = z.object({
  reason: z.string().trim().min(10).max(1000),
});

export const apexCareClinicalReviewDecisionSchema = z.object({
  decision: z.enum(['APPROVE', 'REJECT']),
  reason: z.string().trim().min(1).max(1000).optional(),
  protocolSafe: z.literal(true),
});

export const coordinatorCallSchema = z.object({
  status: z.enum(['CONTACTED', 'NO_ANSWER', 'ESCALATED']),
});

export const apexGeneralHistoryAnswerSchema = z.object({
  questionId: z.string().trim().min(1).max(80),
  section: z.enum(['PAST_MEDICAL', 'FAMILY', 'SOCIAL', 'ALLERGIES', 'REPRODUCTIVE', 'PRIOR_INVESTIGATIONS']),
  question: z.string().trim().min(1).max(300),
  answer: z.enum(['YES', 'NO', 'UNKNOWN', 'DECLINED']),
  details: z.string().trim().max(2000).optional(),
});

const coordinatorMedicationHistoryEntrySchema = z.object({
  name: z.string().trim().min(1).max(160),
  strength: z.string().trim().max(80).optional(),
  dose: z.string().trim().max(80).optional(),
  route: z.string().trim().max(40).optional(),
  frequency: z.string().trim().max(80).optional(),
  duration: z.string().trim().max(80).optional(),
  status: z.enum(["CURRENT", "PREVIOUS", "UNSURE"]),
  source: z.enum(["CLINICIAN_INTERVIEW", "PATIENT_REPORTED", "PACKAGING_REPORTED", "DOCUMENT_SUPPORTED"]).default("CLINICIAN_INTERVIEW"),
  verificationStatus: z.enum(["REPORTED_BY_CLINICIAN", "DOCUMENT_REVIEWED", "CLINICIAN_VERIFIED", "NEEDS_CLARIFICATION"]).default("REPORTED_BY_CLINICIAN"),
  notes: z.string().trim().max(500).optional(),
});
const coordinatorAllergyEntrySchema = z.object({
  substance: z.string().trim().min(1).max(160),
  reactionType: z.enum(["ALLERGY", "SIDE_EFFECT", "UNKNOWN"]),
  reaction: z.string().trim().max(500).optional(),
  severity: z.enum(["MILD", "MODERATE", "SEVERE", "UNKNOWN"]).default("UNKNOWN"),
  source: z.enum(["CLINICIAN_INTERVIEW", "PATIENT_REPORTED", "DOCUMENT_SUPPORTED"]).default("CLINICIAN_INTERVIEW"),
  verificationStatus: z.enum(["REPORTED_BY_CLINICIAN", "DOCUMENT_REVIEWED", "CLINICIAN_VERIFIED", "NEEDS_CLARIFICATION"]).default("REPORTED_BY_CLINICIAN"),
});

export const apexGeneralHistorySaveSchema = z.object({
  questionnaireVersion: z.string().trim().min(1).max(40),
  answers: z.array(apexGeneralHistoryAnswerSchema).max(30),
  medicationEntries: z.array(coordinatorMedicationHistoryEntrySchema).max(50).optional().default([]),
  medicationHistoryCompleteness: z.enum(["COMPLETE_AS_REPORTED", "PARTIAL", "PATIENT_UNABLE_TO_RECALL", "DOCUMENT_REQUESTED", "NOT_ASSESSED"]).optional().default("NOT_ASSESSED"),
  allergyStatus: z.enum(["KNOWN_ALLERGY", "NO_KNOWN_ALLERGIES_REPORTED", "UNKNOWN", "NOT_ASSESSED"]).optional().default("NOT_ASSESSED"),
  allergyEntries: z.array(coordinatorAllergyEntrySchema).max(30).optional().default([]),
  notes: z.string().trim().max(3000).optional(),
  record: z.boolean().optional().default(false),
  // Compatibility alias for an older frontend build. It now means record,
  // never submit for clinician approval.
  submit: z.boolean().optional(),
}).superRefine((value, ctx) => {
  if (value.questionnaireVersion !== APEX_GENERAL_HISTORY_QUESTIONNAIRE_VERSION) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['questionnaireVersion'], message: 'Unsupported general-history questionnaire version.' });
  }
  const seen = new Set<string>();
  for (const [index, answer] of value.answers.entries()) {
    if (seen.has(answer.questionId)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers', index, 'questionId'], message: 'Duplicate question answers are not allowed.' });
    }
    seen.add(answer.questionId);
    const definition = APEX_GENERAL_HISTORY_QUESTIONS.find((question) => question.questionId === answer.questionId);
    if (!definition) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers', index, 'questionId'], message: 'Unknown general-history question.' });
      continue;
    }
    if (answer.section !== definition.section) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers', index, 'section'], message: 'Question section does not match the questionnaire.' });
    }
    const shouldRecord = value.record || value.submit === true;
    if (shouldRecord && answer.answer === 'YES' && definition.detailsRequiredOnYes && !answer.details?.trim()) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers', index, 'details'], message: 'Please record the follow-up details for this Yes answer.' });
    }
  }
  if ((value.record || value.submit === true) && seen.size !== APEX_GENERAL_HISTORY_QUESTIONS.length) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['answers'], message: 'Answer every general-history question before recording the history.' });
  }
  if (value.allergyStatus === 'KNOWN_ALLERGY' && value.allergyEntries.length === 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allergyEntries'], message: 'Add at least one reported substance or reaction, or change the allergy status.' });
  }
  if (value.allergyStatus !== 'KNOWN_ALLERGY' && value.allergyEntries.length > 0) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['allergyStatus'], message: 'Set allergy status to Known allergy when allergy entries are present.' });
  }
});

export const medicationDraftCreateSchema = z.object({
  extractionSource: z.enum(['OCR', 'MANUAL_TRANSCRIPTION']),
  rawText: z.string().trim().max(20000).optional(),
  medications: z.array(medicationDraftItemSchema).max(50).default([]),
});

export const medicationDraftReviewSchema = z.object({
  status: z.enum(['VERIFIED', 'REJECTED']),
  rejectionReason: z.string().trim().max(1000).optional(),
});

export const dietitianAssessmentSchema = z.object({
  remarks: z.string().trim().min(1).max(5000),
  assessmentData: z.record(z.unknown()).optional(),
});

export const diagnosisRecordSchema = z.object({
  condition: z.enum(['HYPERTENSION', 'TYPE_2_DIABETES', 'DYSLIPIDEMIA', 'PCOS']),
  diagnosedAt: z.coerce.date().optional(),
  notes: z.string().trim().max(2000).optional(),
});

export const INVITE_TOKEN_TTL_MS = 72 * 60 * 60 * 1000;

export function resolveTemporaryPassword(provided?: string, autoGenerate?: boolean) {
  if (autoGenerate || !provided) return randomBytes(18).toString('base64url');
  return provided;
}

export function createInviteToken() {
  const rawToken = randomBytes(32).toString('base64url');
  const tokenHash = createHash('sha256').update(rawToken).digest('hex');
  return { rawToken, tokenHash, expiresAt: new Date(Date.now() + INVITE_TOKEN_TTL_MS) };
}

export const staffCreateSchema = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.string().email(),
  role: z.enum(['CLINICIAN', 'CLINIC_COORDINATOR']),
  autoGeneratePassword: z.boolean().optional().default(false),
  temporaryPassword: z.string().min(12).max(128).optional(),
});

export const staffStatusSchema = z.object({ status: z.enum(['ACTIVE', 'SUSPENDED']) });

export const vitalRecordSchema = z.object({
  recordedAt: z.coerce.date().default(() => new Date()),
  source: z.enum(['OPD', 'HOME', 'DEVICE']).default('OPD'),
  bloodPressure: z.object({
    systolic: z.coerce.number().min(40).max(300),
    diastolic: z.coerce.number().min(20).max(200),
    unit: z.enum(['MMHG']).default('MMHG'),
    pulse: z.coerce.number().min(20).max(250).optional(),
    readingKind: z.enum(['SCREENING', 'STANDARDIZED_REPEAT']).optional(),
    sequence: z.coerce.number().int().min(1).max(3).optional(),
    arm: z.enum(['LEFT', 'RIGHT', 'NOT_RECORDED']).optional(),
    position: z.enum(['SEATED', 'SUPINE', 'STANDING', 'OTHER', 'UNKNOWN']).optional(),
    cuffSize: z.string().trim().max(80).optional(),
    deviceIdentifier: z.string().trim().max(120).optional(),
    deviceType: z.string().trim().max(120).optional(),
    quality: z.enum(['VALID', 'QUESTIONABLE', 'INVALID']).default('VALID'),
  }).optional(),
  bloodSugar: z.object({
    value: z.coerce.number().min(10).max(1000),
    type: z.enum(['FASTING', 'POST_PRANDIAL', 'RANDOM', 'HBA1C']),
    unit: z.enum(['MG_DL', 'PERCENT']).default('MG_DL'),
  }).optional(),
  weightKg: z.coerce.number().min(1).max(500).optional(),
  measurementContext: z.string().trim().max(500).optional(),
  symptoms: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  notes: z.string().trim().max(2000).optional(),
}).refine((value) => value.bloodPressure || value.bloodSugar || value.weightKg || value.symptoms.length > 0, {
  message: 'At least one vital or symptom is required.',
});

export const coordinatorReviewIntakeSchema = z.object({
  reviewType: z.enum(['CLINIC_REVIEW', 'LAB_ONLY']).default('CLINIC_REVIEW'),
  answers: z.array(z.object({
    questionId: z.string().trim().min(1).max(80),
    topic: z.enum(['MEDICATION_ADHERENCE', 'DIET_ADHERENCE', 'LIFESTYLE_ADHERENCE', 'LIFESTYLE', 'LABS', 'SYMPTOMS', 'CARE_PLAN', 'PATIENT_CONCERNS', 'HOME_BP', 'FOLLOW_UP']),
    question: z.string().trim().min(1).max(300),
    answer: z.string().trim().min(1).max(1000),
  })).min(1).max(20),
  vitals: vitalRecordSchema.optional(),
});

const opdScreenAnswerSchema = z.enum(['YES', 'NO', 'UNKNOWN']).default('UNKNOWN');
const opdBpMeasurementSchema = z.object({
  recordedAt: z.coerce.date().default(() => new Date()),
  systolic: z.coerce.number().min(40).max(300),
  diastolic: z.coerce.number().min(20).max(200),
  pulse: z.coerce.number().min(20).max(250).optional(),
  arm: z.enum(['LEFT', 'RIGHT', 'NOT_RECORDED']).default('NOT_RECORDED'),
  position: z.enum(['SEATED', 'SUPINE', 'STANDING', 'OTHER', 'UNKNOWN']).default('UNKNOWN'),
  cuffSize: z.string().trim().max(80).optional(),
  deviceIdentifier: z.string().trim().max(120).optional(),
  deviceType: z.string().trim().max(120).optional(),
  quality: z.enum(['VALID', 'QUESTIONABLE', 'INVALID']).default('VALID'),
  contextNotes: z.string().trim().max(500).optional(),
}).refine((reading) => reading.systolic > reading.diastolic, 'Systolic pressure must be greater than diastolic pressure.');

export const opdTriageIntakeSchema = z.object({
  pregnancyStatus: z.enum(['NO', 'YES', 'POSSIBLE', 'UNKNOWN']).default('UNKNOWN'),
  postpartumWithinSixWeeks: z.enum(['NO', 'YES', 'UNKNOWN']).default('UNKNOWN'),
  emergencyScreen: z.object({
    focalNeurologicalDeficit: opdScreenAnswerSchema,
    alteredConsciousness: opdScreenAnswerSchema,
    seizure: opdScreenAnswerSchema,
    suddenSevereHeadache: opdScreenAnswerSchema,
    acuteVisualLoss: opdScreenAnswerSchema,
    chestPain: opdScreenAnswerSchema,
    severeBreathlessness: opdScreenAnswerSchema,
    aorticSyndromeConcern: opdScreenAnswerSchema,
    syncopeOrInstability: opdScreenAnswerSchema,
  }).default({}),
  nonRedSymptoms: z.object({
    isolatedHeadache: opdScreenAnswerSchema,
    nosebleed: opdScreenAnswerSchema,
    anxietyPanic: opdScreenAnswerSchema,
    dizziness: opdScreenAnswerSchema,
    palpitations: opdScreenAnswerSchema,
    mildBreathlessness: opdScreenAnswerSchema,
  }).default({}),
  screeningReadings: z.array(opdBpMeasurementSchema).max(2).default([]),
  repeatReadings: z.array(opdBpMeasurementSchema).max(3).default([]),
  measurementQuestionableReason: z.enum(['DEVICE_ERROR', 'INCORRECT_CUFF', 'ARRHYTHMIA', 'UNABLE_TO_FOLLOW_PROCEDURE', 'OTHER']).optional(),
  measurementQuestionableNotes: z.string().trim().max(500).optional(),
  medicationContext: z.object({
    currentListConfirmed: opdScreenAnswerSchema,
    lastDoseAt: z.coerce.date().optional(),
    missedDoses: opdScreenAnswerSchema,
    recentTreatmentChange: opdScreenAnswerSchema,
    suspectedAdverseEffect: opdScreenAnswerSchema,
    notes: z.string().trim().max(1000).optional(),
  }).default({}),
  relevantHistory: z.object({
    coronaryDisease: opdScreenAnswerSchema,
    priorMi: opdScreenAnswerSchema,
    strokeOrTia: opdScreenAnswerSchema,
    heartFailure: opdScreenAnswerSchema,
    peripheralArterialDisease: opdScreenAnswerSchema,
    aorticDisease: opdScreenAnswerSchema,
    chronicKidneyDisease: opdScreenAnswerSchema,
    proteinuria: opdScreenAnswerSchema,
    diabetes: opdScreenAnswerSchema,
    priorHypertensiveEmergency: opdScreenAnswerSchema,
    recentBpAdmission: opdScreenAnswerSchema,
    resistantHypertension: opdScreenAnswerSchema,
    frailtyOrFalls: opdScreenAnswerSchema,
    posturalDizziness: opdScreenAnswerSchema,
  }).default({}),
});

export const opdVisitSchema = z.object({
  visitAt: z.coerce.date().default(() => new Date()),
  appointmentId: objectIdSchema.optional(),
  reviewHandoffId: objectIdSchema.optional(),
  // Legacy request field accepted while old clients transition; new OPD records do not store this value.
  patientReviewId: objectIdSchema.optional(),
  clinicianId: objectIdSchema.optional(),
  reason: z.string().trim().min(1).max(500).optional(),
  onset: z.string().trim().max(200).optional(),
  symptoms: z.array(z.string().trim().min(1).max(120)).max(20).default([]),
  assessment: z.string().trim().max(5000).optional(),
  planAdjustment: z.string().trim().max(5000).optional(),
  carePlanId: objectIdSchema.optional(),
  openOnly: z.boolean().optional(),
  vitals: vitalRecordSchema.optional(),
  triageIntake: opdTriageIntakeSchema.optional(),
});

export const opdVisitCompletionSchema = z.object({
  assessment: z.string().trim().min(1).max(5000),
  outcome: z.enum(['NO_PLAN_CHANGE', 'PLAN_UPDATE_REQUIRED']),
  planAdjustment: z.string().trim().max(5000).optional(),
  clinicianSuspectsAcuteOrganInjury: z.enum(['YES', 'NO', 'UNKNOWN']).optional(),
  clinicianSignificantRise: z.boolean().optional(),
  clinicianApprovedPriorityModifier: z.boolean().optional(),
  clinicianPriorityReason: z.string().trim().max(1000).optional(),
  disposition: z.enum(['NO_CHRONIC_PLAN_CHANGE', 'REQUEST_CARE_PLAN_REVISION', 'REFER_OR_TRANSFER']).optional(),
  referralDestination: z.string().trim().max(240).optional(),
  referralMethod: z.string().trim().max(120).optional(),
  receivingFacilityContact: z.string().trim().max(240).optional(),
  handoverAt: z.coerce.date().optional(),
  orderedInvestigations: z.array(z.enum(['LIPID_PROFILE', 'HBA1C', 'CBC', 'CRP', 'RFT', 'LFT', 'OTHER'])).max(7).default([]),
  otherInvestigation: z.string().trim().max(300).optional(),
  medicationChanged: z.boolean().default(false),
}).superRefine((value, context) => {
  if (value.orderedInvestigations.includes('OTHER') && !value.otherInvestigation?.trim()) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['otherInvestigation'], message: 'Describe the other investigation.' });
  }
  if (value.outcome === 'PLAN_UPDATE_REQUIRED' && !value.planAdjustment?.trim()) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['planAdjustment'], message: 'Record the clinician-confirmed care-plan change.' });
  }
  if (value.clinicianApprovedPriorityModifier && !value.clinicianPriorityReason?.trim()) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['clinicianPriorityReason'], message: 'Record the clinician-approved priority reason.' });
  }
  if (value.disposition === 'REFER_OR_TRANSFER' && !value.referralDestination?.trim()) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['referralDestination'], message: 'Record the referral or transfer destination.' });
  }
});

export const opdTriageAcknowledgeSchema = z.object({ comment: z.string().trim().max(500).optional() });
export const opdTriageOverrideSchema = z.object({
  triageLevel: z.enum(['RED', 'ORANGE', 'YELLOW', 'BLUE', 'GREEN', 'NEEDS_CLINICIAN_REVIEW']),
  reason: z.string().trim().min(1).max(1000),
});

export const opdRoutingConfigSchema = z.object({
  backupClinicianId: objectIdSchema,
  redAcknowledgementTimeoutSeconds: z.number().int().positive().max(86400),
  orangeAcknowledgementTimeoutSeconds: z.number().int().positive().max(86400),
});

export const carePlanAdjustmentSchema = z.object({
  goals: z.array(z.object({
    title: z.string().trim().min(1).max(180),
    target: z.string().trim().max(120).optional(),
    unit: z.string().trim().max(32).optional(),
  })).max(10).optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'COMPLETED', 'CANCELLED']).optional(),
});

export const taskCompleteSchema = z.object({
  status: z.enum(['COMPLETED', 'SKIPPED']).default('COMPLETED'),
});

export const serviceCaseSchema = z.object({
  service: z.enum(['DIETITIAN', 'ENDOCRINOLOGY']),
  reason: z.string().trim().max(1000).refine((value) => value.length > 0, { message: 'Reason is required.' }),
  sourceOpdVisitId: objectIdSchema.optional(),
});

export const serviceCaseQuerySchema = z.object({
  status: z.enum(['REQUESTED', 'ASSIGNED', 'SCHEDULED', 'COMPLETED', 'CANCELLED']).optional(),
  service: z.enum(['DIETITIAN', 'ENDOCRINOLOGY']).optional(),
});

export const deactivatePatientSchema = z.object({ status: z.literal('INACTIVE') });
export const carePlanSchema = z.object({
  condition: z.enum(conditionCodes),
  startDate: z.coerce.date(),
  goals: z.array(z.object({ title: z.string().trim().min(1).max(180), target: z.string().trim().max(120).optional(), unit: z.string().trim().max(32).optional() })).max(10).default([]),
  tasks: z.array(z.object({
    type: z.enum(['OPD_VISIT', 'VITALS', 'LAB', 'MEDICATION', 'DIETITIAN_SESSION', 'FOLLOW_UP']),
    title: z.string().trim().min(1).max(180),
    dueAt: z.coerce.date(),
    taskKey: z.string().trim().regex(/^[A-Z0-9_:-]{1,220}$/).optional(),
  })).min(1).max(90),
});

export const hypertensionDraftPlanSchema = z.object({
  summary: z.string().trim().min(1).max(2000),
  goals: z.array(z.object({ title: z.string().trim().min(1).max(180), target: z.string().trim().max(120).optional(), unit: z.string().trim().max(32).optional(), rationale: z.string().trim().max(500).optional() })).max(10),
  tasks: z.array(z.object({ type: z.enum(['OPD_VISIT', 'VITALS', 'LAB', 'DIETITIAN_SESSION', 'FOLLOW_UP']), title: z.string().trim().min(1).max(180), dueDay: z.number().int().min(0).max(90), rationale: z.string().trim().max(500).optional() })).max(20),
  clinicalInterventionNeeded: z.boolean(),
  confidence: z.number().min(0).max(1),
  safetyNotes: z.array(z.string().trim().min(1).max(500)).max(10),
});

export function parseOrReply<T>(schema: z.ZodType<T>, body: unknown, res: Response): T | undefined {
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: parsed.error.flatten() } });
    return undefined;
  }
  return parsed.data;
}

export type RouteAuthContext = StaffAuthContext & {
  principalType?: 'STAFF' | 'PATIENT';
  patientId?: string;
  patientIdentityId?: string;
};

export function authContext(req: Request): RouteAuthContext {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth) throw new Error('Authentication context missing after authentication middleware.');
  return auth as RouteAuthContext;
}

export async function findApexCareOrganization() {
  return Organization.findOne({ type: 'APEXCARE', status: 'ACTIVE' }).select('_id name type').lean();
}

export function routeParam(value: string | string[], name: string): string {
  if (Array.isArray(value) || value.length === 0) {
    throw new Error(`Invalid route parameter: ${name}`);
  }
  return value;
}

export async function findAccessiblePatient(patientId: string, organizationId: string, roles: Role[], userId: string) {
  const filter: Record<string, unknown> = { _id: patientId, organizationId, status: 'ACTIVE' };
  if (roles.includes('CLINICIAN') && !roles.includes('CLINIC_ADMIN') && !roles.includes('CLINIC_COORDINATOR')) filter.assignedClinicianId = userId;
  return Patient.findOne(filter).lean();
}

export const publicRouter = Router();
export const protectedRouter = Router();

for (const parameter of ['userId', 'patientId', 'carePlanId', 'taskId', 'caseId', 'draftId', 'enrollmentId', 'documentId', 'milestoneId', 'reviewId', 'appointmentId']) {
  protectedRouter.param(parameter, (req, res, next, value) => {
    if (!objectIdSchema.safeParse(value).success) {
      res.status(400).json({ error: { code: 'INVALID_ID', message: `Invalid ${parameter}.` } });
      return;
    }
    next();
  });
}

export function careTaskPriority(task: { status?: string; dueAt?: Date | string }, now: Date): 'HIGH' | 'MEDIUM' | 'LOW' {
  if (task.status === 'OVERDUE' || task.status === 'SKIPPED') return 'HIGH';
  const dueAt = task.dueAt ? new Date(task.dueAt).getTime() : Number.POSITIVE_INFINITY;
  const hoursUntilDue = (dueAt - now.getTime()) / (60 * 60 * 1000);
  if (hoursUntilDue <= 24) return 'HIGH';
  if (hoursUntilDue <= 72) return 'MEDIUM';
  return 'LOW';
}

export function isDuplicateKey(error: unknown): error is { code: number } {
  return typeof error === 'object' && error !== null && 'code' in error && (error as { code: number }).code === 11000;
}

export async function reservePatientSlot(organizationId: string) {
  const now = new Date();
  return Subscription.findOneAndUpdate(
    {
      organizationId,
      status: { $in: ['TRIAL', 'ACTIVE'] },
      currentPeriodStart: { $lte: now },
      currentPeriodEnd: { $gt: now },
      $expr: { $lt: ['$activePatientCount', '$activePatientLimit'] },
    },
    { $inc: { activePatientCount: 1 } },
    { new: true },
  );
}

export function isKnownValidationError(error: unknown): error is ZodError { return error instanceof ZodError; }

