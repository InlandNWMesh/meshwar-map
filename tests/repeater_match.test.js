'use strict';

const { compactNodes } = require('../lib/corescope_repeaters');
const { buildIndex, match, distanceKm } = require('../js/repeater_match');

// A square in downtown Spokane, and repeaters around it.
const SQUARE = { lat: 47.6588, lon: -117.4260 };
const nodes = [
  { role: 'repeater', public_key: 'ba8f71aaaaaaaaaaaaaa', name: 'AYS-SPO-Arena', lat: 47.6650, lon: -117.4190 },
  { role: 'repeater', public_key: 'ba1234bbbbbbbbbbbbbb', name: 'Far BA', lat: 46.0, lon: -118.0 },        // ~190 km
  { role: 'repeater', public_key: 'f5592fcccccccccccccc', name: 'SpoMe.sh-SS01', lat: 47.64877, lon: -117.415222 },
  { role: 'room', public_key: '31aaaadddddddddddddd', name: 'Room 31', lat: 47.70, lon: -117.40 },
  { role: 'repeater', public_key: '31bbbbeeeeeeeeeeeeee', name: 'Repeater 31', lat: 47.66, lon: -117.43 },
  { role: 'companion', public_key: 'c0ffeeffffffffffffff', name: 'Phone', lat: 47.6, lon: -117.4 },
  { role: 'repeater', public_key: 'deadbe000000000000000', name: 'No position', lat: 0, lon: 0 },
  { role: 'repeater', public_key: 'abcdef111111111111111', name: 'Null position', lat: null, lon: null },
];

describe('compactNodes', () => {
  const out = compactNodes(nodes);
  test('keeps only repeaters and rooms with a real position', () => {
    expect(out.map(r => r.n)).toEqual(['AYS-SPO-Arena', 'Far BA', 'SpoMe.sh-SS01', 'Room 31', 'Repeater 31']);
  });
  test('trims to 12 hex of key, upper case, and rounded coordinates', () => {
    expect(out[0]).toMatchObject({ k: 'BA8F71AAAAAA', la: 47.665, lo: -117.419 });
  });
  test('drops repeaters outside the 200-mile area, like the samples', () => {
    const far = compactNodes([
      { role: 'repeater', public_key: 'aa'.repeat(32), name: 'Los Angeles', lat: 34.05, lon: -118.24 },
      { role: 'repeater', public_key: 'bb'.repeat(32), name: 'Marysville', lat: 48.10069, lon: -122.15477 },
    ]);
    expect(far).toEqual([]);
  });

  test('survives junk', () => {
    expect(compactNodes(null)).toEqual([]);
    expect(compactNodes([null, {}, { role: 'repeater', public_key: 'xyz', lat: 1, lon: 1 }])).toEqual([]);
  });
});

describe('match', () => {
  const index = buildIndex(compactNodes(nodes));

  test('a 3-byte ID matches its repeater exactly', () => {
    const m = match(index, 'F5592F', SQUARE);
    expect(m.repeater.n).toBe('SpoMe.sh-SS01');
    expect(m.certain).toBe(true);
    expect(m.km).toBeGreaterThan(0.5);
    expect(m.km).toBeLessThan(2);
  });

  test('a longer ID still matches the 12-hex key', () => {
    expect(match(index, 'ba8f71aa', SQUARE).repeater.n).toBe('AYS-SPO-Arena');
  });

  test('a shared 1-byte ID takes the nearest and says it is a guess', () => {
    const m = match(index, '31', SQUARE);
    expect(m.repeater.n).toBe('Repeater 31');
    expect(m.certain).toBe(false);
  });

  test('a guess is capped at MAX_AMBIGUOUS_KM', () => {
    const { MAX_AMBIGUOUS_KM } = require('../js/repeater_match');
    expect(MAX_AMBIGUOUS_KM).toBeLessThanOrEqual(60);
  });

  test('a 1-byte ID shared with a far repeater still finds the near one', () => {
    expect(match(index, 'BA', SQUARE).repeater.n).toBe('AYS-SPO-Arena');
  });

  test('no guess when every candidate is too far away', () => {
    const far = buildIndex(compactNodes([nodes[1], { ...nodes[1], public_key: 'ba9999000000000000' }]));
    expect(match(far, 'BA', SQUARE)).toBeNull();
  });

  test('unknown, junk and companion IDs do not match', () => {
    expect(match(index, 'C0FFEE', SQUARE)).toBeNull();
    expect(match(index, 'Unknown', SQUARE)).toBeNull();
    expect(match(index, '', SQUARE)).toBeNull();
    expect(match(index, '77', SQUARE)).toBeNull();
  });

  test('distanceKm is sane', () => {
    expect(distanceKm(47.6588, -117.426, 47.6588, -117.426)).toBe(0);
    expect(distanceKm(47.6588, -117.426, 46.0, -118.0)).toBeGreaterThan(180);
  });
});

describe('compactNodes extra fields', () => {
  const [r] = compactNodes([{ role: 'room', public_key: 'AB'.repeat(32), name: 'Room', lat: 47.6, lon: -117.4,
    hash_size: 3, battery_mv: 4012, first_seen: '2026-01-01T00:00:00Z', last_seen: '2026-12-01T00:00:00Z', relay_count_24h: 12 }]);
  test('keeps the full key for links, and the path ID size', () => {
    expect(r.p).toBe('ab'.repeat(32));
    expect(r.h).toBe(3);
    expect(r).toMatchObject({ r: 'room', b: 4012, a: 12, f: '2026-01-01T00:00:00Z' });
  });
  test('drops nonsense hash sizes and batteries', () => {
    const [x] = compactNodes([{ role: 'repeater', public_key: 'cd'.repeat(32), lat: 47.6, lon: -117.4, hash_size: 9, battery_mv: 0 }]);
    expect(x.h).toBeNull();
    expect(x.b).toBeNull();
  });
});

describe('heardByIds', () => {
  const { heardByIds } = require('../routes/samples');
  test('lists the 1- to 8-byte prefixes, upper case', () => {
    expect(heardByIds('ba8f7172aaaabbbbcccc')).toEqual(['BA', 'BA8F', 'BA8F71', 'BA8F7172', 'BA8F7172AA', 'BA8F7172AAAA', 'BA8F7172AAAABB', 'BA8F7172AAAABBBB']);
    expect(heardByIds('F5592F')).toEqual(['F5', 'F559', 'F5592F']);
  });
  test('rejects anything that is not hex', () => {
    expect(heardByIds("BA'; DROP TABLE x")).toBeNull();
    expect(heardByIds('')).toBeNull();
    expect(heardByIds(undefined)).toBeNull();
    expect(heardByIds('B')).toBeNull();
  });
});
