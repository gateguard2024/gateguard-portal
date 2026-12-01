-- 247: Phase 3 — resident invites. Builds on what exists, no new tables:
--   * sites                → the property's invite setting (Off / Review first / Automatic)
--   * move_in_invites (227) → each invite links to its person in residents (246); this table IS the send log
--   * residents (246)       → invite_status / do_not_invite already there

-- Property setting. Default 'review' = nobody is emailed until staff press Invite.
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS resident_invite_mode  text   NOT NULL DEFAULT 'review';
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS resident_invite_types text[] NOT NULL DEFAULT '{resident,household}';
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS resident_invite_text  boolean NOT NULL DEFAULT false;  -- also text the link (Twilio)
-- 'auto' only invites people Nexus first sees AFTER this time — switching Automatic on never emails the existing list.
ALTER TABLE public.sites ADD COLUMN IF NOT EXISTS resident_invite_auto_since timestamptz;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'sites_resident_invite_mode_check') THEN
    ALTER TABLE public.sites ADD CONSTRAINT sites_resident_invite_mode_check CHECK (resident_invite_mode IN ('off', 'review', 'auto'));
  END IF;
END $$;

-- Invites ↔ people.
ALTER TABLE public.move_in_invites ADD COLUMN IF NOT EXISTS resident_id uuid REFERENCES public.residents(id) ON DELETE SET NULL;
ALTER TABLE public.move_in_invites ADD COLUMN IF NOT EXISTS person_type text NOT NULL DEFAULT 'resident';
ALTER TABLE public.move_in_invites ADD COLUMN IF NOT EXISTS audience    text NOT NULL DEFAULT 'new';   -- new (moving in) | current (already lives here)
ALTER TABLE public.move_in_invites ADD COLUMN IF NOT EXISTS texted_at   timestamptz;
CREATE INDEX IF NOT EXISTS idx_move_in_invites_resident ON public.move_in_invites (resident_id) WHERE resident_id IS NOT NULL;

-- Invites from the people list come from Brivo/CSV: allow those sources.
ALTER TABLE public.move_in_invites DROP CONSTRAINT IF EXISTS move_in_invites_source_check;
ALTER TABLE public.move_in_invites ADD CONSTRAINT move_in_invites_source_check
  CHECK (source IN ('portal', 'yardi', 'brivo_pms', 'import', 'people', 'auto'));
