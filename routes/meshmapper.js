'use strict';

const express = require('express');
const router = express.Router();
const ngeohash = require('ngeohash');
const db = require('../lib/db');
const redis = require('../lib/redis');
const { internalError } = require('../lib/auth');
const { shardPrefix, decayFactor, isWithinArea } = require('../lib/aggregation');
const { createRateLimiter } = require('../lib/rateLimit');

const rateLimiter = createRateLimiter(redis, { max: 60, window: 60, keyPrefix: 'mm_rl' });

// MeshMapper's Custom API Endpoint (https://wiki.meshmapper.net/app_third_party_api/)
// sends batches of mixed ping types. What each one means for a coverage square:
//   TX     a channel ping: heard_repeats "id(snr),..." = received, "None" = lost.
//   RX     one echo, id(snr). Either an extra echo of a TX (same place and time, already
//          counted) or a passive hearing of a repeater, which counts as received.
//   DISC   a discovery: repeater_id + local_snr/local_rssi = received (two-way),
//          repeater_id "None" = lost (only sent when "Discovery Drop" is on).
//   TRACE  a zero-hop trace a repeater answered = received (failures aren't sent).
//   DEFER  a ping smart pinging held back (no radio data), SCOPES a repeater's scope list:
//          neither is a coverage measurement, so both are kept in the log but not counted.
// Unknown types are skipped, never rejected: a 4xx shows the driver an error.
// SNR/RSSI of 0 on DISC means "couldn't read it"; SNR null means a CARpeater echo.

const COUNTED_TYPES = new Set(['TX', 'RX', 'DISC', 'TRACE']);

function normId(id) {
  const hex = String(id ?? '').toUpperCase();
  return /^[0-9A-F]{2,16}$/.test(hex) ? hex : null;   // "None", junk → null
}

// A repeater's full 32-byte public key (64 hex), as DISC and SCOPES items carry it.
// Lets a square record exactly which repeater answered, not just a short ID (INWW-61).
function normKey(k) {
  const hex = String(k ?? '').toUpperCase();
  return /^[0-9A-F]{64}$/.test(hex) ? hex : null;
}

// Merge new repeater readings over existing ones for a cell, newest wins, but a full
// public key once seen is never dropped by a later reading that lacks one (INWW-61).
function mergeRepeaters(oldReps, newReps) {
  const out = { ...oldReps };
  for (const [id, nr] of Object.entries(newReps)) {
    const prev = out[id];
    const merged = { ...nr };
    if (!merged.key && prev && prev.key) merged.key = prev.key;
    out[id] = merged;
  }
  return out;
}

function num(v, { zeroIsUnknown = false } = {}) {
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n) || (zeroIsUnknown && n === 0)) return null;
  return n;
}

// Parse "4E(12.25),77(-3.00),A1(null)" → [{id:'4E', snr:12.25}, {id:'77', snr:-3}, {id:'A1', snr:null}]
function parseHeardRepeats(str) {
  if (!str || str === 'None') return [];
  return String(str).split(',').flatMap(part => {
    const m = part.trim().match(/^(\w+)\(([^)]*)\)$/);
    const id = m && normId(m[1]);
    return id ? [{ id, snr: num(m[2]) }] : [];
  });
}

// A SCOPES item → one observed-scope record for a repeater, or null when it lacks a
// usable full key or scope list. Not a coverage measurement (INWW-66).
function parseScope(ping, nowIso) {
  const key = normKey(ping.public_key);
  const list = Array.isArray(ping.scopes)
    ? [...new Set(ping.scopes
        .filter(s => typeof s === 'string')
        .map(s => s.trim())
        .filter(s => s && s.length <= 64))].slice(0, 64)
    : null;
  if (!key || !list || !list.length) return null;
  return {
    key,
    scopes: list,
    iata: typeof ping.iata === 'string' ? ping.iata.slice(0, 8) : null,
    radioFreq: typeof ping.radio_freq === 'string' ? ping.radio_freq.slice(0, 64) : null,
    lat: num(ping.lat),
    lon: num(ping.lon),
    contact: normId(ping.contact),
    seenAt: num(ping.timestamp) ? new Date(num(ping.timestamp) * 1000).toISOString() : nowIso,
  };
}

// Translate a MeshMapper batch → coverage cells (same shape as aggregateSamples output),
// observed repeater scopes (INWW-66), plus per-type counts of what was used and skipped.
function translatePings(pings) {
  const coverage = {};
  const scopes = {};           // public_key → latest observed-scope record
  const counts = {};
  const counted = new Set();   // "hash|timestamp" already counted (TX and its RX echoes)
  const now = new Date().toISOString();
  const tally = (type, used) => {
    const k = COUNTED_TYPES.has(type) || type === 'DEFER' || type === 'SCOPES' ? type : 'other';
    counts[k] = counts[k] || { used: 0, skipped: 0 };
    counts[k][used ? 'used' : 'skipped']++;
  };

  // TX first, so an RX echo of the same ping is recognised whatever the batch order.
  const ordered = [...(pings || [])].sort((a, b) => (a?.type === 'TX' ? 0 : 1) - (b?.type === 'TX' ? 0 : 1));

  for (const ping of ordered) {
    const type = ping && typeof ping.type === 'string' ? ping.type.toUpperCase() : 'other';
    if (type === 'SCOPES') {
      const obs = parseScope(ping, now);
      if (obs && (!scopes[obs.key] || obs.seenAt >= scopes[obs.key].seenAt)) scopes[obs.key] = obs;
      tally(type, !!obs);
      continue;
    }
    if (!COUNTED_TYPES.has(type)) { tally(type, false); continue; }
    const lat = num(ping.lat), lon = num(ping.lon);
    if (lat == null || lon == null || (lat === 0 && lon === 0) || !isWithinArea(lat, lon)) { tally(type, false); continue; }

    // What this ping says: heard (with which repeaters) or not.
    let heard = [];
    let reached;
    if (type === 'TX') {
      heard = parseHeardRepeats(ping.heard_repeats);
      reached = heard.length > 0;
    } else if (type === 'RX') {
      heard = parseHeardRepeats(ping.heard_repeats);
      if (!heard.length) { tally(type, false); continue; }
      reached = true;
    } else {   // DISC, TRACE
      const id = normId(ping.repeater_id);
      if (!id) {
        if (type === 'TRACE') { tally(type, false); continue; }
        reached = false;   // failed discovery
      } else {
        reached = true;
        const zero = type === 'DISC';
        heard = [{ id, key: normKey(ping.public_key),
                   snr: num(ping.local_snr, { zeroIsUnknown: zero }), rssi: num(ping.local_rssi, { zeroIsUnknown: true }) }];
      }
    }

    const hash = ngeohash.encode(lat, lon, 7);
    const ts = num(ping.timestamp) ? new Date(num(ping.timestamp) * 1000).toISOString() : now;
    if (!coverage[hash]) {
      coverage[hash] = {
        received: 0, lost: 0, samples: 0,
        repeaters: {},
        firstSeen: ts,
        lastUpdate: ts,
        appVersion: 'meshmapper',
      };
    }
    const cell = coverage[hash];

    for (const r of heard) {
      const prev = cell.repeaters[r.id];
      if (!prev || ts >= prev.lastSeen) {
        const reading = { name: r.id, snr: r.snr ?? null, rssi: r.rssi ?? null, lastSeen: ts };
        const key = r.key || prev?.key || null;   // keep a full key once one has been seen
        if (key) reading.key = key;
        cell.repeaters[r.id] = reading;
      } else if (r.key && prev && !prev.key) {
        prev.key = r.key;   // fill the full key onto an existing newer-but-keyless reading
      }
    }

    // An RX at the same square and second as a counted ping is that ping's extra echo.
    const key = `${hash}|${ts}`;
    const echo = type === 'RX' && counted.has(key);
    if (!echo) {
      if (reached) cell.received += 1; else cell.lost += 1;
      cell.samples += 1;
      if (type === 'TX' || type === 'RX') counted.add(key);
    }
    if (ts > cell.lastUpdate) cell.lastUpdate = ts;
    tally(type, true);
  }

  return { coverage, scopes, counts };
}

// Upsert observed repeater scopes, keeping the most recent per public key.
async function saveScopes(dbc, scopes) {
  const records = Object.values(scopes || {});
  for (const s of records) {
    await dbc.query(
      `INSERT INTO observed_scopes (public_key, scopes, iata, radio_freq, lat, lon, contact, seen_at, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8, NOW())
       ON CONFLICT (public_key) DO UPDATE SET
         scopes     = EXCLUDED.scopes,
         iata       = EXCLUDED.iata,
         radio_freq = EXCLUDED.radio_freq,
         lat        = EXCLUDED.lat,
         lon        = EXCLUDED.lon,
         contact    = EXCLUDED.contact,
         seen_at    = EXCLUDED.seen_at,
         updated_at = NOW()
       WHERE EXCLUDED.seen_at >= observed_scopes.seen_at`,
      [s.key, JSON.stringify(s.scopes), s.iata, s.radioFreq, s.lat, s.lon, s.contact, s.seenAt]
    );
  }
  return records.length;
}

// POST /api/meshmapper
// Accepts MeshMapper custom API endpoint format:
//   Headers: X-API-Key: <contributor token>
//   Body:    { "data": [ {type, lat, lon, timestamp, heard_repeats, ...} ] }
router.post('/', rateLimiter, async (req, res) => {
  const apiKey = req.headers['x-api-key'];
  if (!apiKey) return res.status(401).json({ error: 'X-API-Key header required' });

  try {
    const authResult = await db.query(
      `SELECT ct.user_id, ct.active, u.enabled
       FROM contributor_tokens ct
       JOIN admin_users u ON ct.user_id = u.id
       WHERE ct.key = $1`,
      [apiKey.toUpperCase()]
    );
    const authRow = authResult.rows[0];
    if (!authRow || !authRow.active || !authRow.enabled) {
      return res.status(401).json({ error: 'Invalid or disabled token' });
    }
    const userId = authRow.user_id;

    const { data } = req.body;
    if (!Array.isArray(data) || data.length === 0) {
      return res.status(400).json({ error: 'data array required' });
    }

    const { coverage: newCoverage, scopes, counts } = translatePings(data);

    // Keep the batch (90 days) so what a driver sent can be checked later.
    try {
      await db.query(
        `INSERT INTO meshmapper_uploads (user_id, item_count, type_counts, payload) VALUES ($1, $2, $3, $4)`,
        [userId, data.length, JSON.stringify(counts), JSON.stringify(data)]
      );
      await db.query(`DELETE FROM meshmapper_uploads WHERE received_at < NOW() - INTERVAL '90 days'`);
    } catch (logErr) {
      console.error('meshmapper_uploads insert failed:', logErr.message);   // never block the import
    }

    // Observed repeater scopes (INWW-66) — persisted even for a coverage-free batch, and
    // never allowed to fail the import.
    let scopesSaved = 0;
    try {
      scopesSaved = await saveScopes(db, scopes);
    } catch (scopeErr) {
      console.error('observed_scopes upsert failed:', scopeErr.message);
    }

    if (Object.keys(newCoverage).length === 0) {
      return res.json({ success: true, cellsCreated: 0, cellsUpdated: 0, scopesSaved, counts });
    }

    const affectedPrefixes = [...new Set(Object.keys(newCoverage).map(shardPrefix))];
    const ph = affectedPrefixes.map((_, i) => `$${i + 1}`).join(',');

    const existingRows = await db.query(
      `SELECT geohash, received, lost, samples, repeaters, first_seen, last_update, app_version
       FROM coverage_cells WHERE shard_prefix IN (${ph})`,
      affectedPrefixes
    );

    const existing = {};
    for (const row of existingRows.rows) {
      existing[row.geohash] = {
        received:   parseFloat(row.received),
        lost:       parseFloat(row.lost),
        samples:    row.samples,
        repeaters:  row.repeaters,
        firstSeen:  row.first_seen,
        lastUpdate: row.last_update?.toISOString(),
        appVersion: row.app_version,
      };
    }

    let cellsCreated = 0, cellsUpdated = 0, pointsEarned = 0, scoredNewCells = 0;
    const upserts = [];

    for (const [hash, newCell] of Object.entries(newCoverage)) {
      const old = existing[hash];

      let basePts;
      if (!old)                  { basePts = 10; scoredNewCells++; }
      else if (old.samples < 10) { basePts = 5; }
      else if (old.samples < 50) { basePts = 2; }
      else                       { basePts = 0; }
      pointsEarned += basePts + (newCell.received > 0 ? 2 : 0);

      if (old) {
        const decay = decayFactor(old.lastUpdate);
        upserts.push({
          hash,
          prefix:     shardPrefix(hash),
          received:   old.received * decay + newCell.received,
          lost:       old.lost * decay + newCell.lost,
          samples:    old.samples + newCell.samples,
          repeaters:  mergeRepeaters(old.repeaters, newCell.repeaters),
          firstSeen:  old.firstSeen,
          lastUpdate: newCell.lastUpdate > old.lastUpdate ? newCell.lastUpdate : old.lastUpdate,
          appVersion: 'meshmapper',
        });
        cellsUpdated++;
      } else {
        upserts.push({ hash, prefix: shardPrefix(hash), ...newCell });
        cellsCreated++;
      }
    }

    for (const cell of upserts) {
      await db.query(
        `INSERT INTO coverage_cells
           (geohash, shard_prefix, received, lost, samples, repeaters,
            first_seen, last_update, app_version)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         ON CONFLICT (geohash) DO UPDATE SET
           received    = EXCLUDED.received,
           lost        = EXCLUDED.lost,
           samples     = EXCLUDED.samples,
           repeaters   = EXCLUDED.repeaters,
           last_update = EXCLUDED.last_update,
           app_version = EXCLUDED.app_version`,
        [
          cell.hash, cell.prefix,
          cell.received, cell.lost, cell.samples,
          JSON.stringify(cell.repeaters),
          cell.firstSeen, cell.lastUpdate, cell.appVersion,
        ]
      );
    }

    await db.query(
      `INSERT INTO shard_index (prefix, cells, samples, last_update, version)
       SELECT shard_prefix,
              COUNT(*) AS cells,
              COALESCE(SUM(samples), 0) AS samples,
              MAX(last_update) AS last_update,
              1
       FROM coverage_cells
       WHERE shard_prefix = ANY($1)
       GROUP BY shard_prefix
       ON CONFLICT (prefix) DO UPDATE SET
         cells       = EXCLUDED.cells,
         samples     = EXCLUDED.samples,
         last_update = EXCLUDED.last_update,
         version     = shard_index.version + 1`,
      [affectedPrefixes]
    );

    await db.query(
      `INSERT INTO global_version (id, version) VALUES (1,1)
       ON CONFLICT (id) DO UPDATE SET version = global_version.version + 1`
    );

    const cacheKeys = [
      'index', 'global_version',
      ...affectedPrefixes.map(p => `shard:${p}`),
      ...affectedPrefixes.map(p => `shard:slim:${p}`),
    ];
    await redis.del(...cacheKeys);

    const affectedHashes = Object.keys(newCoverage);
    if (affectedHashes.length) {
      const ph2 = affectedHashes.map((_, i) => `($1, $${i + 2}, NOW())`).join(',');
      await db.query(
        `INSERT INTO user_contributions (user_id, geohash, updated_at) VALUES ${ph2}
         ON CONFLICT (user_id, geohash) DO UPDATE SET updated_at = NOW()`,
        [userId, ...affectedHashes]
      );
    }

    if (pointsEarned > 0) {
      await db.query(
        'UPDATE admin_users SET total_points = total_points + $1 WHERE id = $2',
        [pointsEarned, userId]
      );
      await db.query(
        'INSERT INTO point_events (user_id, points, new_cells) VALUES ($1, $2, $3)',
        [userId, pointsEarned, scoredNewCells]
      );
    }

    return res.json({ success: true, cellsCreated, cellsUpdated, scopesSaved, counts });

  } catch (err) {
    internalError(res, err, 'POST /api/meshmapper');
  }
});

module.exports = router;
module.exports.translatePings = translatePings;
module.exports.parseHeardRepeats = parseHeardRepeats;
module.exports.parseScope = parseScope;
module.exports.mergeRepeaters = mergeRepeaters;
