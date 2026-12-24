import { Notification, Patient, PatientPortalIdentity, User } from './models.js';
import { emitNotification, emitNotificationRead, emitAllNotificationsRead } from './socket.js';

type NotificationEvent = {
  eventType: string;
  eventKey: string;
  organizationId: string;
  aggregateType: string;
  aggregateId: string;
  payload: Record<string, unknown>;
};

type NotificationTemplate = { title: string; body: string; href?: string; priority?: 'HIGH'|'MEDIUM'|'LOW'; roles?: string[]; recipientUserIds?: string[]; notificationPayload?: Record<string, unknown>; notificationEventType?: string; notificationKey?: string; aggregateType?: string; aggregateId?: string };

function patientLabel(payload: Record<string, unknown>): string {
  return String(payload.patientName ?? 'Patient');
}

async function resolveRecipients(event: NotificationEvent): Promise<{ userId: string; template: NotificationTemplate }[]> {
  const p = event.payload;
  const patientName = patientLabel(p);
  const common = { roles: undefined as string[] | undefined };
  switch (event.eventType) {
    case 'PATIENT_REFERRAL_CREATED':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { ...common, title: 'New patient ready for enrollment', body: `${patientName} was referred by the clinician and is waiting for coordinator enrollment.`, href: '/care-queue', priority: 'HIGH' as const } }));
    case 'APEXCARE_PATIENT_ENROLLED': {
      const staff = await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: { $in: ['APEXCARE_COORDINATOR', 'APEXCARE_DIETITIAN'] } }).select('_id roles').lean();
      return staff.map((user) => ({
        userId: String(user._id),
        template: user.roles.includes('APEXCARE_COORDINATOR')
          ? { title: 'Patient enrolled in ApexCare', body: `${patientName} is ready for coordinator contact and general history intake.`, href: '/apex/queue', priority: 'HIGH' as const }
          : { title: 'New ApexCare nutrition handoff', body: `${patientName} is enrolled and ready for dietitian assessment.`, href: '/apex/dietitian', priority: 'MEDIUM' as const },
      }));
    }
    case 'CARE_PLAN_DRAFT_REJECTED':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: {
        title: 'Care plan returned for revision',
        body: `${patientName}'s care-plan draft was returned by the clinician: ${String(p.reason ?? 'Please review the intake.')}`.slice(0, 500),
        href: String(p.href ?? '/apex/queue'),
        priority: 'HIGH',
      } }] : [];
    case 'CARE_PLAN_DRAFT_READY':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: {
        title: 'Care-plan draft ready for review',
        body: `${patientName}'s ApexCare care-plan draft is ready for clinician review.`,
        href: String(p.href ?? '/patients'),
        priority: 'HIGH',
      } }] : [];
    case 'APEXCARE_SERVICE_CASE_REQUESTED':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'APEXCARE_COORDINATOR' }).select('_id').lean())
        .map((user) => ({ userId: String(user._id), template: { title: 'Clinician requested ApexCare support', body: `${patientName} has a dietitian referral waiting for assignment.`, href: '/apex/services', priority: 'HIGH' as const } }));
    case 'APEXCARE_SERVICE_CASE_ASSIGNED':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: { title: 'New clinician dietitian referral', body: `${patientName} was referred for dietitian support: ${String(p.reason ?? 'See service case for details.')}`.slice(0, 500), href: '/apex/services', priority: 'HIGH' } }] : [];
    case 'APEXCARE_SERVICE_CASE_COMPLETED':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: { title: 'Dietitian referral completed', body: `${patientName}'s dietitian referral is complete. The nutrition plan is available in Patient 360.`, href: `/patients/${String(p.patientId)}?section=care`, priority: 'MEDIUM' } }] : [];
    case 'APEXCARE_EXPERT_OPINION_REQUESTED':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'APEXCARE_COORDINATOR' }).select('_id').lean())
        .map((user) => ({ userId: String(user._id), template: { title: 'Lab expert opinion requested', body: `${patientName} has a lab report waiting for ApexCare review.`, href: '/apex/queue', priority: 'HIGH' as const } }));
    case 'APEXCARE_EXPERT_OPINION_RETURNED':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: { title: 'ApexCare opinion returned', body: `${patientName}'s lab opinion is ready for clinician review.`, href: `/patients/${String(p.patientId)}?section=labs`, priority: 'HIGH' } }] : [];
    case 'NUTRITION_PLAN_REVIEW_DUE':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: {
        title: 'Nutrition plan review due',
        body: `${patientName}'s 90-day nutrition review is due.`,
        href: '/apex/dietitian',
        priority: 'MEDIUM',
      } }] : [];

    case 'LAB_DOCUMENT_UPLOADED': {
      const patient = await Patient.findOne({ _id: String(p.patientId), organizationId: event.organizationId })
        .select('assignedClinicianId name')
        .lean();
      if (!patient?.assignedClinicianId) return [];
      const name = `${patient.name?.first ?? ''} ${patient.name?.last ?? ''}`.trim() || patientName;
      return [{ userId: String(patient.assignedClinicianId), template: {
        title: 'Lab report uploaded',
        body: `${name}'s lab report has been uploaded and is being processed. Open Patient 360 to review the report and extracted results.`,
        href: `/patients/${String(p.patientId)}`,
        priority: 'HIGH',
      } }];

    }
    case 'PRESCRIPTION_UPLOADED':
      return p.clinicianId ? [{ userId: String(p.clinicianId), template: { title: 'Prescription uploaded', body: `${patientName}'s prescription is ready for OCR review and clinical verification.`, href: `/patients/${String(p.patientId)}`, priority: 'HIGH' } }] : [];
    case 'PRESCRIPTION_OCR_COMPLETED':
      return p.clinicianId ? [{ userId: String(p.clinicianId), template: { title: p.clinicalReviewRequired ? 'Prescription needs clinical review' : 'Prescription OCR completed', body: p.clinicalReviewRequired ? `${patientName}'s prescription requires clinical verification.` : `${patientName}'s prescription has been extracted and is ready for clinical verification.`, href: '/clinical-inbox', priority: 'HIGH' } }] : [];
    case 'CLINICAL_REVIEW_OPENED':
      return p.clinicianId ? [{ userId: String(p.clinicianId), template: { title: 'Clinical review required', body: `${patientName}'s prescription needs clinician review.`, href: '/clinical-inbox', priority: 'HIGH' } }] : [];
    case 'CLINICAL_REVIEW_DECIDED': {
      const patient = await Patient.findOne({ _id: String(p.patientId), organizationId: event.organizationId })
        .select('enrollmentStatus')
        .lean();
      const enrolled = ['ENROLLED', 'ACTIVE_CARE'].includes(String(patient?.enrollmentStatus ?? ''));
      const href = enrolled
        ? `/patients/${String(p.patientId)}?section=medications#prescription-upload`
        : `/patients/${String(p.patientId)}`;
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Prescription verification updated', body: `${patientName}'s clinician review is now ${String(p.decision ?? 'updated').toLowerCase()}.`, href, priority: 'MEDIUM' as const } }));
    }
    case 'PRESCRIPTION_REUPLOAD_REQUESTED': {
      const href = `/patients/${String(p.patientId)}?section=medications#prescription-upload`;
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Prescription needs a clearer upload', body: `${patientName}'s prescription was returned by the clinician. Please upload a clearer source or corrected prescription: ${String(p.reason ?? 'Source unreadable or dose unclear.')}`.slice(0, 500), href, priority: 'HIGH' as const } }));
    }
    case 'CLINICAL_REVIEW_ESCALATED_TO_APEXCARE':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'APEXCARE_COORDINATOR' }).select('_id').lean())
        .map((user) => ({ userId: String(user._id), template: { title: 'Clinical review escalated by a clinic', body: `A clinic clinician requested ApexCare review. ${String(p.reason ?? 'Open the clinical review queue for details.')}`.slice(0, 500), href: '/apex', priority: 'HIGH' as const } }));
    case 'MEDICINE_CATALOGUE_RESEARCH_REQUESTED':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'APEXCARE_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Medicine catalogue research requested', body: `${String(p.medicineName ?? 'A medicine')} ${String(p.strength ?? '')} needs catalogue research for ${patientName}.`, href: '/apex/medicine-research', priority: 'HIGH' as const } }));
    case 'MEDICINE_CATALOGUE_RESEARCH_REJECTED':
      return p.requestedByUserId ? [{ userId: String(p.requestedByUserId), template: { title: 'Medicine catalogue research needs more evidence', body: `The proposed catalogue entry for ${String(p.medicineName ?? 'the requested medicine')} was not published. ${String(p.reason ?? 'Please review the research outcome.')}`.slice(0, 500), href: `/patients/${String(p.patientId)}?section=medications`, priority: 'HIGH' } }] : [];
    case 'MEDICINE_CATALOGUE_RESEARCH_PUBLISHED': {
      const patient = await Patient.findOne({ _id: String(p.patientId), organizationId: event.organizationId }).select('assignedClinicianId').lean();
      return patient?.assignedClinicianId ? [{ userId: String(patient.assignedClinicianId), template: { title: 'Medicine catalogue candidate is now available', body: `${String(p.medicineName ?? 'A requested medicine')} has been added to the catalogue. Review and confirm the identity in Patient 360; it has not been automatically confirmed.`, href: `/patients/${String(p.patientId)}?section=medications`, priority: 'MEDIUM' } }] : [];
    }
    case 'PATIENT_REVIEW_READY':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Patient review due', body: `${patientName} has a care-plan review ready for coordinator follow-up.`, href: '/reviews', priority: 'HIGH' } }));
    case 'PATIENT_REVIEW_WHATSAPP_NO_REPLY':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Patient has not replied', body: `${patientName} has not replied to the WhatsApp follow-up. Please call and record the outcome.`, href: `/reviews?reviewId=${String(p.reviewId)}`, priority: 'HIGH' } }));
    case 'CLINICAL_SIGNAL_ACTION_REQUIRED': {
      // Coordinators receive only the operational request. Clinical signal kind,
      // summary, evidence and signal identifiers remain clinician-only.
      const body = `Please contact ${patientName} and complete the follow-up requested by the clinician.`.slice(0, 500);
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((user) => ({ userId: String(user._id), template: {
          title: 'Patient follow-up requested',
          body,
          href: '/care-queue?filter=CARE_TASKS',
          priority: 'HIGH' as const,
          notificationEventType: 'COORDINATOR_FOLLOW_UP_REQUESTED',
          notificationKey: `coordinator-follow-up:${String(p.taskId ?? event.aggregateId)}:user:${String(user._id)}`,
          aggregateType: 'CareTask',
          aggregateId: String(p.taskId ?? event.aggregateId),
          notificationPayload: { patientId: String(p.patientId), taskId: String(p.taskId ?? '') },
        } }));
    }
    case 'CLINICAL_SIGNAL_COORDINATOR_OUTCOME_RECORDED':
      // Keep the notification itself operational and non-sensitive. Clinicians
      // can review the related clinical record from Patient 360; the notification
      // must not expose a signal-specific deep link to a multi-role coordinator.
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: { title: 'Coordinator follow-up updated', body: `${patientName}'s coordinator has recorded the follow-up outcome. Please review the patient's clinical signals in Patient 360.`, href: `/patients/${String(p.patientId)}?section=signals`, priority: 'HIGH' } }] : [];
    case 'OPD_TRIAGE_ACTION_REQUIRED': {
      const patient = await Patient.findOne({ _id: String(p.patientId), organizationId: event.organizationId }).select('assignedClinicianId').lean();
      return patient?.assignedClinicianId ? [{ userId: String(patient.assignedClinicianId), template: { title: `Urgent OPD triage: ${String(p.triageLevel ?? 'review')}`, body: `${patientName} has an OPD triage result requiring prompt clinician acknowledgement.`, href: `/patients/${String(p.patientId)}?section=opd`, priority: 'HIGH' } }] : [];
    }
    case 'OPD_TRIAGE_BACKUP_ESCALATION':
      return p.recipientUserId ? [{ userId: String(p.recipientUserId), template: { title: 'Unacknowledged urgent OPD triage', body: `${patientName} has an urgent OPD triage awaiting acknowledgement after the configured clinic response window.`, href: `/patients/${String(p.patientId)}?section=opd`, priority: 'HIGH' } }] : [];
    case 'COORDINATOR_ESCALATION_OPENED':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Coordinator escalation opened', body: `${patientName} has an operational escalation requiring attention.`, href: '/care-queue', priority: 'HIGH' } }));
    case 'CARE_TASK_DUE':
      return (await User.find({ organizationId: event.organizationId, status: 'ACTIVE', roles: 'CLINIC_COORDINATOR' }).select('_id').lean())
        .map((u) => ({ userId: String(u._id), template: { title: 'Care task due', body: `${patientName} has a care task due.`, href: '/care-queue', priority: 'MEDIUM' } }));
    default:
      return [];
  }
}

export async function createNotificationsForEvent(event: NotificationEvent): Promise<void> {
  const recipients = await resolveRecipients(event);
  for (const recipient of recipients) {
    const t = recipient.template;
    const notificationKey = `${event.eventKey}:user:${recipient.userId}`;
    try {
      const notification = await Notification.findOneAndUpdate(
        { notificationKey },
        { $setOnInsert: {
          notificationKey: t.notificationKey ?? notificationKey,
          organizationId: event.organizationId,
          recipientUserId: recipient.userId,
          eventType: t.notificationEventType ?? event.eventType,
          title: t.title,
          body: t.body,
          href: t.href,
          priority: t.priority ?? 'MEDIUM',
          aggregateType: t.aggregateType ?? event.aggregateType,
          aggregateId: t.aggregateId ?? event.aggregateId,
          payload: t.notificationPayload ?? event.payload,
        } },
        { upsert: true, new: true, setDefaultsOnInsert: true },
      ).lean();
      if (notification) emitNotification(recipient.userId, notification as unknown as Record<string, unknown>);
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
    }
  }
}

export async function createPatientAppNotification(input: {
  organizationId: string;
  patientId: string;
  communicationId: string;
  eventType: string;
  title: string;
  body: string;
  href: string;
}): Promise<boolean> {
  const [identities, legacyAccounts] = await Promise.all([
    PatientPortalIdentity.find({ organizationId: input.organizationId, patientId: input.patientId, status: 'ACTIVE', phoneVerifiedAt: { $exists: true } }).select('_id').lean(),
    User.find({ organizationId: input.organizationId, patientId: input.patientId, status: 'ACTIVE', roles: 'PATIENT' }).select('_id').lean(),
  ]);
  const recipients = [
    ...identities.map((identity) => ({ id: String(identity._id), field: 'recipientPatientIdentityId' as const })),
    ...legacyAccounts.map((account) => ({ id: String(account._id), field: 'recipientUserId' as const })),
  ];
  if (!recipients.length) return false;

  for (const recipient of recipients) {
    const notificationKey = `patient-communication:${input.communicationId}:${recipient.field}:${recipient.id}`;
    const recipientFields = recipient.field === 'recipientUserId'
      ? { recipientUserId: recipient.id }
      : { recipientPatientIdentityId: recipient.id };
    const notification = await Notification.findOneAndUpdate(
      { notificationKey },
      { $setOnInsert: {
        notificationKey,
        organizationId: input.organizationId,
        ...recipientFields,
        eventType: input.eventType,
        title: input.title,
        body: input.body.slice(0, 500),
        href: input.href,
        priority: 'MEDIUM',
        aggregateType: 'PatientCommunication',
        aggregateId: input.communicationId,
        payload: { patientId: input.patientId, communicationId: input.communicationId },
      } },
      { upsert: true, new: true, setDefaultsOnInsert: true },
    ).lean();
    if (notification) emitNotification(recipient.id, notification as unknown as Record<string, unknown>);
  }
  return true;
}

type NotificationRecipient = { recipientUserId: string } | { recipientPatientIdentityId: string };
function recipientFilter(recipient: NotificationRecipient) {
  return 'recipientUserId' in recipient ? { recipientUserId: recipient.recipientUserId } : { recipientPatientIdentityId: recipient.recipientPatientIdentityId };
}
function recipientRoom(recipient: NotificationRecipient) {
  return 'recipientUserId' in recipient ? recipient.recipientUserId : recipient.recipientPatientIdentityId;
}

export async function listNotifications(input: { organizationId: string; unreadOnly?: boolean; limit?: number } & NotificationRecipient) {
  const filter = { organizationId: input.organizationId, ...recipientFilter(input), ...(input.unreadOnly ? { readAt: null } : {}) };
  const limit = Math.min(Math.max(input.limit ?? 30, 1), 100);
  const [items, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(limit).lean(),
    Notification.countDocuments({ organizationId: input.organizationId, ...recipientFilter(input), readAt: null }),
  ]);
  return { items, unreadCount };
}

export async function markNotificationRead(input: { organizationId: string; notificationId: string } & NotificationRecipient) {
  const notification = await Notification.findOneAndUpdate({ _id: input.notificationId, organizationId: input.organizationId, ...recipientFilter(input), readAt: null }, { $set: { readAt: new Date() } }, { new: true }).lean();
  if (notification) emitNotificationRead(recipientRoom(input), String(notification._id));
  return notification;
}

export async function markAllNotificationsRead(input: { organizationId: string } & NotificationRecipient) {
  const result = await Notification.updateMany({ organizationId: input.organizationId, ...recipientFilter(input), readAt: null }, { $set: { readAt: new Date() } });
  if (result.modifiedCount > 0) emitAllNotificationsRead(recipientRoom(input));
  return result.modifiedCount;
}
