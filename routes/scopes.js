'use strict';

// GET /api/scopes — field-observed repeater scope lists (INWW-66), for CoreScope to pull
// and record as configured_scope / scope_config_state. Public, like the other integration
// reads; the admin can turn it off or limit which sites' pages may read it (Integrations
// tab). Off answers 404. Optional ?key=<hex prefix or full> filters to one repeater.

const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const redis = require('../lib/redis');
const { internalError } = require('../lib/auth');
const { createRateLimiter } = require('../lib/rateLimit');
const integration = require('../lib/integration');

const rateLimiter = createRateLimiter(redis, { max: 60, window: 60, keyPrefix: 'scopes_rl' });
const LIMIT = 2000;

router.get('/', rateLimiter, async (req, res) => {
  try {
    const { sharing } = await integration.get();
    if (!sharing.scopes) return res.status(404).json({ error: 'scopes are not shared' });
    integration.applyCors(req, res, sharing);

    const keyFilter = typeof req.query.key === 'string' ? req.query.key.toUpperCase() : null;
    if (keyFilter && !/^[0-9A-F]{2,64}$/.test(keyFilter)) {
      return res.status(400).json({ error: 'key must be 2 to 64 hex characters' });
    }

    const params = [];
    let where = '';
    if (keyFilter) { params.push(keyFilter + '%'); where = 'WHERE public_key LIKE $1'; }
    const rows = await db.query(
      `SELECT public_key, scopes, iata, radio_freq, lat, lon, seen_at
       FROM observed_scopes ${where}
       ORDER BY seen_at DESC LIMIT ${LIMIT + 1}`,
      params
    );
    const truncated = rows.rows.length > LIMIT;
    const scopes = rows.rows.slice(0, LIMIT).map(r => ({
      key: r.public_key,
      scopes: r.scopes,
      iata: r.iata,
      freq: r.radio_freq,
      lat: r.lat,
      lon: r.lon,
      seenAt: r.seen_at?.toISOString?.() ?? r.seen_at,
    }));
    res.set('Cache-Control', 'public, max-age=120').json({ truncated, scopes });
  } catch (err) {
    internalError(res, err, 'GET /api/scopes');
  }
});

module.exports = router;
