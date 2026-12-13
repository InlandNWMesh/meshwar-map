'use strict';

// Coverage-guided routing API (INWW-69): plan a drive through the squares the network needs.
//
//   GET  /api/plan/status            is routing available here?
//   POST /api/plan                   plan a route (contributor token or login required)
//   GET  /api/plan/geocode?q=...     address search, Nominatim, cached (token or login)
//   GET  /api/plan/targets?bbox=...  the planner's target squares, for maps and debugging

const express = require('express');
const db = require('../lib/db');
const redis = require('../lib/redis');
const { requireAuth, internalError } = require('../lib/auth');
const { createRateLimiter } = require('../lib/rateLimit');
const { isWithinArea } = require('../lib/aggregation');
const { plan, VALHALLA_URL } = require('../lib/planner');
const { getTargets } = require('../lib/route_value');

const router = express.Router();
const planLimit = createRateLimiter(redis, { max: 30, window: 600, keyPrefix: 'plan_rl' });
const geocodeLimit = createRateLimiter(redis, { max: 30, window: 60, keyPrefix: 'geocode_rl' });
const targetsLimit = createRateLimiter(redis, { max: 60, window: 60, keyPrefix: 'targets_rl' });

const NOMINATIM_URL = process.env.NOMINATIM_URL || 'https://nominatim.openstreetmap.org';
const USER_AGENT = 'inwmesh-wardrive/1.0 (+https://wardrive.inwmesh.org)';
const AREA_VIEWBOX = '-121.75,50.55,-113.1,44.75';   // same box as the road data

// A contributor token (the app sends X-Contributor-Token) or a site login.
async function requireDriver(req, res) {
  const key = (req.headers['x-contributor-token'] || '').toString().trim().toUpperCase();
  if (key) {
    if (!/^[A-Z0-9]{4,64}$/.test(key)) { res.status(401).json({ error: 'Invalid or disabled token' }); return null; }
    const r = await db.query(
      `SELECT u.id FROM contributor_tokens ct JOIN admin_users u ON ct.user_id = u.id
        WHERE ct.key = $1 AND ct.active AND u.enabled`, [key]);
    if (!r.rows[0]) { res.status(401).json({ error: 'Invalid or disabled token' }); return null; }
    return { userId: r.rows[0].id };
  }
  return requireAuth(req, res);
}

function point(p) {
  if (!p || typeof p !== 'object') return null;
  const lat = Number(p.lat), lon = Number(p.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lon) || !isWithinArea(lat, lon)) return null;
  return { lat, lon };
}

// Is the routing engine answering? Checked at most once a minute (the NOC probes this).
let engineCheck = { at: 0, ok: false };
async function engineUp() {
  if (!VALHALLA_URL) return false;
  if (Date.now() - engineCheck.at < 60000) return engineCheck.ok;
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 3000);
  try { engineCheck = { at: Date.now(), ok: (await fetch(`${VALHALLA_URL}/status`, { signal: ctrl.signal })).ok }; }
  catch { engineCheck = { at: Date.now(), ok: false }; }
  finally { clearTimeout(t); }
  return engineCheck.ok;
}

router.get('/status', async (req, res) => {
  const routing = await engineUp();
  res.status(VALHALLA_URL && !routing ? 503 : 200)
    .json({ routing, configured: !!VALHALLA_URL, geocoding: true, modes: ['destination', 'loop'] });
});

router.post('/', planLimit, async (req, res) => {
  try {
    if (!(await requireDriver(req, res))) return;
    const b = req.body || {};
    const mode = b.mode;
    if (mode !== 'destination' && mode !== 'loop') return res.status(400).json({ error: "mode must be 'destination' or 'loop'" });
    const start = point(b.start);
    if (!start) return res.status(400).json({ error: 'start must be {lat, lon} inside the wardrive area' });
    const opts = {
      avoid_highways: !!b.avoid_highways,
      avoid_unpaved: b.avoid_unpaved !== false,             // default: stay on paved roads
      prefer: ['never', 'old', 'balanced'].includes(b.prefer) ? b.prefer : 'balanced',
    };
    if (b.max_minutes !== undefined && b.max_minutes !== null) {
      const mm = Number(b.max_minutes);
      if (!Number.isFinite(mm) || mm < 10 || mm > 720) return res.status(400).json({ error: 'max_minutes must be 10 to 720' });
      opts.max_minutes = mm;
    }
    const reqPlan = { mode, start, opts };
    if (mode === 'destination') {
      reqPlan.destination = point(b.destination);
      if (!reqPlan.destination) return res.status(400).json({ error: 'destination must be {lat, lon} inside the wardrive area' });
      const extra = b.extra_minutes === undefined ? 20 : Number(b.extra_minutes);
      if (!Number.isFinite(extra) || extra < 0 || extra > 240) return res.status(400).json({ error: 'extra_minutes must be 0 to 240' });
      opts.extra_minutes = extra;
      if (b.detour_pct !== undefined && b.detour_pct !== null) {
        const pct = Number(b.detour_pct);
        if (!Number.isFinite(pct) || pct < 0 || pct > 200) return res.status(400).json({ error: 'detour_pct must be 0 to 200' });
        opts.detour_pct = pct;
      }
    } else {
      const max = Number(b.max_miles);
      if (!Number.isFinite(max) || max < 3 || max > 300) return res.status(400).json({ error: 'max_miles must be 3 to 300' });
      opts.max_miles = max;
      if (b.end !== undefined && b.end !== null) {
        reqPlan.end = point(b.end);
        if (!reqPlan.end) return res.status(400).json({ error: 'end must be {lat, lon} inside the wardrive area' });
      }
    }
    const t0 = Date.now();
    const result = await plan(reqPlan);
    console.log(`plan ${mode}: ${result.route.distance_mi} mi, ${result.route.stops.length} stops, score ${result.value.score}, ${Date.now() - t0} ms`);
    res.set('Cache-Control', 'no-store').json(result);
  } catch (err) {
    if (err.status) return res.status(err.status).json({ error: err.message });
    internalError(res, err, 'POST /api/plan');
  }
});

// Nominatim's usage policy: at most 1 request a second and an identifying user agent.
let lastNominatim = 0;
async function nominatim(q) {
  const wait = lastNominatim + 1100 - Date.now();
  if (wait > 0) await new Promise(r => setTimeout(r, wait));
  lastNominatim = Date.now();
  const u = new URL('/search', NOMINATIM_URL);
  u.search = new URLSearchParams({ q, format: 'jsonv2', limit: '5', countrycodes: 'us,ca',
                                   viewbox: AREA_VIEWBOX, bounded: '1', addressdetails: '0' }).toString();
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 8000);
  try {
    const r = await fetch(u, { headers: { 'User-Agent': USER_AGENT, Accept: 'application/json' }, signal: ctrl.signal });
    if (!r.ok) throw Object.assign(new Error(`address search HTTP ${r.status}`), { status: 502 });
    return (await r.json()).map(x => ({ name: x.display_name, lat: +x.lat, lon: +x.lon }))
      .filter(x => isWithinArea(x.lat, x.lon));
  } finally { clearTimeout(t); }
}

router.get('/geocode', geocodeLimit, async (req, res) => {
  try {
    if (!(await requireDriver(req, res))) return;
    const q = (req.query.q || '').toString().trim().replace(/\s+/g, ' ');
    if (q.length < 3 || q.length > 200) return res.status(400).json({ error: 'q must be 3 to 200 characters' });
    const key = `geocode:${q.toLowerCase()}`;
    const hit = await redis.get(key).catch(() => null);
    if (hit) return res.json({ results: JSON.parse(hit), cached: true });
    const results = await nominatim(q);
    await redis.setex(key, 7 * 86400, JSON.stringify(results)).catch(() => {});
    res.json({ results, attribution: 'Search: Nominatim, © OpenStreetMap contributors' });
  } catch (err) {
    if (err.name === 'AbortError') return res.status(504).json({ error: 'address search timed out' });
    if (err.status) return res.status(err.status).json({ error: err.message });
    internalError(res, err, 'GET /api/plan/geocode');
  }
});

router.get('/targets', targetsLimit, async (req, res) => {
  try {
    const bb = (req.query.bbox || '').toString().split(',').map(Number);
    if (bb.length !== 4 || bb.some(x => !Number.isFinite(x))) return res.status(400).json({ error: 'bbox=south,west,north,east' });
    const [s, w, n, e] = bb;
    if (n - s > 3 || e - w > 4) return res.status(400).json({ error: 'bbox too large (max 3° × 4°)' });
    const { targets, builtAt } = await getTargets();
    const inBox = targets.filter(t => t.lat >= s && t.lat <= n && t.lon >= w && t.lon <= e)
      .sort((a, b) => b.value - a.value).slice(0, 5000);
    res.set('Cache-Control', 'public, max-age=300').json({ built_at: new Date(builtAt).toISOString(), targets: inBox });
  } catch (err) {
    internalError(res, err, 'GET /api/plan/targets');
  }
});

module.exports = router;
