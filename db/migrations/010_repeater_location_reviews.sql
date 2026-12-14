-- INWW-60: an admin's verdict on a repeater location estimate (lib/location_check.js).
-- ref: the repeater's first 12 hex, or the recorded ID of a radio CoreScope doesn't list.
-- ADMIN ONLY: owners often advertise a position away from the real site on purpose, so an
-- approved position is never shown publicly; it only feeds the admin check itself.
--   approved:  lat/lon is a spot privacy_km from the estimate (the admin picks the distance;
--              0 = exact). The estimate itself is never stored.
--   dismissed: leave the owner's position as it is.
--   mobile:    a mobile repeater: acknowledged, and no position is ever saved for it.
CREATE TABLE IF NOT EXISTS repeater_location_reviews (
  ref          VARCHAR(64)      PRIMARY KEY,
  status       VARCHAR(16)      NOT NULL CHECK (status IN ('approved', 'dismissed', 'mobile')),
  lat          DOUBLE PRECISION,
  lon          DOUBLE PRECISION,
  privacy_km   REAL             CHECK (privacy_km IS NULL OR privacy_km BETWEEN 0 AND 20),
  note         VARCHAR(500),
  reviewed_by  VARCHAR(100)     NOT NULL,
  reviewed_at  TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  CHECK (status <> 'approved' OR (lat BETWEEN -90 AND 90 AND lon BETWEEN -180 AND 180)),
  CHECK (status = 'approved' OR (lat IS NULL AND lon IS NULL))
);
