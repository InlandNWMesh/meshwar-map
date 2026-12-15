-- Field-observed repeater scope lists, from MeshMapper SCOPES items (INWW-66).
-- One row per repeater public key, holding the most recent observation. CoreScope pulls
-- these from GET /api/scopes and records them as configured_scope / scope_config_state.
-- Not coverage data: a repeater's scope config, seen in the field, not a measurement.

CREATE TABLE IF NOT EXISTS observed_scopes (
  public_key  TEXT PRIMARY KEY,              -- full 64-hex (32-byte) node key, uppercase
  scopes      JSONB NOT NULL,                -- ["*","wa","e-wa",...] as advertised
  iata        TEXT,                          -- nearest IATA, if the item carried one
  radio_freq  TEXT,                          -- "freq,bw,sf,cr" string as sent
  lat         DOUBLE PRECISION,              -- where the observation was taken
  lon         DOUBLE PRECISION,
  contact     TEXT,                          -- the observing node's contact id
  seen_at     TIMESTAMPTZ NOT NULL,          -- the SCOPES item's own timestamp
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
