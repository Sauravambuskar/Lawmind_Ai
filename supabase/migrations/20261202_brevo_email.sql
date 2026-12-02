-- Brevo (Sendinblue) transactional email: server-only credentials in the same
-- integration_settings vault as Fast2SMS / R2 / eCourts. Emails are sent from a
-- Vercel function with the key that never reaches the browser. Event updates go
-- to the internal team (and optionally the client). We reuse the existing
-- email_logs table for delivery history, so no new tables are needed here.

-- Ensure the vault exists (it does once the SMS migration ran; guarded anyway).
CREATE TABLE IF NOT EXISTS public.integration_settings (
  id text PRIMARY KEY DEFAULT 'system',
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT integration_settings_singleton CHECK (id = 'system')
);
INSERT INTO public.integration_settings (id) VALUES ('system') ON CONFLICT (id) DO NOTHING;

-- Brevo credentials + delivery policy, added to the vault.
--   brevo_api_key            : stored ENCRYPTED by the Vercel function (AES-GCM).
--   brevo_sender_email/name  : the verified Brevo sender ("From"). Transactional,
--                              so it lands in Primary/Updates, not Promotions.
--   brevo_enabled            : master on/off for ALL email sending.
--   brevo_auto_send          : master on/off for event-triggered (automatic) email.
--   brevo_internal_recipients: comma-separated internal team inboxes that receive
--                              every event update.
--   brevo_email_clients      : also email the client (off by default — internal only).
ALTER TABLE public.integration_settings
  ADD COLUMN IF NOT EXISTS brevo_api_key text,
  ADD COLUMN IF NOT EXISTS brevo_sender_email text,
  ADD COLUMN IF NOT EXISTS brevo_sender_name text,
  ADD COLUMN IF NOT EXISTS brevo_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS brevo_auto_send boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS brevo_internal_recipients text,
  ADD COLUMN IF NOT EXISTS brevo_email_clients boolean NOT NULL DEFAULT false;

-- Make sure the delivery-log table the app already uses exists, with the columns
-- the server logger writes. Created here only if it was never set up.
CREATE TABLE IF NOT EXISTS public.email_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  to_email text,
  subject text,
  body text,
  template text,
  status text NOT NULL DEFAULT 'queued',           -- sent | failed | queued | skipped
  error_msg text,
  trigger_source text,                             -- manual | auto:<event>
  case_id uuid,
  client_id uuid,
  sent_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

-- Add any columns the server logger needs, in case an older email_logs exists.
ALTER TABLE public.email_logs
  ADD COLUMN IF NOT EXISTS trigger_source text,
  ADD COLUMN IF NOT EXISTS template text,
  ADD COLUMN IF NOT EXISTS body text;

CREATE INDEX IF NOT EXISTS email_logs_created_at_idx ON public.email_logs (created_at DESC);

ALTER TABLE public.email_logs ENABLE ROW LEVEL SECURITY;
DO $$
DECLARE existing_policy record;
BEGIN
  FOR existing_policy IN
    SELECT policyname FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'email_logs'
  LOOP
    EXECUTE format('DROP POLICY %I ON public.email_logs', existing_policy.policyname);
  END LOOP;
END
$$;
-- Authenticated staff read history. Writes come from the service role (the
-- email-send function), which bypasses RLS, so no write policy is needed.
CREATE POLICY email_logs_read ON public.email_logs
  FOR SELECT TO authenticated USING (true);
GRANT SELECT ON public.email_logs TO authenticated;
GRANT ALL ON public.email_logs TO service_role;

NOTIFY pgrst, 'reload schema';
