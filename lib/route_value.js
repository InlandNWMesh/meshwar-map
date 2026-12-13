'use strict';

// How much the network needs each square driven, for the route planner (INWW-70).
//
// Priority (Roger, 2026-12-13): never driven first, then old data to replace. On top:
//   - people: the population data behind the map's "Show Where to Drive" layer
//     (data/population-geohash7.json; recent growth counts double, like the map);
//   - reachability: only squares a public road crosses (data/drivable-geohash.json, built from
//     OpenStreetMap by scripts/build_drivable_squares.py) can be filled by driving;
//   - empty road squares nobody has driven still count a little, so a drive out of town has
//     something to aim for. They are known per larger (geohash-6) square only, as a count.
//
// Coverage older than EXPIRY_DAYS counts as never driven, the same as the map hides it.

const fs = require('fs');
const path = require('path');
const ngeohash = require('ngeohash');
const db = require('./db');

const EXPIRY_DAYS = 365;      // same as routes/samples.js and the map
const RESURVEY_DAYS = 90;     // same as the map's outlined squares
const CACHE_MS = 10 * 60 * 1000;

// Value weights, in "people-equivalents". Tunable; see INWW-70.
const W = {
  never: 1.0,                 // × (people + 2 × growth)
  staleMin: 0.3,              // × people at 90 days old ...
  staleMax: 0.8,              // ... rising to this at a year
  thin: 0.15,                 // × people: driven recently but only 1-2 pings
  emptyRoad: 3,               // per never-driven road square with nobody living there
  minPeople: 10,              // below this a square counts as empty (same as the map)
};

let staticData = null;        // { pop, g6Roads, noRoad }
let cache = null;             // { at, targets }
let building = null;

function loadStatic() {
  if (staticData) return staticData;
  const dir = path.join(__dirname, '..', 'data');
  const pop = JSON.parse(fs.readFileSync(path.join(dir, 'population-geohash7.json'), 'utf8')).cells;
  const roads = JSON.parse(fs.readFileSync(path.join(dir, 'drivable-geohash.json'), 'utf8'));
  staticData = { pop, g6Roads: roads.g6, noRoad: new Set(roads.populated_no_road) };
  return staticData;
}

function ageDays(ts, now) { return (now - new Date(ts).getTime()) / 86400000; }

// Classify one street-level square. `cell` is its coverage row ({samples, lastUpdate}) or
// undefined. Returns { kind: 'never'|'stale'|'thin'|null, people, value }.
function classify(g7, cell, now, opts = {}) {
  const { pop } = loadStatic();
  const p = pop[g7];
  const people = p ? p[0] : 0;
  const weighted = p ? p[0] + 2 * Math.max(0, p[1]) : 0;
  const preferNever = opts.prefer === 'never', preferOld = opts.prefer === 'old';

  const age = cell ? ageDays(cell.lastUpdate, now) : Infinity;
  if (!cell || age > EXPIRY_DAYS) {
    const v = people >= W.minPeople ? weighted * W.never : W.emptyRoad;
    return { kind: 'never', people, value: preferOld ? v * 0.5 : v };
  }
  if (age > RESURVEY_DAYS) {
    if (people < W.minPeople) return { kind: 'stale', people, value: preferNever ? 0 : 0.5 };
    const f = W.staleMin + (W.staleMax - W.staleMin) * Math.min(1, (age - RESURVEY_DAYS) / (EXPIRY_DAYS - RESURVEY_DAYS));
    return { kind: 'stale', people, value: weighted * f * (preferNever ? 0.3 : preferOld ? 1.5 : 1) };
  }
  if ((cell.samples || 0) <= 2 && people >= W.minPeople) {
    return { kind: 'thin', people, value: weighted * W.thin };
  }
  return { kind: null, people, value: 0 };
}

async function loadCoverage() {
  const r = await db.query(
    `SELECT geohash, samples, last_update FROM coverage_cells
      WHERE last_update > NOW() - INTERVAL '${EXPIRY_DAYS} days'`);
  const cov = new Map();
  for (const row of r.rows) cov.set(row.geohash, { samples: row.samples, lastUpdate: row.last_update });
  return cov;
}

// Build the target list: one entry per geohash-6 square (about 1.2 × 0.6 km) that has
// something worth driving for.
async function buildTargets() {
  const { pop, g6Roads, noRoad } = loadStatic();
  const coverage = await loadCoverage();
  const now = Date.now();
  const byG6 = new Map();
  const entry = g6 => {
    let e = byG6.get(g6);
    if (!e) { e = { g6, value: 0, never: 0, stale: 0, thin: 0, people: 0, emptyRoad: 0, wLat: 0, wLon: 0, w: 0, covered: 0, popRoad: 0 }; byG6.set(g6, e); }
    return e;
  };

  // Populated squares (each one individually).
  for (const g7 of Object.keys(pop)) {
    if (pop[g7][0] < W.minPeople || noRoad.has(g7)) continue;
    const g6 = g7.slice(0, 6);
    if (!g6Roads[g6]) continue;
    const c = classify(g7, coverage.get(g7), now);
    const e = entry(g6);
    e.popRoad++;
    if (!c.kind || c.value <= 0) continue;
    e.value += c.value; e[c.kind]++; e.people += c.people;
    const { latitude, longitude } = ngeohash.decode(g7);
    e.wLat += latitude * c.value; e.wLon += longitude * c.value; e.w += c.value;
  }
  // Recently driven squares, per larger square, to estimate the empty road squares left.
  for (const [g7, cell] of coverage) {
    if (ageDays(cell.lastUpdate, now) > EXPIRY_DAYS) continue;
    const g6 = g7.slice(0, 6);
    if (!g6Roads[g6]) continue;
    const p = pop[g7];
    if (!p || p[0] < W.minPeople) entry(g6).covered++;
  }
  for (const [g6, [paved, unpaved]] of Object.entries(g6Roads)) {
    const e = byG6.get(g6);
    const roadSquares = paved + unpaved;
    const empty = Math.max(0, roadSquares - (e ? e.covered + e.popRoad : 0));
    if (!empty) continue;
    const t = entry(g6);
    t.emptyRoad = empty; t.unpavedShare = roadSquares ? unpaved / roadSquares : 0;
    t.value += empty * W.emptyRoad;
  }

  const targets = [];
  for (const e of byG6.values()) {
    if (e.value <= 0) continue;
    const c = ngeohash.decode(e.g6);
    targets.push({
      g6: e.g6,
      lat: e.w ? e.wLat / e.w : c.latitude,
      lon: e.w ? e.wLon / e.w : c.longitude,
      value: Math.round(e.value * 10) / 10,
      never: e.never, stale: e.stale, thin: e.thin, people: Math.round(e.people),
      emptyRoad: e.emptyRoad, unpavedShare: e.unpavedShare || 0,
    });
  }
  return { targets, coverage, builtAt: now };
}

async function getTargets() {
  if (cache && Date.now() - cache.builtAt < CACHE_MS) return cache;
  if (!building) {
    building = buildTargets().then(t => { cache = t; return t; }).finally(() => { building = null; });
  }
  if (cache) return cache;          // serve the old copy while rebuilding
  return building;
}

module.exports = { getTargets, classify, loadStatic, W, EXPIRY_DAYS, RESURVEY_DAYS };
