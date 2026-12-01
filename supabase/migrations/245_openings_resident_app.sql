-- 245: Resident app switches on Openings (migration 233) — no new door table.
-- in_resident_app: residents see this opening in GateGuard Access and can open it
--   (opens its first Brivo door today; our ESP32 controller later).
-- guest_entrance: shown first in the app, with the opening's camera.
-- Secure default: false — a property shows no doors in the app until staff switch them on
-- (Systems → Setup → Openings). The open API refuses anything not switched on.
ALTER TABLE public.site_openings ADD COLUMN IF NOT EXISTS in_resident_app boolean NOT NULL DEFAULT false;
ALTER TABLE public.site_openings ADD COLUMN IF NOT EXISTS guest_entrance  boolean NOT NULL DEFAULT false;
CREATE INDEX IF NOT EXISTS site_openings_resident_app_idx ON public.site_openings (site_id) WHERE in_resident_app AND active;
