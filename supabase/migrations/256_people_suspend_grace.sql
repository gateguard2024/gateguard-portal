-- ============================================================
-- Migration 256 — Suspend, never delete; 24-hour grace (Dec 21 2026)
-- Run on BETA first, verify, then PROD. Additive only.
--
-- People are never deleted by a sync. Someone missing from the property's source (Brivo / PMS)
-- is SUSPENDED only after they have been missing for 24 hours of healthy syncs; if they come
-- back, they are restored automatically (keys, passes, call box listing). Until this migration
-- runs, syncs suspend nobody at all.
--   missing_since     first healthy sync that didn't list them (cleared when they are seen again)
--   suspended_at      when access was suspended
--   suspended_reason  not_in_source_24h | suspended_in_brivo | staff
-- ============================================================

ALTER TABLE public.residents
  ADD COLUMN IF NOT EXISTS missing_since    timestamptz,
  ADD COLUMN IF NOT EXISTS suspended_at     timestamptz,
  ADD COLUMN IF NOT EXISTS suspended_reason text;

CREATE INDEX IF NOT EXISTS residents_site_missing ON public.residents (site_id, missing_since) WHERE missing_since IS NOT NULL;
