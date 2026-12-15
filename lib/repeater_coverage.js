'use strict';

// One repeater's wardrive coverage (INWW-59), for CoreScope's repeater page: the squares
// that reached it, matched the way the map's repeater focus view does it (js/app.js
// loadRepeaterCoverage): a square counts when the short ID it recorded resolves to this
// repeater (RepeaterMatch). certain=false marks a guess: the ID is one other repeaters
// share and this one was the nearest. The map hides guesses by default; so should callers.

const ngeohash = require('ngeohash');
const RepeaterMatch = require('../js/repeater_match');

// A repeater with no position in CoreScope can't win a nearest-match, so only IDs of at
// least 3 bytes count for it (16.7 million values: a clash is very unlikely).
const UNLOCATED_MIN_HEX = 6;

function score(x) {
  return x.rssi != null && x.rssi > -999 ? x.rssi : (x.snr != null ? x.snr * 3 - 100 : -999);
}

// rows: [{ c: geohash, id, rssi, snr, t }] from heard-by. repeaters: the compact CoreScope
// list (k = first 12 hex). key: the repeater's public key (or a long enough prefix).
function summarizeCoverage(rows, repeaters, key) {
  const kFull = String(key).toUpperCase();
  const k12 = kFull.slice(0, 12);
  const index = RepeaterMatch.buildIndex(repeaters);
  const self = (index.get(k12.slice(0, 2)) || []).find(r => r.k === k12 || k12.startsWith(r.k)) || null;

  const byCell = new Map();
  for (const row of rows) {
    const id = String(row.id || '').toUpperCase();
    // A reading that recorded the full public key is this repeater for certain (INWW-61);
    // it overrides the ambiguous short-ID / nearest-match path below.
    const fullKey = String(row.key || '').toUpperCase();
    const exact = fullKey.length === 64 && fullKey.startsWith(kFull);
    if (!exact && !k12.startsWith(id.slice(0, Math.min(id.length, 12)))) continue;
    const { latitude: lat, longitude: lon } = ngeohash.decode(row.c);
    let km = null, certain;
    if (exact) {
      certain = true;
      if (self) {
        const m = RepeaterMatch.match(index, id, { lat, lon });
        if (m && m.repeater.k === self.k) km = m.km;
      }
    } else if (self) {
      const m = RepeaterMatch.match(index, id, { lat, lon });
      if (!m || m.repeater.k !== self.k) continue;
      km = m.km; certain = m.certain;
    } else {
      if (id.length < UNLOCATED_MIN_HEX) continue;
      certain = true;
    }
    const cell = { c: row.c, lat: round5(lat), lon: round5(lon), km: km == null ? null : Math.round(km * 10) / 10,
                   snr: row.snr ?? null, rssi: row.rssi ?? null, t: row.t ?? null, certain };
    const prev = byCell.get(row.c);
    if (!prev) byCell.set(row.c, cell);
    else {
      const best = score(cell) > score(prev) ? cell : prev;
      byCell.set(row.c, { ...best, certain: prev.certain || cell.certain, t: latest(prev.t, cell.t) });
    }
  }

  const cells = [...byCell.values()];
  const sure = cells.filter(c => c.certain);
  return {
    repeater: self ? { name: self.n, lat: self.la, lon: self.lo } : null,
    summary: summarize(sure, cells.length - sure.length),
    cells,
  };
}

function summarize(cells, guesses) {
  const vals = (f) => cells.map(f).filter(v => v != null && Number.isFinite(Number(v))).map(Number);
  const max = (a) => (a.length ? Math.max(...a) : null);
  const snr = vals(c => c.snr), rssi = vals(c => (c.rssi != null && c.rssi > -999 ? c.rssi : null)), km = vals(c => c.km);
  return {
    squares: cells.length,
    guesses,
    maxKm: max(km),
    bestSnr: max(snr),
    bestRssi: max(rssi),
    lastHeard: cells.reduce((a, c) => latest(a, c.t), null),
  };
}

function latest(a, b) {
  if (!a) return b || null;
  if (!b) return a;
  return new Date(b) > new Date(a) ? b : a;
}

function round5(x) { return Math.round(x * 1e5) / 1e5; }

module.exports = { summarizeCoverage, UNLOCATED_MIN_HEX };
