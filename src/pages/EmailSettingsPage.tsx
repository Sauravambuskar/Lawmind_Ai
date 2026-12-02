import { useState, useEffect } from "react";
import { PageHeader } from "@/components/PageHeader";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { restGet, restInsert, restDelete } from "@/lib/restClient";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useAuth } from "@/hooks/useAuth";
import { toast } from "sonner";
import { Mail, Save, Send, CheckCircle, XCircle, Clock, Eye, EyeOff, Zap, Users, Server, FlaskConical } from "lucide-react";
import {
  sendEmail, sendBrevoEmail, getGeneralNotification,
  caseCreatedEmail, caseUpdatedEmail, hearingScheduledEmail, caseStatusEmail,
  advocateAssignedEmail, clientOnboardedEmail, invoiceGeneratedEmail,
  taskAssignedEmail, documentAddedEmail, dailyPlanSampleEmail,
  type EmailEvent,
} from "@/lib/emailService";

// Every automatic event + a sample builder, used by the per-event test buttons.
const SAMPLE_EVENTS: { event: EmailEvent; label: string; make: () => { subject: string; body: string } }[] = [
  { event: "case_created", label: "Case created", make: () => caseCreatedEmail("ABC/123/2026", "Sample v. Example", "you") },
  { event: "case_updated", label: "Case updated", make: () => caseUpdatedEmail("ABC/123/2026", "Sample v. Example", "you") },
  { event: "hearing_scheduled", label: "Hearing scheduled", make: () => hearingScheduledEmail("ABC/123/2026", "05-12-2026", "District Court") },
  { event: "case_status_update", label: "Status change", make: () => caseStatusEmail("ABC/123/2026", "In Progress") },
  { event: "advocate_assigned", label: "Advocate assigned", make: () => advocateAssignedEmail("ABC/123/2026", "Adv. Sarda") },
  { event: "client_onboarded", label: "Client onboarded", make: () => clientOnboardedEmail("Sample Client", "9876543210") },
  { event: "invoice_generated", label: "Invoice generated", make: () => invoiceGeneratedEmail("INV-001", "Sample Client", "25,000") },
  { event: "task_assigned", label: "Task assigned", make: () => taskAssignedEmail("Draft written statement", "Assistant", "ABC/123/2026", "05-12-2026", "high") },
  { event: "document_added", label: "Document added", make: () => documentAddedEmail("Vakalatnama.pdf", "ABC/123/2026") },
  { event: "daily_plan", label: "Day plan", make: () => dailyPlanSampleEmail() },
];

interface EmailSettingsRow {
  id?: string;
  provider?: string;
  emailjs_service_id?: string;
  emailjs_template_id?: string;
  emailjs_public_key?: string;
  smtp_host?: string;
  smtp_port?: number | string;
  smtp_user?: string;
  smtp_pass?: string;
  from_email?: string;
  from_name?: string;
}

interface EmailLogRow {
  id: string;
  to_email: string;
  subject: string;
  status: string;
  error_msg?: string | null;
  created_at: string;
}

export default function EmailSettingsPage({ embedded = false }: { embedded?: boolean }) {
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testEmail, setTestEmail] = useState("");
  const [form, setForm] = useState({
    provider: "emailjs",
    emailjs_service_id: "",
    emailjs_template_id: "",
    emailjs_public_key: "",
    smtp_host: "",
    smtp_port: "587",
    smtp_user: "",
    smtp_pass: "",
    from_email: "",
    from_name: "LawMind AI",
  });

  // Load existing settings
  const { data: settings } = useQuery({
    queryKey: ["email-settings"],
    queryFn: async () => {
      const rows = await restGet<EmailSettingsRow>("email_settings?select=*&limit=1");
      return rows[0] || null;
    },
  });

  // Load email logs
  const { data: logs = [] } = useQuery({
    queryKey: ["email-logs"],
    queryFn: async () => {
      return restGet<EmailLogRow>("email_logs?select=*&order=created_at.desc&limit=20");
    },
  });

  useEffect(() => {
    if (settings) {
      setForm({
        provider: settings.provider || "emailjs",
        emailjs_service_id: settings.emailjs_service_id || "",
        emailjs_template_id: settings.emailjs_template_id || "",
        emailjs_public_key: settings.emailjs_public_key || "",
        smtp_host: settings.smtp_host || "",
        smtp_port: String(settings.smtp_port || "587"),
        smtp_user: settings.smtp_user || "",
        smtp_pass: settings.smtp_pass || "",
        from_email: settings.from_email || "",
        from_name: settings.from_name || "LawMind AI",
      });
    }
  }, [settings]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const payload = { ...form, smtp_port: Number(form.smtp_port), updated_at: new Date().toISOString() };
      // Single settings row: clear then insert
      await restDelete("email_settings", "id=not.is.null");
      await restInsert("email_settings", payload);
      queryClient.invalidateQueries({ queryKey: ["email-settings"] });
      toast.success("Email settings saved");
    } catch (e: unknown) {
      toast.error(e instanceof Error ? e.message : "Failed to save settings");
    } finally {
      setSaving(false);
    }
  };

  const handleTestEmail = async () => {
    if (!testEmail) { toast.error("Enter a test email address"); return; }
    setTesting(true);
    const template = getGeneralNotification("Test Email from LawMind AI", "This is a test email to verify your email configuration is working correctly.\n\n✅ If you received this, your email setup is complete!");
    template.to_email = testEmail;
    const result = await sendEmail(template);
    setTesting(false);
    if (result.success) toast.success("Test email sent successfully!");
    else toast.error(result.error || "Failed to send test email");
    queryClient.invalidateQueries({ queryKey: ["email-logs"] });
  };

  return (
    <div className="space-y-6 animate-in fade-in duration-500">
      {!embedded && <PageHeader title="Email Settings" breadcrumbs={[{ label: "Dashboard", path: "/" }, { label: "Setup" }, { label: "API Settings" }]} />}

      <BrevoCard />

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Settings Form */}
        <div className="lg:col-span-2 space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2"><Mail className="w-5 h-5 text-muted-foreground" />Alternative provider (EmailJS / SMTP)</CardTitle>
              <CardDescription>Optional legacy/front-end provider. Brevo above is the recommended server-side path.</CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <Label>Provider</Label>
                <Select value={form.provider} onValueChange={v => setForm(p => ({ ...p, provider: v }))}>
                  <SelectTrigger><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value="emailjs">EmailJS (Recommended - Free 200/month)</SelectItem>
                    <SelectItem value="smtp">Custom SMTP (Server-side required)</SelectItem>
                  </SelectContent>
                </Select>
              </div>

              {form.provider === "emailjs" && (
                <div className="space-y-3 p-4 bg-muted/30 border border-border rounded-lg">
                  <p className="text-xs text-muted-foreground">Setup: Go to <a href="https://emailjs.com" target="_blank" className="text-primary hover:underline">emailjs.com</a> → Create account → Add Service → Create Template → Copy IDs below</p>
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div><Label>Service ID</Label><Input value={form.emailjs_service_id} onChange={e => setForm(p => ({ ...p, emailjs_service_id: e.target.value }))} placeholder="service_xxx" /></div>
                    <div><Label>Template ID</Label><Input value={form.emailjs_template_id} onChange={e => setForm(p => ({ ...p, emailjs_template_id: e.target.value }))} placeholder="template_xxx" /></div>
                    <div><Label>Public Key</Label><Input value={form.emailjs_public_key} onChange={e => setForm(p => ({ ...p, emailjs_public_key: e.target.value }))} placeholder="abc123..." /></div>
                  </div>
                </div>
              )}

              {form.provider === "smtp" && (
                <div className="space-y-3 p-4 bg-muted/30 border border-border rounded-lg">
                  <p className="text-xs text-amber-600 font-medium">⚠️ SMTP sending requires a server-side Edge Function. Settings saved here for future use.</p>
                  <div className="grid grid-cols-2 gap-3">
                    <div><Label>SMTP Host</Label><Input value={form.smtp_host} onChange={e => setForm(p => ({ ...p, smtp_host: e.target.value }))} placeholder="smtp.gmail.com" /></div>
                    <div><Label>SMTP Port</Label><Input value={form.smtp_port} onChange={e => setForm(p => ({ ...p, smtp_port: e.target.value }))} placeholder="587" /></div>
                    <div><Label>Username</Label><Input value={form.smtp_user} onChange={e => setForm(p => ({ ...p, smtp_user: e.target.value }))} placeholder="your@email.com" /></div>
                    <div><Label>Password</Label><Input type="password" value={form.smtp_pass} onChange={e => setForm(p => ({ ...p, smtp_pass: e.target.value }))} placeholder="App password" /></div>
                  </div>
                </div>
              )}

              <div className="grid grid-cols-2 gap-3">
                <div><Label>From Email</Label><Input value={form.from_email} onChange={e => setForm(p => ({ ...p, from_email: e.target.value }))} placeholder="noreply@lawmind.com" /></div>
                <div><Label>From Name</Label><Input value={form.from_name} onChange={e => setForm(p => ({ ...p, from_name: e.target.value }))} placeholder="LawMind AI" /></div>
              </div>

              <Button onClick={handleSave} disabled={saving} className="w-full gap-2">
                <Save className="w-4 h-4" />{saving ? "Saving..." : "Save Email Settings"}
              </Button>
            </CardContent>
          </Card>

          {/* Test Email */}
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">Send Test Email</CardTitle>
            </CardHeader>
            <CardContent className="flex gap-3">
              <Input value={testEmail} onChange={e => setTestEmail(e.target.value)} placeholder="Enter email to send test..." className="flex-1" />
              <Button onClick={handleTestEmail} disabled={testing} variant="outline" className="gap-2">
                <Send className="w-4 h-4" />{testing ? "Sending..." : "Send Test"}
              </Button>
            </CardContent>
          </Card>
        </div>

        {/* Email Logs */}
        <div>
          <Card>
            <CardHeader>
              <CardTitle className="text-sm flex items-center gap-2"><Clock className="w-4 h-4" />Recent Emails ({logs.length})</CardTitle>
            </CardHeader>
            <CardContent className="space-y-2 max-h-[500px] overflow-y-auto custom-scrollbar">
              {logs.length === 0 ? (
                <p className="text-xs text-muted-foreground text-center py-8">No emails sent yet</p>
              ) : logs.map((log) => (
                <div key={log.id} className="p-2.5 rounded-lg border border-border hover:bg-muted/20 transition-colors">
                  <div className="flex items-center gap-2 mb-1">
                    {log.status === "sent" ? <CheckCircle className="w-3 h-3 text-emerald-500" /> : <XCircle className="w-3 h-3 text-red-500" />}
                    <span className="text-xs font-medium text-foreground truncate">{log.subject}</span>
                  </div>
                  <p className="text-[10px] text-muted-foreground">To: {log.to_email}</p>
                  <p className="text-[10px] text-muted-foreground">{new Date(log.created_at).toLocaleString()}</p>
                  {log.error_msg && <p className="text-[10px] text-red-500 mt-0.5">{log.error_msg}</p>}
                </div>
              ))}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}

interface BrevoStatus {
  email: boolean;
  emailEnabled: boolean;
  emailAutoSend: boolean;
  emailClients: boolean;
  emailInternalRecipients: string | null;
  emailSenderEmail: string | null;
  emailSenderName: string | null;
  masked: { brevoApiKey: string | null };
}

function BrevoCard() {
  const { session } = useAuth();
  const token = session?.access_token || "";

  const [apiKey, setApiKey] = useState("");
  const [senderEmail, setSenderEmail] = useState("");
  const [senderName, setSenderName] = useState("LawMind");
  const [internalRecipients, setInternalRecipients] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [autoSend, setAutoSend] = useState(false);
  const [emailClients, setEmailClients] = useState(false);
  const [showKey, setShowKey] = useState(false);
  const [saving, setSaving] = useState(false);
  const [testTo, setTestTo] = useState("");
  const [testing, setTesting] = useState(false);
  const [testingEvent, setTestingEvent] = useState<string | null>(null);

  const statusQuery = useQuery({
    queryKey: ["brevo-integration-status"],
    queryFn: async () => {
      const response = await fetch("/api/integration-status", { headers: { Authorization: `Bearer ${token}` } });
      if (!response.ok) throw new Error("Could not read email status");
      return (await response.json()) as BrevoStatus;
    },
    enabled: Boolean(token),
  });

  useEffect(() => {
    const d = statusQuery.data;
    if (!d) return;
    setSenderEmail((prev) => prev || d.emailSenderEmail || "");
    setSenderName((prev) => (prev && prev !== "LawMind" ? prev : d.emailSenderName || "LawMind"));
    setInternalRecipients((prev) => prev || d.emailInternalRecipients || "");
    setEnabled(d.emailEnabled);
    setAutoSend(d.emailAutoSend);
    setEmailClients(d.emailClients);
  }, [statusQuery.data]);

  const status = statusQuery.data;

  const save = async () => {
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        brevo_enabled: enabled,
        brevo_auto_send: autoSend,
        brevo_email_clients: emailClients,
        brevo_sender_email: senderEmail.trim(),
        brevo_sender_name: senderName.trim(),
        brevo_internal_recipients: internalRecipients.trim(),
      };
      if (apiKey.trim()) payload.brevo_api_key = apiKey.trim();
      const response = await fetch("/api/integration-status", {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = (await response.json().catch(() => ({}))) as { error?: string };
      if (!response.ok) throw new Error(result.error || "Could not save email settings");
      setApiKey("");
      toast.success("Brevo email settings saved");
      await statusQuery.refetch();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : "Could not save email settings");
    } finally {
      setSaving(false);
    }
  };

  const sendTest = async () => {
    if (!testTo.trim()) { toast.error("Enter an email address to send the test to"); return; }
    setTesting(true);
    const result = await sendBrevoEmail({
      event: "test",
      subject: "LawMind test email (Brevo)",
      body: "This is a test email sent through Brevo.\n\n✅ If you received this, your LawMind email integration is working.",
      to: testTo.trim(),
      triggerSource: "manual",
    });
    setTesting(false);
    if (result.success) toast.success(`Test email sent to ${testTo.trim()}`);
    else toast.error(result.error || "Could not send test email");
  };

  // Send a realistic sample of one event — to the typed address, or (blank) the internal team list.
  const sendSample = async (ev: (typeof SAMPLE_EVENTS)[number]) => {
    setTestingEvent(ev.event);
    const c = ev.make();
    const result = await sendBrevoEmail({
      event: ev.event,
      subject: `[Test] ${c.subject}`,
      body: c.body,
      to: testTo.trim() || undefined,
      triggerSource: "manual",
    });
    setTestingEvent(null);
    if (result.success) {
      toast.success(`Sample "${ev.label}" sent${result.recipients?.length ? ` to ${result.recipients.join(", ")}` : ""}`);
    } else if (result.skipped) {
      toast.error("Email is off — enable it and save, then retry.");
    } else {
      toast.error(result.error || `Could not send "${ev.label}" sample`);
    }
  };

  return (
    <Card className="border-primary/30">
      <CardHeader>
        <div className="flex items-center justify-between gap-3">
          <div>
            <CardTitle className="flex items-center gap-2"><Server className="w-5 h-5 text-primary" />Brevo email (server-side, recommended)</CardTitle>
            <CardDescription>Free transactional email (300/day). The API key is stored encrypted on the server and never sent to browsers. Emails are transactional, so they land in Primary/Updates — not Promotions.</CardDescription>
          </div>
          {status && (status.email ? (
            <span className="flex items-center gap-1.5 text-xs font-medium text-emerald-600 dark:text-emerald-400"><CheckCircle className="h-4 w-4" />Configured</span>
          ) : (
            <span className="flex items-center gap-1.5 text-xs font-medium text-amber-600 dark:text-amber-400"><XCircle className="h-4 w-4" />Needs setup</span>
          ))}
        </div>
      </CardHeader>
      <CardContent className="space-y-4">
        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 p-4">
          <div>
            <p className="text-sm font-semibold text-foreground">Enable email sending</p>
            <p className="mt-0.5 text-xs text-muted-foreground">When off, both manual and automatic emails are blocked.</p>
          </div>
          <Switch checked={enabled} onCheckedChange={setEnabled} aria-label="Enable email sending" />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 p-4">
          <div>
            <p className="text-sm font-semibold text-foreground flex items-center gap-1.5"><Zap className="h-4 w-4 text-amber-500" />Automatic event emails</p>
            <p className="mt-0.5 text-xs text-muted-foreground">One master switch for all event updates — case created &amp; updated, hearing scheduled, status change, advocate assigned, client onboarded, invoice generated, task assigned, document added, and the daily plan. <strong className="text-foreground">On</strong> = autos fire; <strong className="text-foreground">Off</strong> = only manual/test.</p>
          </div>
          <Switch checked={autoSend} onCheckedChange={setAutoSend} aria-label="Enable automatic emails" />
        </div>

        <div className="flex items-center justify-between rounded-lg border border-border bg-muted/20 p-4">
          <div>
            <p className="text-sm font-semibold text-foreground flex items-center gap-1.5"><Users className="h-4 w-4 text-sky-500" />Also email clients</p>
            <p className="mt-0.5 text-xs text-muted-foreground">Off = only the internal team is emailed (safe default). On = the related client is emailed too, when their address is known.</p>
          </div>
          <Switch checked={emailClients} onCheckedChange={setEmailClients} aria-label="Also email clients" />
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div className="space-y-2">
            <Label htmlFor="brevo-key">Brevo API key</Label>
            <div className="relative">
              <Input id="brevo-key" type={showKey ? "text" : "password"} value={apiKey} onChange={(e) => setApiKey(e.target.value)}
                placeholder={status?.masked.brevoApiKey || "xkeysib-..."} autoComplete="new-password" className="pr-10" />
              <button type="button" onClick={() => setShowKey((v) => !v)} className="absolute right-3 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground" aria-label={showKey ? "Hide key" : "Show key"}>
                {showKey ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
              </button>
            </div>
            {status?.masked.brevoApiKey && <p className="text-[11px] text-muted-foreground">Saved: {status.masked.brevoApiKey}. Leave blank to keep it.</p>}
          </div>
          <div className="space-y-2">
            <Label htmlFor="brevo-sender">Sender email (verified in Brevo)</Label>
            <Input id="brevo-sender" value={senderEmail} onChange={(e) => setSenderEmail(e.target.value)} placeholder="no-reply@yourdomain.com" />
            <p className="text-[11px] text-muted-foreground">Must be a sender/domain you verified in Brevo.</p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="brevo-name">Sender name</Label>
            <Input id="brevo-name" value={senderName} onChange={(e) => setSenderName(e.target.value)} placeholder="LawMind" />
          </div>
          <div className="space-y-2">
            <Label htmlFor="brevo-team">Internal team emails — who gets the updates</Label>
            <Input id="brevo-team" value={internalRecipients} onChange={(e) => setInternalRecipients(e.target.value)} placeholder="admin@firm.com, manmohan@firm.com, assistant@firm.com" />
            <p className="text-[11px] text-muted-foreground">List the staff who should receive every event update, comma-separated. Add or remove people here anytime.</p>
          </div>
        </div>

        {/* Per-event test buttons — send a realistic sample of each automatic email. */}
        <div className="rounded-lg border border-border bg-muted/20 p-4 space-y-3">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-primary" />
            <p className="text-sm font-semibold text-foreground">Test each event</p>
          </div>
          <p className="text-xs text-muted-foreground">
            Each button sends a sample of that event's email. It goes to the address in the test box below if set, otherwise to the internal team.
            These bypass the automatic switch, but <strong className="text-foreground">Enable email sending</strong> must be on and saved first.
          </p>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
            {SAMPLE_EVENTS.map((ev) => (
              <Button key={ev.event} variant="outline" size="sm" className="justify-start text-xs h-9"
                onClick={() => sendSample(ev)} disabled={testingEvent !== null}>
                <Send className="mr-2 h-3.5 w-3.5 shrink-0" />{testingEvent === ev.event ? "Sending..." : ev.label}
              </Button>
            ))}
          </div>
        </div>

        <div className="flex flex-col gap-3 border-t border-border pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex gap-2">
            <Input value={testTo} onChange={(e) => setTestTo(e.target.value)} placeholder="Send a test to..." className="w-56" />
            <Button variant="outline" onClick={sendTest} disabled={testing}><Send className="mr-2 h-4 w-4" />{testing ? "Sending..." : "Send test"}</Button>
          </div>
          <Button onClick={save} disabled={saving}><Save className="mr-2 h-4 w-4" />{saving ? "Saving..." : "Save Brevo settings"}</Button>
        </div>
      </CardContent>
    </Card>
  );
}
