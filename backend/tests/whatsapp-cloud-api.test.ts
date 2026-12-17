import { createHmac } from 'node:crypto';
import express from 'express';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { whatsappConfig } from '../config.js';

vi.mock('../config.js', async () => {
  const actual = await vi.importActual<typeof import('../config.js')>('../config.js');
  return { ...actual, whatsappConfig: { ...actual.whatsappConfig, enabled: true, verifyToken: 'whatsapp-test-verify-token', appSecret: 'whatsapp-test-app-secret', phoneNumberId: 'test-phone-id', businessAccountId: 'test-waba-id', accessToken: 'test-access-token', apiVersion: 'v27.0', testRecipients: ['+919999999999'], templates: { en: 'test_care_reminder', ml: 'test_care_reminder_ml' } } };
});
vi.mock('../queues.js', () => ({ scheduleWhatsAppWebhookEvent: vi.fn().mockResolvedValue(undefined), scheduleWhatsAppNoReplyCheck: vi.fn().mockResolvedValue(undefined) }));

import { normalizeE164, verifyWhatsAppSignature, sendWhatsAppTemplate, persistWebhookEvents, processWhatsAppWebhookEvent } from '../whatsapp-cloud-api.js';
import { whatsappWebhookRouter } from '../routes/whatsapp-webhook.routes.js';
import { Organization, Patient, PatientCommunication, User, WhatsAppInboundMessage, WhatsAppOptOut, WhatsAppWebhookEvent } from '../models.js';
import { scheduleWhatsAppNoReplyCheck } from '../queues.js';

const app = express();
app.use('/api/v1/webhooks/whatsapp', express.raw({ type: 'application/json', limit: '1mb' }), whatsappWebhookRouter);
app.use(express.json({ limit: '8mb', strict: true }));
let mongo: MongoMemoryServer;
let organizationId: mongoose.Types.ObjectId;
let patientId: mongoose.Types.ObjectId;

beforeAll(async () => {
  mongo = await MongoMemoryServer.create();
  await mongoose.connect(mongo.getUri());
  await Promise.all([Organization.init(), Patient.init(), User.init(), PatientCommunication.init(), WhatsAppWebhookEvent.init(), WhatsAppInboundMessage.init(), WhatsAppOptOut.init()]);
});
afterAll(async () => { await mongoose.disconnect(); await mongo.stop(); });
beforeEach(async () => {
  await Promise.all([Organization.deleteMany({}), Patient.deleteMany({}), User.deleteMany({}), PatientCommunication.deleteMany({}), WhatsAppWebhookEvent.deleteMany({}), WhatsAppInboundMessage.deleteMany({}), WhatsAppOptOut.deleteMany({})]);
  const org = await Organization.create({ name: 'WhatsApp test clinic', type: 'CLINIC' }); organizationId = org._id;
  const user = await User.create({ organizationId, name: 'Test clinician', email: `wa-${Date.now()}@example.com`, passwordHash: 'x', roles: ['CLINICIAN'] });
  const patient = await Patient.create({ organizationId, medicalRecordNumber: `WA-${Date.now()}`, name: { first: 'Test' }, assignedClinicianId: user._id, phone: '+919999999999', whatsapp: '+919999999999', preferredLanguage: 'en', whatsappConsent: { status: 'GRANTED', purpose: 'CARE_REMINDERS', source: 'WRITTEN', recordedAt: new Date(), recordedByUserId: user._id } });
  patientId = patient._id;
});

describe('WhatsApp Cloud API safety helpers', () => {
  it('validates E.164 without guessing or changing the country code', () => {
    expect(normalizeE164('+91 98765-43210')).toBe('+919876543210');
    expect(normalizeE164('9876543210')).toBeNull();
    expect(normalizeE164('+01234567890')).toBeNull();
  });

  it('verifies the exact original raw webhook bytes', () => {
    const raw = Buffer.from('{ "object":"whatsapp_business_account", "entry":[] }');
    const signature = `sha256=${createHmac('sha256', 'whatsapp-test-app-secret').update(raw).digest('hex')}`;
    expect(verifyWhatsAppSignature(raw, signature)).toBe(true);
    expect(verifyWhatsAppSignature(Buffer.from(raw.toString().replaceAll(' ', '')), signature)).toBe(false);
    expect(verifyWhatsAppSignature(raw, undefined)).toBe(false);
    expect(verifyWhatsAppSignature(raw, 'sha256=xyz')).toBe(false);
  });

  it('verifies Meta GET subscription challenges', async () => {
    await request(app).get('/api/v1/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'whatsapp-test-verify-token', 'hub.challenge': 'challenge-value' }).expect(200, 'challenge-value');
    await request(app).get('/api/v1/webhooks/whatsapp').query({ 'hub.mode': 'subscribe', 'hub.verify_token': 'wrong', 'hub.challenge': 'challenge-value' }).expect(403);
  });

  it('accepts a valid signature calculated over original request bytes before JSON parsing', async () => {
    const body = '{ "object":"whatsapp_business_account", "entry":[] }';
    const signature = `sha256=${createHmac('sha256', 'whatsapp-test-app-secret').update(body).digest('hex')}`;
    await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', signature).set('Content-Type', 'application/json').send(body).expect(200);
  });

  it('rejects a signature calculated with an incorrect App Secret', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const body = '{"object":"whatsapp_business_account","entry":[]}';
    const signature = `sha256=${createHmac('sha256', 'incorrect-meta-app-secret').update(body).digest('hex')}`;
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', signature).set('Content-Type', 'application/json').send(body).expect(401);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'INVALID_SIGNATURE' }));
    } finally { warn.mockRestore(); }
  });

  it('rejects a body modified after the signature was calculated', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const signedBody = '{"object":"whatsapp_business_account","entry":[]}';
    const modifiedBody = '{ "object":"whatsapp_business_account","entry":[]}';
    const signature = `sha256=${createHmac('sha256', 'whatsapp-test-app-secret').update(signedBody).digest('hex')}`;
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', signature).set('Content-Type', 'application/json').send(modifiedBody).expect(401);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'INVALID_SIGNATURE' }));
    } finally { warn.mockRestore(); }
  });

  it('reports a missing signature header without accepting the request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('Content-Type', 'application/json').send('{"object":"whatsapp_business_account","entry":[]}').expect(401);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'MISSING_SIGNATURE_HEADER' }));
    } finally { warn.mockRestore(); }
  });

  it('reports when raw-body middleware did not receive an applicable request body', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('Content-Type', 'application/octet-stream').send(Buffer.from('not-json')).expect(401);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'MISSING_RAW_REQUEST_BODY' }));
    } finally { warn.mockRestore(); }
  });

  it('reports a missing App Secret without accepting the request', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const previousAppSecret = whatsappConfig.appSecret;
    whatsappConfig.appSecret = undefined;
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', 'sha256=irrelevant').set('Content-Type', 'application/json').send('{"object":"whatsapp_business_account","entry":[]}').expect(401);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'MISSING_APP_SECRET' }));
    } finally { whatsappConfig.appSecret = previousAppSecret; warn.mockRestore(); }
  });

  it('reports invalid JSON after a valid raw-body signature', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const body = '{not-json';
    const signature = `sha256=${createHmac('sha256', 'whatsapp-test-app-secret').update(body).digest('hex')}`;
    try {
      await request(app).post('/api/v1/webhooks/whatsapp').set('X-Hub-Signature-256', signature).set('Content-Type', 'application/json').send(body).expect(400);
      expect(warn).toHaveBeenCalledWith(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'INVALID_JSON' }));
    } finally { warn.mockRestore(); }
  });

  it('sends a template and stores Meta acceptance without claiming delivery', async () => {
    const communication = await PatientCommunication.create({ organizationId, patientId, carePlanId: new mongoose.Types.ObjectId(), purpose: 'CARE_TASK_REMINDER', channel: 'WHATSAPP', language: 'en', message: 'Private source text is not sent.', status: 'QUEUED', idempotencyKey: 'task:test:v1' });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ messages: [{ id: 'wamid.accepted-test' }] }) });
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWhatsAppTemplate(String(communication._id));
      const saved = await PatientCommunication.findById(communication._id).lean();
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toMatchObject({ to: '+919999999999', type: 'template', template: { name: 'test_care_reminder' } });
      expect(saved).toMatchObject({ status: 'ACCEPTED', providerMessageId: 'wamid.accepted-test' });
      expect(scheduleWhatsAppNoReplyCheck).not.toHaveBeenCalled();
    } finally { vi.unstubAllGlobals(); }
  });

  it('blocks an invalid stored WhatsApp recipient before calling Meta', async () => {
    const communication = await PatientCommunication.create({ organizationId, patientId, carePlanId: new mongoose.Types.ObjectId(), purpose: 'CARE_TASK_REMINDER', channel: 'WHATSAPP', language: 'en', message: 'Reminder', status: 'QUEUED', idempotencyKey: 'task:invalid-recipient:v1' });
    await Patient.updateOne({ _id: patientId }, { $set: { whatsapp: '9876543210' } });
    const fetchMock = vi.fn();
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    vi.stubGlobal('fetch', fetchMock);
    try {
      await sendWhatsAppTemplate(String(communication._id));
      const saved = await PatientCommunication.findById(communication._id).lean();
      expect(fetchMock).not.toHaveBeenCalled();
      expect(saved).toMatchObject({ status: 'FAILED', failureReason: 'INVALID_RECIPIENT', attemptCount: 0 });
      expect(info).toHaveBeenCalledWith(expect.stringContaining('"reason":"INVALID_RECIPIENT"'));
    } finally { vi.unstubAllGlobals(); info.mockRestore(); }
  });

  it('deduplicates batched inbound/status events, updates delivery, and suppresses STOP', async () => {
    const outbound = await PatientCommunication.create({ organizationId, patientId, carePlanId: new mongoose.Types.ObjectId(), purpose: 'CARE_TASK_REMINDER', channel: 'WHATSAPP', language: 'en', message: 'Reminder', status: 'ACCEPTED', providerMessageId: 'wamid.status-test', idempotencyKey: 'task:status:v1' });
    const payload = { object: 'whatsapp_business_account', entry: [{ id: 'test-waba-id', changes: [{ field: 'messages', value: { messages: [{ id: 'wamid.inbound-stop', from: '919999999999', timestamp: '1797247800', text: { body: ' stop ' } }], statuses: [{ id: 'wamid.status-test', status: 'delivered', timestamp: '1797247801' }] } }] }] };
    const ids = await persistWebhookEvents(payload);
    expect(ids).toHaveLength(2);
    for (const id of ids) await processWhatsAppWebhookEvent(id);
    expect(await persistWebhookEvents(payload)).toHaveLength(0);
    expect(await WhatsAppInboundMessage.findOne({ providerMessageId: 'wamid.inbound-stop' }).lean()).toMatchObject({ matchStatus: 'MATCHED', isOptOut: true, patientId });
    expect(await WhatsAppOptOut.exists({ phone: '+919999999999' })).toBeTruthy();
    expect((await Patient.findById(patientId).lean())?.whatsappConsent?.status).toBe('OPTED_OUT');
    expect((await PatientCommunication.findById(outbound._id).lean())?.status).toBe('DELIVERED');
  });
});
