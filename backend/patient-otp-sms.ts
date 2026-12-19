import { env } from './config.js';

export type PatientOtpSmsResult = { provider: 'console' | 'msg91'; providerMessageId?: string };

/** Deliver a patient OTP. The OTP itself is never returned to the API caller. */
export async function sendPatientOtpSms(input: { phoneE164: string; otp: string; purpose: 'ACTIVATION' | 'LOGIN' | 'PIN_RESET' }): Promise<PatientOtpSmsResult> {
  if (!/^\+[1-9]\d{7,14}$/.test(input.phoneE164)) throw new Error('PATIENT_PHONE_INVALID');
  if (env.PATIENT_OTP_SMS_PROVIDER === 'console') {
    if (env.NODE_ENV === 'production') throw new Error('PATIENT_OTP_CONSOLE_PROVIDER_FORBIDDEN');
    // Development-only delivery. Do not expose the OTP in API responses or logs in production.
    console.info(`[PATIENT_OTP_DEV] ${input.purpose} OTP for ${input.phoneE164}: ${input.otp}`);
    return { provider: 'console' };
  }

  if (!env.MSG91_AUTH_KEY || !env.MSG91_PATIENT_OTP_TEMPLATE_ID) throw new Error('MSG91_PATIENT_OTP_NOT_CONFIGURED');
  const recipient: Record<string, string> = { mobiles: input.phoneE164.replace(/^\+/, '') };
  recipient[env.MSG91_PATIENT_OTP_VARIABLE] = input.otp;
  const response = await fetch('https://control.msg91.com/api/v5/flow', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', authkey: env.MSG91_AUTH_KEY },
    body: JSON.stringify({ template_id: env.MSG91_PATIENT_OTP_TEMPLATE_ID, recipients: [recipient] }),
    signal: AbortSignal.timeout(10_000),
  });
  const responseText = await response.text();
  let parsed: { type?: string; request_id?: string; message?: string; data?: { message_id?: string } } | null = null;
  try {
    const value: unknown = JSON.parse(responseText);
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const record = value as Record<string, unknown>;
      const data = record.data && typeof record.data === 'object' && !Array.isArray(record.data)
        ? record.data as Record<string, unknown>
        : undefined;
      parsed = {
        ...(typeof record.type === 'string' ? { type: record.type } : {}),
        ...(typeof record.request_id === 'string' ? { request_id: record.request_id } : {}),
        ...(typeof record.message === 'string' ? { message: record.message } : {}),
        ...(data && typeof data.message_id === 'string' ? { data: { message_id: data.message_id } } : {}),
      };
    }
  } catch { /* Some provider accounts return a plain success message. */ }
  if (!response.ok || parsed?.type?.toLowerCase() === 'error') {
    // Do not log request payload because it contains the OTP.
    console.error('MSG91 patient OTP delivery failed.', { status: response.status, response: responseText.slice(0, 500) });
    throw new Error('PATIENT_OTP_DELIVERY_FAILED');
  }
  const providerMessageId = parsed?.request_id ?? parsed?.data?.message_id;
  return { provider: 'msg91', ...(providerMessageId ? { providerMessageId } : {}) };
}
