'use strict';

// INWW-65: a contributor's radio, linked only when they turn on "Link my radio to my
// account" in the app (contributor_devices, filled by lib/device_key.js). Two uses:
//   - the leaderboard shows each driver's radio, named from CoreScope
//   - GET /api/radios/:key, read by CoreScope's node page, lists that radio's drives
// Neither ever gives squares or positions: a driver's squares would show where they live.

const corescope = require('./corescope_repeaters');
const integration = require('./integration');

const TZ = 'America/Los_Angeles';   // a "drive" is one local calendar day with uploads
const MAX_DRIVES = 30;

// The 8-hex prefix from a full key or a prefix (8+ hex), upper-cased; null otherwise.
function toPrefix(key) {
  const k = String(key || '').trim();
  return /^[0-9a-fA-F]{8,64}$/.test(k) ? k.slice(0, 8).toUpperCase() : null;
}

// How to show one prefix, given the CoreScope nodes that share it. A name and a link
// only when exactly one node matches: two radios can share 8 hex, and guessing would
// put someone else's radio next to a driver's name.
// base: CoreScope's address for the link.
function describeRadio(prefix, nodes, base) {
  const one = nodes && nodes.length === 1 ? nodes[0] : null;
  return {
    prefix,
    name: one ? one.name : null,
    url: one && base ? `${base}/#/nodes/${encodeURIComponent(one.key)}` : null,
  };
}

// userId -> [{prefix, name, url}], newest link first, for the given users. Empty when the
// admin turned leaderboard radios off (Integrations tab).
async function radiosForUsers(db, userIds) {
  const out = new Map();
  if (!userIds.length) return out;
  const settings = await integration.get();
  if (!settings.corescope.leaderboardRadios) return out;
  const base = integration.linkBase(settings);
  const r = await db.query(
    `SELECT user_id, key_prefix FROM contributor_devices
      WHERE user_id = ANY($1::int[]) ORDER BY last_seen DESC`,
    [userIds]);
  for (const row of r.rows) {
    const prefix = row.key_prefix.trim();
    const radio = describeRadio(prefix, await corescope.nodesForPrefix(prefix), base);
    const uid = parseInt(row.user_id);
    if (!out.has(uid)) out.set(uid, []);
    out.get(uid).push(radio);
  }
  return out;
}

// Merge per-day rows from the three sources into drives, newest first.
//   uploads: [{day, uploads, samples}]  points: [{day, points, new_squares}]
function mergeDrives(uploads, points, limit = MAX_DRIVES) {
  const byDay = new Map();
  const get = day => {
    if (!byDay.has(day)) byDay.set(day, { day, uploads: 0, samples: 0, newSquares: 0, points: 0 });
    return byDay.get(day);
  };
  for (const u of uploads) {
    const d = get(u.day);
    d.uploads += parseInt(u.uploads) || 0;
    d.samples += parseInt(u.samples) || 0;
  }
  for (const p of points) {
    const d = get(p.day);
    d.points += parseInt(p.points) || 0;
    d.newSquares += parseInt(p.new_squares) || 0;
  }
  return [...byDay.values()].sort((a, b) => (a.day < b.day ? 1 : -1)).slice(0, limit);
}

// The drivers who linked this prefix, each with their totals and recent drives.
async function drivesForPrefix(db, prefix) {
  const users = await db.query(
    `SELECT u.id, COALESCE(u.display_name, SUBSTRING(u.username, 1, 8)) AS display_name,
            u.total_points, d.first_seen, d.last_seen,
            (SELECT COUNT(*) FROM user_contributions uc WHERE uc.user_id = u.id) AS squares
       FROM contributor_devices d JOIN admin_users u ON u.id = d.user_id
      WHERE d.key_prefix = $1 AND u.enabled = TRUE
      ORDER BY d.last_seen DESC`,
    [prefix]);

  const drivers = [];
  for (const u of users.rows) {
    const uploads = await db.query(
      `SELECT to_char(uploaded_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS day,
              COUNT(*) AS uploads, SUM(sample_count) AS samples
         FROM raw_uploads
        WHERE contributor_key IN (SELECT key FROM contributor_tokens WHERE user_id = $1)
        GROUP BY 1
       UNION ALL
       SELECT to_char(received_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD'),
              COUNT(*), SUM(item_count)
         FROM meshmapper_uploads WHERE user_id = $1
        GROUP BY 1`,
      [u.id]);
    const points = await db.query(
      `SELECT to_char(earned_at AT TIME ZONE '${TZ}', 'YYYY-MM-DD') AS day,
              SUM(points) AS points, SUM(new_cells) AS new_squares
         FROM point_events WHERE user_id = $1 GROUP BY 1`,
      [u.id]);
    const drives = mergeDrives(uploads.rows, points.rows);
    drivers.push({
      displayName: u.display_name,
      linkedSince: u.first_seen,
      lastUpload: u.last_seen,
      points: parseInt(u.total_points) || 0,
      squares: parseInt(u.squares) || 0,
      driveDays: new Set([...uploads.rows, ...points.rows].map(r => r.day)).size,
      drives,
    });
  }
  return drivers;
}

module.exports = { toPrefix, describeRadio, radiosForUsers, mergeDrives, drivesForPrefix, MAX_DRIVES };
