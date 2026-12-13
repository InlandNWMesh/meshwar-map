'use strict';

// Pure parts of the coverage-guided route planner (INWW-69). The routing engine and the
// database are not involved here; those were tested against a local Valhalla.
jest.mock('../lib/db', () => ({ query: jest.fn() }));

const ngeohash = require('ngeohash');
const { decodePolyline6, chooseStops, routeFromPrefix, twoOpt, squaresAlong, miles } = require('../lib/planner');
const { classify, W } = require('../lib/route_value');

const SPOKANE = { lat: 47.6588, lon: -117.426 };
const DAY = 86400000;
const NOW = Date.UTC(2026, 11, 13);

// A ring of candidates around Spokane, one every 30°, ~2 miles out, with rising value.
const ring = Array.from({ length: 12 }, (_, i) => {
  const a = (i * 30) * Math.PI / 180;
  return { g6: `c${i}`, lat: SPOKANE.lat + 0.029 * Math.cos(a), lon: SPOKANE.lon + 0.043 * Math.sin(a), value: 10 + i };
});

describe('decodePolyline6', () => {
  test('decodes a two-point polyline at 1e-6 precision', () => {
    // Valhalla's encoding of (47.658800, -117.426000) → (47.658900, -117.425900)
    const enc = (v) => { let n = v < 0 ? ~(v << 1) : v << 1, s = ''; while (n >= 0x20) { s += String.fromCharCode((0x20 | (n & 0x1f)) + 63); n >>= 5; } return s + String.fromCharCode(n + 63); };
    const str = enc(47658800) + enc(-117426000) + enc(100) + enc(100);
    const pts = decodePolyline6(str);
    expect(pts).toHaveLength(2);
    expect(pts[0].lat).toBeCloseTo(47.6588, 6);
    expect(pts[0].lon).toBeCloseTo(-117.426, 6);
    expect(pts[1].lat).toBeCloseTo(47.6589, 6);
    expect(pts[1].lon).toBeCloseTo(-117.4259, 6);
  });
});

describe('chooseStops', () => {
  test('a loop stays within its estimated miles and starts and ends at home', () => {
    const route = chooseStops(SPOKANE, SPOKANE, ring, 10, 1.3);
    expect(route[0]).toBe(SPOKANE);
    expect(route[route.length - 1]).toBe(SPOKANE);
    let len = 0; for (let i = 1; i < route.length; i++) len += miles(route[i - 1], route[i]) * 1.3;
    expect(len).toBeLessThanOrEqual(10.0001);
    expect(route.length).toBeGreaterThan(2);
  });
  test('records the picking order, best first, and never repeats a stop', () => {
    const route = chooseStops(SPOKANE, SPOKANE, ring, 30, 1.3);
    expect(route.order.length).toBe(route.length - 2);
    expect(new Set(route.order.map(c => c.g6)).size).toBe(route.order.length);
  });
  test('no budget for detours: no stops', () => {
    const route = chooseStops(SPOKANE, SPOKANE, ring, 0.5, 1.3);
    expect(route).toHaveLength(2);
  });
  test('a destination trip counts the real base miles plus the detours', () => {
    const dest = { lat: SPOKANE.lat, lon: SPOKANE.lon + 0.2 };     // ~9.3 miles east
    const none = chooseStops(SPOKANE, dest, ring, 10, 1.5, 10);    // base 10 = budget: nothing fits
    expect(none).toHaveLength(2);
    const some = chooseStops(SPOKANE, dest, ring, 14, 1.5, 10);
    expect(some.length).toBeGreaterThan(2);
  });
});

describe('routeFromPrefix', () => {
  test('keeps exactly the first k picked stops', () => {
    const route = chooseStops(SPOKANE, SPOKANE, ring, 30, 1.3);
    const k = Math.min(3, route.order.length);
    const sub = routeFromPrefix(SPOKANE, SPOKANE, route.order, k, 1.3);
    expect(sub).toHaveLength(k + 2);
    expect(new Set(sub.slice(1, -1).map(c => c.g6))).toEqual(new Set(route.order.slice(0, k).map(c => c.g6)));
  });
});

describe('twoOpt', () => {
  test('untangles a crossed order and keeps the ends', () => {
    const a = { lat: 0, lon: 0 }, b = { lat: 0, lon: 1 }, c = { lat: 1, lon: 1 }, d = { lat: 1, lon: 0 };
    const crossed = [a, c, b, d, a];
    const fixed = twoOpt(crossed.slice(), 1);
    const len = r => r.slice(1).reduce((s, p, i) => s + miles(r[i], p), 0);
    expect(len(fixed)).toBeLessThan(len(crossed));
    expect(fixed[0]).toBe(a); expect(fixed[fixed.length - 1]).toBe(a);
  });
});

describe('squaresAlong', () => {
  test('a 1 km straight line passes several street-level squares, each once, in order', () => {
    const shape = [SPOKANE, { lat: SPOKANE.lat, lon: SPOKANE.lon + 0.0134 }];   // ~1 km east
    const sq = squaresAlong(shape);
    expect(sq.length).toBeGreaterThanOrEqual(6);
    expect(new Set(sq).size).toBe(sq.length);
    expect(sq[0]).toBe(ngeohash.encode(SPOKANE.lat, SPOKANE.lon, 7));
  });
});

describe('classify (square value)', () => {
  // A real populated square from data/population-geohash7.json.
  const pop = require('../data/population-geohash7.json').cells;
  const [g7, [people]] = Object.entries(pop).find(([, v]) => v[0] >= 100);

  test('never driven, with people: the most valuable', () => {
    const c = classify(g7, undefined, NOW);
    expect(c.kind).toBe('never');
    expect(c.value).toBeGreaterThanOrEqual(people);
  });
  test('coverage older than a year counts as never driven', () => {
    expect(classify(g7, { samples: 9, lastUpdate: new Date(NOW - 400 * DAY) }, NOW).kind).toBe('never');
  });
  test('old (over 90 days) is worth less than never, more as it ages', () => {
    const never = classify(g7, undefined, NOW).value;
    const d100 = classify(g7, { samples: 9, lastUpdate: new Date(NOW - 100 * DAY) }, NOW);
    const d300 = classify(g7, { samples: 9, lastUpdate: new Date(NOW - 300 * DAY) }, NOW);
    expect(d100.kind).toBe('stale');
    expect(d100.value).toBeLessThan(d300.value);
    expect(d300.value).toBeLessThan(never);
  });
  test('recent with only 1-2 pings is thin; recent and well sampled is worth nothing', () => {
    expect(classify(g7, { samples: 1, lastUpdate: new Date(NOW - 5 * DAY) }, NOW).kind).toBe('thin');
    const done = classify(g7, { samples: 20, lastUpdate: new Date(NOW - 5 * DAY) }, NOW);
    expect(done.kind).toBeNull();
    expect(done.value).toBe(0);
  });
  test('an empty square nobody has driven still counts a little', () => {
    const c = classify('zzzzzzz', undefined, NOW);
    expect(c.kind).toBe('never');
    expect(c.value).toBe(W.emptyRoad);
  });
  test('prefer: old raises old squares, never lowers them', () => {
    const cell = { samples: 9, lastUpdate: new Date(NOW - 200 * DAY) };
    const base = classify(g7, cell, NOW).value;
    expect(classify(g7, cell, NOW, { prefer: 'old' }).value).toBeGreaterThan(base);
    expect(classify(g7, cell, NOW, { prefer: 'never' }).value).toBeLessThan(base);
  });
});
