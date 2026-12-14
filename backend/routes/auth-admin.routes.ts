import bcrypt from 'bcrypt';
import mongoose from 'mongoose';
import { ensureCarePlanExecution, attachCarePlanTasksToExecution, getCarePlanExecution, getMilestoneDay, transitionCarePlanMilestone } from '../care-plan-execution.js';
import { createHash, randomBytes } from 'node:crypto';
import { Router, raw, type NextFunction, type Request, type Response } from 'express';
import { z, ZodError } from 'zod';
import { env } from '../config.js';
import { clearRefreshCookie, createRefreshSession, isTrustedAuthOrigin, readRefreshCookie, revokeRefreshSession, setRefreshCookie, rotateRefreshSession, revokeUserRefreshSessions } from '../auth-session.js';
import { issueAccessToken, requireOrganizationType, requireRoles, type AuthenticatedRequest } from '../auth.js';
import { enqueueOutboxEvent } from '../outbox.js';
import { listNotifications, markAllNotificationsRead, markNotificationRead } from '../notifications.js';
import { scheduleApexCareReferralEscalation, scheduleCarePlanReviewSla, scheduleCareTaskReminder, scheduleCoordinatorCallSla, scheduleHypertensionDraftGeneration, schedulePrescriptionAnalysis, schedulePrescriptionVerification } from '../queues.js';
import { buildHypertensionProgressSummary } from '../ai.js';
import { sendAccountInvitation, sendLoginNotification, sendRegistrationConfirmation, sendPasswordResetEmail } from '../email.js';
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

import * as Common from './shared.js';
const { conditionCodes, objectIdSchema, registerSchema, visitReviewSchema, patientReviewCompletionSchema, coordinatorEscalationResolutionSchema, coordinatorReviewContactSchema, loginSchema, passwordChangeSchema, clinicianPatientSchema, enrolPatientSchema, enrollmentProfileSchema, medicationDraftItemSchema, prescriptionDocumentSchema, medicationSubmitSchema, medicationFinalizeSchema, clinicalReviewDecisionSchema, apexCareClinicalReviewDecisionSchema, coordinatorCallSchema, apexGeneralHistoryAnswerSchema, apexGeneralHistorySaveSchema, medicationDraftCreateSchema, medicationDraftReviewSchema, dietitianAssessmentSchema, diagnosisRecordSchema, staffCreateSchema, staffStatusSchema, vitalRecordSchema, opdVisitSchema, carePlanAdjustmentSchema, taskCompleteSchema, serviceCaseSchema, serviceCaseQuerySchema, deactivatePatientSchema, carePlanSchema, parseOrReply, authContext, findApexCareOrganization, routeParam, findAccessiblePatient, publicRouter, protectedRouter, careTaskPriority, isDuplicateKey, reservePatientSlot, isKnownValidationError } = Common;

protectedRouter.get('/clinic-team', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const staff = await User.find({
      organizationId: auth.organizationId,
      roles: { $in: ['CLINICIAN', 'CLINIC_COORDINATOR'] },
    }).select('_id name email roles status mustChangePassword createdAt').sort({ name: 1 }).lean();
    res.json({ data: staff });
  } catch (error) { next(error); }
});

protectedRouter.post('/clinic-team', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const input = parseOrReply(staffCreateSchema, req.body, res);
    if (!input) return;
    const passwordHash = await bcrypt.hash(input.temporaryPassword, 12);
    const user = await User.create({
      organizationId: auth.organizationId,
      name: input.name,
      email: input.email.toLowerCase(),
      passwordHash,
      roles: [input.role],
      mustChangePassword: true,
    });
    const emailNotificationSent = await sendAccountInvitation({
      name: user.name,
      email: user.email,
      roles: user.roles,
      temporaryPassword: input.temporaryPassword,
    });
    res.status(201).json({
      data: {
        id: user.id,
        name: user.name,
        email: user.email,
        roles: user.roles,
        status: user.status,
        mustChangePassword: true,
        emailNotificationSent,
      },
    });
  } catch (error) {
    if (isDuplicateKey(error)) {
      res.status(409).json({ error: { code: 'STAFF_EMAIL_EXISTS', message: 'A staff account with this email already exists in this clinic.' } }); return;
    }
    next(error);
  }
});

protectedRouter.patch('/clinic-team/:userId/status', requireRoles('CLINIC_ADMIN'), async (req: Request, res, next) => {
  try {
    const input = parseOrReply(staffStatusSchema, req.body, res);
    if (!input) return;
    const auth = authContext(req);
    const user = await User.findOneAndUpdate(
      { _id: routeParam(req.params.userId, 'userId'), organizationId: auth.organizationId, roles: { $in: ['CLINICIAN', 'CLINIC_COORDINATOR'] } },
      { $set: { status: input.status } },
      { new: true },
    ).select('_id name email roles status mustChangePassword');
    if (!user) { res.status(404).json({ error: { code: 'STAFF_NOT_FOUND', message: 'Clinic staff account not found.' } }); return; }
    if (input.status !== 'ACTIVE') await revokeUserRefreshSessions(String(user._id), 'ACCOUNT_SUSPENDED');
    res.json({ data: user });
  } catch (error) { next(error); }
});


publicRouter.post('/auth/register-organization', async (req: Request, res: Response, next) => {
  try {
    const input = parseOrReply(registerSchema, req.body, res);
    if (!input) return;
    const organization = await Organization.create({ name: input.organizationName, type: 'CLINIC' });
    const periodStart = new Date();
    const periodEnd = new Date(periodStart);
    periodEnd.setUTCMonth(periodEnd.getUTCMonth() + 1);
    const subscription = await Subscription.create({
      organizationId: organization._id,
      planCode: 'TRIAL_50',
      status: 'TRIAL',
      activePatientLimit: 50,
      currentPeriodStart: periodStart,
      currentPeriodEnd: periodEnd,
    });
    try {
      const passwordHash = await bcrypt.hash(input.password, 12);
      const admin = await User.create({ organizationId: organization._id, name: input.adminName, email: input.email.toLowerCase(), passwordHash, roles: ['CLINIC_ADMIN'] });
      organization.adminUserId = admin._id;
      organization.subscriptionId = subscription._id;
      await organization.save();
      const emailNotificationSent = await sendRegistrationConfirmation({ name: admin.name, email: admin.email, roles: admin.roles, organizationName: organization.name });
      const token = issueAccessToken({ userId: String(admin._id), organizationId: String(organization._id), roles: ['CLINIC_ADMIN'] });
      const refresh = await createRefreshSession(admin);
      setRefreshCookie(res, refresh.rawToken, refresh.session.expiresAt);
      res.status(201).json({ data: { organization: { id: organization.id, name: organization.name }, user: { id: admin.id, name: admin.name, email: admin.email, roles: admin.roles }, accessToken: token, emailNotificationSent } });
    } catch (error) {
      await User.deleteMany({ organizationId: organization._id });
      await Subscription.deleteOne({ _id: subscription._id });
      await Organization.deleteOne({ _id: organization._id });
      throw error;
    }
    return;
  } catch (error) {
    if (isDuplicateKey(error)) { res.status(409).json({ error: { code: 'EMAIL_EXISTS', message: 'An account with this email already exists.' } }); return; }
    next(error);
  }
});
// ---------------------------------------------------------------------------
// Password recovery
// ---------------------------------------------------------------------------

const forgotPasswordSchema = z.object({
  email: z.string().trim().email().max(254),
});

const resetPasswordSchema = z.object({
  token: z.string().trim().regex(/^[a-f0-9]{64}$/i, 'Invalid reset token.'),
  newPassword: z.string().min(12).max(128),
});

const passwordResetAccepted = (res: Response) => res.status(202).json({
  data: {
    success: true,
    message: 'If an active ApexCare account exists for that email, a password reset link has been sent.',
  },
});

// Request a password-reset email.
publicRouter.post('/auth/forgot-password', async (req: Request, res: Response, next) => {
  try {
    const input = parseOrReply(forgotPasswordSchema, req.body, res);
    if (!input) return;

    const user = await User.findOne({
      email: input.email.toLowerCase(),
      status: 'ACTIVE',
    }).select('name email roles organizationId');

    // Never reveal whether an account exists.
    if (!user) {
      passwordResetAccepted(res);
      return;
    }

    const now = new Date();

    const organizationIsActive = await Organization.exists({
      _id: user.organizationId,
      status: 'ACTIVE',
    });

    if (!organizationIsActive) {
      passwordResetAccepted(res);
      return;
    }

    // Generate a cryptographically secure, 32-byte token.
    const rawToken = randomBytes(32).toString('hex');
    const tokenHash = createHash('sha256')
      .update(rawToken)
      .digest('hex');

    // Enforce a 60-second resend cooldown atomically.
    const reserved = await User.updateOne(
      {
        _id: user._id,
        status: 'ACTIVE',
        $or: [
          { passwordResetRequestedAt: { $exists: false } },
          {
            passwordResetRequestedAt: {
              $lte: new Date(now.getTime() - 60_000),
            },
          },
        ],
      },
      {
        $set: {
          passwordResetTokenHash: tokenHash,
          passwordResetExpiresAt: new Date(
            now.getTime() + 30 * 60 * 1000,
          ),
          passwordResetRequestedAt: now,
        },
      },
    );

    if (reserved.modifiedCount !== 1) {
      passwordResetAccepted(res);
      return;
    }

    let emailSent = false;

    try {
      emailSent = await sendPasswordResetEmail({
        name: user.name,
        email: user.email,
        roles: user.roles,
        token: rawToken,
      });
    } catch (emailError) {
      console.warn(
        'Password reset email could not be sent.',
        emailError,
      );
    }

    // Remove the usable token if email delivery fails.
    if (!emailSent) {
      await User.updateOne(
        {
          _id: user._id,
          passwordResetTokenHash: tokenHash,
        },
        {
          $unset: {
            passwordResetTokenHash: 1,
            passwordResetExpiresAt: 1,
          },
        },
      );
    }

    passwordResetAccepted(res);
  } catch (error) {
    next(error);
  }
});

// Validate the token and save the new password.
publicRouter.post('/auth/reset-password', async (req: Request, res: Response, next) => {
  try {
    const input = parseOrReply(resetPasswordSchema, req.body, res);
    if (!input) return;

    const now = new Date();

    const tokenHash = createHash('sha256')
      .update(input.token)
      .digest('hex');

    const candidate = await User.findOne({
      passwordResetTokenHash: tokenHash,
      passwordResetExpiresAt: { $gt: now },
      status: 'ACTIVE',
    }).select('_id organizationId');

    if (!candidate) {
      res.status(400).json({
        error: {
          code: 'PASSWORD_RESET_INVALID',
          message: 'This password reset link is invalid or has expired. Request a new link.',
        },
      });
      return;
    }

    const organizationIsActive = await Organization.exists({
      _id: candidate.organizationId,
      status: 'ACTIVE',
    });

    if (!organizationIsActive) {
      res.status(400).json({
        error: {
          code: 'PASSWORD_RESET_INVALID',
          message: 'This password reset link is invalid or has expired. Request a new link.',
        },
      });
      return;
    }

    const passwordHash = await bcrypt.hash(input.newPassword, 12);

    // Compare-and-set ensures the token can only be used once.
    const updatedUser = await User.findOneAndUpdate(
      {
        _id: candidate._id,
        status: 'ACTIVE',
        passwordResetTokenHash: tokenHash,
        passwordResetExpiresAt: { $gt: now },
      },
      {
        $set: {
          passwordHash,
          mustChangePassword: false,
        },
        $unset: {
          passwordResetTokenHash: 1,
          passwordResetExpiresAt: 1,
          passwordResetRequestedAt: 1,
        },
      },
      { new: true },
    ).select('_id');

    if (!updatedUser) {
      res.status(400).json({
        error: {
          code: 'PASSWORD_RESET_INVALID',
          message: 'This password reset link is invalid or has expired. Request a new link.',
        },
      });
      return;
    }

    // Revoke every existing refresh session after a password reset.
    await revokeUserRefreshSessions(
      String(updatedUser._id),
      'PASSWORD_RESET',
    );

    clearRefreshCookie(res);

    res.json({
      data: {
        success: true,
        message: 'Your password has been reset. Sign in with your new password.',
      },
    });
  } catch (error) {
    next(error);
  }
});

publicRouter.post('/auth/login', async (req: Request, res: Response, next) => {
  try {
    const input = parseOrReply(loginSchema, req.body, res);
    if (!input) return;
    const user = await User.findOne({ email: input.email.toLowerCase() }).select('+passwordHash');
    if (!user || user.status !== 'ACTIVE' || !(await bcrypt.compare(input.password, user.passwordHash))) {
      res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } }); return;
    }
    const organization = await Organization.exists({ _id: user.organizationId, status: 'ACTIVE' });
    if (!organization) {
      res.status(401).json({ error: { code: 'INVALID_CREDENTIALS', message: 'Invalid email or password.' } }); return;
    }
    const token = issueAccessToken({ userId: user.id, organizationId: String(user.organizationId), roles: user.roles as Role[] });
    const refresh = await createRefreshSession(user);
    setRefreshCookie(res, refresh.rawToken, refresh.session.expiresAt);
    void sendLoginNotification({ name: user.name, email: user.email, roles: user.roles, loggedInAt: new Date() }).catch(() => undefined);
    res.json({ data: { accessToken: token, user: { id: user.id, name: user.name, email: user.email, roles: user.roles, mustChangePassword: user.mustChangePassword } } });
  } catch (error) { next(error); }
});

publicRouter.post('/auth/refresh', async (req: Request, res: Response, next) => {
  try {
    if (!isTrustedAuthOrigin(req)) { res.status(403).json({ error: { code: 'ORIGIN_FORBIDDEN', message: 'This origin is not permitted to renew the session.' } }); return; }
    const rawToken = readRefreshCookie(req);
    if (!rawToken) { clearRefreshCookie(res); res.status(401).json({ error: { code: 'AUTH_REQUIRED', message: 'A refresh session is required.' } }); return; }
    const result = await rotateRefreshSession(rawToken);
    if ('error' in result) { clearRefreshCookie(res); res.status(401).json({ error: { code: 'AUTH_INVALID', message: 'The refresh session is invalid or expired.' } }); return; }
    if (result.rawToken) setRefreshCookie(res, result.rawToken, result.session.expiresAt);
    res.json({ data: { accessToken: result.accessToken } });
  } catch (error) { next(error); }
});

publicRouter.post('/auth/logout', async (req: Request, res: Response, next) => {
  try {
    if (!isTrustedAuthOrigin(req)) { res.status(403).json({ error: { code: 'ORIGIN_FORBIDDEN', message: 'This origin is not permitted to end the session.' } }); return; }
    await revokeRefreshSession(readRefreshCookie(req));
    clearRefreshCookie(res);
    res.json({ data: { success: true } });
  } catch (error) { next(error); }
});

protectedRouter.get('/me', async (req: Request, res, next) => {
  try {
    const auth = authContext(req);
    const [user, organization] = await Promise.all([
      User.findOne({ _id: auth.userId, organizationId: auth.organizationId }).lean(),
      Organization.findById(auth.organizationId).select('name adminUserId').lean(),
    ]);

    if (!user) {
      res.status(404).json({
        error: {
          code: 'USER_NOT_FOUND',
          message: 'User not found.',
        },
      });
      return;
    }
    const canViewClinicAdmin = auth.roles.includes('CLINIC_ADMIN');
    const clinicAdmin = organization?.adminUserId && canViewClinicAdmin
      ? await User.findOne({
          _id: organization.adminUserId,
          organizationId: auth.organizationId,
          roles: 'CLINIC_ADMIN',
        }).select('name email').lean()
      : null;
    res.json({ data: {
      id: String(user._id),
      name: user.name,
      email: user.email,
      roles: user.roles,
      organizationId: String(user.organizationId),
      organizationName: canViewClinicAdmin ? organization?.name ?? null : null,
      clinicAdminUser: clinicAdmin ? {
        id: String(clinicAdmin._id),
        name: clinicAdmin.name,
        username: clinicAdmin.email,
      } : null,
      mustChangePassword: user.mustChangePassword,
    } });
  } catch (error) { next(error); }
});


protectedRouter.patch('/me/password', async (req: Request, res, next) => {
  try {
    const input = parseOrReply(passwordChangeSchema, req.body, res);
    if (!input) return;
    const auth = authContext(req);
    const user = await User.findOne({ _id: auth.userId, organizationId: auth.organizationId }).select('+passwordHash');
    if (!user || !(await bcrypt.compare(input.currentPassword, user.passwordHash))) {
      res.status(401).json({ error: { code: 'INVALID_PASSWORD', message: 'Current password is incorrect.' } }); return;
    }
    user.passwordHash = await bcrypt.hash(input.newPassword, 12);
    user.mustChangePassword = false;
    await user.save();
    await revokeUserRefreshSessions(String(user._id), 'PASSWORD_CHANGED');
    const refresh = await createRefreshSession(user);
    setRefreshCookie(res, refresh.rawToken, refresh.session.expiresAt);
    res.json({ data: { success: true, mustChangePassword: false } });
  } catch (error) { next(error); }
});

