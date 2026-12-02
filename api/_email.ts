import { getIntegrationSettings } from "./_integration-settings.js";

const BREVO_ENDPOINT = "https://api.brevo.com/v3/smtp/email";

export interface EmailSendResult {
  ok: boolean;
  skipped?: boolean;
  reason?: string;
  status: number;            // suggested HTTP status for the endpoint
  error?: string;
  messageId?: string | null;
  recipients?: string[];
}

function serviceFetch(path: string, init: RequestInit = {}): Promise<Response> {
  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const serviceKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
  return fetch(`${supabaseUrl}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: serviceKey || "",
      Authorization: `Bearer ${serviceKey || ""}`,
      "Content-Type": "application/json",
      ...(init.headers as Record<string, string> | undefined),
    },
  });
}

/** Split a free-text list into unique, lower-cased, valid email addresses. */
export function normaliseEmails(input: unknown): { ok: string[]; bad: string[] } {
  const raw = Array.isArray(input) ? input.join(",") : String(input ?? "");
  const ok: string[] = [];
  const bad: string[] = [];
  for (const piece of raw.split(/[\s,;]+/).filter(Boolean)) {
    const email = piece.trim().toLowerCase();
    if (/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) ok.push(email);
    else bad.push(piece);
  }
  return { ok: Array.from(new Set(ok)), bad };
}

/** Wrap a plain-text body in a simple, professional transactional HTML shell. */
export function buildHtml(subject: string, bodyText: string): string {
  const safe = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  const paragraphs = bodyText
    .split(/\n{2,}/)
    .map((block) => `<p style="margin:0 0 14px;line-height:1.6;color:#334155;font-size:14px;">${safe(block).replace(/\n/g, "<br/>")}</p>`)
    .join("");
  return `<!doctype html><html><body style="margin:0;background:#f1f5f9;padding:24px;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:560px;margin:0 auto;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:#0f172a;padding:16px 24px;">
      <span style="color:#fbbf24;font-weight:800;letter-spacing:2px;font-size:15px;">LAWMIND</span>
      <span style="color:#94a3b8;font-size:11px;"> · Legal Practice Software</span>
    </div>
    <div style="padding:24px;">
      <h1 style="margin:0 0 16px;font-size:17px;color:#0f172a;">${safe(subject)}</h1>
      ${paragraphs}
    </div>
    <div style="background:#f8fafc;padding:12px 24px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:11px;">
      Automated update from LawMind. Please do not reply to this email.
    </div>
  </div></body></html>`;
}

async function logEmail(row: Record<string, unknown>): Promise<void> {
  await serviceFetch("email_logs", {
    method: "POST",
    headers: { Prefer: "return=minimal" },
    body: JSON.stringify(row),
  }).catch(() => undefined);
}

export interface SendEventEmailInput {
  /** Short event key, e.g. "case_created" — stored as the log template and in the source. */
  event: string;
  subject: string;
  /** Plain-text body; wrapped into HTML. Pass html to override. */
  body?: string;
  html?: string;
  triggerSource: string;        // "manual" | "auto:<event>"
  sentBy: string | null;        // user id, or null for system/cron
  clientEmail?: string | null;  // optional: the client's address
  clientName?: string | null;
  /** Explicit recipients for a manual/test send (overrides internal list). */
  to?: unknown;
  caseId?: string | null;
  clientId?: string | null;
}

/**
 * Core transactional email send via Brevo, used by the authenticated endpoint
 * and (later) by crons. Enforces: email enabled, the opt-in auto gates for
 * automatic sends, and resolves recipients from the server-side internal list
 * (+ the client, only when client emailing is turned on). Logs every outcome.
 */
export async function sendEventEmail(input: SendEventEmailInput): Promise<EmailSendResult> {
  const triggerSource = input.triggerSource || "manual";
  const isAuto = triggerSource.startsWith("auto");

  const settings = await getIntegrationSettings();
  if (!settings.brevoEnabled || !settings.brevoApiKey || !settings.brevoSenderEmail) {
    return isAuto ? { ok: false, skipped: true, reason: "email_disabled", status: 200 }
      : { ok: false, status: 503, error: "Email sending is disabled. A Super Admin must add the Brevo key and sender, then enable it." };
  }
  if (isAuto && !settings.brevoAutoSend) {
    return { ok: false, skipped: true, reason: "auto_send_globally_off", status: 200 };
  }

  const subject = String(input.subject || "").trim();
  if (!subject) return { ok: false, status: 400, error: "A subject is required" };

  // Resolve recipients: explicit `to` (manual) wins; otherwise the internal team
  // list, plus the client when client emailing is enabled.
  const recipients = new Set<string>();
  if (typeof input.to !== "undefined" && input.to !== null) {
    for (const e of normaliseEmails(input.to).ok) recipients.add(e);
  } else {
    for (const e of normaliseEmails(settings.brevoInternalRecipients).ok) recipients.add(e);
    if (settings.brevoEmailClients && input.clientEmail) {
      for (const e of normaliseEmails(input.clientEmail).ok) recipients.add(e);
    }
  }
  const toList = Array.from(recipients);
  if (toList.length === 0) {
    return isAuto ? { ok: false, skipped: true, reason: "no_recipient", status: 200 }
      : { ok: false, status: 400, error: "No recipient. Add internal team emails in Email settings (or a To address)." };
  }

  const html = input.html?.trim() || buildHtml(subject, input.body || subject);

  let status: "sent" | "failed" = "failed";
  let messageId: string | null = null;
  let errorMsg: string | null = null;

  try {
    const apiResponse = await fetch(BREVO_ENDPOINT, {
      method: "POST",
      headers: {
        "api-key": settings.brevoApiKey,
        "Content-Type": "application/json",
        accept: "application/json",
      },
      body: JSON.stringify({
        sender: { email: settings.brevoSenderEmail, name: settings.brevoSenderName || "LawMind" },
        to: toList.map((email) => ({ email })),
        subject,
        htmlContent: html,
      }),
    });
    const payload = (await apiResponse.json().catch(() => null)) as
      | { messageId?: string; message?: string; code?: string }
      | null;
    if (apiResponse.ok && (apiResponse.status === 201 || payload?.messageId)) {
      status = "sent";
      messageId = payload?.messageId || null;
    } else {
      errorMsg = payload?.message || `Brevo error (HTTP ${apiResponse.status})`;
    }
  } catch (error) {
    errorMsg = error instanceof Error ? error.message : "Could not reach Brevo";
  }

  await logEmail({
    to_email: toList.join(", "),
    subject,
    body: input.body || null,
    template: input.event || "custom",
    status,
    error_msg: errorMsg,
    trigger_source: triggerSource,
    case_id: input.caseId || null,
    client_id: input.clientId || null,
    sent_by: input.sentBy,
  });

  if (status === "sent") {
    return { ok: true, status: 200, messageId, recipients: toList };
  }
  return { ok: false, status: 502, error: errorMsg || "Email could not be sent" };
}
