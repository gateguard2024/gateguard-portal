-- 249: GateGuard passes instead of Brivo Mobile Passes (decided 2026-12-01: once a property is in the
-- portal we no longer use Brivo passes). Brivo stays the door hardware; Nexus opens doors via its API.
--   guests, short-term renters → a GateGuard link pass (/pass/<token>), checked on every open
--   vendors, staff             → the GateGuard Access app, with an end date on their access

-- Which openings guests can open (ticked in Passes → Settings).
ALTER TABLE public.site_openings ADD COLUMN IF NOT EXISTS guest_access boolean NOT NULL DEFAULT false;

-- Link pass: the token in the URL is the credential.
ALTER TABLE public.guest_passes ADD COLUMN IF NOT EXISTS token text;
UPDATE public.guest_passes SET token = replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', '') WHERE token IS NULL;
ALTER TABLE public.guest_passes ALTER COLUMN token SET DEFAULT (replace(gen_random_uuid()::text, '-', '') || replace(gen_random_uuid()::text, '-', ''));
ALTER TABLE public.guest_passes ALTER COLUMN token SET NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS guest_passes_token_uniq ON public.guest_passes (token);
ALTER TABLE public.guest_passes ADD COLUMN IF NOT EXISTS open_count   integer NOT NULL DEFAULT 0;
ALTER TABLE public.guest_passes ADD COLUMN IF NOT EXISTS last_open_at timestamptz;
ALTER TABLE public.guest_passes ADD COLUMN IF NOT EXISTS access_id    uuid REFERENCES public.resident_app_access(id) ON DELETE SET NULL; -- vendor/staff app access

-- App access can end on its own (vendor / staff passes).
ALTER TABLE public.resident_app_access ADD COLUMN IF NOT EXISTS ends_at     timestamptz;
ALTER TABLE public.resident_app_access ADD COLUMN IF NOT EXISTS person_type text;
