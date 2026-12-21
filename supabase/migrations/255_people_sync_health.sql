-- ============================================================
-- Migration 255 — People sync health + safety brake (Dec 21 2026)
-- Run on BETA first, verify, then PROD. Additive only.
--
-- One row per property: when the people source (Brivo today; rent roll / PMS later) last worked,
-- the last error, and any changes HELD by the safety brake (a sync that would remove or suspend
-- more than max(10, 5%) of people at once is not applied until staff confirm it).
-- ============================================================

CREATE TABLE IF NOT EXISTS public.site_people_sync (
  site_id         uuid PRIMARY KEY REFERENCES public.sites(id) ON DELETE CASCADE,
  source          text NOT NULL DEFAULT 'brivo',   -- brivo | rent_roll | pms | csv
  last_ok_at      timestamptz,                      -- last sync that worked
  last_run_at     timestamptz,
  last_error      text,
  last_error_at   timestamptz,
  held_removals   integer NOT NULL DEFAULT 0,       -- people the brake kept (not removed / not suspended)
  held_at         timestamptz,
  held_detail     text,
  updated_at      timestamptz NOT NULL DEFAULT now()
);

-- Grant Data API access (required — Supabase enforces this Oct 30 2026)
GRANT ALL ON TABLE public.site_people_sync TO postgres, anon, authenticated, service_role;

ALTER TABLE public.site_people_sync ENABLE ROW LEVEL SECURITY;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname='public' AND tablename='site_people_sync' AND policyname='site_people_sync_service_role') THEN
    CREATE POLICY site_people_sync_service_role ON public.site_people_sync FOR ALL TO service_role USING (true) WITH CHECK (true);
  END IF;
END $$;
