'use strict';

const ngeohash = require('ngeohash');
const { checkLocations, cellsFor, estimate } = require('../lib/location_check');
const { distanceKm } = require('../js/repeater_match');

// Squares in a ring around a site, signal falling with distance.
function ring(id, lat, lon, n, { kmMax = 8, name = null, t = new Date().toISOString() } = {}) {
  const rows = [];
  for (let i = 0; i < n; i++) {
    const km = 0.5 + (kmMax * i) / n;
    const a = (i * 137.5 * Math.PI) / 180;
    const la = lat + (km / 111) * Math.cos(a);
    const lo = lon + (km / (111 * Math.cos((lat * Math.PI) / 180))) * Math.sin(a);
    rows.push({ c: ngeohash.encode(la, lo, 7), id, name, rssi: -60 - km * 5, snr: null, t });
  }
  return rows;
}

const SITE = { lat: 47.70, lon: -117.40 };
const KEY_A = 'A1B2C3D4E5F6' + '00'.repeat(26);

describe('estimate', () => {
  test('lands near the real site', () => {
    const cells = ring('A1B2', SITE.lat, SITE.lon, 60).map(r => {
      const d = ngeohash.decode(r.c);
      return { lat: d.latitude, lon: d.longitude, sig: r.rssi };
    });
    const e = estimate(cells);
    expect(distanceKm(e.lat, e.lon, SITE.lat, SITE.lon)).toBeLessThan(1.5);
    expect(e.confidence).toBe('high');
  });

  test('too few squares: no estimate', () => {
    expect(estimate([{ lat: 1, lon: 1, sig: -70 }])).toBeNull();
  });
});

describe('checkLocations', () => {
  test('a pin 20 km from its coverage is flagged; one on site fits', () => {
    const rows = [...ring('A1B2', SITE.lat, SITE.lon, 50), ...ring('B7C8D9', 47.5, -117.1, 50)];
    const reps = [
      { key: KEY_A, name: 'Offset one', lat: SITE.lat + 0.18, lon: SITE.lon },      // ~20 km north
      { key: 'B7C8D9' + '11'.repeat(29), name: 'Honest one', lat: 47.5, lon: -117.1 },
    ];
    const { items } = checkLocations(rows, reps);
    const a = items.find(i => i.name === 'Offset one');
    const b = items.find(i => i.name === 'Honest one');
    expect(a.kind).toBe('offset');
    expect(a.offsetKm).toBeGreaterThan(15);
    expect(b.kind).toBe('fits');
  });

  test('1-byte IDs are never credited, even with one candidate', () => {
    const rows = ring('A1', SITE.lat, SITE.lon, 30);
    const { items } = checkLocations(rows, [{ key: KEY_A, name: 'A', lat: SITE.lat, lon: SITE.lon }]);
    expect(items.find(i => i.key === KEY_A)).toBeUndefined();
  });

  test('an unlisted radio with a longer ID makes a short one ambiguous', () => {
    // BDD0 fits one listed repeater far away, but the data also has unlisted BDD0A1FD.
    const rows = [...ring('BDD0', SITE.lat, SITE.lon, 20), ...ring('BDD0A1FD', SITE.lat, SITE.lon, 40, { name: 'Hidden' })];
    const reps = [{ key: 'BDD0' + 'EE'.repeat(30), name: 'Far away', lat: 44.0, lon: -110.0 }];
    const { items } = checkLocations(rows, reps);
    expect(items.find(i => i.name === 'Far away')).toBeUndefined();
    const u = items.find(i => i.kind === 'unknown');
    expect(u.id).toBe('BDD0A1FD');
    expect(u.name).toBe('Hidden');
  });

  test('one unlisted radio at several ID lengths is one item', () => {
    const rows = [...ring('4ED9', SITE.lat, SITE.lon, 10), ...ring('4ED98F', SITE.lat, SITE.lon, 10),
      ...ring('4ED98F15', SITE.lat, SITE.lon, 10)];
    const { items } = checkLocations(rows, []);
    expect(items.filter(i => i.kind === 'unknown').map(i => i.id)).toEqual(['4ED98F15']);
  });

  test('a short ID far from every pin is an orphan, linked to the likely radio', () => {
    const rows = [...ring('FE', SITE.lat, SITE.lon, 20), ...ring('FE8FC5E9', SITE.lat, SITE.lon, 20)];
    const reps = [{ key: 'FED260' + '22'.repeat(29), name: 'FED260', lat: 46.5, lon: -117.0 }];  // ~130 km
    const { items } = checkLocations(rows, reps);
    const o = items.find(i => i.kind === 'orphan');
    expect(o.id).toBe('FE');
    expect(o.candidates).toEqual(['FED260']);
    expect(o.likely.map(l => l.ref)).toEqual(['FE8FC5E9']);
  });

  test('an approved position places an orphan, privately', () => {
    const rows = ring('FE', SITE.lat, SITE.lon, 20);
    const reps = [{ key: 'FED260' + '22'.repeat(29), name: 'FED260', lat: 46.5, lon: -117.0 }];
    const approved = new Map([['FED260222222', { lat: SITE.lat, lon: SITE.lon }]]);
    expect(checkLocations(rows, reps).items.some(i => i.kind === 'orphan')).toBe(true);
    expect(checkLocations(rows, reps, { approved }).items.some(i => i.kind === 'orphan')).toBe(false);
  });

  test('unplaced repeater gets an estimate; cellsFor returns its squares only', () => {
    const rows = [...ring('C0FFEE', SITE.lat, SITE.lon, 25), ...ring('D00D', 47.3, -117.0, 25)];
    const reps = [{ key: 'C0FFEE' + '33'.repeat(29), name: 'No pin', lat: null, lon: null }];
    const out = checkLocations(rows, reps);
    const u = out.items.find(i => i.kind === 'unplaced');
    expect(u.name).toBe('No pin');
    expect(JSON.stringify(out)).not.toMatch(/cellsByRef/);
    const c = cellsFor(rows, reps, u.ref);
    expect(c.cells.length).toBe(u.squares);
    expect(cellsFor(rows, reps, 'ABCDEF')).toBeNull();
  });
});
