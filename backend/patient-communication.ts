import { PatientCommunication, Patient, CarePlan, CareTask, PatientPortalIdentity, User, WhatsAppOptOut } from './models.js';
import { env, whatsappConfig } from './config.js';
import { resolvePatientCommunicationPreferences, selectPatientCommunicationChannels, type PatientCommunicationChannel } from './communication-preferences.js';
import { createPatientAppNotification } from './notifications.js';
import { normalizeE164 } from './whatsapp-cloud-api.js';
import { scheduleWhatsAppSend } from './queues.js';

export type PatientCommunicationResult = { communication: Record<string, unknown>; idempotent: boolean };


type ChannelPatient = {
  _id?: unknown;
  organizationId?: unknown;
  communicationPreferences?: {
    phoneCalls?: boolean | null;
    whatsappMessages?: boolean | null;
    appNotifications?: boolean | null;
    updatedSource?: 'PATIENT' | 'STAFF' | 'SYSTEM' | null;
  } | null;
  whatsapp?: string | null;
  whatsappConsent?: { status?: string | null; purpose?: string | null } | null;
};

async function eligibleChannels(patient: ChannelPatient, organizationId: string, patientId: string): Promise<PatientCommunicationChannel[]> {
  const appAccountActive = Boolean(await PatientPortalIdentity.exists({ organizationId, patientId, status: 'ACTIVE', phoneVerifiedAt: { $exists: true } })) || Boolean(await User.exists({ organizationId, patientId, status: 'ACTIVE', roles: 'PATIENT' }));
  const preferences = resolvePatientCommunicationPreferences(patient, { appAccountActive });
  const phone = patient.whatsapp ? normalizeE164(patient.whatsapp) : null;
  const globallyOptedOut = phone ? Boolean(await WhatsAppOptOut.exists({ phone })) : false;
  return selectPatientCommunicationChannels({
    preferences,
    whatsappProviderEnabled: whatsappConfig.enabled,
    whatsappNumberValid: Boolean(phone),
    whatsappConsentGranted: patient.whatsappConsent?.status === 'GRANTED' && patient.whatsappConsent.purpose === 'CARE_REMINDERS',
    whatsappGloballyOptedOut: globallyOptedOut,
    appAccountActive,
  });
}

async function createChannelCommunication(input: {
  organizationId: string; patientId: string; carePlanId: string; taskId?: string;
  purpose: 'CARE_PLAN_ACTIVATION' | 'CARE_TASK_REMINDER' | 'PATIENT_REVIEW_REMINDER';
  channel: PatientCommunicationChannel; language: string; message: string; idempotencyKeyBase: string;
  title: string; href: string; eventType: string;
}): Promise<PatientCommunicationResult> {
  const idempotencyKey = `${input.idempotencyKeyBase}:${input.channel.toLowerCase()}`;
  let communication = await PatientCommunication.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
  let idempotent = Boolean(communication);
  if (!communication) {
    try {
      const created = await PatientCommunication.create({
        organizationId: input.organizationId, patientId: input.patientId, carePlanId: input.carePlanId,
        ...(input.taskId ? { taskId: input.taskId } : {}), purpose: input.purpose, channel: input.channel,
        language: input.language, message: input.message, status: 'READY', idempotencyKey,
      });
      communication = created.toObject();
    } catch (error) {
      if ((error as { code?: number })?.code !== 11000) throw error;
      communication = await PatientCommunication.findOne({ organizationId: input.organizationId, idempotencyKey }).lean();
      if (!communication) throw error;
      idempotent = true;
    }
  }
  if (input.channel === 'APP' && communication) {
    const delivered = await createPatientAppNotification({
      organizationId: input.organizationId, patientId: input.patientId, communicationId: String(communication._id),
      eventType: input.eventType, title: input.title, body: input.message, href: input.href,
    });
    if (delivered && communication.status !== 'DELIVERED') {
      await PatientCommunication.updateOne({ _id: communication._id, status: { $in: ['READY', 'PENDING'] } }, { $set: { status: 'DELIVERED', deliveredAt: new Date() } });
      communication = { ...communication, status: 'DELIVERED' };
    }
  }
  return { communication: { ...communication, _id: String(communication?._id) } as unknown as Record<string, unknown>, idempotent };
}

export async function queuePatientCommunications(results: PatientCommunicationResult[]): Promise<void> {
  for (const result of results) {
    if (result.communication.channel !== 'WHATSAPP') continue;
    const communicationId = String(result.communication._id);
    await PatientCommunication.updateOne({ _id: communicationId, status: 'READY' }, { $set: { status: 'QUEUED' } });
    await scheduleWhatsAppSend(communicationId);
  }
}

async function generatePatientMessage(input: { language: string; patientName: string; condition: string; summary: string; goals: Array<{ title: string; target?: string; unit?: string }>; tasks: Array<{ title: string; dueAt: Date; type: string }> }): Promise<string> {
  if (!env.AI_ENABLED || !env.EXTERNAL_AI_PROCESSING_ENABLED || !env.AI_API_KEY || !env.AI_BASE_URL || !env.AI_MODEL) {
    const tasks = input.tasks.slice(0, 5).map((task) => `• ${task.title}`).join('\n');
    return `Hello ${input.patientName},\n\nYour ${input.condition.toLowerCase().replaceAll('_', ' ')} care plan is now active.\n\n${input.summary}\n\nYour first steps:\n${tasks || 'Please follow the care plan discussed with your clinic.'}\n\nPlease contact your clinic if you have questions.`;
  }
  const providerInput = { ...input, patientName: 'there' };
  const response = await fetch(`${env.AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${env.AI_API_KEY}` },
    body: JSON.stringify({ model: env.AI_MODEL, temperature: 0.2, messages: [
      { role: 'system', content: 'You write patient-facing care-plan messages. Translate and simplify the supplied clinical plan into the requested language. Do not add diagnoses, medication changes, medical advice, or facts not supplied. Preserve dates/tasks. Keep it concise, warm, and actionable.' },
      { role: 'user', content: JSON.stringify(providerInput) },
    ] }),
    signal: AbortSignal.timeout(10000),
  });
  if (!response.ok) throw new Error(`PATIENT_MESSAGE_AI_FAILED:${response.status}`);
  const body = await response.json() as { choices?: Array<{ message?: { content?: string } }> };
  const text = body.choices?.[0]?.message?.content?.trim();
  if (!text) throw new Error('PATIENT_MESSAGE_AI_EMPTY');
  return text;
}

export async function createCarePlanActivationCommunication(input: { organizationId: string; patientId: string; carePlanId: string }): Promise<PatientCommunicationResult[]> {
  const [patient, plan] = await Promise.all([
    Patient.findOne({ _id: input.patientId, organizationId: input.organizationId, status: 'ACTIVE' }).select('name preferredLanguage communicationPreferences whatsapp whatsappConsent programmeConsent').lean(),
    CarePlan.findOne({ _id: input.carePlanId, patientId: input.patientId, organizationId: input.organizationId, status: 'ACTIVE' }).lean(),
  ]);
  if (!patient || !plan || patient.programmeConsent?.communicationConsent === false) return [];
  const channels = await eligibleChannels(patient, input.organizationId, input.patientId);
  if (!channels.length) return [];
  const tasks = await CareTask.find({ organizationId: input.organizationId, patientId: input.patientId, carePlanId: plan._id }).sort({ dueAt: 1 }).limit(5).select('title dueAt type').lean();
  const message = await generatePatientMessage({
    language: patient.preferredLanguage || 'en', patientName: patient.name?.first ?? 'Patient', condition: plan.condition,
    summary: `Your clinic has approved your ${plan.condition.toLowerCase().replaceAll('_', ' ')} care plan for the next ${Math.max(0, Math.round((plan.endDate.getTime() - plan.startDate.getTime()) / 86400000))} days.`,
    goals: plan.goals.map((goal) => ({ title: goal.title, target: goal.target ?? undefined, unit: goal.unit ?? undefined })),
    tasks: tasks.map((task) => ({ title: task.title, dueAt: task.dueAt, type: task.type })),
  });
  const idempotencyKeyBase = `care-plan-activation:${input.carePlanId}:v${plan.version}`;
  return Promise.all(channels.map((channel) => createChannelCommunication({
    organizationId: input.organizationId, patientId: input.patientId, carePlanId: input.carePlanId,
    purpose: 'CARE_PLAN_ACTIVATION', channel, language: patient.preferredLanguage || 'en', message,
    idempotencyKeyBase, title: 'Your care plan is ready', href: '/patient/care', eventType: 'PATIENT_CARE_PLAN_ACTIVATED',
  })));
}



export async function createPatientReviewReminderCommunication(input: {
  organizationId: string;
  patientId: string;
  reviewId: string;
  carePlanId: string;
  dueAt: Date;
  condition: string;
}): Promise<PatientCommunicationResult[]> {
  const patient = await Patient.findOne({
    _id: input.patientId,
    organizationId: input.organizationId,
    status: 'ACTIVE',
  }).select('name preferredLanguage communicationPreferences whatsapp whatsappConsent programmeConsent').lean();
  if (!patient || patient.programmeConsent?.communicationConsent === false) return [];
  const channels = await eligibleChannels(patient, input.organizationId, input.patientId);
  if (!channels.length) return [];

  const message = 'You have a care-plan review reminder from your clinic. Please open ApexCare or contact your clinic.';
  const idempotencyKeyBase = `patient-review-reminder:${input.reviewId}:v1`;
  return Promise.all(channels.map((channel) => createChannelCommunication({
    organizationId: input.organizationId, patientId: input.patientId, carePlanId: input.carePlanId,
    purpose: 'PATIENT_REVIEW_REMINDER', channel, language: patient.preferredLanguage || 'en', message,
    idempotencyKeyBase, title: 'Your care-plan review is due', href: '/patient/care', eventType: 'PATIENT_REVIEW_REMINDER',
  })));
}

export async function createCareTaskReminderCommunication(input: {
  organizationId: string;
  taskId: string;
}): Promise<PatientCommunicationResult[]> {
  const task = await CareTask.findOne({
    _id: input.taskId,
    organizationId: input.organizationId,
  }).lean();
  if (!task || !['PENDING', 'OVERDUE'].includes(task.status)) return [];

  const [patient, plan] = await Promise.all([
    Patient.findOne({
      _id: task.patientId,
      organizationId: input.organizationId,
      status: 'ACTIVE',
    }).select('name preferredLanguage communicationPreferences whatsapp whatsappConsent programmeConsent').lean(),
    CarePlan.findOne({
      _id: task.carePlanId,
      patientId: task.patientId,
      organizationId: input.organizationId,
      status: 'ACTIVE',
    }).select('condition').lean(),
  ]);

  if (!patient || !plan || patient.programmeConsent?.communicationConsent === false) return [];
  const channels = await eligibleChannels(patient, input.organizationId, String(task.patientId));
  if (!channels.length) return [];

  const message = await generatePatientMessage({
    language: patient.preferredLanguage || 'en',
    patientName: patient.name?.first ?? 'Patient',
    condition: plan.condition,
    summary: `This is a reminder for your ApexCare task: ${task.title}. It is planned for ${task.dueAt.toISOString().slice(0, 10)}.`,
    goals: [],
    tasks: [{ title: task.title, dueAt: task.dueAt, type: task.type }],
  });

  const idempotencyKeyBase = `care-task-reminder:${task._id}:v1`;
  return Promise.all(channels.map((channel) => createChannelCommunication({
    organizationId: input.organizationId, patientId: String(task.patientId), carePlanId: String(task.carePlanId),
    taskId: String(task._id), purpose: 'CARE_TASK_REMINDER', channel,
    language: patient.preferredLanguage || 'en', message, idempotencyKeyBase,
    title: 'A care-plan task is due', href: '/patient/care', eventType: 'PATIENT_CARE_TASK_REMINDER',
  })));
}
