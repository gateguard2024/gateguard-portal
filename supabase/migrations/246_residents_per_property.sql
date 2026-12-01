-- 246: Upgrade the existing `residents` table (006) to the per-property people list
-- the resident app, invites and Access screens use. No new people table.
-- Filled by the per-property Brivo sync (lib/site-people-sync.ts), CSV upload, the
-- portal and move-in. The sync NEVER emails anyone; the property's invite setting
-- (Phase 3) decides who gets invited.

ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS site_id         uuid REFERENCES public.sites(id) ON DELETE CASCADE;
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS person_type     text NOT NULL DEFAULT 'resident';   -- resident | household | staff | vendor | short_term | other
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS source          text NOT NULL DEFAULT 'brivo';      -- brivo | csv | portal | move_in
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS brivo_groups    text[] NOT NULL DEFAULT '{}';       -- Brivo group names (user type, building, unit)
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS starts_on       date;                               -- move-in / start
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS ends_on         date;                               -- lease end / contract end / check-out
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS needs_attention text;                               -- no_email | no_unit | duplicate_email (null = fine)
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS invite_status   text NOT NULL DEFAULT 'not_invited'; -- not_invited | queued | sent | set_up
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS do_not_invite   boolean NOT NULL DEFAULT false;
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS photo_path      text;
ALTER TABLE public.residents ADD COLUMN IF NOT EXISTS first_seen_at   timestamptz NOT NULL DEFAULT now(); -- when Nexus first saw this person

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'residents_person_type_check') THEN
    ALTER TABLE public.residents ADD CONSTRAINT residents_person_type_check
      CHECK (person_type IN ('resident', 'household', 'staff', 'vendor', 'short_term', 'other'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'residents_invite_status_check') THEN
    ALTER TABLE public.residents ADD CONSTRAINT residents_invite_status_check
      CHECK (invite_status IN ('not_invited', 'queued', 'sent', 'set_up'));
  END IF;
END $$;

-- One row per Brivo person per property (plain unique index so upserts can target it;
-- legacy org-level rows have site_id null and never clash).
CREATE UNIQUE INDEX IF NOT EXISTS residents_site_brivo_uniq ON public.residents (site_id, brivo_user_id);
CREATE INDEX IF NOT EXISTS residents_site_idx ON public.residents (site_id, active) WHERE site_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS residents_site_email_idx ON public.residents (site_id, lower(email)) WHERE site_id IS NOT NULL;

-- CSV / portal people have no Brivo id yet (006 made it required).
ALTER TABLE public.residents ALTER COLUMN brivo_user_id DROP NOT NULL;
-- The legacy hourly org sync (lib/resident-sync.ts, UNIQUE (org_id, brivo_user_id)) keeps working unchanged.
