const { parseDeviceKey, applyDeviceKey } = require('../lib/device_key');

describe('parseDeviceKey', () => {
  test('accepts 8 hex characters, upper-cased', () => {
    expect(parseDeviceKey({ deviceKey: 'a1b2c3d4' })).toEqual({ action: 'link', prefix: 'A1B2C3D4' });
  });
  test('ignores anything else', () => {
    for (const k of [undefined, null, '', 'A1B2C3', 'A1B2C3D4E5', 'ZZZZZZZZ', 12345678, "A1B2C3D4'; --"]) {
      expect(parseDeviceKey({ deviceKey: k })).toEqual({ action: 'none' });
    }
    expect(parseDeviceKey(undefined)).toEqual({ action: 'none' });
  });
  test('opt-out wins over a key', () => {
    expect(parseDeviceKey({ deviceKey: 'A1B2C3D4', deviceKeyOptOut: true })).toEqual({ action: 'forget' });
    expect(parseDeviceKey({ deviceKeyOptOut: 'yes' })).toEqual({ action: 'none' });
  });
});

describe('applyDeviceKey', () => {
  const fakeDb = () => { const calls = []; return { calls, query: async (sql, args) => { calls.push([sql, args]); return { rows: [] }; } }; };
  test('link upserts, forget deletes only that user, none does nothing', async () => {
    let db = fakeDb();
    expect(await applyDeviceKey(db, 7, { deviceKey: 'a1b2c3d4' })).toBe('link');
    expect(db.calls[0][0]).toMatch(/INSERT INTO contributor_devices/);
    expect(db.calls[0][1]).toEqual([7, 'A1B2C3D4']);
    db = fakeDb();
    expect(await applyDeviceKey(db, 7, { deviceKeyOptOut: true })).toBe('forget');
    expect(db.calls[0]).toEqual(['DELETE FROM contributor_devices WHERE user_id = $1', [7]]);
    db = fakeDb();
    expect(await applyDeviceKey(db, 7, {})).toBe('none');
    expect(db.calls).toEqual([]);
  });
});
