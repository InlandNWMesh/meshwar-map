'use strict';

// Repeater and room-server locations from CoreScope, for drawing a square's links to
// where its repeaters really are. CoreScope's API doesn't allow browser requests from
// other sites, so the server fetches, trims and caches the list. Where from, and whether
// at all, is set on the admin page's Integrations tab (lib/integration.js).

const { isWithinArea } = require('./aggregation');
const integration = require('./integration');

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

// Every node CoreScope knows (any role, any place), by the first 8 hex of its key:
// the prefix a contributor's app sends when they link their radio (INWW-65).
// Only names and full keys; a companion's position is never kept.
function indexByPrefix(nodes) {
  const idx = new Map();
  for (const n of nodes || []) {
    if (!n || typeof n.public_key !== 'string' || !/^[0-9a-fA-F]{8,}$/.test(n.public_key)) continue;
    const prefix = n.public_key.slice(0, 8).toUpperCase();
    const entry = {
      name: typeof n.name === 'string' ? n.name.slice(0, 64) : null,
      key: n.public_key.toLowerCase(),
      role: typeof n.role === 'string' ? n.role : null,
    };
    if (!idx.has(prefix)) idx.set(prefix, []);
    idx.get(prefix).push(entry);
  }
  return idx;
}

// Every repeater and room CoreScope knows, placed or not, anywhere: for the admin's
// location check (lib/location_check.js), which must know every key an ID could belong to.
// Admin-only use; the public list stays compactNodes.
function allRepeaters(nodes) {
  const out = [];
  for (const n of nodes || []) {
    if (!n || (n.role !== 'repeater' && n.role !== 'room')) continue;
    if (typeof n.public_key !== 'string' || !/^[0-9a-fA-F]{12,}$/.test(n.public_key)) continue;
    const lat = Number(n.lat), lon = Number(n.lon);
    const placed = Number.isFinite(lat) && Number.isFinite(lon) && !(lat === 0 && lon === 0)
      && Math.abs(lat) <= 90 && Math.abs(lon) <= 180;
    out.push({
      key: n.public_key.toUpperCase(),
      name: typeof n.name === 'string' ? n.name.slice(0, 64) : null,
      lat: placed ? lat : null,
      lon: placed ? lon : null,
      lastSeen: n.last_seen || null,
    });
  }
  return out;
}

// Admin-only: the full list above (throws when CoreScope is off or unreachable with no copy).
async function getAllRepeaters() {
  return (await getCached()).allRepeaters || [];
}

let cache = null;      // { at, url, body, byPrefix }
let inflight = null;   // { url, promise }

// For the admin page: how the last fetches went.
const status = { url: null, lastOkAt: null, lastErrorAt: null, lastError: null, nodes: 0, repeaters: 0 };

async function fetchRepeaters(url) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const resp = await fetch(`${url}/api/nodes?limit=10000`, { signal: ctrl.signal });
    if (!resp.ok) throw new Error(`CoreScope answered HTTP ${resp.status}`);
    const data = await resp.json();
    const nodes = Array.isArray(data) ? data : data && data.nodes;
    if (!Array.isArray(nodes)) throw new Error('CoreScope answer has no node list');
    const repeaters = compactNodes(nodes);
    Object.assign(status, { url, lastOkAt: new Date().toISOString(), nodes: nodes.length, repeaters: repeaters.length });
    return {
      body: { updatedAt: new Date().toISOString(), repeaters },
      byPrefix: indexByPrefix(nodes),
      allRepeaters: allRepeaters(nodes),
    };
  } catch (err) {
    Object.assign(status, { url, lastErrorAt: new Date().toISOString(),
      lastError: err.name === 'AbortError' ? `no answer in ${FETCH_TIMEOUT_MS / 1000} s` : err.message });
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

class IntegrationOff extends Error {}

// Cached fetch; refreshes after TTL_MS (or at once with force, or when the URL changed),
// and keeps serving the old copy of the same CoreScope if a refresh fails.
async function getCached({ force = false } = {}) {
  const s = await integration.get();
  if (!s.corescope.enabled) throw new IntegrationOff('CoreScope integration is off');
  const url = s.corescope.url;
  if (!force && cache && cache.url === url && Date.now() - cache.at < TTL_MS) return cache;
  if (!inflight || inflight.url !== url) {
    const promise = fetchRepeaters(url)
      .then(r => { cache = { at: Date.now(), url, ...r }; return cache; })
      .catch(err => {
        console.error('CoreScope repeater fetch failed:', err.message);
        if (cache && cache.url === url) return cache;
        throw err;
      })
      .finally(() => { if (inflight && inflight.promise === promise) inflight = null; });
    inflight = { url, promise };
  }
  return inflight.promise;
}

// The list for the map; source is CoreScope's address for links.
async function getRepeaters() {
  const c = await getCached();
  return { ...c.body, source: integration.linkBase(await integration.get()) };
}

// CoreScope nodes whose key starts with an 8-hex prefix ([] when none, or when
// CoreScope can't be reached or is turned off: a missing name must never break the caller).
async function nodesForPrefix(prefix) {
  try {
    return (await getCached()).byPrefix.get(String(prefix).toUpperCase()) || [];
  } catch (_) {
    return [];
  }
}

// Make sure the cached copy is fresh, for the outage watcher (lib/corescope_watch.js).
// Never rejects; the outcome is in getStatus().
async function ensureFresh() {
  try { await getCached(); } catch (_) { /* recorded in status */ }
}

// Fetch now (the admin page's "Check now"); resolves to the status, never rejects.
async function refresh() {
  try {
    await getCached({ force: true });
  } catch (err) {
    // Turned off is not a failure; anything else must not look like success.
    if (!(err instanceof IntegrationOff)) {
      Object.assign(status, { lastErrorAt: new Date().toISOString(), lastError: status.lastError || err.message });
    }
  }
  return getStatus();
}

function getStatus() {
  return { ...status, cachedAt: cache ? new Date(cache.at).toISOString() : null };
}

module.exports = { compactNodes, indexByPrefix, getRepeaters, nodesForPrefix, refresh, ensureFresh, getStatus, getAllRepeaters, allRepeaters, IntegrationOff };
