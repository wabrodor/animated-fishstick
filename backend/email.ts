import nodemailer from 'nodemailer';
import type { Transporter } from 'nodemailer';
import { env } from './config.js';

type AccountRole =
  | 'PLATFORM_ADMIN'
  | 'CLINIC_ADMIN'
  | 'CLINICIAN'
  | 'CLINIC_COORDINATOR'
  | 'APEXCARE_COORDINATOR'
  | 'APEXCARE_DIETITIAN'
  | 'APEXCARE_SPECIALIST'
  | 'PATIENT';

type AccountEmailInput = {
  name: string;
  email: string;
  roles: string[];
  organizationName?: string;
};

const brand = 'ApexCare';
let transporter: Transporter | undefined;

const roleTemplates: Record<AccountRole, { workspace: string; loginPath: string; signInTitle: string; signInCopy: string }> = {
  PLATFORM_ADMIN: {
    workspace: 'Platform Console', loginPath: '/platform/login',
    signInTitle: 'Platform administrator sign-in',
    signInCopy: 'A sign-in was recorded for your ApexCare platform administration account.',
  },
  CLINIC_ADMIN: {
    workspace: 'Clinic Administration', loginPath: '/clinic/login',
    signInTitle: 'Clinic administrator sign-in',
    signInCopy: 'A sign-in was recorded for your clinic administration account.',
  },
  CLINICIAN: {
    workspace: 'Clinical Workspace', loginPath: '/clinic/login',
    signInTitle: 'Clinician sign-in',
    signInCopy: 'A sign-in was recorded for your clinician account.',
  },
  CLINIC_COORDINATOR: {
    workspace: 'Clinic Coordination', loginPath: '/clinic/login',
    signInTitle: 'Care coordinator sign-in',
    signInCopy: 'A sign-in was recorded for your clinic coordination account.',
  },
  APEXCARE_COORDINATOR: {
    workspace: 'ApexCare Coordination', loginPath: '/apex/login',
    signInTitle: 'ApexCare coordinator sign-in',
    signInCopy: 'A sign-in was recorded for your ApexCare coordination account.',
  },
  APEXCARE_DIETITIAN: {
    workspace: 'ApexCare Dietitian Workspace', loginPath: '/apex/login',
    signInTitle: 'Dietitian sign-in',
    signInCopy: 'A sign-in was recorded for your ApexCare dietitian account.',
  },
  APEXCARE_SPECIALIST: {
    workspace: 'ApexCare Specialist Workspace', loginPath: '/apex/login',
    signInTitle: 'Specialist sign-in',
    signInCopy: 'A sign-in was recorded for your ApexCare specialist account.',
  },
  PATIENT: {
    workspace: 'Patient Portal', loginPath: '/patient/login',
    signInTitle: 'Patient portal sign-in',
    signInCopy: 'A sign-in was recorded for your ApexCare patient portal account.',
  },
};

function roleTemplate(roles: string[]) {
  const role = roles.find((item): item is AccountRole => item in roleTemplates);
  return roleTemplates[role ?? 'CLINIC_ADMIN'];
}

function escapeHtml(value: string) {
  const entities: Record<string, string> = {
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  };
  return value.replace(/[&<>"']/g, (character) => entities[character]!);
}

function emailShell(input: { preheader: string; title: string; greeting: string; body: string; actionLabel: string; actionUrl: string; footer?: string }) {
  const title = escapeHtml(input.title);
  const greeting = escapeHtml(input.greeting);
  const preheader = escapeHtml(input.preheader);
  const actionLabel = escapeHtml(input.actionLabel);
  const actionUrl = escapeHtml(input.actionUrl);
  const footer = escapeHtml(input.footer ?? 'If you need help accessing your account, contact your organization administrator.');
  return `<!doctype html><html><body style="margin:0;background:#f2f5f9;font-family:Arial,Helvetica,sans-serif;color:#1f2d3d"><div style="display:none;max-height:0;overflow:hidden;opacity:0">${preheader}</div><table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background:#f2f5f9;padding:32px 12px"><tr><td align="center"><table role="presentation" width="600" cellspacing="0" cellpadding="0" style="max-width:600px;width:100%;background:#fff;border:1px solid #e3eaf1;border-radius:18px;overflow:hidden"><tr><td style="padding:24px 32px;background:#12365a;color:#fff"><div style="font-size:12px;letter-spacing:1.5px;font-weight:bold">${brand.toUpperCase()}</div><div style="margin-top:6px;font-size:13px;color:#c8d9eb">Secure care, connected</div></td></tr><tr><td style="padding:32px"><div style="font-size:13px;color:#718096">${greeting}</div><h1 style="margin:10px 0 16px;font-size:24px;line-height:1.3;color:#17324e">${title}</h1>${input.body}<p style="margin:24px 0"><a href="${actionUrl}" style="display:inline-block;padding:13px 20px;border-radius:10px;background:#1769c2;color:#fff;text-decoration:none;font-weight:bold;font-size:14px">${actionLabel}</a></p><p style="margin:26px 0 0;padding-top:18px;border-top:1px solid #e8edf3;color:#718096;font-size:12px;line-height:1.6">${footer}</p></td></tr></table><div style="padding:18px 8px;color:#94a3b3;font-size:11px">This is an automated account email from ${brand}.</div></td></tr></table></body></html>`;
}

function getTransporter() {
  if (!env.EMAIL_SMTP_USER || !env.EMAIL_SMTP_PASS) return null;
  if (!transporter) {
    const secure = env.EMAIL_SMTP_PORT === 465;
    transporter = nodemailer.createTransport({
      host: env.EMAIL_SMTP_HOST,
      port: env.EMAIL_SMTP_PORT,
      secure,
      requireTLS: !secure,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
      auth: { user: env.EMAIL_SMTP_USER, pass: env.EMAIL_SMTP_PASS },
    });
  }
  return transporter;
}

async function sendMail(input: { to: string; subject: string; html: string; text: string }) {
  const mailer = getTransporter();
  if (!mailer) return { sent: false, code: 'SMTP_NOT_CONFIGURED', message: 'Set EMAIL_SMTP_USER and EMAIL_PASSWORD (or EMAIL_SMTP_PASS), then restart the backend.' };
  try {
    await mailer.sendMail({
      from: { address: env.EMAIL_FROM ?? env.EMAIL_SMTP_USER!, name: brand },
      to: input.to,
      subject: input.subject,
      html: input.html,
      text: input.text,
    });
    return { sent: true as const, message: 'The SMTP server accepted the test message. Check the recipient inbox and spam folder.' };
  } catch (error) {
    const failure = smtpFailure(error);
    console.warn('ApexCare email delivery failed.', { code: failure.code });
    return { sent: false as const, ...failure };
  }
}

function smtpFailure(error: unknown) {
  const details = error && typeof error === 'object' ? error as { code?: unknown } : {};
  const code = typeof details.code === 'string' ? details.code.toUpperCase() : '';
  if (code === 'EAUTH' || code === '535') {
    return { code: 'SMTP_AUTH_FAILED', message: 'SendPulse rejected the SMTP credentials. Set EMAIL_SMTP_USER to the SMTP Login from the SendPulse SMTP dashboard, and set EMAIL_PASSWORD to its current SMTP Password. EMAIL_API_KEY is not used for SMTP.' };
  }
  if (code === 'EENVELOPE' || code === '550') {
    return { code: 'SMTP_SENDER_REJECTED', message: 'SendPulse rejected the sender or recipient. Set EMAIL_FROM to an address verified in SendPulse and confirm the recipient address is valid.' };
  }
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ENOTFOUND', 'EHOSTUNREACH', 'ETLS'].includes(code)) {
    return { code: 'SMTP_CONNECTION_FAILED', message: 'The SMTP server could not be reached or TLS negotiation failed. Check EMAIL_SMTP_HOST and EMAIL_SMTP_PORT, outbound network access, and use port 2525, 465, or 587.' };
  }
  return { code: 'SMTP_CHECK_FAILED', message: 'SMTP verification failed. Check the SendPulse SMTP credentials, verified sender address, host, and port.' };
}

export async function verifyEmailTransport() {
  const mailer = getTransporter();
  if (!mailer) {
    return {
      configured: false,
      verified: false,
      code: 'SMTP_NOT_CONFIGURED',
      message: 'Set EMAIL_SMTP_USER and EMAIL_PASSWORD (or EMAIL_SMTP_PASS), then restart the backend.',
    };
  }
  try {
    await mailer.verify();
    return { configured: true, verified: true, message: 'SMTP login and connection verified. No email was sent.' };
  } catch (error) {
    return { configured: true, verified: false, ...smtpFailure(error) };
  }
}

export async function sendEmailTest(recipient: { name: string; email: string }) {
  const name = escapeHtml(recipient.name);
  const html = emailShell({
    preheader: 'ApexCare SMTP test message.',
    title: 'Email delivery test',
    greeting: `Hello ${name},`,
    body: '<p style="color:#43546a;font-size:14px;line-height:1.7">This message confirms that the ApexCare backend authenticated with SMTP and submitted a message to SendPulse.</p>',
    actionLabel: 'Open clinic sign-in',
    actionUrl: `${env.WEB_APP_URL.replace(/\/$/, '')}/clinic/login`,
    footer: 'This is a test requested from the ApexCare platform administration workspace.',
  });
  return sendMail({
    to: recipient.email,
    subject: `${brand} email delivery test`,
    html,
    text: `Hello ${recipient.name}, this is a test email from the ApexCare platform administrator. The SMTP server accepted this message.`,
  });
}

function loginUrl(roles: string[]) {
  return `${env.WEB_APP_URL.replace(/\/$/, '')}${roleTemplate(roles).loginPath}`;
}

export async function sendAccountInvitation(input: AccountEmailInput & { temporaryPassword: string; inviteToken?: string }) {
  const template = roleTemplate(input.roles);
  const name = escapeHtml(input.name);
  const organization = input.organizationName ? escapeHtml(input.organizationName) : 'ApexCare';
  const temporaryPassword = escapeHtml(input.temporaryPassword);
  const baseLoginUrl = loginUrl(input.roles);
  const actionUrl = input.inviteToken
    ? `${baseLoginUrl}?invite=${encodeURIComponent(input.inviteToken)}`
    : baseLoginUrl;
  const html = emailShell({
    preheader: `Your ${template.workspace} account is ready.`,
    title: `Welcome to ${template.workspace}`,
    greeting: `Hello ${name},`,
    body: `<p style="color:#43546a;font-size:14px;line-height:1.7">Your account for <strong>${organization}</strong> is ready. Use the button below for one-click sign-in, or sign in manually with the temporary credentials below. You will be asked to choose a new password when you first sign in.</p><div style="padding:16px 18px;border:1px solid #dce6f0;border-radius:12px;background:#f7fafe"><div style="margin-bottom:9px;color:#748398;font-size:11px;text-transform:uppercase;letter-spacing:.7px">Sign-in email</div><div style="margin-bottom:15px;color:#213d5b;font-size:14px;font-weight:bold">${escapeHtml(input.email)}</div><div style="margin-bottom:7px;color:#748398;font-size:11px;text-transform:uppercase;letter-spacing:.7px">Temporary password</div><code style="color:#213d5b;font-size:15px;word-break:break-all">${temporaryPassword}</code></div>`,
    actionLabel: 'Open secure sign-in',
    actionUrl,
    footer: 'For security, change this temporary password immediately after your first sign-in. If you did not expect this account, contact your organization administrator.',
  });
  return (await sendMail({
    to: input.email,
    subject: `${brand} ${template.workspace} account details`,
    html,
    text: `Hello ${input.name},\n\nYour account for ${input.organizationName ?? brand} is ready. Open ${actionUrl} to sign in directly, or sign in at ${baseLoginUrl} using ${input.email} and the temporary password provided in this email. You must change it at first sign-in.`,
  })).sent;
}

export async function sendRegistrationConfirmation(input: AccountEmailInput) {
  const template = roleTemplate(input.roles);
  const name = escapeHtml(input.name);
  const organization = input.organizationName ? escapeHtml(input.organizationName) : 'ApexCare';
  const html = emailShell({
    preheader: `Your ${template.workspace} registration is complete.`,
    title: `Welcome to ${template.workspace}`,
    greeting: `Hello ${name},`,
    body: `<p style="color:#43546a;font-size:14px;line-height:1.7">Your account for <strong>${organization}</strong> has been created. You can now sign in with the password you chose during registration.</p>`,
    actionLabel: 'Go to sign in',
    actionUrl: loginUrl(input.roles),
  });
  return (await sendMail({ to: input.email, subject: `Welcome to ${brand}`, html, text: `Hello ${input.name}, your account for ${input.organizationName ?? brand} has been created. Sign in at ${loginUrl(input.roles)} with the password you chose during registration.` })).sent;
}
export async function sendPasswordResetEmail(
  input: AccountEmailInput & { token: string },
) {
  const name = escapeHtml(input.name);

  const resetUrl = new URL(
    `${env.WEB_APP_URL.replace(/\/$/, '')}/account/reset-password`,
  );

  // Store the bearer token in the URL fragment.
  // Fragments are not sent to the backend in HTTP requests.
  resetUrl.hash = new URLSearchParams({
    token: input.token,
    next: loginUrl(input.roles),
  }).toString();

  const actionUrl = resetUrl.toString();

  const html = emailShell({
    preheader: 'Reset your ApexCare account password.',
    title: 'Reset your password',
    greeting: `Hello ${name},`,
    body: `
      <p style="color:#43546a;font-size:14px;line-height:1.7">
        We received a request to reset the password for your ApexCare account.
        Use the secure link below to choose a new password.
        This link expires in 30 minutes and can only be used once.
      </p>
      <p style="color:#43546a;font-size:13px;line-height:1.6">
        If you did not request a password reset, you can ignore this email.
        Your existing password will remain unchanged.
      </p>
    `,
    actionLabel: 'Reset password',
    actionUrl,
    footer: `Password reset requested for ${input.email}. For your security, never share this link with anyone.`,
  });

  const result = await sendMail({
    to: input.email,
    subject: `${brand} password reset`,
    html,
    text: `Hello ${input.name},

We received a request to reset your ApexCare password.
Open this secure link within 30 minutes:

${actionUrl}

The link can only be used once.

If you did not request this, ignore this email.
Your existing password will remain unchanged.`,
  });

  return result.sent;
}


export async function sendLoginNotification(input: AccountEmailInput & { loggedInAt: Date }) {
  const template = roleTemplate(input.roles);
  const name = escapeHtml(input.name);
  const organization = input.organizationName ? escapeHtml(input.organizationName) : 'ApexCare';
  const time = input.loggedInAt.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' });
  const html = emailShell({
    preheader: `A sign-in to your ${template.workspace} account was recorded.`,
    title: template.signInTitle,
    greeting: `Hello ${name},`,
    body: `<p style="color:#43546a;font-size:14px;line-height:1.7">${escapeHtml(template.signInCopy)}</p><div style="padding:14px 16px;border:1px solid #dce6f0;border-radius:12px;background:#f7fafe"><div style="color:#748398;font-size:11px;text-transform:uppercase;letter-spacing:.7px">Workspace</div><div style="margin:5px 0 13px;color:#213d5b;font-size:14px;font-weight:bold">${escapeHtml(template.workspace)}</div><div style="color:#748398;font-size:11px;text-transform:uppercase;letter-spacing:.7px">Time</div><div style="margin-top:5px;color:#213d5b;font-size:13px">${escapeHtml(time)} IST</div><div style="margin-top:13px;color:#748398;font-size:11px;text-transform:uppercase;letter-spacing:.7px">Organization</div><div style="margin-top:5px;color:#213d5b;font-size:13px">${organization}</div></div><p style="color:#43546a;font-size:13px;line-height:1.6">If this sign-in was not yours, contact your organization administrator and change your password.</p>`,
    actionLabel: 'Open your workspace',
    actionUrl: loginUrl(input.roles),
    footer: `Security notification for ${escapeHtml(input.email)}.`,
  });
  return (await sendMail({ to: input.email, subject: `${brand} sign-in notification · ${template.workspace}`, html, text: `Hello ${input.name}, ${template.signInCopy}\nWorkspace: ${template.workspace}\nOrganization: ${input.organizationName ?? brand}\nTime: ${time} IST\nIf this sign-in was not yours, contact your organization administrator and change your password.` })).sent;
}
