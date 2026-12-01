-- 250: Access levels, first step — which user types see and open each opening in the app
-- (Systems → People → "Who can open what"). Default = every type, so nothing changes until staff untick.
-- Guests already have site_openings.guest_access (249). Lives on the existing Openings — no new table.
ALTER TABLE public.site_openings ADD COLUMN IF NOT EXISTS app_types text[] NOT NULL
  DEFAULT '{resident,household,staff,vendor,short_term}';
