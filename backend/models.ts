import mongoose, { InferSchemaType, Schema } from "mongoose";

export const roles = [
  "PLATFORM_ADMIN",
  "APEXCARE_COORDINATOR",
  "APEXCARE_DIETITIAN",
  "APEXCARE_SPECIALIST",
  "CLINIC_ADMIN",
  "CLINICIAN",
  "CLINIC_COORDINATOR",
  "PATIENT",
] as const;
export type Role = (typeof roles)[number];

const organizationSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    // Clinic contact details live on the organization as the single source of truth.
    addressLine1: { type: String, trim: true, maxlength: 180 },
    addressLine2: { type: String, trim: true, maxlength: 180 },
    city: { type: String, trim: true, maxlength: 100 },
    district: { type: String, trim: true, maxlength: 100 },
    state: { type: String, trim: true, maxlength: 100 },
    postalCode: { type: String, trim: true, maxlength: 12 },
    phone: { type: String, trim: true, maxlength: 25 },
    type: {
      type: String,
      enum: ["CLINIC", "APEXCARE"],
      default: "CLINIC",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "SUSPENDED"],
      default: "ACTIVE",
      index: true,
    },
    adminUserId: { type: Schema.Types.ObjectId, ref: "User" },
    subscriptionId: { type: Schema.Types.ObjectId, ref: "Subscription" },
    opdEscalation: {
      backupClinicianId: { type: Schema.Types.ObjectId, ref: "User" },
      redAcknowledgementTimeoutSeconds: { type: Number, min: 1, max: 86400 },
      orangeAcknowledgementTimeoutSeconds: { type: Number, min: 1, max: 86400 },
      medicalDirectorApprovalReference: {
        type: String,
        trim: true,
        maxlength: 200,
      },
      protocolId: { type: String, trim: true, maxlength: 80 },
      protocolVersion: { type: String, trim: true, maxlength: 40 },
    },
  },
  { timestamps: true },
);
organizationSchema.index({ type: 1, status: 1 });

const userSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    phone: { type: String, trim: true, maxlength: 25 },
    email: {
      type: String,
      required: true,
      lowercase: true,
      trim: true,
      maxlength: 254,
    },
    passwordHash: { type: String, required: true, select: false },
    roles: { type: [String], enum: roles, required: true },
    status: {
      type: String,
      enum: ["ACTIVE", "SUSPENDED"],
      default: "ACTIVE",
      index: true,
    },
    mustChangePassword: { type: Boolean, default: false },

      // Password reset: store only the hashed token, never the raw token.
  passwordResetTokenHash: { type: String, select: false },
  passwordResetExpiresAt: { type: Date, select: false },
  passwordResetRequestedAt: { type: Date, select: false },

  // One-time invitation sign-in token: store only the SHA-256 hash.
  inviteTokenHash: { type: String, select: false },
  inviteTokenExpiresAt: { type: Date, select: false },

    patientId: { type: Schema.Types.ObjectId, ref: "Patient" },
  },
  { timestamps: true },
);
// Email is an account identifier. Keeping it globally unique avoids ambiguous login
// when the same email exists in multiple clinics.
userSchema.index({ email: 1 }, { unique: true });
userSchema.index({ passwordResetTokenHash: 1 }, { sparse: true });
userSchema.index({ inviteTokenHash: 1 }, { sparse: true });

const patientSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    medicalRecordNumber: {
      type: String,
      required: true,
      trim: true,
      maxlength: 64,
    },
    name: {
      first: { type: String, required: true, trim: true, maxlength: 80 },
      last: { type: String, trim: true, maxlength: 80 },
    },
    dateOfBirth: { type: Date },
    ageAtRegistration: { type: Number, min: 0, max: 130 },
    sexAtBirth: {
      type: String,
      enum: ["FEMALE", "MALE", "INTERSEX", "NOT_RECORDED"],
    },
    phone: { type: String, trim: true, maxlength: 25 },
    whatsapp: { type: String, trim: true, maxlength: 25 },
    preferredLanguage: {
      type: String,
      default: "en",
      trim: true,
      maxlength: 20,
    },
    assignedClinicianId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    enrolledByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    enrollmentStatus: {
      type: String,
      enum: [
        "NOT_ENROLLED",
        "ENROLLED",
        "CARE_PLAN_REVIEW",
        "ACTIVE_CARE",
        "INACTIVE",
      ],
      default: "NOT_ENROLLED",
      index: true,
    },
    conditions: [
      {
        code: {
          type: String,
          enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
          required: true,
        },
        status: {
          type: String,
          enum: ["SUSPECTED", "CONFIRMED", "CONTROLLED", "INACTIVE"],
          required: true,
        },
        diagnosedAt: Date,
      },
    ],
    programmeConsent: {
      acceptedAt: { type: Date },
      acceptedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
      communicationConsent: { type: Boolean },
    },
    communicationPreferences: {
      phoneCalls: { type: Boolean },
      whatsappMessages: { type: Boolean },
      appNotifications: { type: Boolean },
      updatedAt: Date,
      updatedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
      updatedByPatientIdentityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity" },
      updatedSource: { type: String, enum: ["PATIENT", "STAFF", "SYSTEM"] },
    },
    whatsappConsent: {
      status: { type: String, enum: ["GRANTED", "DECLINED", "OPTED_OUT"] },
      recordedAt: Date,
      recordedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
      recordedByPatientIdentityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity" },
      source: { type: String, trim: true, maxlength: 80 },
      purpose: { type: String, enum: ["CARE_REMINDERS"] },
    },
    labAiProcessingConsent: {
      status: { type: String, enum: ["GRANTED", "DECLINED"] },
      policyVersion: { type: String, trim: true, maxlength: 80 },
      recordedAt: Date,
      recordedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    },
    status: {
      type: String,
      enum: ["ACTIVE", "INACTIVE"],
      default: "ACTIVE",
      index: true,
    },
  },
  { timestamps: true },
);
patientSchema.index(
  { organizationId: 1, medicalRecordNumber: 1 },
  { unique: true },
);
patientSchema.index({ organizationId: 1, phone: 1 });

// Patient portal access is intentionally separate from staff User accounts.
// Contact phone numbers may be shared by family members; patient identity is
// established by this unique account record and its own activation/login ID.
const patientPortalIdentitySchema = new Schema(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
    activationId: { type: String, required: true, trim: true, uppercase: true },
    activationCodeHash: { type: String, select: false },
    activationCodeExpiresAt: Date,
    activationCodeFailedAttempts: { type: Number, default: 0, min: 0 },
    activationLockedUntil: Date,
    status: { type: String, enum: ["INVITED", "ACTIVE", "SUSPENDED", "REVOKED"], default: "INVITED", index: true },
    verifiedPhone: { type: String, trim: true, maxlength: 20 },
    phoneVerifiedAt: Date,
    pinHash: { type: String, select: false },
    pinFailedAttempts: { type: Number, default: 0, min: 0 },
    pinLockedUntil: Date,
    otpResendAfterAt: Date,
    activatedAt: Date,
    lastLoginAt: Date,
  },
  { timestamps: true },
);
patientPortalIdentitySchema.index({ activationId: 1 }, { unique: true });
patientPortalIdentitySchema.index({ organizationId: 1, patientId: 1 }, { unique: true });

const patientOtpChallengeSchema = new Schema(
  {
    identityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity", required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
    phone: { type: String, required: true, trim: true, maxlength: 20 },
    purpose: { type: String, enum: ["ACTIVATION", "LOGIN", "PIN_RESET"], required: true, index: true },
    codeHash: { type: String, required: true, select: false },
    attempts: { type: Number, default: 0, min: 0 },
    expiresAt: { type: Date, required: true },
    consumedAt: Date,
    deliveryStatus: { type: String, enum: ["PENDING", "SENT", "FAILED"], default: "PENDING" },
    providerMessageId: { type: String, trim: true, maxlength: 160 },
  },
  { timestamps: true },
);
patientOtpChallengeSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
patientOtpChallengeSchema.index({ identityId: 1, purpose: 1, createdAt: -1 });

const patientPortalSessionSchema = new Schema(
  {
    identityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity", required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    tokenHash: { type: String, required: true, unique: true },
    sessionId: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true },
    revokedAt: Date,
    revocationReason: { type: String, trim: true, maxlength: 120 },
    lastUsedAt: Date,
  },
  { timestamps: true },
);
patientPortalSessionSchema.index({ identityId: 1, revokedAt: 1 });
patientPortalSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const patientAuthRateLimitSchema = new Schema(
  {
    _id: { type: String, required: true },
    count: { type: Number, required: true, default: 0 },
    expiresAt: { type: Date, required: true },
  },
  { versionKey: false },
);
patientAuthRateLimitSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const patientClinicRelationshipSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    relationshipType: {
      type: String,
      enum: ["PRIMARY", "PREVIOUS", "REFERRED"],
      required: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "ENDED"],
      required: true,
      default: "ACTIVE",
      index: true,
    },
    startedAt: { type: Date, required: true },
    endedAt: { type: Date },
    endedReason: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true },
);
patientClinicRelationshipSchema.index(
  { patientId: 1, clinicOrganizationId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "ACTIVE" } },
);

const apexCareGeneralHistoryAnswerSchema = new Schema(
  {
    questionId: { type: String, required: true, trim: true, maxlength: 80 },
    section: {
      type: String,
      enum: [
        "PAST_MEDICAL",
        "FAMILY",
        "SOCIAL",
        "ALLERGIES",
        "REPRODUCTIVE",
        "PRIOR_INVESTIGATIONS",
      ],
      required: true,
    },
    question: { type: String, required: true, trim: true, maxlength: 300 },
    answer: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN", "DECLINED"],
      required: true,
    },
    details: { type: String, trim: true, maxlength: 2000 },
  },
  { _id: false },
);

const apexCareGeneralHistoryEventSchema = new Schema(
  {
    // New writes are coordinator collection events. Older review event values
    // remain accepted so legacy records can still be read and safely migrated.
    eventType: {
      type: String,
      enum: [
        "DRAFT_SAVED",
        "RECORDED",
        "SUBMITTED",
        "RETURNED_FOR_CLARIFICATION",
        "APPROVED",
        "MEDICATION_CATALOGUE_MATCH_CONFIRMED",
      ],
      required: true,
    },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    actorRole: {
      type: String,
      enum: ["APEXCARE_COORDINATOR", "APEXCARE_DOCTOR", "CLINICIAN"],
      required: true,
    },
    notes: { type: String, trim: true, maxlength: 3000 },
    createdAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const apexCareGeneralHistorySchema = new Schema(
  {
    enrollmentId: {
      type: Schema.Types.ObjectId,
      ref: "ApexCareEnrollment",
      required: true,
      unique: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    // New records move from IN_PROGRESS to RECORDED. Legacy review states
    // remain in the enum only so existing documents can be read during migration.
    status: {
      type: String,
      enum: [
        "NOT_STARTED",
        "IN_PROGRESS",
        "RECORDED",
        "PENDING_REVIEW",
        "COMPLETED",
        "DECLINED",
      ],
      required: true,
      default: "IN_PROGRESS",
      index: true,
    },
    questionnaireVersion: {
      type: String,
      required: true,
      trim: true,
      maxlength: 40,
    },
    answers: { type: [apexCareGeneralHistoryAnswerSchema], default: [] },
    // Doctor-led coordinator intake records the source and clinical verification state separately; history is not automatically an active prescription.
    medicationEntries: {
      type: [{
        name: { type: String, required: true, trim: true, maxlength: 160 },
        strength: { type: String, trim: true, maxlength: 80 },
        dose: { type: String, trim: true, maxlength: 80 },
        route: { type: String, trim: true, maxlength: 40 },
        frequency: { type: String, trim: true, maxlength: 80 },
        duration: { type: String, trim: true, maxlength: 80 },
        status: { type: String, enum: ["CURRENT", "PREVIOUS", "UNSURE"], required: true },
        catalogueMatch: {
          status: { type: String, enum: ["NOT_MATCHED", "CONFIRMED"], default: "NOT_MATCHED" },
          medicineCatalogueId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogue" },
          sourceId: { type: String, trim: true, maxlength: 80 },
          brandName: { type: String, trim: true, maxlength: 240 },
          dosageForm: { type: String, trim: true, maxlength: 80 },
          releaseType: { type: String, trim: true, maxlength: 80 },
          ingredients: { type: [{
            sourceText: { type: String, trim: true, maxlength: 180 },
            ingredientName: { type: String, required: true, trim: true, maxlength: 140 },
            normalizedIngredient: { type: String, required: true, trim: true, maxlength: 160 },
            strengthValue: { type: Number, min: 0 },
            strengthUnit: { type: String, trim: true, maxlength: 48 },
            strengthText: { type: String, trim: true, maxlength: 80 },
          }], default: [] },
          confirmedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
          confirmedAt: Date,
        },
        source: { type: String, enum: ["CLINICIAN_INTERVIEW", "PATIENT_REPORTED", "PACKAGING_REPORTED", "DOCUMENT_SUPPORTED"], required: true, default: "CLINICIAN_INTERVIEW" },
        verificationStatus: { type: String, enum: ["REPORTED_BY_CLINICIAN", "DOCUMENT_REVIEWED", "CLINICIAN_VERIFIED", "NEEDS_CLARIFICATION"], required: true, default: "REPORTED_BY_CLINICIAN" },
        notes: { type: String, trim: true, maxlength: 500 },
      }],
      default: [],
      validate: [(entries: unknown[]) => entries.length <= 50, "Too many medication history entries."],
    },
    medicationHistoryCompleteness: {
      type: String,
      enum: ["COMPLETE_AS_REPORTED", "PARTIAL", "PATIENT_UNABLE_TO_RECALL", "DOCUMENT_REQUESTED", "NOT_ASSESSED"],
      default: "NOT_ASSESSED",
    },
    allergyStatus: {
      type: String,
      enum: ["KNOWN_ALLERGY", "NO_KNOWN_ALLERGIES_REPORTED", "UNKNOWN", "NOT_ASSESSED"],
      default: "NOT_ASSESSED",
    },
    allergyEntries: {
      type: [{
        substance: { type: String, required: true, trim: true, maxlength: 160 },
        reactionType: { type: String, enum: ["ALLERGY", "SIDE_EFFECT", "UNKNOWN"], required: true },
        reaction: { type: String, trim: true, maxlength: 500 },
        severity: { type: String, enum: ["MILD", "MODERATE", "SEVERE", "UNKNOWN"], default: "UNKNOWN" },
        source: { type: String, enum: ["CLINICIAN_INTERVIEW", "PATIENT_REPORTED", "DOCUMENT_SUPPORTED"], required: true, default: "CLINICIAN_INTERVIEW" },
        verificationStatus: { type: String, enum: ["REPORTED_BY_CLINICIAN", "DOCUMENT_REVIEWED", "CLINICIAN_VERIFIED", "NEEDS_CLARIFICATION"], required: true, default: "REPORTED_BY_CLINICIAN" },
      }],
      default: [],
      validate: [(entries: unknown[]) => entries.length <= 30, "Too many allergy history entries."],
    },
    notes: { type: String, trim: true, maxlength: 3000 },
    collectedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    lastUpdatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    collectedAt: { type: Date, required: true, default: Date.now },
    recordedAt: { type: Date },
    events: { type: [apexCareGeneralHistoryEventSchema], default: [] },
    // Legacy clinician-review fields are retained for historical document compatibility.
    // No active route or UI writes review decisions to these fields.
    submittedAt: { type: Date },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: { type: Date },
    reviewNotes: { type: String, trim: true, maxlength: 3000 },
    reviewEvents: { type: [apexCareGeneralHistoryEventSchema], default: [] },
    carePlanReturnReason: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true, optimisticConcurrency: true },
);
apexCareGeneralHistorySchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  recordedAt: 1,
});
apexCareGeneralHistorySchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});

const apexCareEnrollmentSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["PENDING", "ACTIVE", "PAUSED", "ENDED"],
      required: true,
      default: "PENDING",
      index: true,
    },
    enrolledAt: { type: Date },
    endedAt: { type: Date },
    enrolledByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    coordinatorCallDueAt: { type: Date, index: true },
    coordinatorCallStatus: {
      type: String,
      enum: ["PENDING", "CONTACTED", "NO_ANSWER", "ESCALATED"],
      default: "PENDING",
      index: true,
    },
    coordinatorCalledAt: { type: Date },
    generalHistoryId: {
      type: Schema.Types.ObjectId,
      ref: "ApexCareGeneralHistory",
    },
    // Legacy review statuses remain accepted for existing enrollment documents;
    // new workflow writes use NOT_STARTED, IN_PROGRESS and RECORDED only.
    generalHistoryStatus: {
      type: String,
      enum: [
        "NOT_STARTED",
        "IN_PROGRESS",
        "RECORDED",
        "PENDING_REVIEW",
        "COMPLETED",
        "DECLINED",
      ],
      default: "NOT_STARTED",
      index: true,
    },
    generalHistoryUpdatedAt: { type: Date },
    generalHistoryRecordedAt: { type: Date },
    generalHistoryCompletedAt: { type: Date }, // legacy field; no longer written
    returnedCarePlanDraftId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanDraft",
      index: true,
    },
    dietitianAssessmentStatus: {
      type: String,
      enum: ["PENDING", "COMPLETED"],
      default: "PENDING",
      index: true,
    },
    carePlanDraftId: { type: Schema.Types.ObjectId, ref: "CarePlanDraft" },
    carePlanGenerationStatus: {
      type: String,
      enum: ["NOT_STARTED", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"],
      default: "NOT_STARTED",
      index: true,
    },
    carePlanGenerationJobId: { type: String, trim: true, maxlength: 200 },
    carePlanGenerationAttempt: { type: Number, min: 0, default: 0 },
    carePlanGenerationError: { type: String, trim: true, maxlength: 1000 },
    carePlanGenerationAssessmentId: {
      type: Schema.Types.ObjectId,
      ref: "ApexCareGeneralHistory",
      index: true,
    },
    nutritionPlanId: {
      type: Schema.Types.ObjectId,
      ref: "NutritionPlan",
      index: true,
    },
  },
  { timestamps: true },
);
apexCareEnrollmentSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  createdAt: -1,
});
apexCareEnrollmentSchema.index(
  { patientId: 1, apexcareOrganizationId: 1 },
  { unique: true },
);


const apexCareReferralFollowUpSchema = new Schema({
  channel: {
    type: String,
    enum: ['PHONE', 'EMAIL', 'WHATSAPP', 'OTHER'],
    required: true,
  },
  outcome: {
    type: String,
    enum: ['CONTACTED', 'NO_RESPONSE', 'LEFT_MESSAGE', 'OTHER'],
    required: true,
  },
  notes: {
    type: String,
    trim: true,
    maxlength: 1500,
    required: true,
  },
  createdByUserId: {
    type: Schema.Types.ObjectId,
    ref: 'User',
    required: true,
  },
  createdByName: {
    type: String,
    trim: true,
    maxlength: 120,
    required: true,
  },
}, { timestamps: true });


const apexCareReferralSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    referredByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    condition: {
      type: String,
      enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
      required: true,
    },
    status: {
      type: String,
      enum: ["PENDING_STAFF", "ENROLLED", "CANCELLED"],
      default: "PENDING_STAFF",
      index: true,
    },
    referredAt: { type: Date, required: true, default: Date.now, index: true },
    staffEscalationDueAt: { type: Date, required: true, index: true },
    staffEscalatedAt: { type: Date },
    
      followUpHistory: {
    type: [apexCareReferralFollowUpSchema],
    default: [],
  },
    enrolledAt: { type: Date },
    enrolledByUserId: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);
apexCareReferralSchema.index({
  clinicOrganizationId: 1,
  status: 1,
  referredAt: -1,
});
apexCareReferralSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  referredAt: -1,
});
apexCareReferralSchema.index({ status: 1, staffEscalationDueAt: 1 });
apexCareReferralSchema.index(
  { patientId: 1, clinicOrganizationId: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "PENDING_STAFF" } },
);

const medicalDocumentOcrLineSchema = new Schema(
  {
    text: { type: String, trim: true, maxlength: 1000, required: true },
    confidence: { type: Number, min: 0, max: 1 },
    page: { type: Number, min: 1 },
    boundingBox: { type: [[Number]], default: undefined },
  },
  { _id: false },
);

const prescriptionDocumentSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    opdVisitId: { type: Schema.Types.ObjectId, ref: "OpdVisit" },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    source: {
      type: String,
      enum: ["IMAGE", "PAPER_IMAGE", "EMR_DOCUMENT"],
      required: true,
    },
    status: {
      type: String,
      enum: [
        "CAPTURED",
        "UPLOADED_AWAITING_CLINICIAN_VERIFICATION",
        "ANALYZING",
        "VERIFICATION_REQUIRED",
        "VERIFIED",
        "IDENTITY_REVIEW_REQUIRED",
        "NEEDS_CLINICAL_REVIEW",
        "REUPLOAD_REQUIRED",
      ],
      default: "CAPTURED",
      index: true,
    },
    fileName: { type: String, trim: true, maxlength: 255, required: true },
    mimeType: { type: String, trim: true, maxlength: 100, required: true },
    storageKey: { type: String, trim: true, maxlength: 500, required: true },
    storageProvider: { type: String, enum: ["local", "s3"] },
    originalFileName: { type: String, trim: true, maxlength: 255 },
    sizeBytes: { type: Number, min: 1 },
    sha256: { type: String, trim: true, match: /^[a-f0-9]{64}$/i },
    analysisStatus: {
      type: String,
      enum: ["NOT_STARTED", "PENDING", "COMPLETED", "FAILED"],
      default: "NOT_STARTED",
      index: true,
    },
    ocrLines: {
      type: [medicalDocumentOcrLineSchema],
      default: [],
      validate: [
        (lines: unknown[]) => lines.length <= 1000,
        "Too many OCR lines.",
      ],
    },
    ocrFullText: { type: String, trim: true, maxlength: 20000 },
    ocrEngine: { type: String, enum: ["PADDLEOCR", "LOCAL_PDF_TEXT"] },
    ocrEngineVersion: { type: String, trim: true, maxlength: 40 },
    ocrProcessedAt: { type: Date },
    ocrWarningCode: { type: String, trim: true, maxlength: 100 },
    processingVersion: { type: Number, min: 1, default: 1 },
    processingStage: {
      type: String,
      enum: [
        "QUEUED",
        "OCR",
        "AI_EXTRACTION",
        "FINALIZE",
        "COMPLETED",
        "FAILED",
      ],
      index: true,
    },
    processingAttempts: { type: Number, min: 0, default: 0 },
    currentUploadVersion: { type: Number, min: 1, default: 1 },
    uploadVersions: {
      type: [{
        version: { type: Number, min: 1, required: true },
        fileName: { type: String, trim: true, maxlength: 255, required: true },
        mimeType: { type: String, trim: true, maxlength: 100, required: true },
        storageKey: { type: String, trim: true, maxlength: 500, required: true },
        storageProvider: { type: String, enum: ["local", "s3"] },
        sizeBytes: { type: Number, min: 1 },
        sha256: { type: String, trim: true, match: /^[a-f0-9]{64}$/i },
        uploadedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
        uploadedAt: { type: Date, required: true },
        rejectedDraftId: { type: Schema.Types.ObjectId, ref: "MedicationDraft" },
        rejectionReason: { type: String, trim: true, maxlength: 1000 },
      }],
      default: [],
      validate: [(versions: unknown[]) => versions.length <= 20, "Too many prescription upload versions."],
    },
    safeLastErrorCode: { type: String, trim: true, maxlength: 100 },
    structuringProvider: { type: String, enum: ["DEEPSEEK"] },
    structuringModel: { type: String, trim: true, maxlength: 120 },
    structuringPromptVersion: { type: String, trim: true, maxlength: 40 },
    structuringSchemaVersion: { type: String, trim: true, maxlength: 40 },
    clinicalReviewReason: { type: String, trim: true, maxlength: 1000 },
    capturedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    capturedAt: { type: Date, required: true, default: Date.now },
    verifiedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: { type: Date },
    staffSubmittedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    staffSubmittedAt: { type: Date },
  },
  { timestamps: true },
);
prescriptionDocumentSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});
prescriptionDocumentSchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});
prescriptionDocumentSchema.index(
  { opdVisitId: 1 },
  { unique: true, partialFilterExpression: { opdVisitId: { $exists: true } } },
);

const labDocumentSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    labOrderId: { type: Schema.Types.ObjectId, ref: "LabOrder", index: true },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    source: {
      type: String,
      enum: ["LAB_PDF"],
      required: true,
      default: "LAB_PDF",
    },
    status: {
      type: String,
      enum: ["UPLOADED", "PROCESSING", "EXTRACTED", "FAILED"],
      default: "UPLOADED",
      index: true,
    },
    fileName: { type: String, trim: true, maxlength: 255, required: true },
    mimeType: {
      type: String,
      enum: ["application/pdf"],
      required: true,
      default: "application/pdf",
    },
    storageKey: { type: String, trim: true, maxlength: 500, required: true },
    sizeBytes: { type: Number, min: 1, required: true },
    sha256: {
      type: String,
      trim: true,
      match: /^[a-f0-9]{64}$/i,
      required: true,
    },
    storageProvider: { type: String, enum: ["local", "s3"] },
    idempotencyKey: {
      type: String,
      trim: true,
      maxlength: 300,
      required: true,
    },
    uploadedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    uploadedAt: { type: Date, required: true, default: Date.now },
    extractionStatus: {
      type: String,
      enum: ["NOT_STARTED", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"],
      default: "NOT_STARTED",
      index: true,
    },
    extractionWarningCode: { type: String, trim: true, maxlength: 100 },
    ocrLines: {
      type: [medicalDocumentOcrLineSchema],
      default: [],
      validate: [
        (lines: unknown[]) => lines.length <= 1000,
        "Too many OCR lines.",
      ],
    },
    ocrEngine: { type: String, enum: ["PADDLEOCR", "LOCAL_PDF_TEXT"] },
    ocrEngineVersion: { type: String, trim: true, maxlength: 40 },
    ocrProcessedAt: { type: Date },
    ocrWarningCode: { type: String, trim: true, maxlength: 100 },
    processingVersion: { type: Number, min: 1, default: 1 },
    processingStage: {
      type: String,
      enum: [
        "QUEUED",
        "OCR",
        "AI_EXTRACTION",
        "FINALIZE",
        "COMPLETED",
        "FAILED",
      ],
      index: true,
    },
    processingAttempts: { type: Number, min: 0, default: 0 },
    safeLastErrorCode: { type: String, trim: true, maxlength: 100 },
    extractionError: { type: String, trim: true, maxlength: 1000 },
    extractionStartedAt: { type: Date },
    extractedText: { type: String, trim: true, maxlength: 100000 },
    extractionVersion: { type: Number, min: 1 },
    structuringStatus: {
      type: String,
      enum: ["NOT_STARTED", "PROCESSING", "COMPLETED", "FAILED"],
      default: "NOT_STARTED",
      index: true,
    },
    structuringProvider: {
      type: String,
      enum: ["DEEPSEEK", "DETERMINISTIC_RULES"],
    },
    structuringModel: { type: String, trim: true, maxlength: 120 },
    structuringPromptVersion: { type: String, trim: true, maxlength: 40 },
    structuringSchemaVersion: { type: String, trim: true, maxlength: 40 },
    structuringError: { type: String, trim: true, maxlength: 1000 },
    structuringStartedAt: { type: Date },
    structuringVersion: { type: Number, min: 1 },
    structuredAt: { type: Date },
    structuredResultCount: { type: Number, min: 0 },
    interpretationStatus: {
      type: String,
      enum: ["NOT_STARTED", "PROCESSING", "COMPLETED", "FAILED"],
      default: "NOT_STARTED",
      index: true,
    },
    interpretationError: { type: String, trim: true, maxlength: 1000 },
    interpretationStartedAt: { type: Date },
    interpretationVersion: { type: Number, min: 1 },
    interpretedAt: { type: Date },
  },
  { timestamps: true },
);

const labOrderSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    opdVisitId: { type: Schema.Types.ObjectId, ref: "OpdVisit", index: true },
    patientReviewId: {
      type: Schema.Types.ObjectId,
      ref: "PatientReview",
      index: true,
    },
    orderedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    orderedAt: { type: Date, required: true, default: Date.now },
    tests: {
      type: [String],
      enum: ["LIPID_PROFILE", "HBA1C", "CBC", "CRP", "RFT", "LFT", "OTHER"],
      required: true,
      validate: (value: string[]) => value.length > 0,
    },
    otherTest: { type: String, trim: true, maxlength: 300 },
    status: {
      type: String,
      enum: [
        "ORDERED",
        "AWAITING_RESULT",
        "RESULT_RECEIVED",
        "UNDER_CLINICIAN_REVIEW",
        "REVIEWED",
        "FOLLOW_UP_REQUIRED",
        "CANCELLED",
      ],
      default: "ORDERED",
      required: true,
      index: true,
    },
    labDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "LabDocument",
      index: true,
    },
    coordinatorNotes: { type: String, trim: true, maxlength: 1000 },
    clinicianDisposition: { type: String, trim: true, maxlength: 2000 },
    clinicianReviewedAt: Date,
    clinicianReviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);
labOrderSchema.index({ organizationId: 1, status: 1, orderedAt: 1 });
labOrderSchema.index({ organizationId: 1, patientId: 1, orderedAt: -1 });
labDocumentSchema.index(
  { clinicOrganizationId: 1, patientId: 1, sha256: 1 },
  { unique: true },
);
labDocumentSchema.index(
  { clinicOrganizationId: 1, idempotencyKey: 1 },
  { unique: true },
);
labDocumentSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});
labDocumentSchema.index({
  clinicOrganizationId: 1,
  processingStage: 1,
  uploadedAt: 1,
});
labDocumentSchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});

const labInterpretationSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    labDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "LabDocument",
      required: true,
      index: true,
    },
    interpretationKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    interpretationVersion: { type: Number, required: true, min: 1 },
    provider: { type: String, required: true, trim: true, maxlength: 80 },
    model: { type: String, trim: true, maxlength: 120 },
    patientLanguage: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20,
    },
    clinicianSummary: {
      type: String,
      required: true,
      trim: true,
      maxlength: 8000,
    },
    patientSummary: {
      type: String,
      required: true,
      trim: true,
      maxlength: 8000,
    },
    suggestedDiscussionPoints: { type: [String], default: [] },
    urgentReview: { type: Boolean, required: true, default: false },
    confidence: { type: Number, min: 0, max: 1, required: true },
    status: {
      type: String,
      enum: ["READY", "FAILED"],
      required: true,
      default: "READY",
      index: true,
    },
    clinicianReviewStatus: {
      type: String,
      enum: ["PENDING", "APPROVED", "MODIFIED", "REJECTED"],
      required: true,
      default: "PENDING",
      index: true,
    },
    clinicianReviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    clinicianReviewedAt: Date,
    clinicianApprovedSummary: { type: String, trim: true, maxlength: 8000 },
    patientApprovedSummary: { type: String, trim: true, maxlength: 8000 },
  },
  { timestamps: true },
);
labInterpretationSchema.index(
  { organizationId: 1, interpretationKey: 1 },
  { unique: true },
);
labInterpretationSchema.index({
  organizationId: 1,
  patientId: 1,
  createdAt: -1,
});
labInterpretationSchema.index({
  apexcareOrganizationId: 1,
  clinicianReviewStatus: 1,
  createdAt: -1,
});

const labResultSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    labDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "LabDocument",
      required: true,
      index: true,
    },
    testName: { type: String, required: true, trim: true, maxlength: 160 },
    normalizedTestName: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    valueNumber: { type: Number },
    valueText: { type: String, required: true, trim: true, maxlength: 80 },
    unit: { type: String, trim: true, maxlength: 40 },
    referenceLow: { type: Number },
    referenceHigh: { type: Number },
    referenceRangeText: { type: String, trim: true, maxlength: 120 },
    abnormalFlag: {
      type: String,
      enum: ["HIGH", "LOW", "NORMAL", "UNKNOWN"],
      required: true,
    },
    specimen: { type: String, trim: true, maxlength: 120 },
    sourceText: { type: String, required: true, trim: true, maxlength: 1000 },
    sourcePage: { type: Number, min: 1 },
    extractionConfidence: { type: Number, min: 0, max: 1, required: true },
    extractionMethod: {
      type: String,
      enum: ["DEEPSEEK", "DETERMINISTIC_RULES"],
    },
    extractionModel: { type: String, trim: true, maxlength: 120 },
    reviewStatus: {
      type: String,
      enum: ["UNVERIFIED", "VERIFIED", "SUPERSEDED"],
      default: "UNVERIFIED",
      index: true,
    },
    parserVersion: { type: Number, required: true, min: 1 },
    resultKey: { type: String, required: true, trim: true, maxlength: 300 },
  },
  { timestamps: true },
);
labResultSchema.index({ organizationId: 1, resultKey: 1 }, { unique: true });
labResultSchema.index({ organizationId: 1, patientId: 1, createdAt: -1 });
labResultSchema.index({ labDocumentId: 1, normalizedTestName: 1 });

const medicationDraftItemSchema = new Schema(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    strength: { type: String, trim: true, maxlength: 80 },
    dose: { type: String, trim: true, maxlength: 80 },
    route: { type: String, trim: true, maxlength: 40 },
    frequency: { type: String, trim: true, maxlength: 80 },
    duration: { type: String, trim: true, maxlength: 80 },
    instructions: { type: String, trim: true, maxlength: 500 },
    confidence: { type: Number, min: 0, max: 1 },
    sourceText: { type: String, trim: true, maxlength: 1000 },
    // This is a clinician workflow decision on the draft, not a catalogue identity assertion by AI.
    catalogueIdentity: {
      status: { type: String, enum: ["PENDING_CONFIRMATION", "CONFIRMED", "RESEARCH_REQUESTED"], default: "PENDING_CONFIRMATION" },
      medicineCatalogueId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogue" },
      sourceId: { type: String, trim: true, maxlength: 80 },
      brandName: { type: String, trim: true, maxlength: 240 },
      manufacturerName: { type: String, trim: true, maxlength: 240 },
      dosageForm: { type: String, trim: true, maxlength: 80 },
      releaseType: { type: String, trim: true, maxlength: 80 },
      ingredients: { type: [{
        sourceText: { type: String, trim: true, maxlength: 180 },
        ingredientName: { type: String, required: true, trim: true, maxlength: 140 },
        normalizedIngredient: { type: String, required: true, trim: true, maxlength: 160 },
        strengthText: { type: String, trim: true, maxlength: 64 },
        strengthValue: { type: Number, min: 0 },
        strengthUnit: { type: String, trim: true, maxlength: 48 },
      }], default: [] },
      confirmedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
      confirmedAt: Date,
      confirmationNote: { type: String, trim: true, maxlength: 500 },
      researchRequestId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogueResearchRequest" },
    },
  },
  { _id: true },
);

const patientMedicationDocumentSchema = new Schema(
  {
    patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
    clinicOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    apexcareOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    uploadedByPatientIdentityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity" },
    uploadSource: { type: String, enum: ["PATIENT_APP", "WHATSAPP"], default: "PATIENT_APP", required: true },
    requestId: { type: Schema.Types.ObjectId, ref: "PatientMedicationDocumentRequest", index: true },
    sourceProviderMessageId: { type: String, trim: true, maxlength: 160, unique: true, sparse: true },
    documentType: { type: String, enum: ["CURRENT_PRESCRIPTION", "PREVIOUS_PRESCRIPTION", "MEDICINE_PACKAGING"], required: true },
    fileName: { type: String, trim: true, maxlength: 255, required: true },
    mimeType: { type: String, enum: ["image/jpeg", "image/png", "image/webp"], required: true },
    storageKey: { type: String, trim: true, maxlength: 500, required: true },
    storageProvider: { type: String, enum: ["local", "s3"] },
    sizeBytes: { type: Number, min: 1, required: true },
    sha256: { type: String, trim: true, match: /^[a-f0-9]{64}$/i, required: true },
    patientNote: { type: String, trim: true, maxlength: 500 },
    status: { type: String, enum: ["PENDING_COORDINATOR_REVIEW", "REVIEWED", "NEEDS_CLARIFICATION"], default: "PENDING_COORDINATOR_REVIEW", index: true },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: Date,
    reviewNote: { type: String, trim: true, maxlength: 500 },
  },
  { timestamps: true },
);
patientMedicationDocumentSchema.index({ clinicOrganizationId: 1, patientId: 1, status: 1, createdAt: -1 });

const patientMedicationDocumentRequestSchema = new Schema({
  organizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
  clinicOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
  patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
  enrollmentId: { type: Schema.Types.ObjectId, ref: "ApexCareEnrollment", required: true, index: true },
  requestedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
  requestedTypes: [{ type: String, enum: ["CURRENT_PRESCRIPTION", "PREVIOUS_PRESCRIPTION", "MEDICINE_PACKAGING"] }],
  channel: { type: String, enum: ["APP", "WHATSAPP", "MANUAL"], required: true },
  status: { type: String, enum: ["REQUESTED", "NOTIFIED", "COMPLETED", "MANUAL_FOLLOW_UP", "FAILED", "CANCELLED"], default: "REQUESTED", index: true },
  channelReason: { type: String, trim: true, maxlength: 100 },
  communicationId: { type: Schema.Types.ObjectId, ref: "PatientCommunication" },
  completedDocumentIds: [{ type: Schema.Types.ObjectId, ref: "PatientMedicationDocument" }],
  completedAt: Date,
  failureReason: { type: String, trim: true, maxlength: 300 },
}, { timestamps: true });
patientMedicationDocumentRequestSchema.index({ patientId: 1, status: 1, createdAt: -1 });

const medicationDraftSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    prescriptionDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "PrescriptionDocument",
      required: true,
      index: true,
    },
    extractionSource: {
      type: String,
      enum: ["OCR", "MANUAL_TRANSCRIPTION"],
      required: true,
    },
    status: {
      type: String,
      enum: [
        "DRAFT",
        "VERIFICATION_REQUIRED",
        "VERIFYING",
        "IDENTITY_REVIEW_REQUIRED",
        "VERIFIED",
        "REJECTED",
      ],
      default: "DRAFT",
      index: true,
    },
    rawText: { type: String, trim: true, maxlength: 20000 },
    medications: { type: [medicationDraftItemSchema], default: [] },
    extractedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    verifiedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    verifiedAt: Date,
    rejectionReason: { type: String, trim: true, maxlength: 1000 },
    clinicalReviewRequired: { type: Boolean, default: false, index: true },
    clinicalReviewReason: { type: String, trim: true, maxlength: 1000 },
    analysisVersion: { type: Number, default: 1 },
    reuploadAfterRejection: { type: Boolean, default: false, index: true },
    staffSubmittedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    staffSubmittedAt: { type: Date },
    finalizedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    finalizedAt: { type: Date, index: true },
  },
  { timestamps: true },
);
medicationDraftSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  createdAt: -1,
});
medicationDraftSchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  status: 1,
  createdAt: -1,
});
medicationDraftSchema.index({ prescriptionDocumentId: 1, createdAt: -1 });
medicationDraftSchema.index({
  clinicOrganizationId: 1,
  clinicalReviewRequired: 1,
  status: 1,
  createdAt: -1,
});

const medicineCatalogueIngredientSchema = new Schema(
  {
    sourceText: { type: String, trim: true, maxlength: 180 },
    ingredientName: { type: String, required: true, trim: true, maxlength: 140 },
    normalizedIngredient: { type: String, required: true, trim: true, maxlength: 160 },
    strengthValue: { type: Number, min: 0 },
    strengthUnit: { type: String, trim: true, maxlength: 48 },
    strengthText: { type: String, trim: true, maxlength: 64 },
  },
  { _id: false },
);

const medicineCatalogueSchema = new Schema(
  {
    source: { type: String, required: true, default: "INDIAN_MEDICINE_DATASET", index: true },
    sourceDatasetVersion: { type: String, required: true, trim: true, maxlength: 80 },
    sourceId: { type: String, required: true, trim: true, maxlength: 80 },
    brandName: { type: String, required: true, trim: true, maxlength: 240 },
    normalizedBrandName: { type: String, required: true, trim: true, maxlength: 260 },
    // Indexed retrieval hints for OCR typo candidates; never identity evidence.
    nameSearchTrigrams: { type: [String], default: [] },
    manufacturerName: { type: String, trim: true, maxlength: 240 },
    productType: { type: String, trim: true, maxlength: 80 },
    dosageForm: { type: String, trim: true, maxlength: 80 },
    releaseType: { type: String, trim: true, maxlength: 80 },
    packSizeLabel: { type: String, trim: true, maxlength: 160 },
    sourceComposition1: { type: String, trim: true, maxlength: 240 },
    sourceComposition2: { type: String, trim: true, maxlength: 240 },
    ingredients: { type: [medicineCatalogueIngredientSchema], default: [] },
    discontinued: { type: Boolean, default: false, index: true },
    matchText: { type: String, trim: true, maxlength: 1200 },
    importedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);
medicineCatalogueSchema.index({ source: 1, sourceId: 1 }, { unique: true });
medicineCatalogueSchema.index({ normalizedBrandName: 1 });
medicineCatalogueSchema.index({ nameSearchTrigrams: 1 });
medicineCatalogueSchema.index({ "ingredients.normalizedIngredient": 1 });
medicineCatalogueSchema.index({ brandName: "text", matchText: "text" });

const medicineCatalogueResearchRequestSchema = new Schema(
  {
    requestKey: { type: String, required: true, unique: true, trim: true, maxlength: 200 },
    patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
    clinicOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    apexcareOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
    prescriptionDocumentId: { type: Schema.Types.ObjectId, ref: "PrescriptionDocument", required: true, index: true },
    medicationDraftId: { type: Schema.Types.ObjectId, ref: "MedicationDraft", required: true, index: true },
    medicationDraftItemId: { type: Schema.Types.ObjectId, required: true, index: true },
    medicationRecordId: { type: Schema.Types.ObjectId, ref: "MedicationRecord", index: true },
    requestedByUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    requestedName: { type: String, required: true, trim: true, maxlength: 160 },
    requestedStrength: { type: String, trim: true, maxlength: 80 },
    requestedDose: { type: String, trim: true, maxlength: 80 },
    requestedRoute: { type: String, trim: true, maxlength: 40 },
    requestedFrequency: { type: String, trim: true, maxlength: 80 },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    status: { type: String, enum: ["OPEN", "CLAIMED", "PENDING_APPROVAL", "PUBLISHED", "REJECTED", "CANCELLED"], default: "OPEN", index: true },
    assignedToUserId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    researchNotes: { type: String, trim: true, maxlength: 4000 },
    proposedProduct: {
      brandName: { type: String, trim: true, maxlength: 240 },
      manufacturerName: { type: String, trim: true, maxlength: 240 },
      dosageForm: { type: String, trim: true, maxlength: 80 },
      releaseType: { type: String, trim: true, maxlength: 80 },
      ingredients: { type: [{ ingredientName: { type: String, required: true, trim: true, maxlength: 140 }, strengthText: { type: String, trim: true, maxlength: 64 } }], default: [] },
    },
    evidenceSources: { type: [{ label: { type: String, required: true, trim: true, maxlength: 200 }, url: { type: String, trim: true, maxlength: 1000 }, notes: { type: String, trim: true, maxlength: 1000 } }], default: [] },
    researchedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    researchedAt: Date,
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: Date,
    publishedCatalogueId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogue" },
    rejectionReason: { type: String, trim: true, maxlength: 1000 },
    cancelledByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    cancelledAt: Date,
    cancellationReason: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);
medicineCatalogueResearchRequestSchema.index({ apexcareOrganizationId: 1, status: 1, createdAt: 1 });
medicineCatalogueResearchRequestSchema.index({ clinicOrganizationId: 1, patientId: 1, createdAt: -1 });

const medicationRecordSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    prescriptionDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "PrescriptionDocument",
      required: true,
      index: true,
    },
    medicationDraftId: {
      type: Schema.Types.ObjectId,
      ref: "MedicationDraft",
      required: true,
      index: true,
    },
    medicationDraftItemId: { type: Schema.Types.ObjectId, index: true },
    name: { type: String, required: true, trim: true, maxlength: 160 },
    strength: { type: String, trim: true, maxlength: 80 },
    dose: { type: String, trim: true, maxlength: 80 },
    route: { type: String, trim: true, maxlength: 40 },
    frequency: { type: String, trim: true, maxlength: 80 },
    duration: { type: String, trim: true, maxlength: 80 },
    instructions: { type: String, trim: true, maxlength: 500 },
    status: {
      type: String,
      enum: ["ACTIVE", "DISCONTINUED"],
      default: "ACTIVE",
      index: true,
    },
    startedAt: { type: Date, required: true, default: Date.now },
    discontinuedAt: { type: Date },
    discontinuedReason: { type: String, trim: true, maxlength: 1000 },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    updatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    medicationKey: { type: String, required: true, trim: true, maxlength: 300 },
    catalogueMatch: {
      status: { type: String, enum: ["NOT_MATCHED", "PENDING_CONFIRMATION", "CONFIRMED", "REJECTED"], default: "NOT_MATCHED", index: true },
      medicineCatalogueId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogue" },
      sourceId: { type: String, trim: true, maxlength: 80 },
      brandName: { type: String, trim: true, maxlength: 240 },
      dosageForm: { type: String, trim: true, maxlength: 80 },
      releaseType: { type: String, trim: true, maxlength: 80 },
      ingredients: { type: [medicineCatalogueIngredientSchema], default: [] },
      confirmationSource: { type: String, enum: ["SYSTEM_AUTO_MATCH", "CLINICIAN"] },
      confirmedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
      confirmedAt: Date,
      confirmationNote: { type: String, trim: true, maxlength: 500 },
      identityWarnings: { type: [String], default: [] },
    },
  },
  { timestamps: true },
);
medicationRecordSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  status: 1,
  createdAt: -1,
});
medicationRecordSchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  status: 1,
  createdAt: -1,
});
medicationRecordSchema.index(
  { patientId: 1, medicationKey: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "ACTIVE" } },
);

const medicationHistorySchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    medicationRecordId: {
      type: Schema.Types.ObjectId,
      ref: "MedicationRecord",
      required: true,
      index: true,
    },
    prescriptionDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "PrescriptionDocument",
      required: true,
      index: true,
    },
    medicationDraftId: {
      type: Schema.Types.ObjectId,
      ref: "MedicationDraft",
      required: true,
      index: true,
    },
    version: { type: Number, required: true, min: 1 },
    action: {
      type: String,
      enum: ["CREATED", "UPDATED", "DISCONTINUED", "CATALOGUE_MATCH_CONFIRMED", "CATALOGUE_MATCH_AUTO_CONFIRMED", "CATALOGUE_MATCH_REJECTED"],
      required: true,
    },
    snapshot: {
      name: { type: String, required: true, trim: true, maxlength: 160 },
      strength: { type: String, trim: true, maxlength: 80 },
      dose: { type: String, trim: true, maxlength: 80 },
      route: { type: String, trim: true, maxlength: 40 },
      frequency: { type: String, trim: true, maxlength: 80 },
      duration: { type: String, trim: true, maxlength: 80 },
      instructions: { type: String, trim: true, maxlength: 500 },
      status: {
        type: String,
        enum: ["ACTIVE", "DISCONTINUED"],
        required: true,
      },
      catalogueMatch: {
        status: { type: String, enum: ["NOT_MATCHED", "PENDING_CONFIRMATION", "CONFIRMED", "REJECTED"] },
        medicineCatalogueId: { type: Schema.Types.ObjectId, ref: "MedicineCatalogue" },
        brandName: { type: String, trim: true, maxlength: 240 },
        dosageForm: { type: String, trim: true, maxlength: 80 },
        releaseType: { type: String, trim: true, maxlength: 80 },
        ingredients: { type: [medicineCatalogueIngredientSchema], default: [] },
        identityWarnings: { type: [String], default: [] },
      },
    },
    reason: { type: String, trim: true, maxlength: 1000 },
    changedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    changedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);
medicationHistorySchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  changedAt: -1,
});
medicationHistorySchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  changedAt: -1,
});
medicationHistorySchema.index(
  { medicationRecordId: 1, version: 1 },
  { unique: true },
);

const medicationReconciliationSchema = new Schema({
  patientId: { type: Schema.Types.ObjectId, ref: "Patient", required: true, index: true },
  clinicOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
  apexcareOrganizationId: { type: Schema.Types.ObjectId, ref: "Organization", required: true, index: true },
  prescriptionDocumentId: { type: Schema.Types.ObjectId, ref: "PrescriptionDocument", required: true, index: true },
  prescriptionUploadVersion: { type: Number, required: true, min: 1 },
  medicationDraftId: { type: Schema.Types.ObjectId, ref: "MedicationDraft", required: true, index: true },
  medicationDraftAnalysisVersion: { type: Number, required: true, min: 1 },
  generalHistoryId: { type: Schema.Types.ObjectId, ref: "ApexCareGeneralHistory", required: true, index: true },
  generalHistoryUpdatedAt: { type: Date, required: true },
  sourceFingerprint: { type: String, required: true, trim: true, maxlength: 64 },
  status: { type: String, enum: ["NO_DISCREPANCY_DETECTED", "INSUFFICIENT_INFORMATION", "REQUIRES_CLINICIAN_REVIEW", "REVIEWED", "OUTDATED"], required: true, index: true },
  allergySnapshot: {
    status: { type: String, enum: ["KNOWN_ALLERGY", "NO_KNOWN_ALLERGIES_REPORTED", "UNKNOWN", "NOT_ASSESSED"], required: true },
    entries: [{ substance: String, reactionType: String, reaction: String, severity: String, source: String, verificationStatus: String }],
    interpretation: { type: String, required: true, trim: true, maxlength: 500 },
  },
  discrepancies: [{
    type: { type: String, enum: ["MATCHED", "DOSE_DIFFERENCE", "DIRECTIONS_DIFFERENCE", "MEDICATION_MISSING", "PATIENT_REPORTED_STOPPED", "HISTORY_ONLY", "UNLISTED_CURRENT_MEDICATION", "POSSIBLE_DUPLICATE", "INSUFFICIENT_INFORMATION", "PRODUCT_IDENTITY_DIFFERENCE"], required: true },
    severity: { type: String, enum: ["INFO", "REVIEW", "CLINICIAN_REVIEW"], required: true },
    prescribedMedication: { type: Schema.Types.Mixed },
    reportedMedication: { type: Schema.Types.Mixed },
    reportedMedications: { type: [Schema.Types.Mixed], default: undefined },
    status: { type: String, enum: ["OPEN", "RESOLVED", "NOT_A_DISCREPANCY", "NEEDS_PATIENT_CLARIFICATION", "NOT_REQUIRED"], required: true, default: "OPEN" },
    message: { type: String, required: true, trim: true, maxlength: 500 },
    clinicianDecision: { type: String, enum: ["CONFIRMED_DISCREPANCY", "NOT_A_DISCREPANCY", "PATIENT_CLARIFICATION_REQUIRED", "CLINIC_ACTION_RECORDED"] },
    clinicianNote: { type: String, trim: true, maxlength: 1000 },
    decidedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    decidedAt: Date,
    decisionEvents: [{
      decisionId: { type: String, trim: true, maxlength: 100 },
      decision: { type: String, enum: ["CONFIRMED_DISCREPANCY", "NOT_A_DISCREPANCY", "PATIENT_CLARIFICATION_REQUIRED", "CLINIC_ACTION_RECORDED"], required: true },
      note: { type: String, required: true, trim: true, maxlength: 1000 },
      actorUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
      createdAt: { type: Date, required: true, default: Date.now },
    }],
  }],
  summary: { type: String, required: true, trim: true, maxlength: 1200 },
  reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
  reviewedAt: Date,
  generatedAt: { type: Date, required: true, default: Date.now },
  version: { type: Number, required: true, min: 1, default: 1 },
}, { timestamps: true });
medicationReconciliationSchema.index({ clinicOrganizationId: 1, sourceFingerprint: 1 }, { unique: true });
medicationReconciliationSchema.index({ clinicOrganizationId: 1, patientId: 1, version: 1 }, { unique: true });
medicationReconciliationSchema.index({ clinicOrganizationId: 1, patientId: 1, createdAt: -1 });
medicationReconciliationSchema.index({ clinicOrganizationId: 1, status: 1, createdAt: -1 });

const dietitianAssessmentSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    dietitianUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    apexCareEnrollmentId: {
      type: Schema.Types.ObjectId,
      ref: "ApexCareEnrollment",
    },
    remarks: { type: String, required: true, trim: true, maxlength: 5000 },
    assessmentData: { type: Schema.Types.Mixed },
    completedAt: { type: Date, required: true, default: Date.now },
  },
  { timestamps: true },
);
dietitianAssessmentSchema.index({
  apexcareOrganizationId: 1,
  patientId: 1,
  completedAt: -1,
});
dietitianAssessmentSchema.index(
  { apexCareEnrollmentId: 1 },
  { unique: true, sparse: true },
);

const diagnosisSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    condition: {
      type: String,
      enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
      required: true,
    },
    status: {
      type: String,
      enum: ["CONFIRMED", "INACTIVE"],
      default: "CONFIRMED",
      index: true,
    },
    diagnosedAt: { type: Date, required: true },
    diagnosedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    source: { type: String, enum: ["CLINICIAN"], default: "CLINICIAN" },
    notes: { type: String, trim: true, maxlength: 2000 },
  },
  { timestamps: true },
);
diagnosisSchema.index({
  organizationId: 1,
  patientId: 1,
  condition: 1,
  status: 1,
});

const programConsentSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    program: { type: String, enum: ["APEXCARE_CHRONIC_CARE"], required: true },
    consentGiven: { type: Boolean, required: true },
    consentAt: { type: Date, required: true },
    method: {
      type: String,
      enum: ["VERBAL", "WRITTEN", "DIGITAL"],
      required: true,
    },
    recordedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    consentVersion: { type: String, required: true, trim: true, maxlength: 40 },
    communicationConsent: { type: Boolean, required: true },
    withdrawnAt: Date,
  },
  { timestamps: true },
);
programConsentSchema.index({
  organizationId: 1,
  patientId: 1,
  program: 1,
  consentAt: -1,
});

const goalSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 180 },
    target: { type: String, trim: true, maxlength: 120 },
    unit: { type: String, trim: true, maxlength: 32 },
  },
  { _id: false },
);

const carePlanVersionTaskSnapshotSchema = new Schema(
  {
    type: { type: String, required: true, trim: true, maxlength: 40 },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    dueAt: { type: Date, required: true },
    status: { type: String, required: true, trim: true, maxlength: 40 },
  },
  { _id: false },
);

const carePlanVersionSnapshotSchema = new Schema(
  {
    version: { type: Number, required: true, min: 1 },
    summary: { type: String, trim: true, maxlength: 2000 },
    goals: { type: [goalSchema], default: [] },
    tasks: { type: [carePlanVersionTaskSnapshotSchema], default: [] },
    sourceDraftId: { type: Schema.Types.ObjectId, ref: "CarePlanDraft" },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    approvedAt: Date,
    capturedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: false },
);

const carePlanSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    condition: {
      type: String,
      enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
      required: true,
    },
    status: {
      type: String,
      enum: ["DRAFT", "ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"],
      default: "DRAFT",
      index: true,
    },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    summary: { type: String, trim: true, maxlength: 2000 },
    goals: { type: [goalSchema], default: [] },
    version: { type: Number, default: 1, min: 1 },
    sourceDraftId: { type: Schema.Types.ObjectId, ref: "CarePlanDraft" },
    versionHistory: { type: [carePlanVersionSnapshotSchema], default: [] },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    approvedAt: Date,
    lastAdjustedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    lastAdjustedAt: Date,
  },
  { timestamps: true },
);
carePlanSchema.index({ organizationId: 1, patientId: 1, status: 1 });
carePlanSchema.index(
  { organizationId: 1, patientId: 1, condition: 1 },
  { unique: true, partialFilterExpression: { status: "ACTIVE" } },
);

const carePlanDraftGoalSchema = new Schema(
  {
    title: { type: String, required: true, trim: true, maxlength: 180 },
    target: { type: String, trim: true, maxlength: 120 },
    unit: { type: String, trim: true, maxlength: 32 },
    rationale: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const carePlanDraftTaskSchema = new Schema(
  {
    type: {
      type: String,
      enum: [
        "OPD_VISIT",
        "VITALS",
        "LAB",
        "MEDICATION",
        "DIETITIAN_SESSION",
        "FOLLOW_UP",
      ],
      required: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    dueDay: { type: Number, required: true, min: 0, max: 90 },
    rationale: { type: String, trim: true, maxlength: 500 },
  },
  { _id: false },
);

const carePlanReviewCallbackAttemptSchema = new Schema(
  {
    attemptedAt: { type: Date, required: true, default: Date.now },
    attemptedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    outcome: {
      type: String,
      enum: [
        "REACHED",
        "NO_ANSWER",
        "LEFT_MESSAGE",
        "RETRY_SCHEDULED",
        "ESCALATED",
      ],
      required: true,
    },
    notes: { type: String, trim: true, maxlength: 1000 },
    nextAction: { type: String, trim: true, maxlength: 500 },
    nextActionDueAt: Date,
  },
  { _id: false },
);

const carePlanDraftSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    condition: { type: String, enum: ["HYPERTENSION"], required: true },
    status: {
      type: String,
      enum: [
        "CLINICIAN_REVIEW",
        "GENERATED",
        "APPROVED",
        "REJECTED",
        "EXPIRED",
      ],
      default: "CLINICIAN_REVIEW",
      index: true,
    },
    draftType: {
      type: String,
      enum: ["INITIAL", "AMENDMENT"],
      default: "INITIAL",
      index: true,
    },
    basedOnCarePlanId: { type: Schema.Types.ObjectId, ref: "CarePlan" },
    basedOnVersion: { type: Number, min: 1 },
    sourceDietitianAssessmentId: {
      type: Schema.Types.ObjectId,
      ref: "DietitianAssessment",
    },
    sourceOpdVisitId: { type: Schema.Types.ObjectId, ref: "OpdVisit" },
    changeSummary: { type: String, trim: true, maxlength: 1000 },
    generatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    approvedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    approvedAt: Date,
    clinicianNotifiedAt: Date,
    clinicianReviewDueAt: { type: Date, index: true },
    fallbackEligibleAt: { type: Date, index: true },
    reviewCallbackStatus: {
      type: String,
      enum: ["OPEN", "RETRY", "ESCALATED", "CLOSED"],
      index: true,
    },
    reviewCallbackCreatedAt: Date,
    reviewCallbackAttempts: {
      type: [carePlanReviewCallbackAttemptSchema],
      default: [],
    },
    fallbackApprovedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    fallbackApprovedAt: Date,
    rejectedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    rejectedAt: Date,
    rejectionReason: { type: String, trim: true, maxlength: 1000 },
    coordinatorRevisionPlan: { type: Schema.Types.Mixed },
    coordinatorRevisionNotes: { type: String, trim: true, maxlength: 2000 },
    source: { type: String, enum: ["AI", "RULES"], required: true },
    provider: { type: String, trim: true, maxlength: 80 },
    model: { type: String, trim: true, maxlength: 120 },
    inputSnapshot: { type: Schema.Types.Mixed, required: true },
    plan: {
      summary: { type: String, required: true, trim: true, maxlength: 2000 },
      goals: { type: [carePlanDraftGoalSchema], default: [] },
      tasks: { type: [carePlanDraftTaskSchema], default: [] },
      clinicalInterventionNeeded: { type: Boolean, required: true },
      confidence: { type: Number, required: true, min: 0, max: 1 },
      safetyNotes: { type: [String], default: [] },
    },
  },
  { timestamps: true },
);
carePlanDraftSchema.index({ organizationId: 1, patientId: 1, createdAt: -1 });
carePlanDraftSchema.index(
  { organizationId: 1, patientId: 1, condition: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "CLINICIAN_REVIEW" } },
);

const nutritionPlanSchema = new Schema(
  {
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    enrollmentId: {
      type: Schema.Types.ObjectId,
      ref: "ApexCareEnrollment",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: { type: Schema.Types.ObjectId, ref: "CarePlan", index: true },
    sourceDietitianAssessmentId: {
      type: Schema.Types.ObjectId,
      ref: "DietitianAssessment",
      required: true,
    },
    referredByCaseId: { type: Schema.Types.ObjectId, ref: "ServiceCase" },
    version: { type: Number, required: true, min: 1 },
    status: {
      type: String,
      enum: ["READY", "ACTIVE", "SUPERSEDED"],
      required: true,
      default: "READY",
      index: true,
    },
    reviewReason: {
      type: String,
      enum: ["ROUTINE_90_DAY", "CLINICIAN_REFERRAL"],
      required: true,
      default: "ROUTINE_90_DAY",
    },
    summary: { type: String, required: true, trim: true, maxlength: 5000 },
    dietaryPattern: { type: String, trim: true, maxlength: 1500 },
    foodPreferences: { type: String, trim: true, maxlength: 1000 },
    allergiesOrIntolerances: { type: String, trim: true, maxlength: 1000 },
    activityLevel: { type: String, trim: true, maxlength: 1000 },
    nutritionGoals: { type: String, trim: true, maxlength: 1500 },
    createdByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    createdAt: { type: Date, required: true, default: Date.now },
    nextReviewAt: { type: Date, required: true, index: true },
    reviewDueNotifiedAt: Date,
  },
  { timestamps: true },
);
nutritionPlanSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  status: 1,
  createdAt: -1,
});
nutritionPlanSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  nextReviewAt: 1,
});

const careProtocolMilestoneDefinitionSchema = new Schema(
  {
    key: { type: String, required: true, trim: true, maxlength: 80 },
    label: { type: String, required: true, trim: true, maxlength: 180 },
    offsetDays: { type: Number, min: 0, max: 3650, default: 0 },
    sequence: { type: Number, required: true, min: 1, default: 1 },
    reviewRequired: { type: Boolean, default: false },
  },
  { _id: false },
);

const careProtocolSchema = new Schema(
  {
    protocolKey: { type: String, required: true, trim: true, maxlength: 80 },
    version: { type: String, required: true, trim: true, maxlength: 40 },
    condition: {
      type: String,
      enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
      required: true,
      index: true,
    },
    status: {
      type: String,
      enum: ["ACTIVE", "INACTIVE"],
      default: "ACTIVE",
      index: true,
    },
    jurisdiction: { type: String, trim: true, maxlength: 80, default: "IN" },
    durationDays: { type: Number, required: true, min: 0, max: 3650 },
    milestones: { type: [careProtocolMilestoneDefinitionSchema], default: [] },
    sourceDocument: { type: String, trim: true, maxlength: 500 },
    clinicalGuidance: { type: String, trim: true, maxlength: 12000, default: '' },
  },
  { timestamps: true },
);
careProtocolSchema.index({ protocolKey: 1, version: 1 }, { unique: true });
careProtocolSchema.index(
  { condition: 1, jurisdiction: 1, status: 1 },
  { unique: true, partialFilterExpression: { status: "ACTIVE" } },
);

const careTaskSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlan",
      required: true,
      index: true,
    },
    executionId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanExecution",
      index: true,
    },
    milestoneId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanMilestone",
      index: true,
    },
    // A FOLLOW_UP generated from a clinical signal remains linked to both its care plan and signal.
    clinicalSignalId: {
      type: Schema.Types.ObjectId,
      ref: "ClinicalSignal",
      index: true,
    },
    assignedCoordinatorUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    claimedAt: Date,
    coordinatorOutcome: {
      type: String,
      enum: [
        "REACHED",
        "NO_ANSWER",
        "APPOINTMENT_SCHEDULED",
        "PATIENT_DECLINED",
        "ESCALATED",
        "OTHER",
      ],
    },
    coordinatorOutcomeNotes: { type: String, trim: true, maxlength: 1000 },
    coordinatorOutcomeAt: Date,
    coordinatorOutcomeByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    taskKey: { type: String, trim: true, maxlength: 220 },
    planVersion: { type: Number, min: 1, default: 1 },
    type: {
      type: String,
      enum: [
        "OPD_VISIT",
        "VITALS",
        "LAB",
        "MEDICATION",
        "DIETITIAN_SESSION",
        "FOLLOW_UP",
      ],
      required: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    dueAt: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: ["PENDING", "COMPLETED", "SKIPPED", "OVERDUE"],
      default: "PENDING",
      index: true,
    },
    completedAt: Date,
    completedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    completedByPatientIdentityId: { type: Schema.Types.ObjectId, ref: "PatientPortalIdentity" },
    contactStatus: {
      type: String,
      enum: ["NOT_CONTACTED", "CONTACTED", "UNANSWERED", "MESSAGE_QUEUED"],
      default: "NOT_CONTACTED",
      index: true,
    },
    lastContactedAt: Date,
    lastContactedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    contactNotes: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);
careTaskSchema.index({ organizationId: 1, status: 1, dueAt: 1 });
careTaskSchema.index({
  organizationId: 1,
  patientId: 1,
  executionId: 1,
  status: 1,
  dueAt: 1,
});
careTaskSchema.index(
  { executionId: 1, taskKey: 1 },
  {
    unique: true,
    partialFilterExpression: {
      executionId: { $exists: true },
      taskKey: { $exists: true },
    },
  },
);
careTaskSchema.index(
  { organizationId: 1, clinicalSignalId: 1 },
  {
    unique: true,
    partialFilterExpression: { clinicalSignalId: { $exists: true } },
  },
);

const carePlanExecutionSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlan",
      required: true,
      index: true,
    },
    condition: {
      type: String,
      enum: ["HYPERTENSION", "TYPE_2_DIABETES", "DYSLIPIDEMIA", "PCOS"],
      required: true,
    },
    protocolKey: { type: String, trim: true, maxlength: 80, index: true },
    protocolVersion: { type: String, trim: true, maxlength: 40 },
    status: {
      type: String,
      enum: ["ACTIVE", "PAUSED", "COMPLETED", "CANCELLED"],
      default: "ACTIVE",
      index: true,
    },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    activationKey: { type: String, required: true, trim: true, maxlength: 200 },
  },
  { timestamps: true },
);
carePlanExecutionSchema.index(
  { organizationId: 1, patientId: 1, carePlanId: 1 },
  { unique: true },
);
carePlanExecutionSchema.index({
  organizationId: 1,
  patientId: 1,
  status: 1,
  startDate: -1,
});
carePlanExecutionSchema.index({ activationKey: 1 }, { unique: true });

const carePlanMilestoneSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlan",
      required: true,
      index: true,
    },
    executionId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanExecution",
      required: true,
      index: true,
    },
    key: { type: String, required: true, trim: true, maxlength: 80 },
    offsetDays: { type: Number, min: 0, max: 3650, default: 0 },
    day: { type: Number, required: true, min: 0, max: 3650 },
    dueAt: { type: Date, required: true, index: true },
    status: {
      type: String,
      enum: [
        "PLANNED",
        "DUE",
        "COMPLETED",
        "COMPLETED_EARLY",
        "SKIPPED",
        "CANCELLED",
      ],
      default: "PLANNED",
      index: true,
    },
    reviewRequired: { type: Boolean, default: false, index: true },
    completedAt: Date,
    completedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true },
);
carePlanMilestoneSchema.index({ executionId: 1, key: 1 }, { unique: true });
carePlanMilestoneSchema.index({
  organizationId: 1,
  patientId: 1,
  status: 1,
  dueAt: 1,
});
carePlanMilestoneSchema.index({
  organizationId: 1,
  executionId: 1,
  status: 1,
  dueAt: 1,
});

const outboxEventSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    eventKey: { type: String, required: true, trim: true, maxlength: 300 },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    aggregateType: { type: String, required: true, trim: true, maxlength: 80 },
    aggregateId: { type: Schema.Types.ObjectId, required: true, index: true },
    payload: { type: Schema.Types.Mixed, required: true },
    status: {
      type: String,
      enum: ["PENDING", "PROCESSING", "PUBLISHED", "FAILED"],
      default: "PENDING",
      index: true,
    },
    attempts: { type: Number, required: true, min: 0, default: 0 },
    availableAt: { type: Date, required: true, default: Date.now, index: true },
    processingStartedAt: { type: Date, index: true },
    publishedAt: Date,
    lastError: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);
outboxEventSchema.index({ organizationId: 1, eventKey: 1 }, { unique: true });
outboxEventSchema.index({ status: 1, availableAt: 1, createdAt: 1 });
outboxEventSchema.index({ organizationId: 1, status: 1, createdAt: -1 });

const patientCommunicationSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlan",
      index: true,
    },
    taskId: { type: Schema.Types.ObjectId, ref: "CareTask", index: true },
    purpose: {
      type: String,
      enum: [
        "CARE_PLAN_ACTIVATION",
        "CARE_TASK_REMINDER",
        "PATIENT_REVIEW_REMINDER",
        "MEDICATION_DOCUMENT_REQUEST",
      ],
      required: true,
      default: "CARE_PLAN_ACTIVATION",
      index: true,
    },
    channel: { type: String, enum: ["WHATSAPP", "APP"], required: true },
    language: { type: String, required: true, trim: true, maxlength: 20 },
    message: { type: String, required: true, trim: true, maxlength: 4000 },
    status: {
      type: String,
      enum: ["PENDING", "READY", "QUEUED", "ACCEPTED", "SENT", "DELIVERED", "READ", "FAILED", "CANCELLED"],
      default: "PENDING",
      index: true,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },
    sentByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    sentAt: Date,
    providerMessageId: { type: String, trim: true, maxlength: 160, index: true },
    templateName: { type: String, trim: true, maxlength: 100 },
    attemptCount: { type: Number, min: 0, default: 0 },
    deliveredAt: Date,
    readAt: Date,
    failedAt: Date,
    providerErrorCode: { type: String, trim: true, maxlength: 80 },
    failureReason: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);
const whatsappWebhookEventSchema = new Schema({
  eventKey: { type: String, required: true, unique: true, trim: true, maxlength: 300 },
  eventType: { type: String, enum: ["INBOUND", "STATUS"], required: true, index: true },
  providerMessageId: { type: String, required: true, trim: true, maxlength: 160, index: true },
  status: { type: String, trim: true, maxlength: 30 },
  from: { type: String, trim: true, maxlength: 25 },
  text: { type: String, trim: true, maxlength: 4000 },
  mediaId: { type: String, trim: true, maxlength: 200 },
  mediaMimeType: { type: String, trim: true, maxlength: 100 },
  mediaCaption: { type: String, trim: true, maxlength: 1000 },
  mediaFileName: { type: String, trim: true, maxlength: 255 },
  timestamp: Date,
  errorCode: { type: String, trim: true, maxlength: 80 },
  processedAt: Date,
}, { timestamps: true });
const whatsappInboundMessageSchema = new Schema({
  organizationId: { type: Schema.Types.ObjectId, ref: "Organization", index: true },
  patientId: { type: Schema.Types.ObjectId, ref: "Patient", index: true },
  from: { type: String, required: true, trim: true, maxlength: 25 },
  providerMessageId: { type: String, required: true, unique: true, trim: true, maxlength: 160 },
  text: { type: String, trim: true, maxlength: 4000 },
  receivedAt: { type: Date, required: true },
  matchStatus: { type: String, enum: ["MATCHED", "UNMATCHED", "AMBIGUOUS"], required: true },
  isOptOut: { type: Boolean, default: false },
}, { timestamps: true });
const whatsappOptOutSchema = new Schema({
  phone: { type: String, required: true, unique: true, trim: true, maxlength: 25 },
  providerMessageId: { type: String, required: true, trim: true, maxlength: 160 },
  optedOutAt: { type: Date, required: true },
}, { timestamps: true });
patientCommunicationSchema.index(
  { organizationId: 1, idempotencyKey: 1 },
  { unique: true },
);
patientCommunicationSchema.index({
  organizationId: 1,
  patientId: 1,
  createdAt: -1,
});
patientCommunicationSchema.index(
  { organizationId: 1, taskId: 1, purpose: 1, channel: 1 },
  {
    unique: true,
    partialFilterExpression: {
      taskId: { $exists: true },
      purpose: "CARE_TASK_REMINDER",
    },
    name: "uniq_task_reminder_per_channel",
  },
);

const subscriptionSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      unique: true,
    },
    planCode: { type: String, required: true, trim: true },
    status: {
      type: String,
      enum: ["TRIAL", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELLED"],
      required: true,
    },
    activePatientLimit: { type: Number, required: true, min: 1 },
    activeStaffLimit: { type: Number, min: 1 },
    activePatientCount: { type: Number, required: true, min: 0, default: 0 },
    currentPeriodStart: { type: Date, required: true },
    currentPeriodEnd: { type: Date, required: true },
    billingInterval: { type: String, enum: ["MONTHLY"], default: "MONTHLY" },
  },
  { timestamps: true },
);

const platformAuditSchema = new Schema(
  {
    actorUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    action: {
      type: String,
      required: true,
      trim: true,
      maxlength: 100,
      index: true,
    },
    targetType: {
      type: String,
      required: true,
      enum: ["ORGANIZATION", "USER", "SUBSCRIPTION", "SETTINGS", "CARE_PROTOCOL", "SUPPORT_TICKET"],
    },
    targetId: { type: String, required: true, trim: true, maxlength: 100 },
    summary: { type: String, required: true, trim: true, maxlength: 500 },
    changes: { type: Schema.Types.Mixed },
  },
  { timestamps: true },
);
platformAuditSchema.index({ createdAt: -1 });



const aiAnalysisSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    requestedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    requestedByPatientIdentityId: {
      type: Schema.Types.ObjectId,
      ref: "PatientPortalIdentity",
      index: true,
    },
    agentType: {
      type: String,
      enum: [
        "CLINICAL",
        "COORDINATION",
        "PATIENT_ENGAGEMENT_LIFESTYLE",
      ],
      required: true,
      index: true,
    },
    triggerType: {
      type: String,
      enum: ["USER_REQUEST", "EVENT", "SCHEDULED"],
      required: true,
    },
    triggerEvent: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
    },
    idempotencyKey: {
      type: String,
      required: true,
      trim: true,
      maxlength: 180,
    },
    processingToken: { type: String, trim: true, maxlength: 80 },
    status: {
      type: String,
      enum: ["PROCESSING", "COMPLETED", "FAILED"],
      required: true,
      default: "PROCESSING",
      index: true,
    },
    provider: { type: String, trim: true, maxlength: 80 },
    model: { type: String, trim: true, maxlength: 160 },
    orchestratorVersion: { type: String, trim: true, maxlength: 80 },
    promptVersion: { type: String, trim: true, maxlength: 80 },
    result: { type: Schema.Types.Mixed },
    safeErrorCode: { type: String, trim: true, maxlength: 100 },
    startedAt: { type: Date, required: true, default: Date.now },
    completedAt: Date,
  },
  { timestamps: true },
);

aiAnalysisSchema.index(
  { organizationId: 1, idempotencyKey: 1 },
  { unique: true },
);

aiAnalysisSchema.index({
  organizationId: 1,
  patientId: 1,
  createdAt: -1,
});

const authAuditSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", index: true },
    identifierMasked: { type: String, trim: true, maxlength: 254 },
    identityType: { type: String, enum: ['USER', 'PATIENT'], default: 'USER' },
    roles: [{ type: String, enum: roles }],
    event: { type: String, enum: ["LOGIN_SUCCESS", "LOGIN_FAILURE"], required: true, index: true },
    outcome: { type: String, enum: ["SUCCESS", "FAILURE"], required: true },
    reasonCode: { type: String, trim: true, maxlength: 80 },
    ipAddress: { type: String, trim: true, maxlength: 64 },
    userAgent: { type: String, trim: true, maxlength: 300 },
  },
  { timestamps: true },
);
authAuditSchema.index({ createdAt: -1 });

const supportTicketSchema = new Schema(
  {
    ticketNumber: { type: String, required: true, unique: true, trim: true, maxlength: 40 },
    reporterUserId: { type: Schema.Types.ObjectId, ref: "User", required: true, index: true },
    organizationId: { type: Schema.Types.ObjectId, ref: "Organization", index: true },
    reporterRole: { type: String, required: true, trim: true, maxlength: 60 },
    category: { type: String, enum: ["APPLICATION_BUG", "AUTHENTICATION", "PATIENT_REGISTRATION", "CLINICAL_WORKFLOW", "LAB_REPORT", "NOTIFICATIONS", "FEATURE_REQUEST", "OTHER"], required: true },
    subject: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, required: true, trim: true, maxlength: 5000 },
    status: { type: String, enum: ["OPEN", "IN_PROGRESS", "RESOLVED", "CLOSED"], default: "OPEN", index: true },
    priority: { type: String, enum: ["LOW", "NORMAL", "HIGH", "URGENT"], default: "NORMAL", index: true },
    assignedToUserId: { type: Schema.Types.ObjectId, ref: "User" },
    messages: [{
      authorUserId: { type: Schema.Types.ObjectId, ref: "User", required: true },
      authorRole: { type: String, required: true, trim: true, maxlength: 60 },
      body: { type: String, required: true, trim: true, maxlength: 5000 },
      internalNote: { type: Boolean, default: false },
      createdAt: { type: Date, default: Date.now },
    }],
    lastActivityAt: { type: Date, default: Date.now, index: true },
  },
  { timestamps: true },
);
supportTicketSchema.index({ status: 1, lastActivityAt: -1 });
supportTicketSchema.index({ reporterUserId: 1, createdAt: -1 });

const platformSettingsSchema = new Schema(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      trim: true,
      maxlength: 100,
    },
    value: { type: Schema.Types.Mixed, required: true },
    updatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
  },
  { timestamps: true },
);

const subscriptionPlanSchema = new Schema(
  {
    code: {
      type: String,
      required: true,
      unique: true,
      uppercase: true,
      trim: true,
      maxlength: 80,
    },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    activePatientLimit: { type: Number, required: true, min: 1 },
    activeStaffLimit: { type: Number, required: true, min: 1 },
    active: { type: Boolean, default: true, index: true },
  },
  { timestamps: true },
);

const patientReviewQuestionSchema = new Schema(
  {
    questionId: { type: String, required: true, trim: true, maxlength: 80 },
    topic: {
      type: String,
      enum: [
        "MEDICATION_ADHERENCE",
        "DIET_ADHERENCE",
        "LIFESTYLE_ADHERENCE",
        "LIFESTYLE",
        "LABS",
        "SYMPTOMS",
        "CARE_PLAN",
        "PATIENT_CONCERNS",
        "HOME_BP",
        "FOLLOW_UP",
      ],
      required: true,
    },
    question: { type: String, required: true, trim: true, maxlength: 300 },
    answer: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const patientReviewAdherenceSnapshotSchema = new Schema(
  {
    periodStartAt: { type: Date, required: true },
    periodEndAt: { type: Date, required: true },
    totalDueTasks: { type: Number, required: true, min: 0 },
    completedTasks: { type: Number, required: true, min: 0 },
    skippedTasks: { type: Number, required: true, min: 0 },
    overdueTasks: { type: Number, required: true, min: 0 },
    pendingTasks: { type: Number, required: true, min: 0 },
    completionRate: { type: Number, required: true, min: 0, max: 1 },
    actionedRate: { type: Number, required: true, min: 0, max: 1 },
    byType: { type: Schema.Types.Mixed, required: true, default: {} },
    generatedAt: { type: Date, required: true },
  },
  { _id: false },
);

const patientReviewAnswerSchema = new Schema(
  {
    questionId: { type: String, required: true, trim: true, maxlength: 80 },
    topic: { type: String, required: true, trim: true, maxlength: 80 },
    question: { type: String, required: true, trim: true, maxlength: 300 },
    answer: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const patientReviewSummarySchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    reviewId: {
      type: Schema.Types.ObjectId,
      ref: "PatientReview",
      required: true,
      index: true,
    },
    executionId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanExecution",
      required: true,
      index: true,
    },
    milestoneId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanMilestone",
      required: true,
      index: true,
    },
    summaryKey: { type: String, required: true, trim: true, maxlength: 220 },
    version: { type: Number, required: true, min: 1, default: 1 },
    language: {
      type: String,
      required: true,
      trim: true,
      maxlength: 20,
      default: "en",
    },
    status: {
      type: String,
      enum: ["GENERATING", "COMPLETED", "FAILED"],
      required: true,
      default: "GENERATING",
      index: true,
    },
    clinicianSummary: { type: String, trim: true, maxlength: 12000 },
    patientSummary: { type: String, trim: true, maxlength: 12000 },
    suggestedActions: { type: [String], default: [] },
    clinicianReviewRequired: { type: Boolean, default: true },
    provider: { type: String, trim: true, maxlength: 80 },
    model: { type: String, trim: true, maxlength: 160 },
    generatedAt: Date,
    generationStartedAt: Date,
    attempts: { type: Number, min: 0, default: 0 },
    lastError: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true },
);
patientReviewSummarySchema.index(
  { organizationId: 1, summaryKey: 1 },
  { unique: true },
);
patientReviewSummarySchema.index(
  { organizationId: 1, patientId: 1, reviewId: 1, version: 1 },
  { unique: true },
);

const patientReviewSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    carePlanId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlan",
      required: true,
      index: true,
    },
    executionId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanExecution",
      required: true,
      index: true,
    },
    milestoneId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanMilestone",
      required: true,
      index: true,
    },
    opdVisitId: { type: Schema.Types.ObjectId, ref: "OpdVisit" },
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment" },
    reviewKey: { type: String, required: true, trim: true, maxlength: 220 },
    status: {
      type: String,
      enum: ["OPEN", "IN_PROGRESS", "COMPLETED", "SKIPPED", "CANCELLED"],
      default: "OPEN",
      index: true,
    },
    dueAt: { type: Date, required: true, index: true },
    startedAt: Date,
    completedAt: Date,
    completedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    contactStatus: {
      type: String,
      enum: ["NOT_CONTACTED", "CONTACTED", "UNANSWERED", "MESSAGE_QUEUED"],
      default: "NOT_CONTACTED",
      index: true,
    },
    lastContactedAt: Date,
    lastContactedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    contactNotes: { type: String, trim: true, maxlength: 1000 },
    whatsappReplyDeadlineAt: Date,
    whatsappReplyReceivedAt: Date,
    whatsappReplyAppointmentAt: Date,
    whatsappNoReplyNotifiedAt: Date,
    reviewType: {
      type: String,
      enum: ["CLINIC_REVIEW", "LAB_ONLY"],
      default: "CLINIC_REVIEW",
      index: true,
    },
    coordinatorIntakeAt: Date,
    coordinatorIntakeByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    clinicianHandoffAt: Date,
    labDocumentId: { type: Schema.Types.ObjectId, ref: "LabDocument" },
    labOrderId: { type: Schema.Types.ObjectId, ref: "LabOrder" },
    workflowStage: {
      type: String,
      enum: [
        "CONTACT",
        "APPOINTMENT",
        "INTAKE",
        "CLINICIAN_OPD",
        "LAB_FOLLOWUP",
        "FINAL_HANDOFF",
        "COMPLETED",
      ],
    },
    clinicianDecisionPath: {
      type: String,
      enum: [
        "AI_MEDICATION_SUGGESTION",
        "APEXCARE_ESCALATION",
        "MY_ASSESSMENT",
      ],
    },
    clinicianFollowupAt: Date,
    questions: { type: [patientReviewQuestionSchema], default: [] },
    answers: { type: [patientReviewAnswerSchema], default: [] },
    vitalsRecordId: { type: Schema.Types.ObjectId, ref: "VitalRecord" },
    notes: { type: String, trim: true, maxlength: 3000 },
    adherenceSnapshot: { type: patientReviewAdherenceSnapshotSchema },
  },
  { timestamps: true },
);
patientReviewSchema.index(
  { organizationId: 1, reviewKey: 1 },
  { unique: true },
);
patientReviewSchema.index({
  organizationId: 1,
  patientId: 1,
  dueAt: 1,
  status: 1,
});
patientReviewSchema.index({
  organizationId: 1,
  reviewType: 1,
  clinicianHandoffAt: 1,
  status: 1,
});
patientReviewSchema.index({ executionId: 1, milestoneId: 1 }, { unique: true });
patientReviewSchema.index({ opdVisitId: 1 }, { unique: true, sparse: true });
patientReviewSchema.index({ appointmentId: 1 }, { unique: true, sparse: true });

const clinicalSignalSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    sourceType: {
      type: String,
      enum: ["LAB_INTERPRETATION", "ADHERENCE_REVIEW"],
      required: true,
      index: true,
    },
    sourceId: { type: Schema.Types.ObjectId, required: true, index: true },
    signalKey: { type: String, required: true, trim: true, maxlength: 300 },
    kind: {
      type: String,
      enum: [
        "URGENT_LAB",
        "ABNORMAL_LAB",
        "LOW_ADHERENCE",
        "REPEATED_MISSED_TASKS",
      ],
      required: true,
      index: true,
    },
    priority: {
      type: String,
      enum: ["HIGH", "MEDIUM", "LOW"],
      required: true,
      default: "MEDIUM",
      index: true,
    },
    status: {
      type: String,
      enum: ["OPEN", "REVIEWED", "ACTION_REQUIRED", "DISMISSED"],
      required: true,
      default: "OPEN",
      index: true,
    },
    summary: { type: String, required: true, trim: true, maxlength: 4000 },
    evidence: { type: Schema.Types.Mixed, required: true, default: {} },
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: Date,
    reviewNotes: { type: String, trim: true, maxlength: 2000 },
    actionTaskId: { type: Schema.Types.ObjectId, ref: "CareTask", index: true },
  },
  { timestamps: true },
);
clinicalSignalSchema.index(
  { organizationId: 1, signalKey: 1 },
  { unique: true },
);
clinicalSignalSchema.index({
  organizationId: 1,
  status: 1,
  priority: -1,
  createdAt: 1,
});
clinicalSignalSchema.index({
  organizationId: 1,
  patientId: 1,
  status: 1,
  createdAt: -1,
});

const apexCareExpertOpinionSchema = new Schema(
  {
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    labDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "LabDocument",
      required: true,
      index: true,
    },
    clinicalSignalId: {
      type: Schema.Types.ObjectId,
      ref: "ClinicalSignal",
      required: true,
      unique: true,
    },
    requestedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    requestedAt: { type: Date, required: true, default: Date.now },
    status: {
      type: String,
      enum: ["APEXCARE_REVIEW", "CLINICIAN_REVIEW", "CLOSED"],
      required: true,
      default: "APEXCARE_REVIEW",
      index: true,
    },
    assignedCoordinatorUserId: { type: Schema.Types.ObjectId, ref: "User" },
    verdict: { type: String, trim: true, maxlength: 3000 },
    recommendations: {
      type: [String],
      default: [],
      validate: [
        (items: unknown[]) => items.length <= 20,
        "Too many recommendations.",
      ],
    },
    returnedAt: Date,
    clinicianDecision: {
      type: String,
      enum: ["ACCEPTED", "MODIFIED", "DECLINED"],
    },
    clinicianDecisionNotes: { type: String, trim: true, maxlength: 3000 },
    clinicianReviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    clinicianReviewedAt: Date,
    carePlanDraftId: { type: Schema.Types.ObjectId, ref: "CarePlanDraft" },
  },
  { timestamps: true },
);
apexCareExpertOpinionSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  requestedAt: 1,
});
apexCareExpertOpinionSchema.index({
  clinicOrganizationId: 1,
  patientId: 1,
  status: 1,
  requestedAt: -1,
});

const coordinatorEscalationSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    executionId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanExecution",
      required: true,
      index: true,
    },
    reviewId: {
      type: Schema.Types.ObjectId,
      ref: "PatientReview",
      required: true,
      index: true,
    },
    milestoneId: {
      type: Schema.Types.ObjectId,
      ref: "CarePlanMilestone",
      required: true,
      index: true,
    },
    escalationKey: { type: String, required: true, trim: true, maxlength: 300 },
    reason: {
      type: String,
      enum: ["LOW_ADHERENCE", "REPEATED_MISSED_TASKS"],
      required: true,
      index: true,
    },
    priority: {
      type: String,
      enum: ["HIGH", "MEDIUM", "LOW"],
      required: true,
      default: "MEDIUM",
      index: true,
    },
    status: {
      type: String,
      enum: ["OPEN", "RESOLVED"],
      required: true,
      default: "OPEN",
      index: true,
    },
    evidence: { type: Schema.Types.Mixed, required: true, default: {} },
    openedAt: { type: Date, required: true, index: true },
    resolvedAt: Date,
    resolvedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    outcome: { type: String, trim: true, maxlength: 500 },
    resolutionNotes: { type: String, trim: true, maxlength: 2000 },
  },
  { timestamps: true },
);
coordinatorEscalationSchema.index(
  { organizationId: 1, escalationKey: 1 },
  { unique: true },
);
coordinatorEscalationSchema.index({
  organizationId: 1,
  status: 1,
  priority: -1,
  openedAt: 1,
});
coordinatorEscalationSchema.index({
  organizationId: 1,
  patientId: 1,
  status: 1,
});

const visitReviewAnswerSchema = new Schema(
  {
    questionId: {
      type: String,
      required: true,
      trim: true,
      maxlength: 80,
    },

    topic: {
      type: String,
      enum: [
        "MEDICATION_ADHERENCE",
        "HOME_BP",
        "SYMPTOMS",
        "LABS",
        "LIFESTYLE",
        "CARE_PLAN",
        "FOLLOW_UP",
      ],
      required: true,
    },

    question: {
      type: String,
      required: true,
      trim: true,
      maxlength: 300,
    },

    answer: {
      type: String,
      trim: true,
      maxlength: 1000,
    },
  },
  { _id: false },
);

const visitReviewSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },

    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },

    coordinatorUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },

    visitAt: {
      type: Date,
      required: true,
      index: true,
    },

    assistantRunAt: {
      type: Date,
      required: true,
    },

    answers: {
      type: [visitReviewAnswerSchema],
      default: [],
    },

    completedAt: {
      type: Date,
    },
  },
  { timestamps: true },
);

visitReviewSchema.index({
  organizationId: 1,
  patientId: 1,
  visitAt: -1,
});

const clinicalReviewCaseSchema = new Schema(
  {
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    prescriptionDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "PrescriptionDocument",
      required: true,
      index: true,
    },
    medicationDraftId: {
      type: Schema.Types.ObjectId,
      ref: "MedicationDraft",
      required: true,
      unique: true,
    },
    clinicClinicianId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    apexcareAssignedUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    reasonCode: {
      type: String,
      enum: [
        "AI_VERIFICATION_REQUIRED",
        "AI_DISCREPANCY",
        "AI_ANALYSIS_FAILURE",
        "AI_VERIFICATION_FAILURE",
        "OCR_REUPLOAD_VERIFICATION",
        "STAFF_REJECTED",
      ],
      required: true,
      index: true,
    },
    reason: { type: String, required: true, trim: true, maxlength: 1000 },
    reviewStage: { type: String, enum: ["PRESCRIPTION_VERIFICATION", "MEDICINE_IDENTITY_REVIEW"], default: "PRESCRIPTION_VERIFICATION", index: true },
    prescriptionVerifiedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    prescriptionVerifiedAt: Date,
    status: {
      type: String,
      enum: ["CLINICIAN_REVIEW", "APEXCARE_REVIEW", "APPROVED", "REJECTED"],
      default: "CLINICIAN_REVIEW",
      index: true,
    },
    decision: { type: String, enum: ["APPROVED", "REJECTED", "ESCALATED", "RETURNED_FOR_CORRECTION"] },
    decisionReason: { type: String, trim: true, maxlength: 1000 },
    clinicReviewDueAt: { type: Date, required: true, index: true },
    clinicReviewedAt: Date,
    apexcareEscalatedAt: Date,
    apexcareReviewedAt: Date,
    reviewedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    reviewedAt: Date,
  },
  { timestamps: true },
);
clinicalReviewCaseSchema.index({
  clinicOrganizationId: 1,
  clinicClinicianId: 1,
  status: 1,
  clinicReviewDueAt: 1,
});
clinicalReviewCaseSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  createdAt: -1,
});
clinicalReviewCaseSchema.index({
  apexcareOrganizationId: 1,
  apexcareAssignedUserId: 1,
  status: 1,
});

const clinicalReviewEventSchema = new Schema(
  {
    clinicalReviewCaseId: {
      type: Schema.Types.ObjectId,
      ref: "ClinicalReviewCase",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    eventType: {
      type: String,
      enum: ["OPENED", "ESCALATED", "CLAIMED", "DECISION", "PRESCRIPTION_VERIFIED", "IDENTITY_CONFIRMED", "CATALOGUE_RESEARCH_REQUESTED", "RETURNED_FOR_CORRECTION"],
      required: true,
    },
    fromStatus: {
      type: String,
      enum: ["CLINICIAN_REVIEW", "APEXCARE_REVIEW", "APPROVED", "REJECTED"],
    },
    toStatus: {
      type: String,
      enum: ["CLINICIAN_REVIEW", "APEXCARE_REVIEW", "APPROVED", "REJECTED"],
    },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User" },
    actorType: {
      type: String,
      enum: ["SYSTEM", "CLINICIAN", "APEXCARE_COORDINATOR", "APEXCARE_DOCTOR"],
      required: true,
    },
    decision: { type: String, enum: ["APPROVED", "REJECTED", "ESCALATED", "RETURNED_FOR_CORRECTION"] },
    reason: { type: String, trim: true, maxlength: 1000 },
    // Field-level before/after values for clinician corrections made during prescription approval.
    medicationEdits: [{
      index: { type: Number, min: 0 },
      before: { type: Schema.Types.Mixed },
      after: { type: Schema.Types.Mixed },
    }],
  },
  { timestamps: true },
);
clinicalReviewEventSchema.index({ clinicalReviewCaseId: 1, createdAt: 1 });

const serviceCaseSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    clinicOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    apexcareOrganizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    sourceOpdVisitId: {
      type: Schema.Types.ObjectId,
      ref: "OpdVisit",
      index: true,
    },
    requestedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    service: {
      type: String,
      enum: ["DIETITIAN", "ENDOCRINOLOGY"],
      required: true,
    },
    status: {
      type: String,
      enum: ["REQUESTED", "ASSIGNED", "SCHEDULED", "COMPLETED", "CANCELLED"],
      default: "REQUESTED",
      index: true,
    },
    assignedApexcareUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    reason: { type: String, trim: true, maxlength: 1000, required: true },
    handoffSummary: { type: String, trim: true, maxlength: 5000 },
  },
  { timestamps: true },
);
serviceCaseSchema.index({ organizationId: 1, status: 1, createdAt: 1 });
serviceCaseSchema.index({
  apexcareOrganizationId: 1,
  status: 1,
  createdAt: -1,
});
serviceCaseSchema.index({
  apexcareOrganizationId: 1,
  assignedApexcareUserId: 1,
  status: 1,
});

const bloodPressureSchema = new Schema(
  {
    systolic: { type: Number, required: true, min: 40, max: 300 },
    diastolic: { type: Number, required: true, min: 20, max: 200 },
    unit: { type: String, enum: ["MMHG"], default: "MMHG" },
    pulse: { type: Number, min: 20, max: 250 },
    readingKind: { type: String, enum: ["SCREENING", "STANDARDIZED_REPEAT"] },
    sequence: { type: Number, min: 1, max: 3 },
    arm: { type: String, enum: ["LEFT", "RIGHT", "NOT_RECORDED"] },
    position: {
      type: String,
      enum: ["SEATED", "SUPINE", "STANDING", "OTHER", "UNKNOWN"],
    },
    cuffSize: { type: String, trim: true, maxlength: 80 },
    deviceIdentifier: { type: String, trim: true, maxlength: 120 },
    deviceType: { type: String, trim: true, maxlength: 120 },
    quality: {
      type: String,
      enum: ["VALID", "QUESTIONABLE", "INVALID"],
      default: "VALID",
    },
  },
  { _id: false },
);

const bloodSugarSchema = new Schema(
  {
    value: {
      type: Number,
      required: true,
      validate: {
        validator(this: { unit?: string }, value: number) {
          return this.unit === "PERCENT"
            ? value > 0 && value <= 100
            : value >= 10 && value <= 1000;
        },
        message:
          "Blood sugar must be 10–1000 mg/dL or greater than 0 and at most 100 percent.",
      },
    },
    type: {
      type: String,
      enum: ["FASTING", "POST_PRANDIAL", "RANDOM", "HBA1C"],
      required: true,
    },
    unit: { type: String, enum: ["MG_DL", "PERCENT"], required: true },
  },
  { _id: false },
);

const vitalRecordSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    opdVisitId: { type: Schema.Types.ObjectId, ref: "OpdVisit", index: true },
    recordedAt: { type: Date, required: true, index: true },
    recordedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    source: { type: String, enum: ["OPD", "HOME", "DEVICE"], required: true },
    measurementContext: { type: String, trim: true, maxlength: 500 },
    bloodPressure: bloodPressureSchema,
    bloodSugar: bloodSugarSchema,
    weightKg: { type: Number, min: 1, max: 500 },
    symptoms: { type: [String], default: [] },
    notes: { type: String, trim: true, maxlength: 2000 },
  },
  { timestamps: true },
);
vitalRecordSchema.index({ organizationId: 1, patientId: 1, recordedAt: -1 });

const opdEmergencyScreenSchema = new Schema(
  {
    focalNeurologicalDeficit: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    alteredConsciousness: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    seizure: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    suddenSevereHeadache: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    acuteVisualLoss: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    chestPain: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    severeBreathlessness: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    aorticSyndromeConcern: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
    syncopeOrInstability: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
      required: true,
    },
  },
  { _id: false },
);

const opdNonRedSymptomsSchema = new Schema(
  {
    isolatedHeadache: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "NO",
    },
    nosebleed: { type: String, enum: ["YES", "NO", "UNKNOWN"], default: "NO" },
    anxietyPanic: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "NO",
    },
    dizziness: { type: String, enum: ["YES", "NO", "UNKNOWN"], default: "NO" },
    palpitations: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "NO",
    },
    mildBreathlessness: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "NO",
    },
  },
  { _id: false },
);

const opdMedicationContextSchema = new Schema(
  {
    currentListConfirmed: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    lastDoseAt: Date,
    missedDoses: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    recentTreatmentChange: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    suspectedAdverseEffect: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    notes: { type: String, trim: true, maxlength: 1000 },
  },
  { _id: false },
);

const opdRelevantHistorySchema = new Schema(
  {
    coronaryDisease: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    priorMi: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    strokeOrTia: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    heartFailure: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    peripheralArterialDisease: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    aorticDisease: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    chronicKidneyDisease: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    proteinuria: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    diabetes: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    priorHypertensiveEmergency: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    recentBpAdmission: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    resistantHypertension: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    frailtyOrFalls: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
    posturalDizziness: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
      default: "UNKNOWN",
    },
  },
  { _id: false },
);

const opdTriageEvaluationSchema = new Schema(
  {
    protocolId: { type: String, required: true, trim: true, maxlength: 80 },
    protocolVersion: {
      type: String,
      required: true,
      trim: true,
      maxlength: 40,
    },
    triageLevel: {
      type: String,
      enum: [
        "RED",
        "ORANGE",
        "YELLOW",
        "BLUE",
        "GREEN",
        "NEEDS_CLINICIAN_REVIEW",
      ],
      required: true,
    },
    reasonCodes: { type: [String], required: true, default: [] },
    pathwayStatus: {
      type: String,
      enum: [
        "ADULT_ELIGIBLE",
        "PAEDIATRIC_HANDOFF",
        "OBSTETRIC_HANDOFF",
        "ELIGIBILITY_REVIEW",
      ],
      required: true,
    },
    measurementQuality: {
      type: String,
      enum: ["VALID", "INCOMPLETE", "QUESTIONABLE"],
      required: true,
    },
    usedReadingIds: { type: [Schema.Types.ObjectId], default: [] },
    meanSystolic: Number,
    meanDiastolic: Number,
    highestObservedSystolic: Number,
    highestObservedDiastolic: Number,
    highestReadingId: { type: Schema.Types.ObjectId, ref: "VitalRecord" },
    requiresImmediateAcknowledgement: { type: Boolean, required: true },
    assignedQueue: {
      type: String,
      enum: [
        "EMERGENCY",
        "CLINICIAN_URGENT",
        "CLINICIAN_PRIORITY",
        "CLINICIAN_ROUTINE",
        "CLINICIAN_REVIEW_REQUIRED",
        "SPECIALTY_HANDOFF",
      ],
      required: true,
    },
    requiresSpecialtyNotification: { type: Boolean, default: false },
    evaluatedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    evaluatedAt: { type: Date, required: true, default: Date.now },
  },
  { _id: true },
);

const opdTriageEventSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
      immutable: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
      immutable: true,
    },
    opdVisitId: {
      type: Schema.Types.ObjectId,
      ref: "OpdVisit",
      required: true,
      index: true,
      immutable: true,
    },
    eventType: {
      type: String,
      enum: [
        "INTAKE_RECORDED",
        "TRIAGE_EVALUATED",
        "ACKNOWLEDGED",
        "ACKNOWLEDGEMENT_ESCALATED",
        "OVERRIDDEN",
        "DISPOSITION_RECORDED",
        "TRANSFER_RECORDED",
        "PRESCRIPTION_VERIFIED",
      ],
      required: true,
      immutable: true,
    },
    actorUserId: { type: Schema.Types.ObjectId, ref: "User", immutable: true },
    actorRole: {
      type: String,
      enum: ["CLINIC_ADMIN", "CLINIC_COORDINATOR", "CLINICIAN", "SYSTEM"],
      required: true,
      immutable: true,
    },
    occurredAt: {
      type: Date,
      required: true,
      default: Date.now,
      immutable: true,
    },
    payload: { type: Schema.Types.Mixed, default: {}, immutable: true },
  },
  { timestamps: false },
);
opdTriageEventSchema.index({ organizationId: 1, opdVisitId: 1, occurredAt: 1 });

const opdVisitSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    visitAt: { type: Date, required: true, index: true },
    recordedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
    },
    clinicianId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    patientReviewId: { type: Schema.Types.ObjectId, ref: "PatientReview" },
    labOrderIds: [{ type: Schema.Types.ObjectId, ref: "LabOrder" }],
    coordinatorIntakeAnswers: {
      type: [patientReviewAnswerSchema],
      default: [],
    },
    coordinatorIntakeRecordedByUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
    },
    coordinatorIntakeRecordedAt: Date,
    status: {
      type: String,
      enum: ["OPEN", "COMPLETED", "PLAN_UPDATE_REQUESTED"],
      default: "COMPLETED",
      index: true,
    },
    reason: { type: String, trim: true, maxlength: 500 },
    onset: { type: String, trim: true, maxlength: 200 },
    symptoms: { type: [String], default: [] },
    pregnancyStatus: {
      type: String,
      enum: ["NO", "YES", "POSSIBLE", "UNKNOWN"],
    },
    postpartumWithinSixWeeks: { type: String, enum: ["NO", "YES", "UNKNOWN"] },
    emergencyScreen: { type: opdEmergencyScreenSchema, default: () => ({}) },
    nonRedSymptoms: { type: opdNonRedSymptomsSchema, default: () => ({}) },
    medicationContext: {
      type: opdMedicationContextSchema,
      default: () => ({}),
    },
    relevantHistory: { type: opdRelevantHistorySchema, default: () => ({}) },
    triageEvaluations: { type: [opdTriageEvaluationSchema], default: [] },
    triageAcknowledgedAt: Date,
    triageAcknowledgedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    clinicianSuspectsAcuteOrganInjury: {
      type: String,
      enum: ["YES", "NO", "UNKNOWN"],
    },
    clinicianSignificantRise: Boolean,
    clinicianApprovedPriorityModifier: Boolean,
    clinicianPriorityReason: { type: String, trim: true, maxlength: 1000 },
    triageOverrideLevel: {
      type: String,
      enum: [
        "RED",
        "ORANGE",
        "YELLOW",
        "BLUE",
        "GREEN",
        "NEEDS_CLINICIAN_REVIEW",
      ],
    },
    triageOverrideReason: { type: String, trim: true, maxlength: 1000 },
    triageOverriddenByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    triageOverriddenAt: Date,
    clinicianDisposition: {
      type: String,
      enum: [
        "NO_CHRONIC_PLAN_CHANGE",
        "REQUEST_CARE_PLAN_REVISION",
        "REFER_OR_TRANSFER",
      ],
    },
    referralDestination: { type: String, trim: true, maxlength: 240 },
    referralMethod: { type: String, trim: true, maxlength: 120 },
    receivingFacilityContact: { type: String, trim: true, maxlength: 240 },
    handoverAt: Date,
    assessment: { type: String, trim: true, maxlength: 5000 },
    planAdjustment: { type: String, trim: true, maxlength: 5000 },
    clinicianDecisionPath: {
      type: String,
      enum: [
        "AI_MEDICATION_SUGGESTION",
        "APEXCARE_ESCALATION",
        "MY_ASSESSMENT",
      ],
    },
    carePlanGenerationStatus: {
      type: String,
      enum: ["NOT_REQUIRED", "QUEUED", "PROCESSING", "COMPLETED", "FAILED"],
    },
    carePlanGenerationJobId: { type: String, trim: true, maxlength: 200 },
    carePlanGenerationError: { type: String, trim: true, maxlength: 1000 },
    orderedInvestigations: {
      type: [String],
      enum: ["LIPID_PROFILE", "HBA1C", "CBC", "CRP", "RFT", "LFT", "OTHER"],
      default: [],
    },
    otherInvestigation: { type: String, trim: true, maxlength: 300 },
    medicationChanged: { type: Boolean, default: false },
    medicationChangeNotes: { type: String, trim: true, maxlength: 2000 },
    chronicPlanChangeConfirmed: { type: Boolean, default: false },
    outcome: { type: String, enum: ["NO_PLAN_CHANGE", "PLAN_UPDATE_REQUIRED"] },
    clinicianReviewedAt: Date,
    prescriptionDocumentId: {
      type: Schema.Types.ObjectId,
      ref: "PrescriptionDocument",
      index: true,
    },
    planUpdateDraftId: { type: Schema.Types.ObjectId, ref: "CarePlanDraft" },
    carePlanId: { type: Schema.Types.ObjectId, ref: "CarePlan" },
    appointmentId: { type: Schema.Types.ObjectId, ref: "Appointment" },
    vitalsRecordId: { type: Schema.Types.ObjectId, ref: "VitalRecord" },
    vitalsRecordIds: [{ type: Schema.Types.ObjectId, ref: "VitalRecord" }],
  },
  { timestamps: true },
);
opdVisitSchema.index({ organizationId: 1, patientId: 1, visitAt: -1 });
opdVisitSchema.index({ appointmentId: 1 }, { unique: true, sparse: true });
opdVisitSchema.index({ patientReviewId: 1 }, { unique: true, sparse: true });

const appointmentSchema = new Schema(
  {
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    patientId: {
      type: Schema.Types.ObjectId,
      ref: "Patient",
      required: true,
      index: true,
    },
    clinicianId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true,
    },
    bookedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    source: {
      type: String,
      enum: ["MANUAL", "CARE_PLAN"],
      default: "MANUAL",
      required: true,
    },
    careTaskId: { type: Schema.Types.ObjectId, ref: "CareTask" },
    patientReviewId: { type: Schema.Types.ObjectId, ref: "PatientReview" },
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    type: {
      type: String,
      enum: ["FOLLOW_UP", "LAB_REVIEW", "GENERAL"],
      required: true,
      default: "FOLLOW_UP",
    },
    reason: { type: String, trim: true, maxlength: 300 },
    status: {
      type: String,
      enum: [
        "REQUESTED",
        "SCHEDULED",
        "NEEDS_RESCHEDULE",
        "COMPLETED",
        "CANCELLED",
        "NO_SHOW",
      ],
      required: true,
      default: "SCHEDULED",
      index: true,
    },
    rescheduleNote: { type: String, trim: true, maxlength: 500 },
    statusUpdatedByUserId: { type: Schema.Types.ObjectId, ref: "User" },
    statusUpdatedAt: Date,
  },
  { timestamps: true },
);
appointmentSchema.index({ organizationId: 1, patientId: 1, startsAt: -1 });
appointmentSchema.index({ careTaskId: 1 }, { unique: true, sparse: true });
appointmentSchema.index({ patientReviewId: 1 }, { unique: true, sparse: true });
appointmentSchema.index(
  { organizationId: 1, clinicianId: 1, startsAt: 1 },
  { unique: true, partialFilterExpression: { status: "SCHEDULED" } },
);
appointmentSchema.index(
  { organizationId: 1, patientId: 1, startsAt: 1 },
  { unique: true, partialFilterExpression: { status: "SCHEDULED" } },
);

export type UserDocument = InferSchemaType<typeof userSchema> & {
  _id: mongoose.Types.ObjectId;
};
export const Organization = mongoose.model("Organization", organizationSchema);
export const User = mongoose.model("User", userSchema);
export const Patient = mongoose.model("Patient", patientSchema);
export const PatientPortalIdentity = mongoose.model("PatientPortalIdentity", patientPortalIdentitySchema);
export const PatientOtpChallenge = mongoose.model("PatientOtpChallenge", patientOtpChallengeSchema);
export const PatientPortalSession = mongoose.model("PatientPortalSession", patientPortalSessionSchema);
export const PatientAuthRateLimit = mongoose.model("PatientAuthRateLimit", patientAuthRateLimitSchema);
export const PatientClinicRelationship = mongoose.model(
  "PatientClinicRelationship",
  patientClinicRelationshipSchema,
);
export const ApexCareGeneralHistory = mongoose.model(
  "ApexCareGeneralHistory",
  apexCareGeneralHistorySchema,
);
export const ApexCareEnrollment = mongoose.model(
  "ApexCareEnrollment",
  apexCareEnrollmentSchema,
);
export const ApexCareReferral = mongoose.model(
  "ApexCareReferral",
  apexCareReferralSchema,
);
export const PrescriptionDocument = mongoose.model(
  "PrescriptionDocument",
  prescriptionDocumentSchema,
);
export const PatientMedicationDocument = mongoose.model("PatientMedicationDocument", patientMedicationDocumentSchema);
export const PatientMedicationDocumentRequest = mongoose.model("PatientMedicationDocumentRequest", patientMedicationDocumentRequestSchema);
export const LabDocument = mongoose.model("LabDocument", labDocumentSchema);
export const LabOrder = mongoose.model("LabOrder", labOrderSchema);
export const LabResult = mongoose.model("LabResult", labResultSchema);
export const LabInterpretation = mongoose.model(
  "LabInterpretation",
  labInterpretationSchema,
);
export const MedicineCatalogue = mongoose.model("MedicineCatalogue", medicineCatalogueSchema);
export const MedicineCatalogueResearchRequest = mongoose.model("MedicineCatalogueResearchRequest", medicineCatalogueResearchRequestSchema);
export const MedicationDraft = mongoose.model(
  "MedicationDraft",
  medicationDraftSchema,
);
export const MedicationRecord = mongoose.model(
  "MedicationRecord",
  medicationRecordSchema,
);
export const MedicationHistory = mongoose.model(
  "MedicationHistory",
  medicationHistorySchema,
);
export const MedicationReconciliation = mongoose.model("MedicationReconciliation", medicationReconciliationSchema);
export const DietitianAssessment = mongoose.model(
  "DietitianAssessment",
  dietitianAssessmentSchema,
);
export const Diagnosis = mongoose.model("Diagnosis", diagnosisSchema);
export const ProgramConsent = mongoose.model(
  "ProgramConsent",
  programConsentSchema,
);
export const CarePlan = mongoose.model("CarePlan", carePlanSchema);
export const CarePlanDraft = mongoose.model(
  "CarePlanDraft",
  carePlanDraftSchema,
);
export const NutritionPlan = mongoose.model(
  "NutritionPlan",
  nutritionPlanSchema,
);
export const CareProtocol = mongoose.model("CareProtocol", careProtocolSchema);
export const CareTask = mongoose.model("CareTask", careTaskSchema);
export const CarePlanExecution = mongoose.model(
  "CarePlanExecution",
  carePlanExecutionSchema,
);
export const CarePlanMilestone = mongoose.model(
  "CarePlanMilestone",
  carePlanMilestoneSchema,
);

export const AIAnalysis = mongoose.model(
  "AIAnalysis",
  aiAnalysisSchema,
);

export const PatientReview = mongoose.model(
  "PatientReview",
  patientReviewSchema,
);
export const PatientReviewSummary = mongoose.model(
  "PatientReviewSummary",
  patientReviewSummarySchema,
);
export const CoordinatorEscalation = mongoose.model(
  "CoordinatorEscalation",
  coordinatorEscalationSchema,
);
export const ClinicalSignal = mongoose.model(
  "ClinicalSignal",
  clinicalSignalSchema,
);
export const ApexCareExpertOpinion = mongoose.model(
  "ApexCareExpertOpinion",
  apexCareExpertOpinionSchema,
);
export const VisitReview = mongoose.model("VisitReview", visitReviewSchema);
export const Subscription = mongoose.model("Subscription", subscriptionSchema);
export const PlatformAudit = mongoose.model(
  "PlatformAudit",
  platformAuditSchema,
);
export const AuthAudit = mongoose.model("AuthAudit", authAuditSchema);
export const SupportTicket = mongoose.model("SupportTicket", supportTicketSchema);
export const PlatformSetting = mongoose.model(
  "PlatformSetting",
  platformSettingsSchema,
);
export const SubscriptionPlan = mongoose.model(
  "SubscriptionPlan",
  subscriptionPlanSchema,
);

const notificationSchema = new Schema(
  {
    notificationKey: {
      type: String,
      required: true,
      unique: true,
      index: true,
    },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    recipientUserId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      index: true,
    },
    recipientPatientIdentityId: {
      type: Schema.Types.ObjectId,
      ref: "PatientPortalIdentity",
      index: true,
    },
    eventType: {
      type: String,
      required: true,
      trim: true,
      maxlength: 120,
      index: true,
    },
    title: { type: String, required: true, trim: true, maxlength: 180 },
    body: { type: String, required: true, trim: true, maxlength: 500 },
    href: { type: String, trim: true, maxlength: 300 },
    priority: {
      type: String,
      enum: ["HIGH", "MEDIUM", "LOW"],
      default: "MEDIUM",
      index: true,
    },
    aggregateType: { type: String, required: true, trim: true, maxlength: 80 },
    aggregateId: { type: Schema.Types.ObjectId, required: true, index: true },
    payload: { type: Schema.Types.Mixed, default: {} },
    readAt: { type: Date, index: true },
  },
  { timestamps: true },
);
notificationSchema.index({ recipientUserId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({ recipientPatientIdentityId: 1, readAt: 1, createdAt: -1 });
notificationSchema.index({
  organizationId: 1,
  recipientUserId: 1,
  createdAt: -1,
});

const refreshSessionSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    organizationId: {
      type: Schema.Types.ObjectId,
      ref: "Organization",
      required: true,
      index: true,
    },
    tokenHash: { type: String, required: true, unique: true },
    previousTokenHash: { type: String, index: true },
    previousTokenValidUntil: Date,
    sessionId: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true },
    absoluteExpiresAt: { type: Date, required: true, index: true },
    revokedAt: { type: Date, index: true },
    revocationReason: { type: String, trim: true, maxlength: 120 },
    lastUsedAt: Date,
  },
  { timestamps: true },
);
refreshSessionSchema.index({ userId: 1, revokedAt: 1 });
refreshSessionSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

export const OutboxEvent = mongoose.model("OutboxEvent", outboxEventSchema);
export const Notification = mongoose.model("Notification", notificationSchema);
export const RefreshSession = mongoose.model(
  "RefreshSession",
  refreshSessionSchema,
);
export const PatientCommunication = mongoose.model(
  "PatientCommunication",
  patientCommunicationSchema,
);
export const WhatsAppWebhookEvent = mongoose.model("WhatsAppWebhookEvent", whatsappWebhookEventSchema);
export const WhatsAppInboundMessage = mongoose.model("WhatsAppInboundMessage", whatsappInboundMessageSchema);
export const WhatsAppOptOut = mongoose.model("WhatsAppOptOut", whatsappOptOutSchema);
export const ClinicalReviewCase = mongoose.model(
  "ClinicalReviewCase",
  clinicalReviewCaseSchema,
);
export const ClinicalReviewEvent = mongoose.model(
  "ClinicalReviewEvent",
  clinicalReviewEventSchema,
);
export const ServiceCase = mongoose.model("ServiceCase", serviceCaseSchema);
export const VitalRecord = mongoose.model("VitalRecord", vitalRecordSchema);
export const OpdVisit = mongoose.model("OpdVisit", opdVisitSchema);
export const OpdTriageEvent = mongoose.model(
  "OpdTriageEvent",
  opdTriageEventSchema,
);
export const Appointment = mongoose.model("Appointment", appointmentSchema);
