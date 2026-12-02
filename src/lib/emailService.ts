/**
 * Email Service — sends emails via EmailJS (frontend) or logs for SMTP (server-side future)
 * 
 * EmailJS Setup (free 200 emails/month):
 * 1. Go to https://emailjs.com → Create account
 * 2. Add email service (Gmail/Outlook/SMTP)
 * 3. Create email template
 * 4. Get Service ID, Template ID, Public Key
 * 5. Save in Super Admin > API Settings > Email delivery
 */

import { supabase } from "@/integrations/supabase/client";
import { restGet, restInsert } from "@/lib/restClient";

export interface EmailConfig {
  provider: "emailjs" | "smtp";
  emailjs_service_id?: string;
  emailjs_template_id?: string;
  emailjs_public_key?: string;
  smtp_host?: string;
  smtp_port?: number;
  smtp_user?: string;
  smtp_pass?: string;
  from_email?: string;
  from_name?: string;
}

export interface SendEmailParams {
  to_email: string;
  subject: string;
  body: string;
  template?: string;
  case_id?: string;
  client_id?: string;
}

/**
 * Load email settings from database
 */
export async function loadEmailConfig(): Promise<EmailConfig | null> {
  const rows = await restGet<EmailConfig>("email_settings?select=*&limit=1");
  return rows[0] || null;
}

/**
 * Send email via EmailJS
 */
async function sendViaEmailJS(config: EmailConfig, params: SendEmailParams): Promise<boolean> {
  if (!config.emailjs_service_id || !config.emailjs_template_id || !config.emailjs_public_key) {
    throw new Error("EmailJS not configured. Ask the Super Admin to configure Email delivery in API Settings.");
  }

  const templateParams = {
    to_email: params.to_email,
    subject: params.subject,
    message: params.body,
    from_name: config.from_name || "LawMind AI",
  };

  const res = await fetch("https://api.emailjs.com/api/v1.0/email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      service_id: config.emailjs_service_id,
      template_id: config.emailjs_template_id,
      user_id: config.emailjs_public_key,
      template_params: templateParams,
    }),
  });

  if (!res.ok) {
    const err = await res.text();
    throw new Error(`EmailJS error: ${err}`);
  }
  return true;
}

/**
 * Main send email function — routes to correct provider
 */
export async function sendEmail(params: SendEmailParams): Promise<{ success: boolean; error?: string }> {
  try {
    const config = await loadEmailConfig();
    if (!config) {
      throw new Error("Email not configured. Ask the Super Admin to configure Email delivery in API Settings.");
    }

    if (config.provider === "emailjs") {
      await sendViaEmailJS(config, params);
    } else {
      // SMTP — log for server-side processing (future Edge Function)
      throw new Error("SMTP requires server-side setup. Use EmailJS for now.");
    }

    await logEmail(params, "sent");
    return { success: true };
  } catch (e: unknown) {
    const message = e instanceof Error ? e.message : "Failed to send email";
    // Best-effort failure log — never let logging mask the original error
    try {
      await logEmail(params, "failed", message);
    } catch {
      /* ignore */
    }
    return { success: false, error: message };
  }
}

/** Write a row to email_logs. Requires an authenticated session (RLS). */
async function logEmail(params: SendEmailParams, status: "sent" | "failed", errorMsg?: string) {
  const { data } = await supabase.auth.getSession();
  await restInsert("email_logs", {
    to_email: params.to_email,
    subject: params.subject,
    body: params.body,
    template: params.template || "custom",
    status,
    error_msg: errorMsg || null,
    case_id: params.case_id || null,
    client_id: params.client_id || null,
    sent_by: data.session?.user?.id || null,
  });
}

/**
 * Pre-built email templates
 */
export function getHearingReminderEmail(caseNumber: string, caseTitle: string, hearingDate: string, courtName: string): SendEmailParams {
  return {
    to_email: "", // caller fills this
    subject: `Hearing Reminder: ${caseNumber} - ${hearingDate}`,
    body: `Dear Client,

This is a reminder that your case hearing is scheduled:

Case Number: ${caseNumber}
Case Title: ${caseTitle}
Hearing Date: ${hearingDate}
Court: ${courtName}

Please ensure you are present at the court on the scheduled date. If you have any concerns or need to discuss anything before the hearing, please contact us.

Regards,
Adv. Manmohan D. Sarda
LawMind AI`,
    template: "hearing_reminder",
  };
}

export function getInvoiceEmail(invoiceNumber: string, amount: string, dueDate: string, clientName: string): SendEmailParams {
  return {
    to_email: "",
    subject: `Invoice #${invoiceNumber} - Payment Due`,
    body: `Dear ${clientName},

Please find the details of your pending invoice:

Invoice Number: #${invoiceNumber}
Amount Due: ₹${amount}
Due Date: ${dueDate}

Kindly arrange for payment at your earliest convenience. You can pay via UPI, bank transfer, or cheque.

If payment has already been made, please disregard this reminder.

Regards,
Adv. Manmohan D. Sarda
LawMind AI`,
    template: "invoice",
  };
}

export function getGeneralNotification(subject: string, message: string): SendEmailParams {
  return {
    to_email: "",
    subject,
    body: message,
    template: "general",
  };
}

// ───────────────────────────────────────────────────────────────────────────
// Brevo (server-side) — the primary email path. The API key stays on the server
// in the integration_settings vault; the browser only passes event content and
// (optionally) the client's address. Internal-team recipients are resolved
// server-side, so event updates always reach the team even if no client email.
// ───────────────────────────────────────────────────────────────────────────

export type EmailEvent =
  | "case_created" | "case_updated" | "hearing_scheduled" | "case_status_update"
  | "advocate_assigned" | "client_onboarded" | "invoice_generated"
  | "task_assigned" | "document_added" | "daily_plan";

export interface BrevoSendInput {
  event: EmailEvent | "manual" | "test";
  subject: string;
  body: string;
  /** Explicit recipients (manual/test). When omitted, the server uses the internal team list. */
  to?: string | string[];
  clientEmail?: string | null;
  triggerSource?: string;
  caseId?: string | null;
  clientId?: string | null;
}

export interface BrevoSendResult {
  success: boolean;
  skipped?: boolean;
  reason?: string;
  messageId?: string | null;
  recipients?: string[];
  error?: string;
}

async function brevoAuthHeader(): Promise<Record<string, string>> {
  const { data } = await supabase.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("Your session has expired. Please sign in again.");
  return { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };
}

/** Send a transactional email via the server-side Brevo function. */
export async function sendBrevoEmail(input: BrevoSendInput): Promise<BrevoSendResult> {
  try {
    const response = await fetch("/api/email-send", {
      method: "POST",
      headers: await brevoAuthHeader(),
      body: JSON.stringify({
        event: input.event,
        subject: input.subject,
        body: input.body,
        to: input.to,
        client_email: input.clientEmail ?? undefined,
        trigger_source: input.triggerSource || "manual",
        case_id: input.caseId ?? undefined,
        client_id: input.clientId ?? undefined,
      }),
    });
    const data = (await response.json().catch(() => ({}))) as BrevoSendResult & { skipped?: boolean };
    if (data.skipped) return { success: false, skipped: true, reason: data.reason };
    if (!response.ok || !data.success) {
      return { success: false, error: data.error || `Email failed (${response.status})` };
    }
    return { success: true, messageId: data.messageId, recipients: data.recipients };
  } catch (error) {
    return { success: false, error: error instanceof Error ? error.message : "Could not send email" };
  }
}

/**
 * Fire an automatic event email. Safe to call from create/update flows: it never
 * throws, and the server silently skips it unless email is enabled and the global
 * auto-send switch is on. Internal recipients come from the server.
 */
export async function triggerEmail(
  event: EmailEvent,
  subject: string,
  body: string,
  opts: { clientEmail?: string | null; caseId?: string | null; clientId?: string | null } = {},
): Promise<void> {
  try {
    await sendBrevoEmail({
      event,
      subject,
      body,
      clientEmail: opts.clientEmail ?? null,
      caseId: opts.caseId ?? null,
      clientId: opts.clientId ?? null,
      triggerSource: `auto:${event}`,
    });
  } catch {
    // Automatic email must never break the primary action.
  }
}

// Event content builders — plain text; the server wraps it in branded HTML.
export function caseCreatedEmail(caseNumber: string, title: string, by?: string) {
  return {
    subject: `New case created: ${caseNumber}`,
    body: `A new case has been created in LawMind.\n\nCase No: ${caseNumber}\nTitle: ${title}${by ? `\nCreated by: ${by}` : ""}\n\nOpen LawMind to view the full case.`,
  };
}
export function hearingScheduledEmail(caseNumber: string, hearingDate: string, court?: string) {
  return {
    subject: `Hearing scheduled: ${caseNumber} — ${hearingDate}`,
    body: `A hearing has been scheduled.\n\nCase No: ${caseNumber}\nHearing date: ${hearingDate}${court ? `\nCourt: ${court}` : ""}\n\nPlease ensure preparation and presence on time.`,
  };
}
export function caseStatusEmail(caseNumber: string, status: string) {
  return {
    subject: `Case status updated: ${caseNumber}`,
    body: `The status of case ${caseNumber} has been updated to "${status}".\n\nOpen LawMind for details.`,
  };
}
export function advocateAssignedEmail(caseNumber: string, advocateName: string) {
  return {
    subject: `Advocate assigned: ${caseNumber}`,
    body: `${advocateName} has been assigned to case ${caseNumber}.`,
  };
}
export function clientOnboardedEmail(clientName: string, phone?: string) {
  return {
    subject: `New client onboarded: ${clientName}`,
    body: `A new client has been added to LawMind.\n\nName: ${clientName}${phone ? `\nPhone: ${phone}` : ""}`,
  };
}
export function invoiceGeneratedEmail(invoiceNumber: string, clientName: string, amount: string) {
  return {
    subject: `Invoice generated: #${invoiceNumber}`,
    body: `A new invoice has been generated.\n\nInvoice: #${invoiceNumber}\nClient: ${clientName}\nAmount: ₹${amount}`,
  };
}
export function caseUpdatedEmail(caseNumber: string, title: string, by?: string) {
  return {
    subject: `Case updated: ${caseNumber}`,
    body: `A case has been updated in LawMind.\n\nCase No: ${caseNumber}\nTitle: ${title}${by ? `\nUpdated by: ${by}` : ""}\n\nOpen LawMind to review the latest details.`,
  };
}
export function taskAssignedEmail(taskTitle: string, assigneeName?: string, caseNumber?: string, dueDate?: string, priority?: string) {
  const details = [
    `Task: ${taskTitle}`,
    assigneeName ? `Assigned to: ${assigneeName}` : "",
    priority ? `Priority: ${priority}` : "",
    dueDate ? `Due date: ${dueDate}` : "",
    caseNumber ? `Case No: ${caseNumber}` : "",
  ].filter(Boolean).join("\n");
  return {
    subject: `Task assigned: ${taskTitle}${assigneeName ? ` → ${assigneeName}` : ""}`,
    body: `A task has been assigned in LawMind.\n\n${details}\n\nOpen LawMind → Tasks to begin work.`,
  };
}
export function documentAddedEmail(docTitle: string, caseNumber?: string) {
  return {
    subject: `Document added: ${docTitle}`,
    body: `A new document has been added to LawMind.\n\nDocument: ${docTitle}${caseNumber ? `\nCase No: ${caseNumber}` : ""}\n\nOpen LawMind → Documents to view it.`,
  };
}
/** Sample content for the "Day plan" test button. The real daily plan is built server-side by the cron. */
export function dailyPlanSampleEmail() {
  const today = new Date().toLocaleDateString("en-IN", { weekday: "long", day: "numeric", month: "long", year: "numeric" });
  return {
    subject: `LawMind — Day Plan for ${today}`,
    body: `Good morning. Here is a sample of the daily plan the team receives every morning.\n\nTODAY'S HEARINGS\n• (Case No) — (Court) — (Time)\n\nTASKS DUE TODAY\n• (Task) — (Assignee) — (Priority)\n\nThe live version lists the real hearings and tasks for the day.`,
  };
}
