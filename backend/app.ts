import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import { pinoHttp } from 'pino-http';
import rateLimit from 'express-rate-limit';
import mongoose from 'mongoose';
import { allowedOrigins, env } from './config.js';
import { requireAuth } from './auth.js';
import { requirePatientAuth } from './patient-auth.js';
import { isKnownValidationError, protectedRouter, publicRouter } from './routes.js';
import { redisConnection } from './queues.js';
import { WORKER_HEARTBEAT_KEY, WORKER_HEARTBEAT_TTL_SECONDS } from './health.js';
import { whatsappWebhookRouter } from './routes/whatsapp-webhook.routes.js';
import { serializeHttpRequest } from './http-log.js';

export const app = express();
app.disable('x-powered-by');
app.set('trust proxy', env.TRUST_PROXY);
app.use(helmet({ contentSecurityPolicy: false }));
app.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use(cors({ origin: (origin, callback) => callback(null, !origin || allowedOrigins.includes(origin)), credentials: true, methods: ['GET', 'POST', 'PUT', 'PATCH'], allowedHeaders: ['Content-Type', 'Authorization', 'Idempotency-Key', 'X-File-Name', 'X-ApexCare-Client', 'X-Patient-Review-Id', 'X-Lab-Order-Id'] }));
// Meta signs the exact bytes; mount its public route before the global JSON parser.
app.use('/api/v1/webhooks/whatsapp', express.raw({ type: 'application/json', limit: '1mb' }), whatsappWebhookRouter);
app.use(express.json({ limit: '8mb', strict: true }));

const authRateLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { error: { code: 'RATE_LIMITED', message: 'Too many authentication attempts. Try again later.' } },
});
// app.use(pinoHttp({
//   serializers: { req: serializeHttpRequest },
//   redact: ['req.headers.authorization', 'req.headers.cookie', 'req.body.password', 'req.body.newPassword', 'req.body.token', 'res.headers.set-cookie'],
// }));

app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
app.get('/ready', async (_req, res) => {
  const database = mongoose.connection.readyState === 1;
  let redis = false;
  let worker = false;
  const timeout = (ms: number) => new Promise<null>((resolve) => {
    const timer = setTimeout(() => resolve(null), ms);
    timer.unref?.();
  });
  try {
    redis = (await Promise.race([redisConnection.ping(), timeout(2000)])) === 'PONG';
    if (redis) {
      const cutoff = Date.now() - WORKER_HEARTBEAT_TTL_SECONDS * 1000;
      const activeWorkers = await Promise.race([redisConnection.zcount(WORKER_HEARTBEAT_KEY, cutoff, '+inf'), timeout(2000)]);
      worker = typeof activeWorkers === 'number' && activeWorkers > 0;
    }
  } catch {
    redis = false;
  }
  const dependencies = { database, redis, worker };
  const ready = Object.values(dependencies).every(Boolean);
  res.status(ready ? 200 : 503).json({ status: ready ? 'ready' : 'not_ready', dependencies });
});
app.use('/api/v1/auth/login', authRateLimit);
app.use('/api/v1/auth/register-organization', authRateLimit);

// Password reset request rate limit: 5 requests per IP in 15 minutes.
app.use('/api/v1/auth/forgot-password', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many password reset requests. Try again later.',
    },
  },
}));

// Password reset submission rate limit: 10 requests per IP in 15 minutes.
app.use('/api/v1/auth/reset-password', rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  skip: () => env.NODE_ENV === 'test',
  message: {
    error: {
      code: 'RATE_LIMITED',
      message: 'Too many password reset attempts. Request a new link later.',
    },
  },
}));



app.use('/api/v1/auth/refresh', rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false, message: { error: { code: 'RATE_LIMITED', message: 'Too many session refresh requests. Try again shortly.' } } }));

// Patient activation, OTP verification and PIN recovery have independent per-IP limits.
const patientOtpRateLimit = (limit: number, message: string) => rateLimit({ windowMs: 15 * 60 * 1000, limit, standardHeaders: 'draft-7', legacyHeaders: false, skip: () => env.NODE_ENV === 'test', message: { error: { code: 'RATE_LIMITED', message } } });
app.use('/api/v1/patient-auth/activation/request-otp', patientOtpRateLimit(10, 'Too many activation OTP requests. Try again later.'));
app.use('/api/v1/patient-auth/activation/verify-otp', patientOtpRateLimit(20, 'Too many activation verification attempts. Try again later.'));
app.use('/api/v1/patient-auth/login/request-otp', patientOtpRateLimit(15, 'Too many patient login attempts. Try again later.'));
app.use('/api/v1/patient-auth/login/verify-otp', patientOtpRateLimit(20, 'Too many OTP verification attempts. Try again later.'));
app.use('/api/v1/patient-auth/pin-reset/request-otp', patientOtpRateLimit(5, 'Too many PIN reset requests. Try again later.'));
app.use('/api/v1/patient-auth/pin-reset/verify-otp', patientOtpRateLimit(10, 'Too many PIN reset verification attempts. Try again later.'));
app.use('/api/v1/patient-auth/refresh', rateLimit({ windowMs: 60_000, limit: 30, standardHeaders: 'draft-7', legacyHeaders: false }));
app.use('/api/v1', publicRouter);

// Patient access tokens are authenticated separately. Non-patient tokens skip
// this router and continue to the existing, unchanged staff auth middleware.
const patientAuthenticatedRouter = express.Router();
patientAuthenticatedRouter.use(requirePatientAuth);
patientAuthenticatedRouter.use(protectedRouter);
app.use('/api/v1', patientAuthenticatedRouter);
app.use('/api/v1', requireAuth, protectedRouter);

app.use((_req, res) => res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found.' } }));
app.use((error: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
  if (isKnownValidationError(error)) { res.status(422).json({ error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: error.flatten() } }); return; }
  if (env.NODE_ENV !== 'test') console.error(error);
  res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'An unexpected error occurred.' } });
});
