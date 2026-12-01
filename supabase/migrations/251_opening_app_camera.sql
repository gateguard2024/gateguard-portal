-- 251: Which camera the resident app shows for each opening (Who can open what → Camera in app).
-- null = automatic (opening's cameras, Gate Watch, name match), 'none' = no camera, else a camera key
-- ("een:<id>" | "edge:<name>"). Staff choice always wins over automatic matching.
ALTER TABLE public.site_openings ADD COLUMN IF NOT EXISTS app_camera text;
