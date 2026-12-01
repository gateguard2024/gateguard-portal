-- 248: Passes (Access-Levels-and-Guest-Rules.md). Staff send passes to guests, vendors, staff and
-- short-term renters; residents/vendors send guest passes from the app when their user type allows it,
-- for no longer than staff allow. Expired guests are locked until management approves (East Ponce practice).
-- Builds on: residents (246) for people, Brivo groups for doors, site_events for audit.

-- Guests synced from Brivo's Visitors group are people of type 'guest' (never invited to the app by "invite everyone").
ALTER TABLE public.residents DROP CONSTRAINT IF EXISTS residents_person_type_check;
ALTER TABLE public.residents ADD CONSTRAINT residents_person_type_check
  CHECK (person_type IN ('resident', 'household', 'staff', 'vendor', 'short_term', 'guest', 'other'));

-- Property guest settings (one row per property; planned as site_guest_settings).
CREATE TABLE IF NOT EXISTS public.site_guest_settings (
  site_id             uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  -- Per user type: { "resident": { "allow": true, "max_days": 30, "max_active": 10 }, ... }
  rules               jsonb NOT NULL DEFAULT '{
    "resident":   {"allow": true,  "max_days": 30, "max_active": 10},
    "household":  {"allow": true,  "max_days": 30, "max_active": 10},
    "vendor":     {"allow": false, "max_days": 30, "max_active": 10},
    "short_term": {"allow": false, "max_days": 7,  "max_active": 2}
  }'::jsonb,
  -- Which Brivo group each kind of pass goes in (the group decides the doors): { "guest": "<id>", "vendor": "<id>", ... }
  brivo_groups        jsonb NOT NULL DEFAULT '{}'::jsonb,
  expired_guest_lock  boolean NOT NULL DEFAULT true,
  staff_max_days      integer NOT NULL DEFAULT 366 CHECK (staff_max_days BETWEEN 1 AND 366),
  retention_months    integer NOT NULL DEFAULT 13,
  updated_by          text,
  updated_at          timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.guest_passes (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id           uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  pass_type         text NOT NULL DEFAULT 'guest' CHECK (pass_type IN ('guest', 'vendor', 'staff', 'short_term')),
  -- Who sent it
  host_kind         text NOT NULL CHECK (host_kind IN ('staff', 'app')),
  host_name         text,
  host_email        text,
  host_user_id      text,                         -- Clerk id (staff or app user)
  host_resident_id  uuid REFERENCES public.residents(id) ON DELETE SET NULL,
  host_type         text,                         -- resident / household / vendor … (app hosts)
  unit_number       text,
  -- Who it's for
  first_name        text NOT NULL,
  last_name         text NOT NULL DEFAULT '',
  email             text,
  phone             text,
  guest_key         text NOT NULL,                -- lower(email) or phone digits — what the lock matches
  person_id         uuid REFERENCES public.residents(id) ON DELETE SET NULL,  -- staff/vendor/short-term person row
  brivo_user_id     text,
  brivo_group_id    text,
  starts_at         timestamptz NOT NULL,
  ends_at           timestamptz NOT NULL,
  status            text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'cancelled')),
  note              text,
  cancelled_by      text,
  cancelled_at      timestamptz,
  created_at        timestamptz NOT NULL DEFAULT now(),
  CHECK (ends_at > starts_at)
);
CREATE INDEX IF NOT EXISTS guest_passes_site_idx   ON public.guest_passes (site_id, status, ends_at);
CREATE INDEX IF NOT EXISTS guest_passes_key_idx    ON public.guest_passes (site_id, guest_key);
CREATE INDEX IF NOT EXISTS guest_passes_host_idx   ON public.guest_passes (site_id, host_email) WHERE host_kind = 'app';

CREATE TABLE IF NOT EXISTS public.guest_locks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  site_id       uuid NOT NULL REFERENCES public.sites(id) ON DELETE CASCADE,
  guest_key     text NOT NULL,
  guest_name    text,
  from_pass_id  uuid REFERENCES public.guest_passes(id) ON DELETE SET NULL,
  status        text NOT NULL DEFAULT 'locked' CHECK (status IN ('locked', 'approved', 'denied')),
  locked_at     timestamptz NOT NULL DEFAULT now(),
  decided_by    text,
  decided_at    timestamptz,
  note          text
);
CREATE INDEX IF NOT EXISTS guest_locks_key_idx ON public.guest_locks (site_id, guest_key, locked_at DESC);
CREATE UNIQUE INDEX IF NOT EXISTS guest_locks_pass_uniq ON public.guest_locks (from_pass_id);

ALTER TABLE public.site_guest_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_passes        ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.guest_locks         ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sgs_service ON public.site_guest_settings;
CREATE POLICY sgs_service ON public.site_guest_settings FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS gp_service ON public.guest_passes;
CREATE POLICY gp_service ON public.guest_passes FOR ALL TO service_role USING (true) WITH CHECK (true);
DROP POLICY IF EXISTS gl_service ON public.guest_locks;
CREATE POLICY gl_service ON public.guest_locks FOR ALL TO service_role USING (true) WITH CHECK (true);
