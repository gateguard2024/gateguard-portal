-- ============================================================
-- Migration 253 — Package room ↔ edge box (Part 14, step 5)
-- Run on BETA first, verify, then PROD.
--
-- The room's Jetson (apps/edge-agent, service gg-room) posts its outbox to
-- POST /api/edge/package-room/events, signed with the room's device key.
--   package_rooms.device_key_enc   the key, encrypted with CREDENTIALS_ENC_KEY (lib/crypto-creds)
--   package_rooms.device_key_set_at / device_key_by
--   package_room_commands          Nexus → box (unlock, service, sections), handed out on the box's
--                                  next check-in (every few seconds) — the box never takes inbound calls
--   package_sessions.kind          + 'unknown' (door opened with no scan / app / service — forced?)
--   package_sessions.edge_seq      last outbox number applied (debug)
-- ============================================================

ALTER TABLE public.package_rooms
  ADD COLUMN IF NOT EXISTS device_key_enc    text,
  ADD COLUMN IF NOT EXISTS device_key_set_at timestamptz,
  ADD COLUMN IF NOT EXISTS device_key_by     text,
  ADD COLUMN IF NOT EXISTS last_seq          bigint NOT NULL DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS package_rooms_edge_device_uniq
  ON public.package_rooms (edge_device_id) WHERE edge_device_id IS NOT NULL;

ALTER TABLE public.package_sessions DROP CONSTRAINT IF EXISTS package_sessions_kind_check;
ALTER TABLE public.package_sessions
  ADD CONSTRAINT package_sessions_kind_check CHECK (kind IN ('delivery', 'pickup', 'service', 'staff', 'unknown'));

CREATE TABLE IF NOT EXISTS public.package_room_commands (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  room_id     uuid NOT NULL REFERENCES public.package_rooms(id) ON DELETE CASCADE,
  type        text NOT NULL CHECK (type IN ('unlock', 'service', 'service_off', 'sections')),
  payload     jsonb NOT NULL DEFAULT '{}'::jsonb,
  status      text NOT NULL DEFAULT 'queued' CHECK (status IN ('queued', 'sent', 'expired')),
  created_by  text,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL DEFAULT now() + interval '2 minutes',
  sent_at     timestamptz
);
CREATE INDEX IF NOT EXISTS package_room_commands_queue_idx
  ON public.package_room_commands (room_id, status, created_at);

ALTER TABLE public.package_room_commands ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS "service_role_all_package_room_commands" ON public.package_room_commands;
CREATE POLICY "service_role_all_package_room_commands" ON public.package_room_commands
  FOR ALL TO service_role USING (true) WITH CHECK (true);
