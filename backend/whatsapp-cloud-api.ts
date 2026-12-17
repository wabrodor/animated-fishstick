import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { whatsappConfig } from './config.js';
import { PatientCommunication, Patient, PatientReview, WhatsAppInboundMessage, WhatsAppWebhookEvent, WhatsAppOptOut } from './models.js';
import { scheduleWhatsAppNoReplyCheck } from './queues.js';

export function normalizeE164(value: string): string | null {
  const normalized = value.trim().replace(/[\s().-]/g, '');
  return /^\+[1-9]\d{7,14}$/.test(normalized) ? normalized : null;
}

export function whatsappTraceRef(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16);
}

type DiagnosticFields = Record<string, string | number | boolean | null | undefined>;
type DiagnosticWriter = (entry: DiagnosticFields) => Promise<void>;

async function logWhatsAppDiagnostic(fields: DiagnosticFields, writer?: DiagnosticWriter): Promise<void> {
  const entry = { type: 'WHATSAPP_SEND_DIAGNOSTIC', timestamp: new Date().toISOString(), ...fields };
  console.info(JSON.stringify(entry));
  try { await writer?.(entry); } catch { /* Logging must never alter message delivery behavior. */ }
}

export function verifyWhatsAppSignature(rawBody: Buffer, signature: string | undefined): boolean {
  if (!whatsappConfig.appSecret || !signature || !/^sha256=[a-f\d]{64}$/i.test(signature)) return false;
  const expected = createHmac('sha256', whatsappConfig.appSecret).update(rawBody).digest();
  const received = Buffer.from(signature.slice(7), 'hex');
  return received.length === expected.length && timingSafeEqual(received, expected);
}

async function ensurePatientReviewReplyWindow(communication: { purpose: string; idempotencyKey: string; organizationId: unknown; patientId: unknown; sentAt?: Date | null }) {
  if (communication.purpose !== 'PATIENT_REVIEW_REMINDER' || !communication.sentAt) return;
  const reviewId = communication.idempotencyKey.split(':')[1];
  const deadline = new Date(communication.sentAt.getTime() + 24 * 60 * 60 * 1000);
  await PatientReview.updateOne({ _id: reviewId, organizationId: communication.organizationId, patientId: communication.patientId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, contactStatus: { $in: ['NOT_CONTACTED', 'MESSAGE_QUEUED'] } }, {
    $set: { contactStatus: 'MESSAGE_QUEUED', lastContactedAt: communication.sentAt, status: 'IN_PROGRESS', whatsappReplyDeadlineAt: deadline },
  });
  await scheduleWhatsAppNoReplyCheck(reviewId, deadline);
}

export async function sendWhatsAppTemplate(communicationId: string, diagnosticWriter?: DiagnosticWriter): Promise<void> {
  const communicationRef = whatsappTraceRef(communicationId);
  if (!whatsappConfig.enabled || !whatsappConfig.phoneNumberId || !whatsappConfig.accessToken) {
    await logWhatsAppDiagnostic({ stage: 'configuration', outcome: 'blocked', reason: 'WHATSAPP_DISABLED_OR_INCOMPLETE', enabled: whatsappConfig.enabled, hasPhoneNumberId: Boolean(whatsappConfig.phoneNumberId), hasAccessToken: Boolean(whatsappConfig.accessToken), communicationRef }, diagnosticWriter);
    throw new Error('WHATSAPP_DISABLED');
  }
  const communication = await PatientCommunication.findById(communicationId);
  if (!communication) {
    await logWhatsAppDiagnostic({ stage: 'communication_lookup', outcome: 'skipped', reason: 'COMMUNICATION_NOT_FOUND', communicationRef }, diagnosticWriter);
    return;
  }
  if (communication.channel !== 'WHATSAPP') {
    await logWhatsAppDiagnostic({ stage: 'communication_lookup', outcome: 'skipped', reason: 'CHANNEL_NOT_WHATSAPP', channel: communication.channel, communicationRef }, diagnosticWriter);
    return;
  }
  if (['ACCEPTED', 'SENT', 'DELIVERED', 'READ'].includes(communication.status)) {
    await logWhatsAppDiagnostic({ stage: 'communication_lookup', outcome: 'skipped', reason: 'ALREADY_ACCEPTED', status: communication.status, communicationRef }, diagnosticWriter);
    await ensurePatientReviewReplyWindow(communication);
    return;
  }
  if (communication.purpose === 'PATIENT_REVIEW_REMINDER') {
    const reviewId = communication.idempotencyKey.split(':')[1];
    const review = await PatientReview.findOne({ _id: reviewId, organizationId: communication.organizationId, patientId: communication.patientId, status: { $in: ['OPEN', 'IN_PROGRESS'] }, contactStatus: 'NOT_CONTACTED', appointmentId: { $exists: false }, opdVisitId: { $exists: false } }).select('_id').lean();
    if (!review) { communication.status = 'CANCELLED'; communication.failureReason = 'REVIEW_NO_LONGER_ELIGIBLE'; await communication.save(); await logWhatsAppDiagnostic({ stage: 'review_eligibility', outcome: 'skipped', reason: 'REVIEW_NO_LONGER_ELIGIBLE', communicationRef }, diagnosticWriter); return; }
  }
  const patient = await Patient.findOne({ _id: communication.patientId, organizationId: communication.organizationId, status: 'ACTIVE' }).select('whatsapp phone whatsappConsent communicationPreferences preferredLanguage').lean();
  if (!patient || patient.communicationPreferences?.whatsappMessages !== true || patient.whatsappConsent?.status !== 'GRANTED' || patient.whatsappConsent?.purpose !== 'CARE_REMINDERS') {
    communication.status = 'CANCELLED'; communication.failureReason = 'WHATSAPP_CONSENT_REQUIRED'; await communication.save();
    await logWhatsAppDiagnostic({ stage: 'consent_check', outcome: 'skipped', reason: patient && patient.communicationPreferences?.whatsappMessages !== true ? 'WHATSAPP_PREFERENCE_DISABLED' : 'WHATSAPP_CONSENT_REQUIRED', activePatientFound: Boolean(patient), preferenceEnabled: patient?.communicationPreferences?.whatsappMessages === true, consentGranted: patient?.whatsappConsent?.status === 'GRANTED', consentPurposeCareReminders: patient?.whatsappConsent?.purpose === 'CARE_REMINDERS', communicationRef }, diagnosticWriter);
    return;
  }
  const to = normalizeE164(patient.whatsapp || '');
  const testRecipientAllowed = Boolean(to && whatsappConfig.testRecipients.includes(to));
  if (!to || (process.env.NODE_ENV === 'development' && !testRecipientAllowed)) {
    communication.status = 'FAILED'; communication.failureReason = to ? 'TEST_RECIPIENT_NOT_ALLOWED' : 'INVALID_RECIPIENT'; await communication.save();
    await logWhatsAppDiagnostic({ stage: 'recipient_validation', outcome: 'blocked', reason: communication.failureReason, recipientPresent: Boolean(patient.whatsapp), e164Valid: Boolean(to), testRecipientAllowed, communicationRef }, diagnosticWriter);
    return;
  }
  if (await WhatsAppOptOut.exists({ phone: to })) {
    communication.status = 'CANCELLED'; communication.failureReason = 'WHATSAPP_RECIPIENT_OPTED_OUT'; await communication.save();
    await logWhatsAppDiagnostic({ stage: 'opt_out_check', outcome: 'skipped', reason: 'WHATSAPP_RECIPIENT_OPTED_OUT', communicationRef }, diagnosticWriter);
    return;
  }
  const configuredTemplates = whatsappConfig.templates as typeof whatsappConfig.templates & { en?: string; ml?: string };
  const purposeTemplates = configuredTemplates.byPurpose?.[communication.purpose as keyof typeof configuredTemplates.byPurpose];
  const legacyTemplates = configuredTemplates.legacy ?? { en: configuredTemplates.en, ml: configuredTemplates.ml };
  const preferredLanguage = (patient.preferredLanguage || 'en').toLowerCase().startsWith('ml') ? 'ml' : 'en';
  const language = purposeTemplates?.[preferredLanguage] || legacyTemplates[preferredLanguage] ? preferredLanguage : 'en';
  const templateName = purposeTemplates?.[language] || legacyTemplates[language];
  if (!templateName) { communication.status = 'FAILED'; communication.failureReason = 'TEMPLATE_NOT_CONFIGURED'; await communication.save(); await logWhatsAppDiagnostic({ stage: 'template_selection', outcome: 'blocked', reason: 'TEMPLATE_NOT_CONFIGURED', purpose: communication.purpose, language, communicationRef }, diagnosticWriter); return; }
  communication.attemptCount = (communication.attemptCount ?? 0) + 1;
  communication.templateName = templateName;
  communication.failureReason = undefined;
  await communication.save();
  await logWhatsAppDiagnostic({ stage: 'meta_request', outcome: 'started', purpose: communication.purpose, templateName, language: language === 'ml' ? 'ml' : 'en_US', attempt: communication.attemptCount, communicationRef }, diagnosticWriter);
  let response: Response;
  try {
    response = await fetch(`https://graph.facebook.com/${whatsappConfig.apiVersion}/${whatsappConfig.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${whatsappConfig.accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to, type: 'template', template: { name: templateName, language: { code: language === 'ml' ? 'ml' : 'en_US' } } }),
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    await logWhatsAppDiagnostic({ stage: 'meta_request', outcome: 'network_error', reason: 'WHATSAPP_NETWORK_ERROR', attempt: communication.attemptCount, communicationRef }, diagnosticWriter);
    throw new Error('WHATSAPP_NETWORK_ERROR');
  }
  const body = await response.json().catch(() => ({})) as { messages?: Array<{ id?: string }>; error?: { code?: number; error_subcode?: number; type?: string; fbtrace_id?: string } };
  if (!response.ok) {
    const code = String(body.error?.code ?? `HTTP_${response.status}`);
    communication.providerErrorCode = code.slice(0, 80);
    communication.failureReason = `META_${code}`;
    await logWhatsAppDiagnostic({ stage: 'meta_response', outcome: 'rejected', httpStatus: response.status, metaErrorCode: body.error?.code ?? null, metaErrorSubcode: body.error?.error_subcode ?? null, metaErrorType: body.error?.type ?? null, metaTraceId: body.error?.fbtrace_id ?? null, templateName, language: language === 'ml' ? 'ml' : 'en_US', attempt: communication.attemptCount, communicationRef }, diagnosticWriter);
    if (response.status < 500 && response.status !== 429) { communication.status = 'FAILED'; await communication.save(); throw Object.assign(new Error(`WHATSAPP_PERMANENT_${code}`), { permanent: true }); }
    await communication.save(); throw new Error(`WHATSAPP_RETRYABLE_${code}`);
  }
  const wamid = body.messages?.[0]?.id;
  if (!wamid) { communication.failureReason = 'META_MESSAGE_ID_MISSING'; await communication.save(); await logWhatsAppDiagnostic({ stage: 'meta_response', outcome: 'invalid_success_response', httpStatus: response.status, hasWamid: false, templateName, language: language === 'ml' ? 'ml' : 'en_US', communicationRef }, diagnosticWriter); throw new Error('WHATSAPP_PROVIDER_RESPONSE_INVALID'); }
  communication.providerMessageId = wamid;
  communication.status = 'ACCEPTED';
  communication.sentAt = new Date();
  communication.failureReason = undefined;
  await communication.save();
  await logWhatsAppDiagnostic({ stage: 'meta_response', outcome: 'accepted', httpStatus: response.status, hasWamid: true, wamidRef: whatsappTraceRef(wamid), templateName, language: language === 'ml' ? 'ml' : 'en_US', communicationRef }, diagnosticWriter);
  await ensurePatientReviewReplyWindow(communication);
}

export async function persistWebhookEvents(payload: unknown): Promise<string[]> {
  const ids: string[] = [];
  const root = payload as { object?: string; entry?: Array<{ id?: string; changes?: Array<{ field?: string; value?: { messages?: Array<Record<string, unknown>>; statuses?: Array<Record<string, unknown>> } }> }> };
  if (root?.object !== 'whatsapp_business_account' || !Array.isArray(root.entry)) return ids;
  for (const entry of root.entry) {
    if (whatsappConfig.businessAccountId && entry.id !== whatsappConfig.businessAccountId) continue;
    for (const change of entry.changes ?? []) {
    if (change.field !== 'messages' || !change.value) continue;
    for (const message of change.value.messages ?? []) {
      const providerMessageId = typeof message.id === 'string' ? message.id : null;
      if (!providerMessageId) continue;
      const from = typeof message.from === 'string' ? normalizeE164(`+${message.from.replace(/^\+/, '')}`) : null;
      const text = (message.text as { body?: unknown } | undefined)?.body;
      const event = await WhatsAppWebhookEvent.findOneAndUpdate(
        { eventKey: `inbound:${providerMessageId}` },
        { $setOnInsert: { eventType: 'INBOUND', providerMessageId, from: from ?? undefined, text: typeof text === 'string' ? text.slice(0, 4000) : undefined, timestamp: message.timestamp ? new Date(Number(message.timestamp) * 1000) : new Date() } },
        { upsert: true, new: true },
      );
      if (!event.processedAt) ids.push(String(event._id));
    }
    for (const status of change.value.statuses ?? []) {
      const providerMessageId = typeof status.id === 'string' ? status.id : null;
      const statusName = typeof status.status === 'string' ? status.status : null;
      const timestamp = typeof status.timestamp === 'string' ? status.timestamp : '';
      if (!providerMessageId || !statusName) continue;
      const event = await WhatsAppWebhookEvent.findOneAndUpdate(
        { eventKey: `status:${providerMessageId}:${statusName}:${timestamp}` },
        { $setOnInsert: { eventType: 'STATUS', providerMessageId, status: statusName, timestamp: timestamp ? new Date(Number(timestamp) * 1000) : new Date(), errorCode: Array.isArray(status.errors) ? String((status.errors[0] as { code?: unknown })?.code ?? '') : undefined } },
        { upsert: true, new: true },
      );
      if (!event.processedAt) ids.push(String(event._id));
    }
    }
  }
  return ids;
}

export async function processWhatsAppWebhookEvent(eventId: string): Promise<void> {
  const event = await WhatsAppWebhookEvent.findById(eventId);
  if (!event || event.processedAt) return;
  if (event.eventType === 'STATUS') {
    const communication = await PatientCommunication.findOne({ providerMessageId: event.providerMessageId });
    if (communication) {
      if (event.status === 'sent') { communication.status = 'SENT'; communication.sentAt ??= event.timestamp; }
      else if (event.status === 'delivered') { communication.status = 'DELIVERED'; communication.deliveredAt = event.timestamp; }
      else if (event.status === 'read') { communication.status = 'READ'; communication.readAt = event.timestamp; }
      else if (event.status === 'failed') { communication.status = 'FAILED'; communication.failedAt = event.timestamp; communication.providerErrorCode = event.errorCode; communication.failureReason = event.errorCode ? `META_${event.errorCode}` : 'META_DELIVERY_FAILED'; }
      await communication.save();
    }
    const safeStatus = ['sent', 'delivered', 'read', 'failed'].includes(event.status ?? '') ? event.status : 'other';
    console.info(JSON.stringify({ type: 'WHATSAPP_DELIVERY_WEBHOOK_PROCESSED', providerMessageRef: whatsappTraceRef(event.providerMessageId), status: safeStatus, matchedCommunication: Boolean(communication), metaErrorCode: safeStatus === 'failed' ? event.errorCode ?? null : null }));
  } else if (event.from) {
    const patients = await Patient.find({ status: 'ACTIVE', $or: [{ whatsapp: event.from }, { phone: event.from }] }).select('_id organizationId whatsappConsent').limit(2).lean();
    const matchStatus = patients.length === 1 ? 'MATCHED' : patients.length ? 'AMBIGUOUS' : 'UNMATCHED';
    const isOptOut = /^(stop|unsubscribe|cancel|end|quit)$/i.test((event.text ?? '').trim());
    if (isOptOut) await WhatsAppOptOut.updateOne({ phone: event.from }, { $setOnInsert: { phone: event.from, providerMessageId: event.providerMessageId, optedOutAt: new Date() } }, { upsert: true });
    await WhatsAppInboundMessage.updateOne({ providerMessageId: event.providerMessageId }, { $setOnInsert: { from: event.from, providerMessageId: event.providerMessageId, text: event.text, receivedAt: event.timestamp ?? new Date(), matchStatus, ...(patients.length === 1 ? { patientId: patients[0]._id, organizationId: patients[0].organizationId } : {}), isOptOut } }, { upsert: true });
    if (patients.length === 1) {
      const waitingReview = await PatientReview.findOne({ organizationId: patients[0].organizationId, patientId: patients[0]._id, contactStatus: 'MESSAGE_QUEUED', whatsappReplyDeadlineAt: { $exists: true }, whatsappReplyReceivedAt: { $exists: false } }).sort({ whatsappReplyDeadlineAt: 1 }).select('_id').lean();
      if (waitingReview) await PatientReview.updateOne({ _id: waitingReview._id, whatsappReplyReceivedAt: { $exists: false } }, { $set: { whatsappReplyReceivedAt: event.timestamp ?? new Date() } });
      if (isOptOut) await Patient.updateOne({ _id: patients[0]._id, organizationId: patients[0].organizationId }, { $set: { 'whatsappConsent.status': 'OPTED_OUT', 'whatsappConsent.recordedAt': new Date() } });
    }
  }
  event.processedAt = new Date(); await event.save();
}
