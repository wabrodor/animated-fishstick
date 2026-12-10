import 'dotenv/config';
import { z } from 'zod';

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(5000),
  TRUST_PROXY: z.coerce.number().int().min(0).default(0),
  MONGO_URI: z.string().min(1),
  JWT_ACCESS_SECRET: z.string().min(32),
  JWT_ACCESS_TTL: z.string().default('5m'),
  REFRESH_SESSION_IDLE_DAYS: z.coerce.number().int().positive().max(365).default(30),
  REFRESH_SESSION_ABSOLUTE_DAYS: z.coerce.number().int().positive().max(730).default(90),
  REFRESH_ROTATION_GRACE_SECONDS: z.coerce.number().int().min(1).max(30).default(5),
  REFRESH_COOKIE_NAME: z.string().trim().min(1).default('apexcare_refresh'),
  REFRESH_COOKIE_SECURE: z.enum(['true', 'false']).optional(),
  REFRESH_COOKIE_SAME_SITE: z.enum(['lax', 'strict', 'none']).default('lax'),
  REFRESH_COOKIE_DOMAIN: z.string().trim().min(1).optional(),
  CORS_ORIGINS: z.string().default('http://localhost:3000'),
  EMAIL_SMTP_HOST: z.string().trim().min(1).default('smtp-pulse.com'),
  EMAIL_SMTP_PORT: z.coerce.number().int().min(1).max(65535).default(2525),
  EMAIL_SMTP_USER: z.string().trim().min(1).optional(),
  EMAIL_SMTP_PASS: z.string().min(1).optional(),
  EMAIL_PASSWORD: z.string().min(1).optional(),
  EMAIL_FROM: z.string().trim().email().optional(),
  WEB_APP_URL: z.string().url().default('http://localhost:3000'),
  REDIS_URL: z.string().default('redis://localhost:6379'),
  // A configured provider key enables AI features locally; a separate external
  // processing gate must also be enabled before any provider request is sent.
  AI_ENABLED: z.enum(['true', 'false']).default(process.env.AI_API_KEY || process.env.GROQ_API_KEY ? 'true' : 'false').transform((value) => value === 'true'),
  AI_PROVIDER: z.string().trim().min(1).optional(),
  AI_BASE_URL: z.string().url().optional(),
  AI_API_KEY: z.string().min(1).optional(),
  AI_MODEL: z.string().min(1).optional(),
  GROQ_API_KEY: z.string().min(1).optional(),
  GROQ_MODEL: z.string().min(1).optional(),
  DOCUMENT_STORAGE_PROVIDER: z.enum(['local', 's3']).optional(),
  PRESCRIPTION_STORAGE_PROVIDER: z.enum(['local', 's3']).default('local'),
  PRESCRIPTION_STORAGE_DIR: z.string().min(1).default('./storage/prescriptions'),
  PRESCRIPTION_S3_ENDPOINT: z.string().url().optional(),
  PRESCRIPTION_S3_REGION: z.string().min(1).default('auto'),
  PRESCRIPTION_S3_BUCKET: z.string().min(1).optional(),
  PRESCRIPTION_S3_ACCESS_KEY_ID: z.string().min(1).optional(),
  PRESCRIPTION_S3_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  PRESCRIPTION_S3_FORCE_PATH_STYLE: z.coerce.boolean().default(true),
  PRESCRIPTION_MAX_UPLOAD_BYTES: z.coerce.number().int().positive().max(10 * 1024 * 1024).default(5 * 1024 * 1024),
  PRESCRIPTION_OCR_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PRESCRIPTION_OCR_PROVIDER: z.enum(['paddleocr']).default('paddleocr'),
  PRESCRIPTION_OCR_BASE_URL: z.string().url().optional(),
  PRESCRIPTION_OCR_API_KEY: z.string().min(1).optional(),
  PRESCRIPTION_OCR_MODEL: z.string().min(1).optional(),
  PRESCRIPTION_OCR_TIMEOUT_MS: z.coerce.number().int().positive().max(300_000).default(120_000),
  PRESCRIPTION_STRUCTURING_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  PRESCRIPTION_STRUCTURING_BASE_URL: z.string().url().optional(),
  PRESCRIPTION_STRUCTURING_API_KEY: z.string().min(1).optional(),
  PRESCRIPTION_STRUCTURING_MODEL: z.string().min(1).optional(),
  PRESCRIPTION_STRUCTURING_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).default(30_000),
  MEDICAL_DOCUMENT_STRUCTURING_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  MEDICAL_DOCUMENT_STRUCTURING_BASE_URL: z.string().url().optional(),
  MEDICAL_DOCUMENT_STRUCTURING_API_KEY: z.string().min(1).optional(),
  MEDICAL_DOCUMENT_STRUCTURING_MODEL: z.string().min(1).optional(),
  MEDICAL_DOCUMENT_STRUCTURING_TIMEOUT_MS: z.coerce.number().int().positive().max(120_000).optional(),
  EXTERNAL_AI_PROCESSING_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  LAB_PDF_STORAGE_DIR: z.string().min(1).default('./storage/labs'),
  LAB_PDF_MAX_UPLOAD_BYTES: z.coerce.number().int().positive().max(25 * 1024 * 1024).default(10 * 1024 * 1024),
  APPOINTMENT_TIME_ZONE: z.string().min(1).default('Asia/Kolkata'),
  APPOINTMENT_DEFAULT_TIME: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).default('10:00'),
  OPD_HTN_TRIAGE_ENABLED: z.enum(['true', 'false']).default('false').transform((value) => value === 'true'),
  OPD_HTN_TRIAGE_APPROVAL_REFERENCE: z.string().trim().min(1).optional(),
}).superRefine((value, context) => {
  if (Boolean(value.EMAIL_SMTP_USER) !== Boolean(value.EMAIL_SMTP_PASS ?? value.EMAIL_PASSWORD)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['EMAIL_SMTP_USER'], message: 'Configure the SMTP login and SMTP password together.' });
  }
  if (value.NODE_ENV === 'production' && value.OPD_HTN_TRIAGE_ENABLED && !value.OPD_HTN_TRIAGE_APPROVAL_REFERENCE) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['OPD_HTN_TRIAGE_APPROVAL_REFERENCE'], message: 'A medical-director approval reference is required to enable hypertension OPD triage in production.' });
  }
  if (value.PRESCRIPTION_OCR_ENABLED && !value.PRESCRIPTION_OCR_BASE_URL) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['PRESCRIPTION_OCR_BASE_URL'], message: 'Required when prescription OCR is enabled.' });
  }
  if (value.PRESCRIPTION_OCR_ENABLED && !value.PRESCRIPTION_OCR_API_KEY) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['PRESCRIPTION_OCR_API_KEY'], message: 'Required when prescription OCR is enabled.' });
  }
  if ((value.PRESCRIPTION_STRUCTURING_ENABLED || value.MEDICAL_DOCUMENT_STRUCTURING_ENABLED)
    && !(value.MEDICAL_DOCUMENT_STRUCTURING_API_KEY || value.PRESCRIPTION_STRUCTURING_API_KEY || value.AI_API_KEY || value.GROQ_API_KEY)) {
    context.addIssue({ code: z.ZodIssueCode.custom, path: ['MEDICAL_DOCUMENT_STRUCTURING_API_KEY'], message: 'A compatible model API key is required when document structuring is enabled.' });
  }
  if (value.PRESCRIPTION_STRUCTURING_ENABLED || value.MEDICAL_DOCUMENT_STRUCTURING_ENABLED) {
    if (!(value.MEDICAL_DOCUMENT_STRUCTURING_BASE_URL || value.PRESCRIPTION_STRUCTURING_BASE_URL || value.AI_BASE_URL || value.GROQ_API_KEY)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['MEDICAL_DOCUMENT_STRUCTURING_BASE_URL'], message: 'A compatible chat-completions endpoint is required when document structuring is enabled.' });
    }
    if (!(value.MEDICAL_DOCUMENT_STRUCTURING_MODEL || value.PRESCRIPTION_STRUCTURING_MODEL || value.AI_MODEL || value.GROQ_MODEL || value.GROQ_API_KEY)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['MEDICAL_DOCUMENT_STRUCTURING_MODEL'], message: 'A model id is required when document structuring is enabled.' });
    }
  }
  if (value.EXTERNAL_AI_PROCESSING_ENABLED) {
    if (!(value.MEDICAL_DOCUMENT_STRUCTURING_API_KEY || value.PRESCRIPTION_STRUCTURING_API_KEY || value.AI_API_KEY || value.GROQ_API_KEY)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['EXTERNAL_AI_PROCESSING_ENABLED'], message: 'A model API key is required when external AI processing is enabled.' });
    }
    if (!(value.MEDICAL_DOCUMENT_STRUCTURING_BASE_URL || value.PRESCRIPTION_STRUCTURING_BASE_URL || value.AI_BASE_URL || value.GROQ_API_KEY)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['EXTERNAL_AI_PROCESSING_ENABLED'], message: 'A compatible model endpoint is required when external AI processing is enabled.' });
    }
    if (!(value.MEDICAL_DOCUMENT_STRUCTURING_MODEL || value.PRESCRIPTION_STRUCTURING_MODEL || value.AI_MODEL || value.GROQ_MODEL || value.GROQ_API_KEY)) {
      context.addIssue({ code: z.ZodIssueCode.custom, path: ['EXTERNAL_AI_PROCESSING_ENABLED'], message: 'A model id is required when external AI processing is enabled.' });
    }
  }
});

const parsedEnv = envSchema.parse(process.env);
if (parsedEnv.REFRESH_COOKIE_SAME_SITE === 'none' && parsedEnv.REFRESH_COOKIE_SECURE !== 'true' && parsedEnv.NODE_ENV !== 'production') {
  throw new Error('REFRESH_COOKIE_SAME_SITE=none requires REFRESH_COOKIE_SECURE=true.');
}
if (parsedEnv.REFRESH_COOKIE_SAME_SITE === 'none' && parsedEnv.REFRESH_COOKIE_SECURE === 'false') {
  throw new Error('REFRESH_COOKIE_SAME_SITE=none requires a secure refresh cookie.');
}
const configuredGroq = Boolean(parsedEnv.AI_API_KEY);
export const env = {
  ...parsedEnv,
  EMAIL_SMTP_PASS: parsedEnv.EMAIL_SMTP_PASS ?? parsedEnv.EMAIL_PASSWORD,
  REFRESH_COOKIE_SECURE: parsedEnv.REFRESH_COOKIE_SECURE === undefined ? parsedEnv.NODE_ENV === 'production' : parsedEnv.REFRESH_COOKIE_SECURE === 'true',
  AI_PROVIDER: parsedEnv.AI_PROVIDER ?? (configuredGroq ? 'groq-compatible' : 'openai-compatible'),
  AI_API_KEY: parsedEnv.AI_API_KEY ?? parsedEnv.GROQ_API_KEY,
  AI_BASE_URL: parsedEnv.AI_BASE_URL ?? (configuredGroq ? 'https://api.groq.com/openai/v1' : undefined),
  AI_MODEL: parsedEnv.AI_MODEL ?? parsedEnv.GROQ_MODEL ?? (configuredGroq ? 'openai/gpt-oss-120b' : undefined),
};
export const documentStorageProvider = env.DOCUMENT_STORAGE_PROVIDER ?? env.PRESCRIPTION_STORAGE_PROVIDER;
export const medicalDocumentStructuring = {
  enabled: env.MEDICAL_DOCUMENT_STRUCTURING_ENABLED || env.PRESCRIPTION_STRUCTURING_ENABLED,
  baseUrl: env.MEDICAL_DOCUMENT_STRUCTURING_BASE_URL ?? env.PRESCRIPTION_STRUCTURING_BASE_URL ?? env.AI_BASE_URL,
  apiKey: env.MEDICAL_DOCUMENT_STRUCTURING_API_KEY ?? env.PRESCRIPTION_STRUCTURING_API_KEY ?? env.AI_API_KEY,
  model: env.MEDICAL_DOCUMENT_STRUCTURING_MODEL ?? env.PRESCRIPTION_STRUCTURING_MODEL ?? env.AI_MODEL,
  timeoutMs: env.MEDICAL_DOCUMENT_STRUCTURING_TIMEOUT_MS ?? env.PRESCRIPTION_STRUCTURING_TIMEOUT_MS,
};
export const allowedOrigins = env.CORS_ORIGINS.split(',').map((origin) => origin.trim());
