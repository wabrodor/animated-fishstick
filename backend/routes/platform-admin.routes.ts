import bcrypt from 'bcrypt';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AuthenticatedRequest } from '../auth.js';
import { CareProtocol, CarePlan, Appointment, Organization, Patient, PlatformAudit, PlatformSetting, RefreshSession, Subscription, SubscriptionPlan, User, AuthAudit, SupportTicket } from '../models.js';
import { sendAccountInvitation, sendEmailTest, verifyEmailTransport } from '../email.js';
import { redisConnection } from '../queues.js';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_SECONDS } from '../health.js';
import { createInviteToken, isDuplicateKey, resolveTemporaryPassword } from './shared.js';

export const platformRouter = Router();
platformRouter.use((req, res, next) => {
  const auth = (req as AuthenticatedRequest).auth;
  if (!auth || auth.organizationType !== 'APEXCARE' || auth.roles.length !== 1 || auth.roles[0] !== 'PLATFORM_ADMIN') {
    res.status(403).json({ error: { code: 'PLATFORM_ADMIN_REQUIRED', message: 'A dedicated Super Admin account is required.' } });
    return;
  }
  next();
});

const actor = (req: Request) => (req as AuthenticatedRequest).auth!.userId;
const clinicRoles = ['CLINIC_ADMIN', 'CLINICIAN', 'CLINIC_COORDINATOR'] as const;
const apexRoles = ['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN', 'APEXCARE_SPECIALIST'] as const;
const roleSchema = z.enum(['CLINIC_ADMIN', ...apexRoles]);
const clinicSchema = z.object({ name: z.string().trim().min(2).max(160), addressLine1: z.string().trim().max(180).optional().default(''), addressLine2: z.string().trim().max(180).optional().default(''), city: z.string().trim().max(100).optional().default(''), district: z.string().trim().max(100).optional().default(''), state: z.string().trim().max(100).optional().default(''), postalCode: z.string().trim().max(12).optional().default(''), phone: z.string().trim().max(25).optional().default(''), adminName: z.string().trim().min(2).max(120), adminEmail: z.string().email(), adminPhone: z.string().trim().max(25).optional().default(''), autoGeneratePassword: z.boolean().optional().default(false), temporaryPassword: z.string().min(12).max(128).optional() });
const userSchema = z.object({ organizationId: z.string().regex(/^[a-f\d]{24}$/i), name: z.string().trim().min(2).max(120), email: z.string().email(), phone: z.string().trim().max(25).optional(), autoGeneratePassword: z.boolean().optional().default(false), temporaryPassword: z.string().min(12).max(128).optional(), role: z.enum(apexRoles) });
const audit = (actorUserId: string, action: string, targetType: 'ORGANIZATION'|'USER'|'SUBSCRIPTION'|'SETTINGS'|'CARE_PROTOCOL'|'SUPPORT_TICKET', targetId: string, summary: string, changes?: unknown) => PlatformAudit.create({ actorUserId, action, targetType, targetId, summary, changes });
const fail = (res: Response, status: number, code: string, message: string) => res.status(status).json({ error: { code, message } });

const careProtocolInput = z.object({
  protocolKey: z.string().trim().min(2).max(80).regex(/^[A-Z0-9_-]+$/),
  version: z.string().trim().min(1).max(40),
  condition: z.enum(['HYPERTENSION']),
  jurisdiction: z.string().trim().min(2).max(80).default('IN'),
  durationDays: z.number().int().min(1).max(3650),
  sourceDocument: z.string().trim().max(500).optional(),
  clinicalGuidance: z.string().trim().min(1).max(12000),
  milestones: z.array(z.object({ key: z.string().trim().min(1).max(80), label: z.string().trim().min(1).max(180), offsetDays: z.number().int().min(0).max(3650), sequence: z.number().int().min(1), reviewRequired: z.boolean().optional() })).max(100),
});

platformRouter.get('/care-protocols', async (_req, res, next) => {
  try { res.json({ data: await CareProtocol.find().sort({ condition: 1, jurisdiction: 1, createdAt: -1 }).lean() }); } catch (error) { next(error); }
});
platformRouter.post('/care-protocols', async (req, res, next) => {
  const parsed = careProtocolInput.safeParse(req.body);
  if (!parsed.success) return fail(res, 422, 'VALIDATION_ERROR', 'Provide a versioned protocol with source, clinical guidance, and milestones.');
  try {
    const protocol = await CareProtocol.create({ ...parsed.data, status: 'INACTIVE' });
    await audit(actor(req), 'CARE_PROTOCOL_VERSION_CREATED', 'CARE_PROTOCOL', String(protocol._id), `Created ${protocol.protocolKey} protocol version ${protocol.version}`, parsed.data);
    res.status(201).json({ data: protocol });
  } catch (error) { if (isDuplicateKey(error)) return fail(res, 409, 'CARE_PROTOCOL_VERSION_EXISTS', 'That protocol key and version already exists. Create a new version instead.'); next(error); }
});
platformRouter.post('/care-protocols/:id/activate', async (req, res, next) => {
  try {
    const target = await CareProtocol.findById(req.params.id).lean();
    if (!target) return fail(res, 404, 'CARE_PROTOCOL_NOT_FOUND', 'Protocol version not found.');
    await CareProtocol.updateMany({ condition: target.condition, jurisdiction: target.jurisdiction, status: 'ACTIVE' }, { $set: { status: 'INACTIVE' } });
    const active = await CareProtocol.findOneAndUpdate({ _id: target._id }, { $set: { status: 'ACTIVE' } }, { new: true, runValidators: true }).lean();
    await audit(actor(req), 'CARE_PROTOCOL_VERSION_ACTIVATED', 'CARE_PROTOCOL', String(target._id), `Activated ${target.protocolKey} protocol version ${target.version}`, { protocolKey: target.protocolKey, version: target.version, jurisdiction: target.jurisdiction });
    res.json({ data: active });
  } catch (error) { next(error); }
});

platformRouter.get('/overview', async (_req, res, next) => {
  try {
    const [clinics, activeClinics, suspendedClinics, patients, staff, activeSubscriptions, recentClinics, recentActiveClinics, recentPatients, recentSubscriptions, usage, roleDistribution, clinicDistribution] = await Promise.all([
      Organization.countDocuments({ type: 'CLINIC' }), Organization.countDocuments({ type: 'CLINIC', status: 'ACTIVE' }), Organization.countDocuments({ type: 'CLINIC', status: 'SUSPENDED' }),
      Patient.countDocuments({ enrollmentStatus: { $in: ['ENROLLED', 'CARE_PLAN_REVIEW', 'ACTIVE_CARE'] } }),
      User.countDocuments({ status: 'ACTIVE', roles: { $in: [...clinicRoles, ...apexRoles] } }),
      Subscription.countDocuments({ status: { $in: ['TRIAL', 'ACTIVE'] }, currentPeriodEnd: { $gt: new Date() } }),
      Organization.aggregate([{ $match: { type: 'CLINIC', createdAt: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } }, { $sort: { _id: -1 } }, { $limit: 12 }, { $sort: { _id: 1 } }]),
      Organization.aggregate([{ $match: { type: 'CLINIC', status: 'ACTIVE', createdAt: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } }, { $sort: { _id: -1 } }, { $limit: 12 }, { $sort: { _id: 1 } }]),
      Patient.aggregate([{ $match: { enrollmentStatus: { $in: ['ENROLLED', 'CARE_PLAN_REVIEW', 'ACTIVE_CARE'] }, createdAt: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } }, { $sort: { _id: -1 } }, { $limit: 12 }, { $sort: { _id: 1 } }]),
      Subscription.aggregate([{ $match: { status: { $in: ['TRIAL', 'ACTIVE'] }, createdAt: { $ne: null } } }, { $group: { _id: { $dateToString: { format: '%Y-%m', date: '$createdAt' } }, count: { $sum: 1 } } }, { $sort: { _id: -1 } }, { $limit: 12 }, { $sort: { _id: 1 } }]),
      Subscription.aggregate([{ $group: { _id: null, patientLimit: { $sum: '$activePatientLimit' }, patientsTracked: { $sum: '$activePatientCount' } } }]),
      User.aggregate([{ $unwind: '$roles' }, { $group: { _id: '$roles', count: { $sum: 1 } } }, { $sort: { count: -1 } }]),
      Organization.aggregate([{ $match: { type: 'CLINIC' } }, { $group: { _id: { $ifNull: ['$district', 'Not specified'] }, count: { $sum: 1 } } }, { $sort: { count: -1 } }, { $limit: 8 }]),
    ]);
    res.json({ data: { clinics, activeClinics, suspendedClinics, enrolledPatients: patients, activeStaff: staff, activeSubscriptions, subscriptionRevenue: null, trends: { clinicRegistrations: recentClinics, activeClinics: recentActiveClinics, patientEnrollments: recentPatients, subscriptionGrowth: recentSubscriptions }, usage: usage[0] ?? { patientLimit: 0, patientsTracked: 0 }, roleDistribution, clinicDistribution } });
  } catch (error) { next(error); }
});

platformRouter.get('/health', async (_req, res) => {
  const database = Organization.db.readyState === 1;
  let redis = false; let worker = false;
  try {
    redis = (await Promise.race([redisConnection.ping(), new Promise<null>(resolve => { const t = setTimeout(() => resolve(null), 2000); t.unref?.(); })])) === 'PONG';
    if (redis) { const count = await redisConnection.zcount(WORKER_HEARTBEAT_KEY, Date.now() - WORKER_HEARTBEAT_TTL_SECONDS * 1000, '+inf'); worker = count > 0; }
  } catch { redis = false; }
  const checks = { application: true, database, redis, backgroundWorker: worker };
  res.status(Object.values(checks).every(Boolean) ? 200 : 503).json({ data: { status: Object.values(checks).every(Boolean) ? 'HEALTHY' : 'DEGRADED', checkedAt: new Date().toISOString(), checks } });
});

platformRouter.get('/email-status', async (_req, res) => {
  res.json({ data: await verifyEmailTransport() });
});

platformRouter.post('/email-test', async (req, res, next) => {
  try {
    const auth = (req as AuthenticatedRequest).auth!;
    const admin = await User.findById(auth.userId).select('name email').lean();
    if (!admin) { res.status(404).json({ error: { code: 'ADMIN_NOT_FOUND', message: 'Platform administrator account not found.' } }); return; }
    const result = await sendEmailTest({ name: admin.name, email: admin.email });
    res.json({ data: result });
  } catch (error) { next(error); }
});

platformRouter.get('/clinics', async (_req, res, next) => {
  try { const data = await Organization.find({ type: 'CLINIC' }).select('name addressLine1 addressLine2 city district state postalCode phone status adminUserId subscriptionId createdAt').populate({ path: 'adminUserId', select: 'name email phone status' }).populate({ path: 'subscriptionId', select: 'planCode status activePatientLimit activeStaffLimit activePatientCount currentPeriodEnd' }).sort({ createdAt: -1 }).lean(); res.json({ data }); } catch (e) { next(e); }
});
platformRouter.get('/organizations', async (_req, res, next) => { try { const data = await Organization.find({ status: 'ACTIVE', type: 'APEXCARE' }).select('_id name type').sort({ type: 1, name: 1 }).lean(); res.json({ data }); } catch (e) { next(e); } });
platformRouter.post('/clinics', async (req, res, next) => {
  const input = clinicSchema.safeParse(req.body); if (!input.success) return fail(res, 422, 'VALIDATION_ERROR', 'Provide clinic and administrator details, including a temporary password of at least 12 characters.');
  try {
    const org = await Organization.create({ name: input.data.name, addressLine1: input.data.addressLine1, addressLine2: input.data.addressLine2, city: input.data.city, district: input.data.district, state: input.data.state, postalCode: input.data.postalCode, phone: input.data.phone, type: 'CLINIC', status: 'ACTIVE' });
    const start = new Date(); const end = new Date(start); end.setUTCMonth(end.getUTCMonth() + 1);
    const sub = await Subscription.create({ organizationId: org._id, planCode: 'TRIAL_50', status: 'TRIAL', activePatientLimit: 50, activeStaffLimit: 10, currentPeriodStart: start, currentPeriodEnd: end });
    const temporaryPassword = resolveTemporaryPassword(input.data.temporaryPassword, input.data.autoGeneratePassword);
    const invite = createInviteToken();
    try { const admin = await User.create({ organizationId: org._id, name: input.data.adminName, email: input.data.adminEmail.toLowerCase(), phone: input.data.adminPhone, passwordHash: await bcrypt.hash(temporaryPassword, 12), roles: ['CLINIC_ADMIN'], mustChangePassword: true, inviteTokenHash: invite.tokenHash, inviteTokenExpiresAt: invite.expiresAt }); org.adminUserId = admin._id; org.subscriptionId = sub._id; await org.save(); await audit(actor(req), 'CLINIC_CREATED', 'ORGANIZATION', String(org._id), `Created clinic ${org.name}`, { adminUserId: String(admin._id), subscriptionId: String(sub._id) }); const invitation = await sendAccountInvitation({ name: admin.name, email: admin.email, roles: admin.roles, organizationName: org.name, temporaryPassword, inviteToken: invite.rawToken }); const emailNotificationSent = invitation; res.status(201).json({ data: { clinic: org, administrator: { id: admin.id, name: admin.name, email: admin.email, phone: admin.phone, status: admin.status }, emailNotificationSent, message: emailNotificationSent ? 'Invitation email sent.' : 'Account created, but the invitation email could not be sent. Verify email configuration and resend the invitation.' } }); }
    catch (e) { await User.deleteMany({ organizationId: org._id }); await Subscription.deleteOne({ _id: sub._id }); await Organization.deleteOne({ _id: org._id }); throw e; }
  } catch (e) { if (isDuplicateKey(e)) return fail(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.'); next(e); }
});

platformRouter.post('/users/:id/resend-invitation', async (req, res, next) => {
  try {
    const user = await User.findOne({ _id: req.params.id, roles: { $nin: ['PLATFORM_ADMIN'] } }).select('+passwordHash +inviteTokenHash +inviteTokenExpiresAt');
    if (!user) { fail(res, 404, 'USER_NOT_FOUND', 'Managed account not found.'); return; }
    const organization = await Organization.findById(user.organizationId).select('name').lean();
    if (!organization) { fail(res, 404, 'ORGANIZATION_NOT_FOUND', 'Account organization not found.'); return; }

    const previousPasswordHash = user.passwordHash;
    const previousMustChangePassword = user.mustChangePassword;
    const previousInviteTokenHash = user.inviteTokenHash;
    const previousInviteTokenExpiresAt = user.inviteTokenExpiresAt;
    const temporaryPassword = resolveTemporaryPassword(undefined, true);
    const invite = createInviteToken();
    user.passwordHash = await bcrypt.hash(temporaryPassword, 12);
    user.mustChangePassword = true;
    user.inviteTokenHash = invite.tokenHash;
    user.inviteTokenExpiresAt = invite.expiresAt;
    await user.save();

    const invitation = await sendAccountInvitation({
      name: user.name,
      email: user.email,
      roles: user.roles,
      organizationName: organization.name,
      temporaryPassword,
      inviteToken: invite.rawToken,
    });

    if (!invitation) {
      user.passwordHash = previousPasswordHash;
      user.mustChangePassword = previousMustChangePassword;
      user.inviteTokenHash = previousInviteTokenHash;
      user.inviteTokenExpiresAt = previousInviteTokenExpiresAt;
      await user.save();
      res.json({ data: { emailNotificationSent: false, message: 'The invitation email could not be sent. The account credentials were left unchanged.' } });
      return;
    }

    await RefreshSession.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: 'PASSWORD_RESET' } }).catch(() => undefined);
    await audit(actor(req), 'USER_INVITATION_RESENT', 'USER', String(user._id), `Reissued sign-in invitation for ${user.email}`).catch(() => undefined);
    res.json({ data: { emailNotificationSent: true, message: 'A new temporary password and sign-in link were sent. The account will require a password change at first sign-in.' } });
  } catch (error) { next(error); }
});

platformRouter.patch('/clinics/:id', async (req, res, next) => {
  const parsed = z.object({ name: z.string().trim().min(2).max(160).optional(), addressLine1: z.string().trim().max(180).optional(), addressLine2: z.string().trim().max(180).optional(), city: z.string().trim().max(100).optional(), district: z.string().trim().max(100).optional(), state: z.string().trim().max(100).optional(), postalCode: z.string().trim().max(12).optional(), phone: z.string().trim().max(25).optional(), status: z.enum(['ACTIVE','SUSPENDED']).optional() }).refine(v => Object.keys(v).length > 0).safeParse(req.body);
  if (!parsed.success) return fail(res, 422, 'VALIDATION_ERROR', 'Provide a clinic name or status.');
  try { const clinic = await Organization.findOneAndUpdate({ _id: req.params.id, type: 'CLINIC' }, { $set: parsed.data }, { new: true, runValidators: true }).lean(); if (!clinic) return fail(res, 404, 'CLINIC_NOT_FOUND', 'Clinic not found.'); if (parsed.data.status === 'SUSPENDED') await RefreshSession.updateMany({ organizationId: clinic._id, revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: 'ORGANIZATION_SUSPENDED' } }); await audit(actor(req), parsed.data.status ? `CLINIC_${parsed.data.status}` : 'CLINIC_UPDATED', 'ORGANIZATION', String(clinic._id), `${parsed.data.status === 'SUSPENDED' ? 'Suspended' : parsed.data.status === 'ACTIVE' ? 'Reactivated' : 'Updated'} clinic ${clinic.name}`, parsed.data); res.json({ data: clinic }); } catch (e) { next(e); }
});
platformRouter.get('/clinics/:id', async (req, res, next) => {
  try { const clinic = await Organization.findOne({ _id: req.params.id, type: 'CLINIC' }).populate({ path: 'adminUserId', select: 'name email phone status' }).populate({ path: 'subscriptionId', select: 'planCode status activePatientLimit activeStaffLimit activePatientCount currentPeriodStart currentPeriodEnd' }).lean(); if (!clinic) return fail(res, 404, 'CLINIC_NOT_FOUND', 'Clinic not found.'); const [staff, admins, patients, activeCarePlans, upcomingAppointments, auditEvents] = await Promise.all([User.find({ organizationId: req.params.id, roles: { $in: clinicRoles } }).select('_id name email phone roles status createdAt').lean(), User.find({ organizationId: req.params.id, roles: 'CLINIC_ADMIN' }).select('_id name email phone roles status createdAt').sort({ createdAt: 1 }).lean(), Patient.countDocuments({ organizationId: req.params.id, enrollmentStatus: { $in: ['ENROLLED','CARE_PLAN_REVIEW','ACTIVE_CARE'] } }), CarePlan.countDocuments({ organizationId: req.params.id, status: 'ACTIVE' }), Appointment.countDocuments({ organizationId: req.params.id, startsAt: { $gte: new Date() }, status: 'SCHEDULED' }), PlatformAudit.find({ targetId: req.params.id }).sort({ createdAt: -1 }).limit(25).lean()]); res.json({ data: { clinic, admins, staff, usage: { enrolledPatients: patients, activeCarePlans, upcomingAppointments, staff: staff.filter(u => u.status === 'ACTIVE').length }, audit: auditEvents } }); } catch (e) { next(e); }
});

platformRouter.post('/clinics/:id/admins', async (req, res, next) => {
  const input = z.object({ name: z.string().trim().min(2).max(120), email: z.string().email(), phone: z.string().trim().max(25).optional().default('') }).safeParse(req.body);
  if (!input.success) return fail(res, 422, 'VALIDATION_ERROR', 'Provide a valid administrator name, email, and phone number.');
  try {
    const clinic = await Organization.findOne({ _id: req.params.id, type: 'CLINIC', status: 'ACTIVE' }).select('_id name adminUserId').lean();
    if (!clinic) return fail(res, 404, 'CLINIC_NOT_FOUND', 'An active clinic was not found.');
    const temporaryPassword = resolveTemporaryPassword(undefined, true);
    const invite = createInviteToken();
    const admin = await User.create({ organizationId: clinic._id, name: input.data.name, email: input.data.email.toLowerCase(), phone: input.data.phone, passwordHash: await bcrypt.hash(temporaryPassword, 12), roles: ['CLINIC_ADMIN'], mustChangePassword: true, inviteTokenHash: invite.tokenHash, inviteTokenExpiresAt: invite.expiresAt });
    if (!clinic.adminUserId) await Organization.updateOne({ _id: clinic._id, $or: [{ adminUserId: { $exists: false } }, { adminUserId: null }] }, { $set: { adminUserId: admin._id } });
    const invitation = await sendAccountInvitation({ name: admin.name, email: admin.email, roles: admin.roles, organizationName: clinic.name, temporaryPassword, inviteToken: invite.rawToken });
    const emailNotificationSent = invitation;
    await audit(actor(req), 'CLINIC_ADMIN_CREATED', 'USER', String(admin._id), `Added clinic administrator ${admin.email} to ${clinic.name}`, { clinicId: String(clinic._id) });
    res.status(201).json({ data: { _id: admin.id, name: admin.name, email: admin.email, phone: admin.phone, roles: admin.roles, status: admin.status, emailNotificationSent, message: emailNotificationSent ? 'Administrator invitation sent.' : 'Administrator created, but the invitation email could not be sent. Verify email configuration and use Reset & resend invite.' } });
  } catch (error) { if (isDuplicateKey(error)) return fail(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.'); next(error); }
});

platformRouter.get('/users', async (_req, res, next) => { try { const data = await User.find({}).select('_id organizationId name email phone roles status mustChangePassword createdAt').populate({ path: 'organizationId', select: 'name type status' }).sort({ createdAt: -1 }).lean(); res.json({ data }); } catch (e) { next(e); } });
platformRouter.post('/users', async (req, res, next) => {
  const input = userSchema.safeParse(req.body); if (!input.success) return fail(res, 422, 'VALIDATION_ERROR', 'Invalid user details or role.');
  try { const org = await Organization.findById(input.data.organizationId).select('_id type status name').lean(); if (!org || org.status !== 'ACTIVE') return fail(res, 422, 'ORGANIZATION_INVALID', 'Choose an active organization.'); if (org.type !== 'APEXCARE' || !(apexRoles as readonly string[]).includes(input.data.role)) return fail(res, 422, 'ROLE_ORGANIZATION_MISMATCH', 'Platform user creation is restricted to ApexCare internal team roles.'); const temporaryPassword = resolveTemporaryPassword(input.data.temporaryPassword, input.data.autoGeneratePassword); const invite = createInviteToken(); const user = await User.create({ organizationId: org._id, name: input.data.name, email: input.data.email.toLowerCase(), phone: input.data.phone, passwordHash: await bcrypt.hash(temporaryPassword, 12), roles: [input.data.role], mustChangePassword: true, inviteTokenHash: invite.tokenHash, inviteTokenExpiresAt: invite.expiresAt }); await audit(actor(req), 'USER_CREATED', 'USER', String(user._id), `Created ${input.data.role} for ${org.name}`, { organizationId: String(org._id), role: input.data.role }); const invitation = await sendAccountInvitation({ name: user.name, email: user.email, roles: user.roles, organizationName: org.name, temporaryPassword, inviteToken: invite.rawToken }); const emailNotificationSent = invitation; res.status(201).json({ data: { _id: user.id, organizationId: String(user.organizationId), name: user.name, email: user.email, phone: user.phone, roles: user.roles, status: user.status, mustChangePassword: true, emailNotificationSent, message: emailNotificationSent ? 'Invitation email sent.' : 'Account created, but the invitation email could not be sent. Verify email configuration and resend the invitation.' } }); } catch (e) { if (isDuplicateKey(e)) return fail(res, 409, 'EMAIL_EXISTS', 'An account with this email already exists.'); next(e); }
});
platformRouter.patch('/users/:id', async (req, res, next) => {
  const input = z.object({ status: z.enum(['ACTIVE','SUSPENDED']).optional(), role: roleSchema.optional() }).refine(v => Object.keys(v).length > 0).safeParse(req.body); if (!input.success) return fail(res, 422, 'VALIDATION_ERROR', 'Provide a valid account status or role.');
  try { const user = await User.findOne({ _id: req.params.id, roles: { $nin: ['PLATFORM_ADMIN', 'PATIENT'] } }); if (!user) return fail(res, 404, 'USER_NOT_FOUND', 'Managed user not found.'); if (input.data.role) { if (!(user.roles || []).some(role => ['CLINIC_ADMIN', ...apexRoles].includes(role as typeof apexRoles[number] | 'CLINIC_ADMIN'))) return fail(res, 403, 'ROLE_CHANGE_NOT_ALLOWED', 'This account role cannot be changed from Platform Admin.'); const org = await Organization.findById(user.organizationId).select('type').lean(); const isClinic = input.data.role === 'CLINIC_ADMIN'; if ((isClinic && org?.type !== 'CLINIC') || (!isClinic && org?.type !== 'APEXCARE')) return fail(res, 422, 'ROLE_ORGANIZATION_MISMATCH', 'The selected role does not belong to this organization.'); user.roles = [input.data.role]; } if (input.data.status) user.status = input.data.status; await user.save(); if (input.data.status === 'SUSPENDED' || input.data.role) await RefreshSession.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date(), revocationReason: input.data.status === 'SUSPENDED' ? 'ACCOUNT_SUSPENDED' : 'ROLE_CHANGED' } }); const action = input.data.status ? `USER_${input.data.status}` : 'USER_ROLE_CHANGED'; await audit(actor(req), action, 'USER', String(user._id), `${action === 'USER_SUSPENDED' ? 'Suspended' : action === 'USER_ACTIVE' ? 'Reactivated' : 'Changed role for'} ${user.email}`, input.data); res.json({ data: { _id: user.id, organizationId: String(user.organizationId), name: user.name, email: user.email, roles: user.roles, status: user.status } }); } catch (e) { next(e); }
});

platformRouter.get('/subscriptions', async (_req, res, next) => { try { const data = await Subscription.find().populate({ path: 'organizationId', select: 'name type status' }).sort({ currentPeriodEnd: 1 }).lean(); res.json({ data }); } catch (e) { next(e); } });
platformRouter.get('/subscription-plans', async (_req, res, next) => { try { const data = await SubscriptionPlan.find().sort({ active: -1, name: 1 }).lean(); res.json({ data }); } catch(e) { next(e); } });
platformRouter.post('/subscription-plans', async (req, res, next) => { const input = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9_-]{2,80}$/), name: z.string().trim().min(2).max(120), activePatientLimit: z.number().int().min(1), activeStaffLimit: z.number().int().min(1) }).safeParse(req.body); if (!input.success) return fail(res,422,'VALIDATION_ERROR','Provide a plan code, name, and valid usage limits.'); try { const plan = await SubscriptionPlan.create({ ...input.data, code: input.data.code.toUpperCase() }); await audit(actor(req),'SUBSCRIPTION_PLAN_CREATED','SUBSCRIPTION',String(plan._id),`Created subscription plan ${plan.code}`,input.data); res.status(201).json({ data: plan }); } catch(e) { if (isDuplicateKey(e)) return fail(res,409,'PLAN_EXISTS','A plan with this code already exists.'); next(e); } });
platformRouter.patch('/subscription-plans/:id', async (req,res,next) => { const input = z.object({ name: z.string().trim().min(2).max(120).optional(), activePatientLimit: z.number().int().min(1).optional(), activeStaffLimit: z.number().int().min(1).optional(), active: z.boolean().optional() }).refine(v=>Object.keys(v).length>0).safeParse(req.body); if(!input.success) return fail(res,422,'VALIDATION_ERROR','Invalid plan settings.'); try { const plan=await SubscriptionPlan.findByIdAndUpdate(req.params.id,{$set:input.data},{new:true,runValidators:true}).lean(); if(!plan) return fail(res,404,'PLAN_NOT_FOUND','Plan not found.'); await audit(actor(req),'SUBSCRIPTION_PLAN_UPDATED','SUBSCRIPTION',String(plan._id),`Updated subscription plan ${plan.code}`,input.data); res.json({data:plan}); } catch(e){next(e);} });
platformRouter.patch('/subscriptions/:id', async (req, res, next) => { const input = z.object({ planCode: z.string().trim().min(1).max(80).optional(), status: z.enum(['TRIAL','ACTIVE','PAST_DUE','SUSPENDED','CANCELLED']).optional(), activePatientLimit: z.number().int().min(1).optional(), activeStaffLimit: z.number().int().min(1).optional(), currentPeriodEnd: z.coerce.date().optional() }).refine(v => Object.keys(v).length > 0).safeParse(req.body); if (!input.success) return fail(res,422,'VALIDATION_ERROR','Invalid subscription update.'); try { const subscription = await Subscription.findByIdAndUpdate(req.params.id, { $set: input.data }, { new: true, runValidators: true }).lean(); if (!subscription) return fail(res,404,'SUBSCRIPTION_NOT_FOUND','Subscription not found.'); await audit(actor(req),'SUBSCRIPTION_UPDATED','SUBSCRIPTION',String(subscription._id),`Updated plan ${subscription.planCode} for organization ${subscription.organizationId}`,input.data); res.json({ data: subscription }); } catch(e) { next(e); } });
platformRouter.get('/audit', async (_req, res, next) => { try {
  const [adminEvents, loginEvents] = await Promise.all([
    PlatformAudit.find().sort({ createdAt: -1 }).limit(150).populate({ path: 'actorUserId', select: 'name email' }).lean(),
    AuthAudit.find().sort({ createdAt: -1 }).limit(150).populate({ path: 'userId', select: 'name email' }).lean(),
  ]);
  const authRows = loginEvents.map((event: any) => ({ _id: String(event._id), action: event.event, targetType: 'AUTHENTICATION', targetId: event.identifierMasked || (event.userId?._id ? String(event.userId._id) : 'unknown'), summary: `${event.identityType === 'PATIENT' ? 'Patient' : 'User'} ${event.outcome === 'SUCCESS' ? 'successful' : 'failed'} login${event.reasonCode ? ` · ${event.reasonCode}` : ''} · ${event.identifierMasked || 'unknown account'} · ${event.ipAddress || 'IP unavailable'}`, actorUserId: event.userId || null, createdAt: event.createdAt, userAgent: event.userAgent, roles: event.roles }));
  const data = [...adminEvents, ...authRows].sort((a: any, b: any) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()).slice(0, 250);
  res.json({ data });
} catch(e) { next(e); } });

platformRouter.get('/support/tickets', async (req, res, next) => { try {
  const filter: Record<string, unknown> = {};
  if (typeof req.query.status === 'string' && ['OPEN','IN_PROGRESS','RESOLVED','CLOSED'].includes(req.query.status)) filter.status = req.query.status;
  if (typeof req.query.category === 'string') filter.category = req.query.category;
  const [tickets, total, open, inProgress, resolved, urgent] = await Promise.all([
    SupportTicket.find(filter).populate({ path: 'reporterUserId', select: 'name email phone roles' }).populate({ path: 'organizationId', select: 'name type' }).populate({ path: 'assignedToUserId', select: 'name email' }).sort({ lastActivityAt: -1 }).limit(200).lean(),
    SupportTicket.countDocuments(), SupportTicket.countDocuments({ status: 'OPEN' }), SupportTicket.countDocuments({ status: 'IN_PROGRESS' }), SupportTicket.countDocuments({ status: 'RESOLVED' }), SupportTicket.countDocuments({ priority: 'URGENT', status: { $in: ['OPEN','IN_PROGRESS'] } }),
  ]);
  res.json({ data: { tickets, metrics: { total, open, inProgress, resolved, urgent } } });
} catch (error) { next(error); } });

platformRouter.get('/support/tickets/:id', async (req, res, next) => { try {
  const ticket = await SupportTicket.findById(req.params.id).populate({ path: 'reporterUserId', select: 'name email phone roles' }).populate({ path: 'organizationId', select: 'name type' }).populate({ path: 'assignedToUserId', select: 'name email' }).populate({ path: 'messages.authorUserId', select: 'name email roles' }).lean();
  if (!ticket) return fail(res, 404, 'SUPPORT_TICKET_NOT_FOUND', 'Support ticket not found.');
  res.json({ data: ticket });
} catch (error) { next(error); } });

platformRouter.patch('/support/tickets/:id', async (req, res, next) => { try {
  const input = z.object({ status: z.enum(['OPEN','IN_PROGRESS','RESOLVED','CLOSED']).optional(), priority: z.enum(['LOW','NORMAL','HIGH','URGENT']).optional(), assignedToUserId: z.string().regex(/^[a-f\d]{24}$/i).nullable().optional() }).refine(v => Object.keys(v).length > 0).safeParse(req.body);
  if (!input.success) return fail(res, 422, 'SUPPORT_UPDATE_INVALID', 'Provide a valid ticket status, priority or assignee.');
  if (input.data.assignedToUserId) { const assignee = await User.findOne({ _id: input.data.assignedToUserId, roles: { $in: [...apexRoles, 'PLATFORM_ADMIN'] }, status: 'ACTIVE' }).select('_id').lean(); if (!assignee) return fail(res, 422, 'SUPPORT_ASSIGNEE_INVALID', 'Choose an active ApexCare team member.'); }
  const ticket = await SupportTicket.findByIdAndUpdate(req.params.id, { $set: { ...input.data, lastActivityAt: new Date() } }, { new: true, runValidators: true }).lean();
  if (!ticket) return fail(res, 404, 'SUPPORT_TICKET_NOT_FOUND', 'Support ticket not found.');
  await audit(actor(req), 'SUPPORT_TICKET_UPDATED', 'SUPPORT_TICKET', String(ticket._id), `Updated support ticket ${ticket.ticketNumber}`, input.data);
  res.json({ data: ticket });
} catch (error) { next(error); } });

platformRouter.post('/support/tickets/:id/messages', async (req, res, next) => { try {
  const input = z.object({ body: z.string().trim().min(1).max(5000), internalNote: z.boolean().optional().default(false) }).safeParse(req.body);
  if (!input.success) return fail(res, 422, 'SUPPORT_MESSAGE_INVALID', 'Enter a valid support message.');
  const auth = (req as AuthenticatedRequest).auth!;
  const ticket = await SupportTicket.findById(req.params.id);
  if (!ticket) return fail(res, 404, 'SUPPORT_TICKET_NOT_FOUND', 'Support ticket not found.');
  ticket.messages.push({ authorUserId: auth.userId, authorRole: 'PLATFORM_ADMIN', body: input.data.body, internalNote: input.data.internalNote, createdAt: new Date() } as any);
  ticket.lastActivityAt = new Date();
  await ticket.save();
  res.status(201).json({ data: { id: String(ticket._id), lastActivityAt: ticket.lastActivityAt } });
} catch (error) { next(error); } });
platformRouter.get('/settings', async (_req, res, next) => { try { const data = await PlatformSetting.find().sort({ key: 1 }).lean(); res.json({ data }); } catch(e) { next(e); } });
platformRouter.put('/settings/:key', async (req, res, next) => { const value = z.unknown().safeParse(req.body?.value); if (!value.success || !/^[a-zA-Z0-9_.-]{1,100}$/.test(String(req.params.key))) return fail(res,422,'VALIDATION_ERROR','Invalid setting.'); try { const setting = await PlatformSetting.findOneAndUpdate({ key: req.params.key }, { $set: { value: value.data, updatedByUserId: actor(req) } }, { upsert: true, new: true, runValidators: true }).lean(); await audit(actor(req),'SETTING_UPDATED','SETTINGS',String(setting._id),`Updated setting ${setting.key}`); res.json({ data: setting }); } catch(e) { next(e); } });
