const ngeohash = require('ngeohash');
const { summarizeCoverage } = require('../lib/repeater_coverage');

// Two repeaters share first byte BA; a third (F5) is unique.
const A = { k: 'BA1111111111', n: 'Alpha', la: 47.66, lo: -117.43 };   // Spokane
const B = { k: 'BA2222222222', n: 'Bravo', la: 47.10, lo: -118.60 };   // ~110 km away
const C = { k: 'F55555555555', n: 'Charlie', la: 47.70, lo: -117.00 };
const list = [A, B, C];
const near = (lat, lon) => ngeohash.encode(lat, lon, 7);

describe('summarizeCoverage', () => {
  test('long IDs are certain; a shared 1-byte ID goes to the nearest repeater as a guess', () => {
    const rows = [
      { c: near(47.67, -117.40), id: 'BA1111', snr: 8, rssi: -90, t: '2026-12-10T10:00:00Z' },   // certain, A
      { c: near(47.60, -117.50), id: 'BA', snr: -5, rssi: -110, t: '2026-12-12T10:00:00Z' },     // guess, nearest A
      { c: near(47.12, -118.58), id: 'BA', snr: 2, rssi: -100, t: '2026-12-11T10:00:00Z' },      // nearest B: not A
    ];
    const out = summarizeCoverage(rows, list, 'ba1111111111' + '00'.repeat(26));
    expect(out.repeater).toEqual({ name: 'Alpha', lat: 47.66, lon: -117.43 });
    expect(out.cells.length).toBe(2);
    expect(out.cells.filter(c => c.certain).length).toBe(1);
    expect(out.summary.squares).toBe(1);
    expect(out.summary.guesses).toBe(1);
    expect(out.summary.bestSnr).toBe(8);
    expect(out.summary.bestRssi).toBe(-90);
    expect(out.summary.lastHeard).toBe('2026-12-10T10:00:00Z');   // guesses don't count
    expect(out.summary.maxKm).toBeGreaterThan(0);
  });

  test('an exact public key is certain even where the short id would be a dropped guess (INWW-61)', () => {
    const Akey = 'BA1111111111' + '00'.repeat(26);
    // A square out by Bravo, recorded under the shared short id 'BA': nearest-match would
    // assign it to B and drop it for A. The full key proves it is A — kept, and certain.
    const out = summarizeCoverage(
      [{ c: near(47.12, -118.58), id: 'BA', key: Akey, snr: 6, rssi: -88, t: '2026-12-13T10:00:00Z' }],
      list, Akey,
    );
    expect(out.cells).toHaveLength(1);
    expect(out.cells[0]).toMatchObject({ certain: true, snr: 6 });
    expect(out.summary.squares).toBe(1);
    expect(out.summary.guesses).toBe(0);
  });

  test('one square heard under two IDs: best reading, certain if either is, latest time', () => {
    const c = near(47.67, -117.40);
    const out = summarizeCoverage([
      { c, id: 'BA', snr: 9, rssi: -80, t: '2026-12-12T10:00:00Z' },
      { c, id: 'BA11', snr: 1, rssi: -105, t: '2026-12-01T10:00:00Z' },
    ], list, 'BA1111111111');
    expect(out.cells).toHaveLength(1);
    expect(out.cells[0]).toMatchObject({ snr: 9, rssi: -80, certain: true, t: '2026-12-12T10:00:00Z' });
  });

  test('a unique 1-byte ID is certain', () => {
    const out = summarizeCoverage([{ c: near(47.7, -117.1), id: 'F5', snr: 3, rssi: -95 }], list, 'F55555555555');
    expect(out.summary.squares).toBe(1);
  });

  test('a repeater CoreScope has no position for: only IDs of 3+ bytes, no distances', () => {
    const out = summarizeCoverage([
      { c: near(47.7, -117.1), id: 'DE', snr: 3 },
      { c: near(47.71, -117.1), id: 'DEADBE', snr: 4, rssi: -99 },
    ], list, 'DEADBEEF0000');
    expect(out.repeater).toBeNull();
    expect(out.cells).toHaveLength(1);
    expect(out.summary).toMatchObject({ squares: 1, maxKm: null, bestSnr: 4 });
  });

  test('IDs that are not this key are ignored; empty input gives an empty summary', () => {
    const out = summarizeCoverage([{ c: near(47.7, -117.4), id: 'BA22', snr: 3 }], list, 'BA1111111111');
    expect(out.cells).toEqual([]);
    expect(out.summary).toEqual({ squares: 0, guesses: 0, maxKm: null, bestSnr: null, bestRssi: null, lastHeard: null });
  });
});
