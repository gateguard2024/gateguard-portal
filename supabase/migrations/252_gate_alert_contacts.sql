-- Migration 252: Gate Watch — who gets alerts, per property.
--
-- ADD-ON ONLY. One NEW table; nothing dropped or renamed. Safe to run twice.
--
-- Before this, each gate kept its own email list (gate_watches.notify_emails, 214) and
-- text list (notify_phones, 210) inside that gate's setup. Now each property has one
-- list of people: email and/or text, all gates or chosen gates, and whether they also
-- get the "closed again" message. info@gateguard.co still gets every alert (in code).
-- Only Gate Guard admins edit it (Systems → property → Doors & gates → Who gets alerts).
-- The old per-gate lists are copied in once below and are no longer used after this runs.

CREATE TABLE IF NOT EXISTS public.gate_alert_contacts (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id      uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  name         text,
  email        text,
  phone        text,
  send_email   boolean NOT NULL DEFAULT true,
  send_text    boolean NOT NULL DEFAULT false,
  send_closed  boolean NOT NULL DEFAULT true,    -- also the "closed again" message
  all_gates    boolean NOT NULL DEFAULT true,    -- includes gates added later
  gate_ids     uuid[]  NOT NULL DEFAULT '{}',    -- when not all gates
  active       boolean NOT NULL DEFAULT true,
  created_by   text,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CHECK (email IS NOT NULL OR phone IS NOT NULL)
);

-- Grant Data API access (required — Supabase enforces this Oct 30 2026)
GRANT ALL ON TABLE public.gate_alert_contacts TO postgres, anon, authenticated, service_role;

CREATE INDEX IF NOT EXISTS gate_alert_contacts_site_idx ON public.gate_alert_contacts (site_id);

ALTER TABLE public.gate_alert_contacts ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  CREATE POLICY gate_alert_contacts_service ON public.gate_alert_contacts FOR ALL TO service_role USING (true) WITH CHECK (true);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- One-time copy of the old per-gate lists (only for properties that have no contacts yet).
-- One person per email (or phone) per property; "all gates" if they were on every watched gate there.
DO $$
DECLARE has_emails boolean;
BEGIN
  SELECT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'gate_watches' AND column_name = 'notify_emails') INTO has_emails;

  IF has_emails THEN
    INSERT INTO public.gate_alert_contacts (site_id, email, send_email, send_text, send_closed, all_gates, gate_ids, created_by)
    SELECT x.site_id, x.addr, true, false, true,
           count(DISTINCT x.gate_id) = (SELECT count(*) FROM public.gate_watches w WHERE w.site_id = x.site_id),
           array_agg(DISTINCT x.gate_id), 'migration 252'
    FROM (
      SELECT g.site_id, g.id AS gate_id, lower(trim(e)) AS addr
      FROM public.gate_watches g, unnest(coalesce(g.notify_emails, '{}')) AS e
      WHERE trim(e) <> '' AND lower(trim(e)) <> 'info@gateguard.co'
    ) x
    WHERE NOT EXISTS (SELECT 1 FROM public.gate_alert_contacts c WHERE c.site_id = x.site_id AND c.created_by IS DISTINCT FROM 'migration 252')
      AND NOT EXISTS (SELECT 1 FROM public.gate_alert_contacts c WHERE c.site_id = x.site_id AND lower(c.email) = x.addr)
    GROUP BY x.site_id, x.addr;
  END IF;

  INSERT INTO public.gate_alert_contacts (site_id, phone, send_email, send_text, send_closed, all_gates, gate_ids, created_by)
  SELECT x.site_id, x.num, false, true, true,
         count(DISTINCT x.gate_id) = (SELECT count(*) FROM public.gate_watches w WHERE w.site_id = x.site_id),
         array_agg(DISTINCT x.gate_id), 'migration 252'
  FROM (
    SELECT g.site_id, g.id AS gate_id, trim(p) AS num
    FROM public.gate_watches g, unnest(coalesce(g.notify_phones, '{}')) AS p
    WHERE trim(p) <> ''
  ) x
  WHERE NOT EXISTS (SELECT 1 FROM public.gate_alert_contacts c WHERE c.site_id = x.site_id AND c.created_by IS DISTINCT FROM 'migration 252')
    AND NOT EXISTS (SELECT 1 FROM public.gate_alert_contacts c WHERE c.site_id = x.site_id AND regexp_replace(coalesce(c.phone, ''), '\D', '', 'g') = regexp_replace(x.num, '\D', '', 'g'))
  GROUP BY x.site_id, x.num;
END $$;
