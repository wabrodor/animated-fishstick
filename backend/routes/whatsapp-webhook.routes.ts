import { Router, type Request, type Response } from 'express';
import { whatsappConfig } from '../config.js';
import { persistWebhookEvents, verifyWhatsAppSignature } from '../whatsapp-cloud-api.js';
import { scheduleWhatsAppWebhookEvent } from '../queues.js';

export const whatsappWebhookRouter = Router();
function rejectWebhook(reason: string): void {
  console.warn(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason }));
}

whatsappWebhookRouter.get('/', (req: Request, res: Response) => {
  const { 'hub.mode': mode, 'hub.verify_token': token, 'hub.challenge': challenge } = req.query;
  if (!whatsappConfig.verifyToken || mode !== 'subscribe' || token !== whatsappConfig.verifyToken || typeof challenge !== 'string') { res.sendStatus(403); return; }
  res.status(200).type('text/plain').send(challenge);
});
whatsappWebhookRouter.post('/', async (req: Request, res: Response) => {
  if (!whatsappConfig.enabled) { rejectWebhook('WHATSAPP_DISABLED'); res.sendStatus(503); return; }
  const rawBody = Buffer.isBuffer(req.body) ? req.body : null;
  if (!rawBody) { rejectWebhook('MISSING_RAW_REQUEST_BODY'); res.sendStatus(401); return; }
  const signature = req.header('x-hub-signature-256');
  if (!signature) { rejectWebhook('MISSING_SIGNATURE_HEADER'); res.sendStatus(401); return; }
  if (!whatsappConfig.appSecret) { rejectWebhook('MISSING_APP_SECRET'); res.sendStatus(401); return; }
  if (!verifyWhatsAppSignature(rawBody, signature)) { rejectWebhook('INVALID_SIGNATURE'); res.sendStatus(401); return; }
  let payload: unknown;
  try { payload = JSON.parse(rawBody.toString('utf8')); } catch { rejectWebhook('INVALID_JSON'); res.sendStatus(400); return; }
  try {
    const eventIds = await persistWebhookEvents(payload);
    for (const eventId of eventIds) await scheduleWhatsAppWebhookEvent(eventId);
    console.info(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_ACCEPTED', queuedEventCount: eventIds.length }));
    res.sendStatus(200);
  } catch {
    console.error(JSON.stringify({ type: 'WHATSAPP_WEBHOOK_REJECTED', reason: 'WEBHOOK_NOT_DURABLY_ACCEPTED' }));
    res.status(503).json({ error: { code: 'WEBHOOK_NOT_DURABLY_ACCEPTED' } });
  }
});
