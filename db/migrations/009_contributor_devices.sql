-- INWW-65: a contributor's radio, sent by the app only when they turn on
-- "Link my radio to my account" (off by default). The first 8 hex characters
-- of the radio's public key, as MeshMapper sends. Turning the setting off
-- deletes the contributor's rows on their next upload.
CREATE TABLE IF NOT EXISTS contributor_devices (
  user_id     INTEGER     NOT NULL REFERENCES admin_users(id) ON DELETE CASCADE,
  key_prefix  CHAR(8)     NOT NULL,
  first_seen  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  last_seen   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY (user_id, key_prefix)
);
CREATE INDEX IF NOT EXISTS idx_contributor_devices_prefix ON contributor_devices(key_prefix);
