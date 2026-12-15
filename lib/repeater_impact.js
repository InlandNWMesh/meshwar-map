'use strict';

// Repeater outage impact (INWW-62): which coverage squares depend on a repeater, and the
// population behind them, from wardrive coverage + the Where-to-Drive population data.
//
// "Sole" = the repeater is the only one recorded in a square; if it goes offline those
// squares lose coverage entirely. A square with two or more recorded repeaters is not
// counted as sole (it degrades, it does not go dark), which keeps the count conservative —
// an outage alert built on this never over-states the loss.
//
// PRIVATE by design: this is a map of where the network is fragile, so it is served only
// to admins, never on a public endpoint. See routes/admin.js.

const { loadStatic, EXPIRY_DAYS } = require('./route_value');
const { heardByIds } = require('../routes/samples');
const db = require('./db');

function peopleOf(pop, g7) { const p = pop[g7]; return p ? p[0] : 0; }

// The identifier a square's reading resolves to: the full public key if one was recorded
// (INWW-61), else the short id it was heard under.
function readingKey(id, val) {
  const k = val && typeof val.key === 'string' ? val.key.toUpperCase() : null;
  return k || String(id).toUpperCase();
}

// Does `key` (full, or a hex prefix) match the identifier `rk` a reading resolved to?
function keyMatches(rk, key) {
  if (rk.length === 64) return rk.startsWith(key) || key.startsWith(rk);
  return key.startsWith(rk);   // a short id is this repeater if it prefixes the key
}

// Pure core: one repeater's impact over coverage rows [{geohash, repeaters}].
function computeImpact(rows, pop, key) {
  const kUp = String(key).toUpperCase();
  let coveredSquares = 0, soleSquares = 0, peopleCovered = 0, peopleSole = 0;
  for (const row of rows) {
    const entries = Object.entries(row.repeaters || {});
    if (!entries.some(([id, v]) => keyMatches(readingKey(id, v), kUp))) continue;
    const ppl = peopleOf(pop, row.geohash);
    coveredSquares++; peopleCovered += ppl;
    if (entries.length === 1) { soleSquares++; peopleSole += ppl; }
  }
  return {
    key: kUp.slice(0, 64),
    coveredSquares,
    soleSquares,
    peopleCovered: Math.round(peopleCovered),
    peopleSole: Math.round(peopleSole),
  };
}

// Pure core: repeaters ranked by the coverage that depends only on them.
function computeSPOF(rows, pop, limit = 50) {
  const byRep = new Map();   // identifier → { key, soleSquares, peopleSole }
  for (const row of rows) {
    const entries = Object.entries(row.repeaters || {});
    if (entries.length !== 1) continue;        // only sole squares attribute
    const [id, v] = entries[0];
    const rk = readingKey(id, v);
    const ppl = peopleOf(pop, row.geohash);
    let e = byRep.get(rk);
    if (!e) { e = { key: rk, soleSquares: 0, peopleSole: 0 }; byRep.set(rk, e); }
    e.soleSquares++; e.peopleSole += ppl;
  }
  return [...byRep.values()]
    .map(e => ({ ...e, peopleSole: Math.round(e.peopleSole) }))
    .sort((a, b) => b.peopleSole - a.peopleSole || b.soleSquares - a.soleSquares)
    .slice(0, limit);
}

async function recentCells(ids) {
  const where = ids
    ? `repeaters ?| $1::text[] AND last_update > NOW() - INTERVAL '${EXPIRY_DAYS} days'`
    : `last_update > NOW() - INTERVAL '${EXPIRY_DAYS} days'`;
  const r = await db.query(
    `SELECT geohash, repeaters FROM coverage_cells WHERE ${where}`,
    ids ? [ids] : []
  );
  return r.rows;
}

// One repeater's outage impact. key: full key or a 6+ hex prefix. null = bad key.
async function impactForKey(key) {
  const ids = heardByIds(key);
  if (!ids) return null;
  const { pop } = loadStatic();
  return computeImpact(await recentCells(ids), pop, key);
}

// Single points of failure, ranked by the population that depends only on them.
async function singlePointsOfFailure(limit = 50) {
  const { pop } = loadStatic();
  return computeSPOF(await recentCells(null), pop, limit);
}

module.exports = {
  impactForKey, singlePointsOfFailure,
  computeImpact, computeSPOF, keyMatches, readingKey,
};
