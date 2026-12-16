'use strict';

const express = require('express');
const router = express.Router();
const bcrypt = require('bcryptjs');
const db = require('../lib/db');
const { requireAuth, generateInviteCode, internalError, secretMatches } = require('../lib/auth');
const appConfig = require('../lib/app_config');
const integration = require('../lib/integration');
const corescope = require('../lib/corescope_repeaters');
const repeaterImpact = require('../lib/repeater_impact');
const ntfy = require('../lib/ntfy');
// Fetch status plus whether outage alerts can be sent (lib/corescope_watch.js).
const csStatus = st => ({ ...st, alerts: ntfy.configured() });

// ── GET /api/admin/contributors ───────────────────────────────────────────────

router.get('/contributors', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(
      `SELECT u.id, u.username, u.enabled, u.created_at,
              i.note AS invite_note
       FROM admin_users u
       LEFT JOIN invite_links i ON u.invite_id = i.id
       WHERE u.role = 'contributor'
       ORDER BY u.created_at DESC`
    );
    res.json({ contributors: result.rows });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/contributors');
  }
});

// ── PATCH /api/admin/contributors/:id ────────────────────────────────────────

router.patch('/contributors/:id', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { enabled } = req.body || {};
  if (enabled === undefined) return res.status(400).json({ error: 'enabled required' });
  try {
    const result = await db.query(
      `UPDATE admin_users SET enabled = $1 WHERE id = $2 AND role = 'contributor'
       RETURNING id, username, enabled`,
      [enabled, parseInt(req.params.id)]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Contributor not found' });
    res.json(result.rows[0]);
  } catch (err) {
    internalError(res, err, 'PATCH /api/admin/contributors/:id');
  }
});

// ── GET /api/admin/token-search ───────────────────────────────────────────────

router.get('/token-search', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  const q = (req.query.q || '').toUpperCase().trim();
  if (!q) return res.json({ results: [] });
  try {
    const result = await db.query(
      `SELECT ct.key, ct.active, ct.created_at,
              u.id AS user_id, u.username, u.enabled AS user_enabled
       FROM contributor_tokens ct
       JOIN admin_users u ON ct.user_id = u.id
       WHERE ct.key LIKE $1
       ORDER BY ct.created_at DESC
       LIMIT 20`,
      [`${q}%`]
    );
    res.json({
      results: result.rows.map(r => ({
        key: r.key,
        active: r.active,
        created_at: r.created_at,
        user: { id: r.user_id, username: r.username, enabled: r.user_enabled },
      })),
    });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/token-search');
  }
});

// ── GET /api/admin/invites ────────────────────────────────────────────────────

router.get('/invites', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    const result = await db.query(
      `SELECT i.id, i.code, i.note, i.uses_allowed, i.uses_remaining, i.created_at,
              u.username AS created_by_username
       FROM invite_links i
       LEFT JOIN admin_users u ON i.created_by = u.id
       ORDER BY i.created_at DESC`
    );
    res.json({ invites: result.rows });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/invites');
  }
});

// ── POST /api/admin/invites ───────────────────────────────────────────────────

router.post('/invites', async (req, res) => {
  const caller = requireAuth(req, res, ['admin']);
  if (!caller) return;
  const { note, uses_allowed } = req.body || {};
  if (!uses_allowed || uses_allowed < 1) {
    return res.status(400).json({ error: 'uses_allowed must be at least 1' });
  }
  try {
    const code = generateInviteCode();
    const result = await db.query(
      `INSERT INTO invite_links (code, note, uses_allowed, uses_remaining, created_by)
       VALUES ($1, $2, $3, $3, $4)
       RETURNING id, code, note, uses_allowed, uses_remaining, created_at`,
      [code, note || '', parseInt(uses_allowed), caller.userId]
    );
    res.json(result.rows[0]);
  } catch (err) {
    internalError(res, err, 'POST /api/admin/invites');
  }
});

// ── DELETE /api/admin/invites/:id ─────────────────────────────────────────────

router.delete('/invites/:id', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    const result = await db.query('DELETE FROM invite_links WHERE id = $1', [parseInt(req.params.id)]);
    if (!result.rowCount) return res.status(404).json({ error: 'Invite not found' });
    res.json({ success: true });
  } catch (err) {
    internalError(res, err, 'DELETE /api/admin/invites/:id');
  }
});

// ── GET /api/admin/users ──────────────────────────────────────────────────────

router.get('/users', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    const result = await db.query(
      `SELECT u.id, u.username, u.role, u.enabled, u.created_at,
              COALESCE(array_agg(d.key_prefix ORDER BY d.last_seen DESC)
                       FILTER (WHERE d.key_prefix IS NOT NULL), '{}') AS radios
         FROM admin_users u LEFT JOIN contributor_devices d ON d.user_id = u.id
        GROUP BY u.id ORDER BY u.created_at ASC`
    );
    res.json({ users: result.rows });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/users');
  }
});

// ── GET /api/admin/users/:id/tokens ───────────────────────────────────────────
// A user's contributor token(s), fetched only when an admin clicks the eye on the Users
// page (so keys never sit in the page or the users list). Each view is logged.

router.get('/users/:id/tokens', async (req, res) => {
  const caller = requireAuth(req, res, ['admin']);
  if (!caller) return;
  const id = parseInt(req.params.id, 10);
  if (!Number.isInteger(id) || id < 1) return res.status(400).json({ error: 'invalid user id' });
  try {
    const result = await db.query(
      `SELECT key, active, created_at FROM contributor_tokens
       WHERE user_id = $1 ORDER BY active DESC, created_at DESC`,
      [id]
    );
    console.log(`admin ${caller.username} viewed the token(s) of user ${id}`);
    res.set('Cache-Control', 'no-store').json({ tokens: result.rows });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/users/:id/tokens');
  }
});

// ── POST /api/admin/users ─────────────────────────────────────────────────────

router.post('/users', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { username, password, role } = req.body || {};
  if (!username || !password) return res.status(400).json({ error: 'username and password required' });
  if (!['admin', 'viewer', 'contributor'].includes(role)) return res.status(400).json({ error: 'role must be admin, viewer, or contributor' });
  try {
    const hash = await bcrypt.hash(password, 10);
    const result = await db.query(
      'INSERT INTO admin_users (username, password_hash, role) VALUES ($1, $2, $3) RETURNING id, username, role, enabled, created_at',
      [username, hash, role]
    );
    res.json(result.rows[0]);
  } catch (err) {
    if (err.code === '23505') return res.status(409).json({ error: 'Username already exists' });
    internalError(res, err, 'POST /api/admin/users');
  }
});

// ── PATCH /api/admin/users/:id ────────────────────────────────────────────────

router.patch('/users/:id', async (req, res) => {
  const caller = requireAuth(req, res, ['admin']);
  if (!caller) return;
  const { password, role, enabled } = req.body || {};
  const id = parseInt(req.params.id);
  const fields = [], values = [];
  if (password !== undefined) {
    fields.push(`password_hash = $${fields.length + 1}`);
    values.push(await bcrypt.hash(password, 10));
  }
  if (role !== undefined) {
    if (!['admin', 'viewer', 'contributor'].includes(role)) return res.status(400).json({ error: 'role must be admin, viewer, or contributor' });
    fields.push(`role = $${fields.length + 1}`);
    values.push(role);
  }
  if (enabled !== undefined) {
    if (caller.userId === id && enabled === false) {
      return res.status(400).json({ error: 'Cannot disable your own account' });
    }
    fields.push(`enabled = $${fields.length + 1}`);
    values.push(enabled);
  }
  if (!fields.length) return res.status(400).json({ error: 'nothing to update' });
  values.push(id);
  try {
    const result = await db.query(
      `UPDATE admin_users SET ${fields.join(', ')} WHERE id = $${values.length} RETURNING id, username, role, enabled, created_at`,
      values
    );
    if (!result.rows.length) return res.status(404).json({ error: 'User not found' });
    res.json(result.rows[0]);
  } catch (err) {
    internalError(res, err, 'PATCH /api/admin/users');
  }
});

// ── DELETE /api/admin/users/:id ───────────────────────────────────────────────

router.delete('/users/:id', async (req, res) => {
  const caller = requireAuth(req, res, ['admin']);
  if (!caller) return;
  const id = parseInt(req.params.id);
  if (caller.userId === id) return res.status(400).json({ error: 'Cannot delete your own account' });
  try {
    const result = await db.query('DELETE FROM admin_users WHERE id = $1', [id]);
    if (!result.rowCount) return res.status(404).json({ error: 'User not found' });
    res.json({ success: true });
  } catch (err) {
    internalError(res, err, 'DELETE /api/admin/users');
  }
});

// ── GET /api/admin/geofence ───────────────────────────────────────────────────

router.get('/geofence', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query("SELECT value FROM server_config WHERE key = 'geofence'");
    res.json(result.rows.length ? result.rows[0].value : null);
  } catch (err) {
    internalError(res, err, 'GET /api/admin/geofence');
  }
});

// ── PUT /api/admin/geofence ───────────────────────────────────────────────────

router.put('/geofence', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { polygon } = req.body || {};
  if (!Array.isArray(polygon) || polygon.length < 3) {
    return res.status(400).json({ error: 'polygon must be an array of at least 3 {lat,lng} points' });
  }
  try {
    await db.query(
      `INSERT INTO server_config (key, value) VALUES ('geofence', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ polygon })]
    );
    res.json({ success: true });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/geofence');
  }
});

// ── DELETE /api/admin/geofence ────────────────────────────────────────────────

router.delete('/geofence', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    await db.query("DELETE FROM server_config WHERE key = 'geofence'");
    res.json({ success: true });
  } catch (err) {
    internalError(res, err, 'DELETE /api/admin/geofence');
  }
});

// ── GET /api/admin/recommended-version ────────────────────────────────────────

// The nag, as opposed to min-version's gate. Separate keys because the two
// carry very different costs: blocking the app also stops the client
// collecting, so it is reserved for data-corrupting or security problems.
router.get('/recommended-version', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(
      `SELECT value FROM server_config WHERE key = 'recommended_app_version'`);
    const v = result.rows[0]?.value ?? null;
    res.json({
      recommended_version: v?.version ?? null,
      update_url: v?.url ?? null,
      update_notes: v?.notes ?? null,
    });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/recommended-version');
  }
});

// ── PUT /api/admin/recommended-version ────────────────────────────────────────

// Body: {version: "1.0.35", url?: "https://...", notes?: "..."}.
// Send version:null to clear the nag.
router.put('/recommended-version', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { version, url, notes } = req.body || {};

  if (version === null || version === undefined || version === '') {
    try {
      await db.query(`DELETE FROM server_config WHERE key = 'recommended_app_version'`);
      return res.json({ success: true, recommended_version: null });
    } catch (err) {
      return internalError(res, err, 'PUT /api/admin/recommended-version');
    }
  }

  if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
    return res.status(400).json({ error: 'version must be "X.Y.Z" format or null' });
  }

  // The app opens this URL in an external browser, so restrict the scheme here
  // rather than trusting whatever was typed. https only: a stray intent://,
  // file:// or javascript: value would be handed straight to the launcher on
  // every contributor's phone. The client re-checks this too.
  if (url !== undefined && url !== null && url !== '') {
    if (typeof url !== 'string') {
      return res.status(400).json({ error: 'url must be a string' });
    }
    let parsed;
    try {
      parsed = new URL(url);
    } catch {
      return res.status(400).json({ error: 'url must be a valid URL' });
    }
    if (parsed.protocol !== 'https:') {
      return res.status(400).json({ error: 'url must use https' });
    }
  }

  if (notes !== undefined && notes !== null && typeof notes !== 'string') {
    return res.status(400).json({ error: 'notes must be a string' });
  }
  if (typeof notes === 'string' && notes.length > 500) {
    return res.status(400).json({ error: 'notes must be 500 characters or fewer' });
  }

  try {
    const value = {
      version,
      url: url || null,
      notes: notes || null,
    };
    await db.query(
      `INSERT INTO server_config (key, value) VALUES ('recommended_app_version', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(value)]
    );
    res.json({ success: true, ...value, recommended_version: version });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/recommended-version');
  }
});

// ── GET /api/admin/app-config ─────────────────────────────────────────────────

// Returns both the effective config (what clients actually receive) and the
// stored overrides, because "this is the default" and "somebody set this to the
// same value as the default" are different facts when tuning.
router.get('/app-config', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(
      `SELECT value FROM server_config WHERE key = 'app_config'`);
    const stored = result.rows[0]?.value ?? null;
    res.json({
      effective: appConfig.withDefaults(stored),
      stored,
      defaults: appConfig.DEFAULTS,
      ranges: appConfig.RANGES,
    });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/app-config');
  }
});

// ── PUT /api/admin/app-config ─────────────────────────────────────────────────

// Body is the overrides object, e.g. {"regionDiscovery": {"minRssi": -105}}.
// Send null (or {}) to clear all overrides and return clients to defaults.
router.put('/app-config', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const body = req.body;

  if (body === null || (body && typeof body === 'object' && Object.keys(body).length === 0)) {
    try {
      await db.query(`DELETE FROM server_config WHERE key = 'app_config'`);
      return res.json({ success: true, effective: appConfig.withDefaults(null), stored: null });
    } catch (err) {
      return internalError(res, err, 'PUT /api/admin/app-config');
    }
  }

  const { value, error } = appConfig.validate(body);
  if (error) return res.status(400).json({ error });

  try {
    await db.query(
      `INSERT INTO server_config (key, value) VALUES ('app_config', $1)
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify(value)]
    );
    res.json({ success: true, effective: appConfig.withDefaults(value), stored: value });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/app-config');
  }
});

// ── GET /api/admin/integration ────────────────────────────────────────────────

// CoreScope integration settings (lib/integration.js): effective values, the stored
// overrides, the defaults, and how the last CoreScope fetches went.
// ── Repeater locations (INWW-60) ─────────────────────────────────────────────
// ADMINS ONLY, never cached: estimates of where repeaters really are, from coverage.
// Owners often advertise a position away from the real site on purpose (anti-doxing),
// so none of this goes to a public API, the public map or CoreScope. Approving only
// records the admin's verdict and feeds the check itself (lib/location_check.js).

const locationReviews = require('../lib/location_reviews');
const LOC_REF_RE = /^[0-9A-F]{2,64}$/;

function noStore(res) { res.set('Cache-Control', 'no-store'); }

// ── Repeater outage impact (INWW-62) ──────────────────────────────────────────
// Admin-only and never cached: this is where the network is fragile, not public data.

// Single points of failure, ranked by the population that depends only on them.
// impactAuthorized lets a co-located service (CoreScope's outage watcher,
// INWW-62) read the private impact endpoints with a shared secret in the
// X-Impact-Token header instead of a login. Enabled only when IMPACT_TOKEN is
// set (>= 16 chars); otherwise these stay admin/viewer-JWT only.
function impactAuthorized(req) {
  return secretMatches(req.headers['x-impact-token'], process.env.IMPACT_TOKEN);
}

router.get('/repeater-impact', async (req, res) => {
  if (!impactAuthorized(req) && !requireAuth(req, res, ['admin', 'viewer'])) return;
  noStore(res);
  try {
    res.json({ repeaters: await repeaterImpact.singlePointsOfFailure() });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/repeater-impact');
  }
});

// One repeater's outage impact: squares and people that lose or degrade coverage.
router.get('/repeater-impact/:key', async (req, res) => {
  if (!impactAuthorized(req) && !requireAuth(req, res, ['admin', 'viewer'])) return;
  noStore(res);
  const key = String(req.params.key || '');
  if (!/^[0-9a-fA-F]{6,64}$/.test(key)) {
    return res.status(400).json({ error: 'key must be 6 to 64 hex characters' });
  }
  try {
    const out = await repeaterImpact.impactForKey(key);
    if (!out) return res.status(400).json({ error: 'invalid key' });
    res.json(out);
  } catch (err) {
    internalError(res, err, 'GET /api/admin/repeater-impact/:key');
  }
});

router.get('/repeater-locations', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  noStore(res);
  try {
    res.json(await locationReviews.list({ force: req.query.refresh === '1' }));
  } catch (err) {
    if (err instanceof corescope.IntegrationOff) return res.status(409).json({ error: 'The CoreScope integration is off (Integrations tab).' });
    internalError(res, err, 'GET /api/admin/repeater-locations');
  }
});

router.get('/repeater-locations/:ref/cells', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  noStore(res);
  const ref = String(req.params.ref || '').toUpperCase();
  if (!LOC_REF_RE.test(ref)) return res.status(400).json({ error: 'ref must be 2 to 64 hex characters' });
  try {
    const r = await locationReviews.cells(ref);
    if (!r) return res.status(404).json({ error: 'not in the current check' });
    res.json(r);
  } catch (err) {
    if (err instanceof corescope.IntegrationOff) return res.status(409).json({ error: 'The CoreScope integration is off (Integrations tab).' });
    internalError(res, err, 'GET /api/admin/repeater-locations/:ref/cells');
  }
});

// Body: { status: 'approved', lat, lon, privacyKm, note? }: lat/lon is the spot the admin
// chose privacyKm from the estimate (the page offers one; 0 = exact)
//   | { status: 'dismissed', note? }   leave the owner's position as it is
//   | { status: 'mobile', note? }      mobile repeater: never save a position for it
//   | { status: null }                 undo
router.put('/repeater-locations/:ref', async (req, res) => {
  const who = requireAuth(req, res, ['admin']);
  if (!who) return;
  noStore(res);
  const ref = String(req.params.ref || '').toUpperCase();
  if (!LOC_REF_RE.test(ref)) return res.status(400).json({ error: 'ref must be 2 to 64 hex characters' });
  const b = req.body || {};
  const note = b.note == null ? null : String(b.note).trim().slice(0, 500) || null;
  try {
    if (b.status === null) {
      await db.query('DELETE FROM repeater_location_reviews WHERE ref = $1', [ref]);
      console.log(`repeater location review for ${ref} undone by ${who.username}`);
      return res.json({ ok: true, review: null });
    }
    if (!['approved', 'dismissed', 'mobile'].includes(b.status)) {
      return res.status(400).json({ error: "status must be 'approved', 'dismissed', 'mobile' or null" });
    }
    if (b.status !== 'approved' && (b.lat != null || b.lon != null)) {
      return res.status(400).json({ error: `no position is saved for '${b.status}'` });
    }
    let lat = null, lon = null, privacyKm = null;
    if (b.status === 'approved') {
      privacyKm = Number(b.privacyKm ?? 0);
      if (!Number.isFinite(privacyKm) || privacyKm < 0 || privacyKm > 20) {
        return res.status(400).json({ error: 'privacyKm must be 0 to 20' });
      }
      lat = Number(b.lat); lon = Number(b.lon);
      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
        return res.status(400).json({ error: 'an approval needs lat and lon' });
      }
      lat = Math.round(lat * 1e5) / 1e5; lon = Math.round(lon * 1e5) / 1e5;
    }
    const r = await db.query(
      `INSERT INTO repeater_location_reviews (ref, status, lat, lon, privacy_km, note, reviewed_by, reviewed_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())
       ON CONFLICT (ref) DO UPDATE SET status = EXCLUDED.status, lat = EXCLUDED.lat, lon = EXCLUDED.lon,
         privacy_km = EXCLUDED.privacy_km, note = EXCLUDED.note, reviewed_by = EXCLUDED.reviewed_by, reviewed_at = NOW()
       RETURNING status, note, reviewed_by, reviewed_at`,
      [ref, b.status, lat, lon, privacyKm, note, who.username]);
    // No coordinates in the log: it's read more widely than this table.
    console.log(`repeater location ${ref} ${b.status} by ${who.username}`);
    const row = r.rows[0];
    res.json({ ok: true, review: { status: row.status, note: row.note, by: row.reviewed_by, at: row.reviewed_at,
      ...(row.status === 'approved' ? { position: { lat, lon }, privacyKm } : {}) } });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/repeater-locations/:ref');
  }
});

router.get('/integration', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(`SELECT value FROM server_config WHERE key = 'integration'`);
    const stored = result.rows[0]?.value ?? null;
    res.json({
      effective: integration.withDefaults(stored),
      stored,
      defaults: integration.DEFAULTS,
      status: csStatus(corescope.getStatus()),
    });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/integration');
  }
});

// ── PUT /api/admin/integration ────────────────────────────────────────────────

// Body: overrides, e.g. {"sharing": {"radioDrives": false}}; replaces what was stored.
// null or {} returns every setting to its default.
router.put('/integration', async (req, res) => {
  const who = requireAuth(req, res, ['admin']);
  if (!who) return;
  const body = req.body;
  const clear = body === null || (body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 0);
  let value = null;
  if (!clear) {
    const v = integration.validate(body);
    if (v.error) return res.status(400).json({ error: v.error });
    value = v.value;
  }
  try {
    if (clear) {
      await db.query(`DELETE FROM server_config WHERE key = 'integration'`);
    } else {
      await db.query(
        `INSERT INTO server_config (key, value) VALUES ('integration', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify(value)]);
    }
    const effective = integration.set(value);
    console.log(`integration settings saved by ${who.username || 'admin'}`);
    res.json({ success: true, effective, stored: value });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/integration');
  }
});

// ── POST /api/admin/integration/check ─────────────────────────────────────────

// Fetch CoreScope's node list now and report how it went.
router.post('/integration/check', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    const s = await integration.get();
    if (!s.corescope.enabled) return res.json({ off: true, status: csStatus(corescope.getStatus()) });
    res.json({ status: csStatus(await corescope.refresh()) });
  } catch (err) {
    internalError(res, err, 'POST /api/admin/integration/check');
  }
});

// ── GET /api/admin/min-version ────────────────────────────────────────────────

router.get('/min-version', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(`SELECT value FROM server_config WHERE key = 'min_app_version'`);
    res.json({ min_version: result.rows[0]?.value?.version ?? null });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/min-version');
  }
});

// ── PUT /api/admin/min-version ────────────────────────────────────────────────

router.put('/min-version', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { version } = req.body || {};
  if (version !== null && version !== undefined) {
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      return res.status(400).json({ error: 'version must be "X.Y.Z" format or null' });
    }
  }
  try {
    if (!version) {
      await db.query(`DELETE FROM server_config WHERE key = 'min_app_version'`);
    } else {
      await db.query(
        `INSERT INTO server_config (key, value) VALUES ('min_app_version', $1)
         ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
        [JSON.stringify({ version })]
      );
    }
    res.json({ success: true, min_version: version || null });
  } catch (err) {
    internalError(res, err, 'PUT /api/admin/min-version');
  }
});

// ── GET /api/admin/messages ───────────────────────────────────────────────────

router.get('/messages', async (req, res) => {
  if (!requireAuth(req, res, ['admin', 'viewer'])) return;
  try {
    const result = await db.query(
      `SELECT id, title, body, active, created_at FROM admin_messages ORDER BY created_at DESC`
    );
    res.json({ messages: result.rows });
  } catch (err) {
    internalError(res, err, 'GET /api/admin/messages');
  }
});

// ── POST /api/admin/messages ──────────────────────────────────────────────────

router.post('/messages', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const { title, body, active } = req.body || {};
  if (!body || typeof body !== 'string' || !body.trim()) {
    return res.status(400).json({ error: 'body is required' });
  }
  try {
    if (active) {
      await db.query(`UPDATE admin_messages SET active = FALSE`);
    }
    const result = await db.query(
      `INSERT INTO admin_messages (title, body, active)
       VALUES ($1, $2, $3)
       RETURNING id, title, body, active, created_at`,
      [title?.trim() || null, body.trim(), active === true]
    );
    res.json(result.rows[0]);
  } catch (err) {
    internalError(res, err, 'POST /api/admin/messages');
  }
});

// ── PATCH /api/admin/messages/:id ─────────────────────────────────────────────

router.patch('/messages/:id', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  const id = parseInt(req.params.id);
  const { active } = req.body || {};
  if (active === undefined) return res.status(400).json({ error: 'active required' });
  try {
    if (active) {
      await db.query(`UPDATE admin_messages SET active = FALSE`);
    }
    const result = await db.query(
      `UPDATE admin_messages SET active = $1 WHERE id = $2
       RETURNING id, title, body, active, created_at`,
      [active === true, id]
    );
    if (!result.rows.length) return res.status(404).json({ error: 'Message not found' });
    res.json(result.rows[0]);
  } catch (err) {
    internalError(res, err, 'PATCH /api/admin/messages/:id');
  }
});

// ── DELETE /api/admin/messages/:id ────────────────────────────────────────────

router.delete('/messages/:id', async (req, res) => {
  if (!requireAuth(req, res, ['admin'])) return;
  try {
    const result = await db.query(`DELETE FROM admin_messages WHERE id = $1`, [parseInt(req.params.id)]);
    if (!result.rowCount) return res.status(404).json({ error: 'Message not found' });
    res.json({ success: true });
  } catch (err) {
    internalError(res, err, 'DELETE /api/admin/messages/:id');
  }
});

module.exports = router;
