-- Migration 008: keep what MeshMapper forwards (90 days), so a "I drove there today"
-- question can be answered from data. App uploads already go to raw_uploads; this is
-- separate because the payload format differs (MeshMapper Custom API Endpoint).

CREATE TABLE IF NOT EXISTS meshmapper_uploads (
  id           BIGSERIAL    PRIMARY KEY,
  user_id      INTEGER      NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  received_at  TIMESTAMPTZ  NOT NULL DEFAULT NOW(),
  item_count   INTEGER      NOT NULL,
  type_counts  JSONB        NOT NULL,   -- { "TX": {"used": 3, "skipped": 0}, ... }
  payload      JSONB        NOT NULL    -- the data array as sent
);

CREATE INDEX IF NOT EXISTS idx_meshmapper_uploads_received ON meshmapper_uploads(received_at);
CREATE INDEX IF NOT EXISTS idx_meshmapper_uploads_user ON meshmapper_uploads(user_id);
