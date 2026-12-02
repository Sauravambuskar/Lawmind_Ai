import { timingSafeEqual } from "crypto";
import type { VercelRequest, VercelResponse } from "@vercel/node";
import { getIntegrationSettings } from "./_integration-settings.js";
import { serviceFetch } from "./_sms.js";
import { sendEventEmail } from "./_email.js";

const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

function setPrivateHeaders(res: VercelResponse): void {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

function secureEqual(actual: string, expected: string): boolean {
  const a = Buffer.from(actual);
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isAuthorizedCron(req: VercelRequest, cronSecret: string): boolean {
  const authorization = Array.isArray(req.headers.authorization)
    ? req.headers.authorization[0]
    : req.headers.authorization;
  return Boolean(cronSecret && authorization && secureEqual(authorization, `Bearer ${cronSecret}`));
}

/** The IST calendar date, `offsetDays` from today, as YYYY-MM-DD. */
function istDate(offsetDays: number): string {
  return new Date(Date.now() + IST_OFFSET_MS + offsetDays * 86_400_000).toISOString().slice(0, 10);
}

/** Format a stored date (YYYY-MM-DD or ISO) as DD-MM-YYYY. */
function fmt(value: string | null | undefined): string {
  if (!value) return "";
  const iso = String(value).slice(0, 10).match(/^(\d{4})-(\d{2})-(\d{2})$/);
  return iso ? `${iso[3]}-${iso[2]}-${iso[1]}` : String(value);
}

async function rows<T>(path: string): Promise<T[]> {
  const response = await serviceFetch(path);
  if (!response.ok) return [];
  const body = await response.json().catch(() => []);
  return Array.isArray(body) ? (body as T[]) : [];
}

interface HearingCase {
  case_number: string | null;
  court_name: string | null;
  next_hearing_date: string | null;
}
interface TaskDue {
  title: string;
  priority: string | null;
  status: string | null;
  assigned_to: string | null;
  cases?: { case_number: string | null } | null;
}
interface Profile {
  user_id: string;
  full_name: string | null;
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  setPrivateHeaders(res);
  if (req.method !== "GET") {
    res.setHeader("Allow", "GET");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const settings = await getIntegrationSettings();
  if (!settings.cronSecret) return res.status(503).json({ error: "Cron protection is not configured" });
  if (!isAuthorizedCron(req, settings.cronSecret)) return res.status(401).json({ error: "Unauthorized" });
  if (!process.env.VITE_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(200).json({ ok: true, dailyPlan: "skipped", reason: "Supabase service role not configured" });
  }

  const today = istDate(0);
  const tomorrow = istDate(1);

  // Today's hearings (cases whose next hearing is today, IST).
  const hearings = await rows<HearingCase>(
    `cases?select=case_number,court_name,next_hearing_date` +
      `&next_hearing_date=gte.${today}&next_hearing_date=lt.${tomorrow}` +
      `&case_number=not.is.null&order=next_hearing_date.asc`,
  );

  // Tasks due today that are not done.
  const tasks = await rows<TaskDue>(
    `tasks?select=title,priority,status,assigned_to,cases(case_number)` +
      `&due_date=eq.${today}&status=neq.done&order=priority.asc`,
  );

  // Resolve assignee names in one lookup.
  const profiles = await rows<Profile>("profiles?select=user_id,full_name");
  const nameById = new Map(profiles.map((p) => [p.user_id, p.full_name || "Unassigned"]));

  if (hearings.length === 0 && tasks.length === 0) {
    return res.status(200).json({ ok: true, date: today, dailyPlan: "skipped", reason: "nothing due today" });
  }

  const todayLabel = new Date(Date.now() + IST_OFFSET_MS).toLocaleDateString("en-IN", {
    weekday: "long", day: "numeric", month: "long", year: "numeric",
  });

  // ── Build a branded HTML digest ────────────────────────────────────────────
  const hearingRows = hearings.length
    ? hearings.map((h) =>
        `<tr><td style="padding:6px 10px;border-bottom:1px solid #eef2f7;font-weight:600;color:#0f172a;">${esc(h.case_number || "—")}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef2f7;color:#334155;">${esc(h.court_name || "—")}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef2f7;color:#334155;">${esc(fmt(h.next_hearing_date))}</td></tr>`,
      ).join("")
    : `<tr><td colspan="3" style="padding:8px 10px;color:#94a3b8;">No hearings today.</td></tr>`;

  const taskRows = tasks.length
    ? tasks.map((t) =>
        `<tr><td style="padding:6px 10px;border-bottom:1px solid #eef2f7;font-weight:600;color:#0f172a;">${esc(t.title)}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef2f7;color:#334155;">${esc(t.assigned_to ? (nameById.get(t.assigned_to) || "Unassigned") : "Unassigned")}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef2f7;color:#334155;text-transform:capitalize;">${esc(t.priority || "—")}</td>` +
        `<td style="padding:6px 10px;border-bottom:1px solid #eef2f7;color:#334155;">${esc(t.cases?.case_number || "—")}</td></tr>`,
      ).join("")
    : `<tr><td colspan="4" style="padding:8px 10px;color:#94a3b8;">No tasks due today.</td></tr>`;

  const html = `<!doctype html><html><body style="margin:0;background:#f1f5f9;padding:24px;font-family:Segoe UI,Arial,sans-serif;">
  <div style="max-width:620px;margin:0 auto;background:#fff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden;">
    <div style="background:#0f172a;padding:16px 24px;">
      <span style="color:#fbbf24;font-weight:800;letter-spacing:2px;font-size:15px;">LAWMIND</span>
      <span style="color:#94a3b8;font-size:11px;"> · Day Plan</span>
    </div>
    <div style="padding:24px;">
      <h1 style="margin:0 0 4px;font-size:18px;color:#0f172a;">Good morning — here's today's plan</h1>
      <p style="margin:0 0 18px;color:#64748b;font-size:13px;">${esc(todayLabel)}</p>

      <h2 style="margin:0 0 8px;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:1px;">Today's Hearings (${hearings.length})</h2>
      <table style="width:100%;border-collapse:collapse;font-size:13px;margin-bottom:22px;">
        <thead><tr style="background:#f8fafc;">
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Case</th>
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Court</th>
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Date</th>
        </tr></thead>
        <tbody>${hearingRows}</tbody>
      </table>

      <h2 style="margin:0 0 8px;font-size:13px;color:#0f172a;text-transform:uppercase;letter-spacing:1px;">Tasks Due Today (${tasks.length})</h2>
      <table style="width:100%;border-collapse:collapse;font-size:13px;">
        <thead><tr style="background:#f8fafc;">
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Task</th>
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Assignee</th>
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Priority</th>
          <th style="text-align:left;padding:6px 10px;color:#64748b;font-size:11px;text-transform:uppercase;">Case</th>
        </tr></thead>
        <tbody>${taskRows}</tbody>
      </table>
    </div>
    <div style="background:#f8fafc;padding:12px 24px;border-top:1px solid #e2e8f0;color:#94a3b8;font-size:11px;">
      Automated daily plan from LawMind. Please do not reply to this email.
    </div>
  </div></body></html>`;

  const result = await sendEventEmail({
    event: "daily_plan",
    subject: `LawMind — Day Plan for ${todayLabel} (${hearings.length} hearings, ${tasks.length} tasks)`,
    html,
    body: `Day plan for ${todayLabel}: ${hearings.length} hearings, ${tasks.length} tasks due.`,
    triggerSource: "auto:daily_plan",
    sentBy: null,
  });

  return res.status(200).json({
    ok: result.ok,
    date: today,
    hearings: hearings.length,
    tasks: tasks.length,
    skipped: result.skipped || false,
    reason: result.reason,
    error: result.error,
  });
}
