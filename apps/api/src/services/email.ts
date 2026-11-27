import type { EmailDelivery, Role } from "@dravya/shared";
import nodemailer from "nodemailer";
import type { Logger } from "pino";

export type EmailMode = EmailDelivery["mode"];

export type WelcomeEmail = {
  to: string;
  fullName: string;
  employeeCode: string | null;
  role: Role;
  temporaryPassword: string;
  loginUrl: string;
};

export interface EmailService {
  readonly mode: EmailMode;
  /** Never throws: delivery failure must not undo or fail user creation. */
  sendWelcomeEmail(message: WelcomeEmail): Promise<EmailDelivery>;
}

export type EmailConfig = {
  from?: string | undefined;
  resendApiKey?: string | undefined;
  smtp?:
    | { host: string; port: number; secure: boolean; user?: string | undefined; pass?: string | undefined }
    | undefined;
};

const SEND_TIMEOUT_MS = 10_000;
const RESEND_ENDPOINT = "https://api.resend.com/emails";

const ROLE_LABELS: Record<Role, string> = {
  CEO: "Chief Executive Officer",
  SENIOR_MANAGER: "Senior Manager",
  RBM: "Regional Business Manager",
  ASM: "Area Sales Manager",
  MR: "Medical Representative",
};

/** Resend when RESEND_API_KEY is set, else SMTP when SMTP_HOST is set, else a logged no-op. */
export function createEmailService(config: EmailConfig, logger: Logger): EmailService {
  if (config.resendApiKey && config.from) {
    return wrap("resend", logger, (message) => sendViaResend(config.resendApiKey!, config.from!, message));
  }
  if (config.smtp && config.from) {
    const { host, port, secure, user, pass } = config.smtp;
    const transport = nodemailer.createTransport({
      host,
      port,
      secure,
      requireTLS: !secure,
      auth: user && pass ? { user, pass } : undefined,
      connectionTimeout: SEND_TIMEOUT_MS,
      greetingTimeout: SEND_TIMEOUT_MS,
      socketTimeout: SEND_TIMEOUT_MS,
    });
    return wrap("smtp", logger, async (message) => {
      const rendered = renderWelcomeEmail(message);
      await transport.sendMail({ from: config.from, to: message.to, ...rendered });
    });
  }
  return {
    mode: "dev_noop",
    async sendWelcomeEmail() {
      logger.warn({ mode: "dev_noop" }, "no email provider configured; welcome email not sent");
      return { sent: false, mode: "dev_noop" };
    },
  };
}

function wrap(mode: EmailMode, logger: Logger, send: (message: WelcomeEmail) => Promise<void>): EmailService {
  return {
    mode,
    async sendWelcomeEmail(message) {
      try {
        await send(message);
        return { sent: true, mode };
      } catch (err) {
        // Provider errors can echo recipients or credentials; log only their class and code.
        const e = err as { name?: unknown; code?: unknown; status?: unknown };
        logger.error({ mode, error: { name: e.name, code: e.code, status: e.status } }, "welcome email failed");
        return { sent: false, mode };
      }
    },
  };
}

async function sendViaResend(apiKey: string, from: string, message: WelcomeEmail): Promise<void> {
  const response = await fetch(RESEND_ENDPOINT, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
    body: JSON.stringify({ from, to: [message.to], ...renderWelcomeEmail(message) }),
    signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
  });
  if (!response.ok) {
    throw Object.assign(new Error("Resend rejected the message"), { name: "ResendError", status: response.status });
  }
}

export function renderWelcomeEmail(message: WelcomeEmail): { subject: string; text: string; html: string } {
  const role = ROLE_LABELS[message.role];
  const loginId = message.employeeCode ?? message.to;
  const subject = "Your Dravya account is ready";
  const text = [
    `Hello ${message.fullName},`,
    "",
    `A Dravya account has been created for you as ${role}.`,
    "",
    `Login ID: ${loginId}`,
    `Temporary password: ${message.temporaryPassword}`,
    `Sign in: ${message.loginUrl}`,
    "",
    "You will be asked to choose a new password the first time you sign in.",
    "If you did not expect this email, contact your manager.",
  ].join("\n");

  const h = escapeHtml;
  const html = `<!doctype html>
<html><body style="font-family:Arial,sans-serif;color:#1f2937;line-height:1.5">
<p>Hello ${h(message.fullName)},</p>
<p>A Dravya account has been created for you as <strong>${h(role)}</strong>.</p>
<table style="border-collapse:collapse">
<tr><td style="padding:4px 12px 4px 0">Login ID</td><td><strong>${h(loginId)}</strong></td></tr>
<tr><td style="padding:4px 12px 4px 0">Temporary password</td><td><code style="font-size:16px">${h(message.temporaryPassword)}</code></td></tr>
</table>
<p><a href="${h(message.loginUrl)}">Sign in to Dravya</a></p>
<p>You will be asked to choose a new password the first time you sign in.<br>
If you did not expect this email, contact your manager.</p>
</body></html>`;

  return { subject, text, html };
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}
