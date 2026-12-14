'use strict';

// GET /api/repeaters/:key/coverage — one repeater's wardrive coverage (INWW-59), for
// CoreScope's repeater page: the squares that reached it, matched like the map's focus
// view (lib/repeater_coverage.js), and a summary of the certain ones. Public, like the map.
// :key is the full public key or at least its first 6 bytes (12 hex). The admin can turn
// this off or limit which sites' pages may read it (Integrations tab): off answers 404.

const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const redis = require('../lib/redis');
const { internalError } = require('../lib/auth');
const { createRateLimiter } = require('../lib/rateLimit');
const corescope = require('../lib/corescope_repeaters');
const { summarizeCoverage } = require('../lib/repeater_coverage');
const { heardByIds, queryHeardBy } = require('./samples');
const integration = require('../lib/integration');

const rateLimiter = createRateLimiter(redis, { max: 60, window: 60, keyPrefix: 'repcov_rl' });

router.get('/:key/coverage', rateLimiter, async (req, res) => {
  const key = String(req.params.key || '');
  if (!/^[0-9a-fA-F]{12,64}$/.test(key)) {
    return res.status(400).json({ error: 'key must be 12 to 64 hex characters' });
  }
  try {
    const { sharing } = await integration.get();
    if (!sharing.repeaterCoverage) return res.status(404).json({ error: 'repeater coverage is not shared' });
    integration.applyCors(req, res, sharing);
    const [{ cells, truncated }, list] = await Promise.all([
      queryHeardBy(db, heardByIds(key)),
      corescope.getRepeaters().then(b => b.repeaters).catch(() => []),
    ]);
    const out = summarizeCoverage(cells, list, key);
    const k = key.toLowerCase();
    res.set('Cache-Control', 'public, max-age=120').json({
      key: k,
      ...out,
      truncated,
      mapUrl: `${req.protocol}://${req.get('host')}/?repeater=${k}`,
    });
  } catch (err) {
    internalError(res, err, 'GET /api/repeaters/:key/coverage');
  }
});

module.exports = router;
