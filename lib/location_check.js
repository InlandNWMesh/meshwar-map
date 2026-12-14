'use strict';

// Repeater location check (INWW-60), ADMIN ONLY. Compares where CoreScope places each
// repeater with where wardrive squares actually heard it, and estimates a position for
// repeaters CoreScope can't place.
//
// PRIVACY: many owners advertise a position some distance from the real site on purpose,
// so they can't be doxed. An estimate from this module is the very thing they hide.
// Never send it to a public API, the public map, or CoreScope; it is for the admin list,
// where each one is approved or dismissed by hand (Roger, 2026-12-14).
//
// Method:
// - A square counts for a repeater only when the ID it recorded is at least CERTAIN_MIN_HEX
//   long and fits exactly one repeater or room CoreScope knows (placed or not). A shared
//   short ID is never credited to the nearest pin, because the pin is what's being checked.
//   1-byte IDs are never credited: retired repeaters CoreScope no longer lists share them
//   (2026-12-14: a 1-byte "match" put one repeater 400 km from its squares).
// - The estimate is a signal-weighted centre of the strongest squares (the top fifth,
//   at least STRONG_MIN): the stronger the signal, the closer the radio, as a rule.
// - spreadKm (median distance of all squares from the estimate) says how wide the
//   coverage is; a pin is flagged when it's far from the estimate compared with that.
// - Short IDs several repeaters share: squares farther than MAX_AMBIGUOUS_KM from every
//   pin with that ID are "orphans", a repeater nobody placed nearby (the "FE" case).
// - IDs that fit no repeater ("unknown") are mostly retired or re-keyed repeaters; one radio
//   recorded at several lengths (4ED9, 4ED98F15) is merged under its longest ID, and named
//   from the names the app stored with it.

const ngeohash = require('ngeohash');
const { distanceKm, MAX_AMBIGUOUS_KM } = require('../js/repeater_match');

const MIN_SQUARES = 5;          // fewer than this: no estimate
const CERTAIN_MIN_HEX = 4;      // shortest ID credited to a single repeater (2 bytes)
const STRONG_SHARE = 0.2;       // share of squares, strongest first, used for the estimate
const STRONG_MIN = 3;
const FLAG_MIN_KM = 3;          // a pin closer than this to the estimate is never flagged
const FLAG_SPREAD_FACTOR = 0.75; // ... nor one closer than this times the spread
const LIKELY_KM = 25;          // orphan ID estimate this close to a longer-ID item: probably that radio
const NEAR_PIN_KM = 10;         // low confidence: flagged only with no square this close to the pin

function signal(x) {
  if (x.rssi != null && Number(x.rssi) > -999) return Number(x.rssi);
  if (x.snr != null && Number.isFinite(Number(x.snr))) return Number(x.snr) * 3 - 100;
  return null;
}

function median(a) {
  if (!a.length) return null;
  const s = [...a].sort((x, y) => x - y);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

const r1 = x => (x == null ? null : Math.round(x * 10) / 10);
const r5 = x => (x == null ? null : Math.round(x * 1e5) / 1e5);

// cells: [{ lat, lon, sig, t }], one per square. Returns null when too few.
function estimate(cells) {
  if (cells.length < MIN_SQUARES) return null;
  const withSig = cells.filter(c => c.sig != null).sort((a, b) => b.sig - a.sig);
  const pool = withSig.length >= STRONG_MIN ? withSig : cells;
  const top = pool.slice(0, Math.max(STRONG_MIN, Math.ceil(pool.length * STRONG_SHARE)));
  const best = top[0].sig;
  let sw = 0, slat = 0, slon = 0;
  for (const c of top) {
    // Amplitude ratio to the best square: 6 dB weaker counts half.
    const w = c.sig == null || best == null ? 1 : Math.pow(10, (c.sig - best) / 20);
    sw += w; slat += c.lat * w; slon += c.lon * w;
  }
  const lat = slat / sw, lon = slon / sw;
  const spreadKm = median(cells.map(c => distanceKm(lat, lon, c.lat, c.lon)));
  const topSpreadKm = median(top.map(c => distanceKm(lat, lon, c.lat, c.lon)));
  // Confidence: many squares, and the strongest ones close together.
  let confidence = 'low';
  if (cells.length >= 15 && topSpreadKm <= 5) confidence = 'medium';
  if (cells.length >= 40 && topSpreadKm <= 3) confidence = 'high';
  return { lat, lon, spreadKm, topSpreadKm, used: top.length, confidence };
}

// Fold heard-by style rows into one cell per square (the strongest hearing).
function addCell(map, row) {
  const { latitude: lat, longitude: lon } = ngeohash.decode(row.c);
  const cell = { c: row.c, lat, lon, sig: signal(row), t: row.t || null, name: row.name || null };
  const prev = map.get(row.c);
  if (!prev) { map.set(row.c, cell); return; }
  if ((cell.sig ?? -Infinity) > (prev.sig ?? -Infinity)) map.set(row.c, { ...cell, t: later(prev.t, cell.t), name: cell.name || prev.name });
  else { prev.t = later(prev.t, cell.t); prev.name = prev.name || cell.name; }
}

function later(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return new Date(b) > new Date(a) ? b : a;
}

// The name the app stored most often that isn't just the ID itself.
function storedName(cells, id) {
  const n = new Map();
  for (const c of cells) {
    if (!c.name) continue;
    const up = String(c.name).toUpperCase();
    if (/^[0-9A-F]+$/.test(up) && (id.startsWith(up) || up.startsWith(id))) continue;  // just the ID
    n.set(c.name, (n.get(c.name) || 0) + 1);
  }
  let best = null, cnt = 0;
  for (const [k, v] of n) if (v > cnt) { best = k; cnt = v; }
  return best ? String(best).slice(0, 64) : null;
}

function lastHeard(cells) {
  return cells.reduce((a, c) => later(a, c.t), null);
}

// rows: [{ c: geohash, id, rssi, snr, t }] (every hearing). repeaters: [{ key, name, lat, lon }]
// (every repeater/room CoreScope knows). approved: Map ref -> { lat, lon } of positions an
// admin approved; they count as pins for the orphan check only, never leave this module's
// admin callers. Returns { items, stats }.
function checkLocations(rows, repeaters, { approved = new Map() } = {}) {
  const reps = (repeaters || []).filter(r => r && typeof r.key === 'string')
    .map(r => ({ ...r, key: r.key.toUpperCase() }));

  // Radios CoreScope doesn't list (retired, re-keyed, never heard by an observer) still
  // show up in the data under IDs of 3+ bytes. They count as possible owners of a shorter
  // ID too, so "BDD0" isn't credited to the one listed repeater starting with BDD0 when
  // the data also holds an unlisted BDD0A1FD. One radio recorded at several lengths
  // (4ED98F, 4ED98F15) is one "tip": the longest ID.
  const ids = new Set();
  for (const row of rows || []) {
    const id = String(row && row.id || '').toUpperCase();
    if (/^[0-9A-F]{2,64}$/.test(id)) ids.add(id);
  }
  const listed = id => reps.some(r => r.key.startsWith(id) || id.startsWith(r.key));
  const phantom = [...ids].filter(id => id.length >= 6 && !listed(id));
  const tips = phantom.filter(id => !phantom.some(o => o !== id && o.startsWith(id)));

  // Who each recorded ID could be: listed repeaters and unlisted tips.
  const candidatesById = new Map();
  const candidates = id => {
    if (!candidatesById.has(id)) {
      candidatesById.set(id, {
        real: reps.filter(r => r.key.startsWith(id)),
        tips: tips.filter(t => t.startsWith(id)),
      });
    }
    return candidatesById.get(id);
  };

  const certain = new Map();   // repeater key -> Map(geohash -> cell)
  const unknown = new Map();   // unlisted radio (its tip ID, or a lone 2-byte ID) -> Map
  const orphan = new Map();    // shared short ID, far from every pin with it -> Map
  let used = 0, shared = 0;

  for (const row of rows || []) {
    const id = String(row.id || '').toUpperCase();
    if (!/^[0-9A-F]{2,64}$/.test(id) || typeof row.c !== 'string') continue;
    const { real, tips: t } = candidates(id);
    const total = real.length + t.length;
    if (id.length >= CERTAIN_MIN_HEX && total === 1 && real.length === 1) {
      const k = real[0].key;
      if (!certain.has(k)) certain.set(k, new Map());
      addCell(certain.get(k), row);
      used++;
    } else if (id.length >= CERTAIN_MIN_HEX && total <= 1 && real.length === 0) {
      const tip = t[0] || id;
      if (!unknown.has(tip)) unknown.set(tip, new Map());
      addCell(unknown.get(tip), row);
    } else {
      shared++;
      const pins = [];
      for (const r of real) {
        if (r.lat != null) pins.push(r);
        const a = approved.get(r.key.slice(0, 12));
        if (a) pins.push(a);
      }
      for (const tip of t) { const a = approved.get(tip); if (a) pins.push(a); }
      const { latitude: lat, longitude: lon } = ngeohash.decode(row.c);
      const near = pins.some(p => distanceKm(lat, lon, p.lat, p.lon) <= MAX_AMBIGUOUS_KM);
      if (!near) {
        if (!orphan.has(id)) orphan.set(id, new Map());
        addCell(orphan.get(id), row);
      }
    }
  }

  const items = [];
  const cellsByRef = new Map();
  const byKey = new Map(reps.map(r => [r.key, r]));

  for (const [key, cellMap] of certain) {
    const rep = byKey.get(key);
    const cells = [...cellMap.values()];
    const est = estimate(cells);
    if (!est) continue;
    cellsByRef.set(key.slice(0, 12), cells);
    const base = {
      ref: key.slice(0, 12), key, name: rep.name, squares: cells.length,
      estimate: { lat: r5(est.lat), lon: r5(est.lon) }, spreadKm: r1(est.spreadKm),
      topSpreadKm: r1(est.topSpreadKm), confidence: est.confidence, lastHeard: lastHeard(cells),
    };
    if (rep.lat == null) {
      items.push({ kind: 'unplaced', ...base, pin: null, offsetKm: null });
      continue;
    }
    const offsetKm = distanceKm(rep.lat, rep.lon, est.lat, est.lon);
    const nearestKm = Math.min(...cells.map(c => distanceKm(rep.lat, rep.lon, c.lat, c.lon)));
    // A low-confidence estimate (few squares, or the strongest ones scattered, as with a
    // hilltop site) only counts when no square is anywhere near the pin.
    const flagged = offsetKm > Math.max(FLAG_MIN_KM, FLAG_SPREAD_FACTOR * est.spreadKm)
      && (est.confidence !== 'low' || nearestKm > NEAR_PIN_KM);
    items.push({
      kind: flagged ? 'offset' : 'fits', ...base,
      pin: { lat: r5(rep.lat), lon: r5(rep.lon) }, offsetKm: r1(offsetKm), nearestSquareKm: r1(nearestKm),
    });
  }

  const idItems = (map, kind) => {
    for (const [id, cellMap] of map) {
      const cells = [...cellMap.values()];
      const est = estimate(cells);
      if (!est) continue;
      cellsByRef.set(id, cells);
      items.push({
        kind, ref: id, key: null, id, name: storedName(cells, id), squares: cells.length,
        candidates: kind === 'orphan' ? candidates(id).real.map(r => r.name || r.key.slice(0, 12)).slice(0, 8) : [],
        estimate: { lat: r5(est.lat), lon: r5(est.lon) }, spreadKm: r1(est.spreadKm),
        topSpreadKm: r1(est.topSpreadKm), confidence: est.confidence, lastHeard: lastHeard(cells),
        pin: null, offsetKm: null,
      });
    }
  };
  idItems(unknown, 'unknown');
  idItems(orphan, 'orphan');

  // An orphan short ID is often an unlisted radio already in the list under its long ID.
  for (const o of items.filter(i => i.kind === 'orphan')) {
    const near = items.filter(i => i !== o && i.kind !== 'orphan' && (i.id || i.key || '').startsWith(o.id)
      && distanceKm(o.estimate.lat, o.estimate.lon, i.estimate.lat, i.estimate.lon) <= LIKELY_KM);
    o.likely = near.map(i => ({ ref: i.ref, name: i.name }));
  }

  const order = { offset: 0, unplaced: 1, orphan: 2, unknown: 3, fits: 4 };
  items.sort((a, b) => order[a.kind] - order[b.kind] || (b.offsetKm || 0) - (a.offsetKm || 0) || b.squares - a.squares);
  const stats = { hearings: (rows || []).length, credited: used, shared, repeaters: reps.length };
  // cellsByRef stays off the JSON: only cellsFor hands out one item's squares.
  const result = { items, stats };
  Object.defineProperty(result, 'cellsByRef', { value: cellsByRef, enumerable: false });
  return result;
}

// The squares behind one item, for the admin map: the same squares checkLocations used.
function cellsFor(rows, repeaters, ref, opts) {
  const want = String(ref).toUpperCase();
  const out = checkLocations(rows, repeaters, opts);
  const item = out.items.find(i => i.ref === want);
  if (!item) return null;
  const cells = out.cellsByRef.get(want) || [];
  return { item, cells: cells.map(c => ({ c: c.c, lat: r5(c.lat), lon: r5(c.lon), sig: c.sig, t: c.t })) };
}

module.exports = { checkLocations, cellsFor, estimate, signal, MIN_SQUARES, FLAG_MIN_KM, FLAG_SPREAD_FACTOR };
