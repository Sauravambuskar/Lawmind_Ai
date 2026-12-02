import type { VercelRequest, VercelResponse } from "@vercel/node";
import { sendEventEmail } from "./_email.js";

function privateHeaders(res: VercelResponse) {
  res.setHeader("Cache-Control", "private, no-store, max-age=0");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

/** Verify the caller is a signed-in user and return their id, or null. */
async function getAuthUserId(req: VercelRequest): Promise<string | null> {
  const authorization = req.headers.authorization;
  const supabaseUrl = process.env.VITE_SUPABASE_URL;
  const anonKey = process.env.VITE_SUPABASE_ANON_KEY;
  if (!authorization?.startsWith("Bearer ") || !supabaseUrl || !anonKey) return null;
  const userResponse = await fetch(`${supabaseUrl}/auth/v1/user`, {
    headers: { apikey: anonKey, Authorization: authorization },
  });
  if (!userResponse.ok) return null;
  const user = (await userResponse.json()) as { id?: string };
  return user.id || null;
}

export default async function handler(req: VercelRequest, res: VercelResponse) {
  privateHeaders(res);
  if (req.method !== "POST") {
    res.setHeader("Allow", "POST");
    return res.status(405).json({ error: "Method not allowed" });
  }

  const userId = await getAuthUserId(req);
  if (!userId) return res.status(401).json({ error: "Sign in required" });

  if (!process.env.VITE_SUPABASE_URL || !process.env.SUPABASE_SERVICE_ROLE_KEY) {
    return res.status(503).json({ error: "Email storage is not configured on the server" });
  }

  const body = req.body && typeof req.body === "object" ? (req.body as Record<string, unknown>) : {};
  const subject = typeof body.subject === "string" ? body.subject.trim() : "";
  if (!subject) return res.status(400).json({ error: "A subject is required" });

  const result = await sendEventEmail({
    event: typeof body.event === "string" ? body.event.trim() : "custom",
    subject,
    body: typeof body.body === "string" ? body.body : undefined,
    html: typeof body.html === "string" ? body.html : undefined,
    triggerSource: typeof body.trigger_source === "string" ? body.trigger_source.trim() : "manual",
    sentBy: userId,
    clientEmail: typeof body.client_email === "string" ? body.client_email : null,
    clientName: typeof body.client_name === "string" ? body.client_name : null,
    to: typeof body.to !== "undefined" ? body.to : undefined,
    caseId: typeof body.case_id === "string" ? body.case_id : null,
    clientId: typeof body.client_id === "string" ? body.client_id : null,
  });

  if (result.skipped) {
    return res.status(200).json({ skipped: true, reason: result.reason });
  }
  if (result.ok) {
    return res.status(200).json({ success: true, messageId: result.messageId, recipients: result.recipients });
  }
  return res.status(result.status).json({ success: false, error: result.error });
}
