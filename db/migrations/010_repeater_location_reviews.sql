-- INWW-60: an admin's verdict on a repeater location estimate (lib/location_check.js).
-- ref: the repeater's first 12 hex, or the recorded ID of a radio CoreScope doesn't list.
-- ADMIN ONLY: owners often advertise a position away from the real site on purpose, so an
-- approved position is never shown publicly; it only feeds the admin check itself.
CREATE TABLE IF NOT EXISTS repeater_location_reviews (
  ref          VARCHAR(64)      PRIMARY KEY,
  status       VARCHAR(16)      NOT NULL CHECK (status IN ('approved', 'dismissed')),
  lat          DOUBLE PRECISION,
  lon          DOUBLE PRECISION,
  note         VARCHAR(500),
  reviewed_by  VARCHAR(100)     NOT NULL,
  reviewed_at  TIMESTAMPTZ      NOT NULL DEFAULT NOW(),
  CHECK (status <> 'approved' OR (lat BETWEEN -90 AND 90 AND lon BETWEEN -180 AND 180))
);
