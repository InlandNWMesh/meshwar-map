'use strict';

// GET /api/radios/:key — the drives of a radio its owner linked to their wardrive
// account (INWW-65, opt-in). :key is a full public key or its first 8+ hex. Public,
// for CoreScope's node page; stats only, never squares or positions. A radio nobody
// linked answers 200 with an empty drivers list. The admin can turn this off or limit
// which sites' pages may read it (Integrations tab, lib/integration.js): off answers 404.

const express = require('express');
const router = express.Router();
const db = require('../lib/db');
const redis = require('../lib/redis');
const { internalError } = require('../lib/auth');
const { createRateLimiter } = require('../lib/rateLimit');
const { toPrefix, drivesForPrefix } = require('../lib/radios');
const integration = require('../lib/integration');

const rateLimiter = createRateLimiter(redis, { max: 60, window: 60, keyPrefix: 'radio_rl' });

router.get('/:key', rateLimiter, async (req, res) => {
  const prefix = toPrefix(req.params.key);
  if (!prefix) return res.status(400).json({ error: 'key must be 8 to 64 hex characters' });
  try {
    const { sharing } = await integration.get();
    if (!sharing.radioDrives) return res.status(404).json({ error: 'radio drives are not shared' });
    integration.applyCors(req, res, sharing);
    const drivers = await drivesForPrefix(db, prefix);
    res.set('Cache-Control', 'public, max-age=300')
       .json({ prefix, drivers });
  } catch (err) {
    internalError(res, err, 'GET /api/radios/:key');
  }
});

module.exports = router;
