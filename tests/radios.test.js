jest.mock('../lib/corescope_repeaters', () => {
  const actual = jest.requireActual('../lib/corescope_repeaters');
  return { ...actual, nodesForPrefix: jest.fn(async () => []) };
});
jest.mock('../lib/integration', () => {
  const actual = jest.requireActual('../lib/integration');
  return { ...actual, get: jest.fn(async () => actual.withDefaults(null)) };
});
const corescope = require('../lib/corescope_repeaters');
const integration = require('../lib/integration');
const BASE = 'https://scope.example.org';
const { toPrefix, describeRadio, radiosForUsers, mergeDrives } = require('../lib/radios');

describe('toPrefix', () => {
  test('first 8 hex of a key or prefix, upper-cased', () => {
    expect(toPrefix('a1b2c3d4')).toBe('A1B2C3D4');
    expect(toPrefix('a1b2c3d4' + 'ef'.repeat(28))).toBe('A1B2C3D4');
  });
  test('anything else is null', () => {
    for (const k of [undefined, '', 'a1b2c3', 'zzzzzzzz', 'a1b2c3d4'.repeat(9), "a1b2c3d4'--"]) {
      expect(toPrefix(k)).toBeNull();
    }
  });
});

describe('indexByPrefix', () => {
  test('every role, keyed by 8 hex, no positions kept', () => {
    const idx = corescope.indexByPrefix([
      { role: 'companion', public_key: 'A1B2C3D4' + '00'.repeat(28), name: 'Roger T-Deck', lat: 47.6, lon: -117.4 },
      { role: 'repeater', public_key: 'ffeeddcc' + '11'.repeat(28), name: 'Peak' },
      { role: 'companion', public_key: 'xyz' },
      null,
    ]);
    expect([...idx.keys()]).toEqual(['A1B2C3D4', 'FFEEDDCC']);
    expect(idx.get('A1B2C3D4')).toEqual([{ name: 'Roger T-Deck', key: 'a1b2c3d4' + '00'.repeat(28), role: 'companion' }]);
  });
});

describe('describeRadio', () => {
  const node = { name: 'T-Deck', key: 'a1b2c3d4' + '00'.repeat(28), role: 'companion' };
  test('one match: name and CoreScope link', () => {
    const r = describeRadio('A1B2C3D4', [node], BASE);
    expect(r.name).toBe('T-Deck');
    expect(r.url).toBe(`${BASE}/#/nodes/${node.key}`);
    expect(describeRadio('A1B2C3D4', [node], '').url).toBeNull();
  });
  test('none or several: just the prefix', () => {
    expect(describeRadio('A1B2C3D4', [])).toEqual({ prefix: 'A1B2C3D4', name: null, url: null });
    expect(describeRadio('A1B2C3D4', [node, { ...node, name: 'Other' }])).toEqual({ prefix: 'A1B2C3D4', name: null, url: null });
  });
});

describe('radiosForUsers', () => {
  test('groups by user, names from CoreScope, no query for no users', async () => {
    corescope.nodesForPrefix.mockImplementation(async p => (p === 'A1B2C3D4' ? [{ name: 'T-Deck', key: 'a1b2c3d4ff', role: 'companion' }] : []));
    const calls = [];
    const db = { query: async (sql, args) => { calls.push(args); return { rows: [
      { user_id: 3, key_prefix: 'A1B2C3D4' }, { user_id: 3, key_prefix: '99887766' }, { user_id: 5, key_prefix: 'A1B2C3D4' },
    ] }; } };
    const m = await radiosForUsers(db, [3, 5, 9]);
    expect(calls[0]).toEqual([[3, 5, 9]]);
    expect(m.get(3).map(r => r.name)).toEqual(['T-Deck', null]);
    expect(m.get(5)[0].prefix).toBe('A1B2C3D4');
    expect(m.has(9)).toBe(false);
    expect(m.get(3)[0].url).toBe(`${integration.ENV_URL}/#/nodes/a1b2c3d4ff`);
    expect((await radiosForUsers(db, [])).size).toBe(0);
    expect(calls.length).toBe(1);
  });
  test('nothing when the admin turned leaderboard radios off', async () => {
    integration.get.mockImplementationOnce(async () => integration.withDefaults({ corescope: { leaderboardRadios: false } }));
    const db = { query: jest.fn() };
    expect((await radiosForUsers(db, [3])).size).toBe(0);
    expect(db.query).not.toHaveBeenCalled();
  });
});

describe('mergeDrives', () => {
  test('app and MeshMapper uploads and points merge per day, newest first', () => {
    const d = mergeDrives(
      [{ day: '2026-12-10', uploads: '2', samples: '40' }, { day: '2026-12-12', uploads: '1', samples: '5' },
       { day: '2026-12-10', uploads: '3', samples: '9' }],
      [{ day: '2026-12-10', points: '120', new_squares: '12' }, { day: '2026-12-11', points: '5', new_squares: '1' }]);
    expect(d).toEqual([
      { day: '2026-12-12', uploads: 1, samples: 5, newSquares: 0, points: 0 },
      { day: '2026-12-11', uploads: 0, samples: 0, newSquares: 1, points: 5 },
      { day: '2026-12-10', uploads: 5, samples: 49, newSquares: 12, points: 120 },
    ]);
  });
  test('keeps only the newest N', () => {
    const ups = Array.from({ length: 40 }, (_, i) => ({ day: `2026-11-${String(i + 1).padStart(2, '0')}`, uploads: 1, samples: 1 }));
    const d = mergeDrives(ups, [], 30);
    expect(d.length).toBe(30);
    expect(d[0].day).toBe('2026-11-40');
  });
});
