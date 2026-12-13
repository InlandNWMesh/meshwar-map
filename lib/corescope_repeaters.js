'use strict';

// Repeater and room-server locations from CoreScope, for drawing a square's links to
// where its repeaters really are. CoreScope's API doesn't allow browser requests from
// other sites, so the server fetches, trims and caches the list.

const { isWithinArea } = require('./aggregation');

const CORESCOPE_URL = (process.env.CORESCOPE_URL || 'https://scope.inwmesh.org').replace(/\/$/, '');
const TTL_MS = 15 * 60 * 1000;
const FETCH_TIMEOUT_MS = 15000;

// Keep only what the map needs: repeaters/rooms with a real position inside the same
// 200-mile area the wardrive samples are kept in (isWithinArea), 12 hex of key.
function compactNodes(nodes) {
  const out = [];
  for (const n of nodes || []) {
    if (!n || (n.role !== 'repeater' && n.role !== 'room')) continue;
    const lat = Number(n.lat), lon = Number(n.lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon) || (lat === 0 && lon === 0)) continue;
    if (Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;
    if (!isWithinArea(lat, lon)) continue;
    if (typeof n.public_key !== 'string' || !/^[0-9a-fA-F]{12,}$/.test(n.public_key)) continue;
    const hs = Number(n.hash_size);
    const mv = Number(n.battery_mv);
    out.push({
      k: n.public_key.slice(0, 12).toUpperCase(),
      p: n.public_key.toLowerCase(),                      // full key, for the CoreScope link
      n: typeof n.name === 'string' ? n.name.slice(0, 64) : null,
      la: Math.round(lat * 1e5) / 1e5,
      lo: Math.round(lon * 1e5) / 1e5,
      s: n.last_seen || null,
      f: n.first_seen || null,
      r: n.role === 'room' ? 'room' : 'repeater',
      h: Number.isInteger(hs) && hs >= 1 && hs <= 4 ? hs : null,   // bytes of key it uses as its path ID
      b: Number.isFinite(mv) && mv > 0 ? mv : null,
      a: Number.isFinite(Number(n.relay_count_24h)) ? Number(n.relay_count_24h) : null,
    });
  }
  return out;
}

let cache = null;      // { at, body }
let inflight = null;

async function fetchRepeaters() {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${CORESCOPE_URL}/api/nodes?limit=10000`, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`CoreScope answered HTTP ${resp.status}`);
    const data = await resp.json();
    const nodes = Array.isArray(data) ? data : data.nodes;
    return { updatedAt: new Date().toISOString(), source: CORESCOPE_URL, repeaters: compactNodes(nodes) };
  } finally {
    clearTimeout(timer);
  }
}

// Cached list; refreshes after TTL_MS, and keeps serving the old list if a refresh fails.
async function getRepeaters() {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.body;
  if (!inflight) {
    inflight = fetchRepeaters()
      .then(body => { cache = { at: Date.now(), body }; return body; })
      .catch(err => {
        console.error('CoreScope repeater fetch failed:', err.message);
        if (cache) return cache.body;
        throw err;
      })
      .finally(() => { inflight = null; });
  }
  return inflight;
}

module.exports = { compactNodes, getRepeaters };
