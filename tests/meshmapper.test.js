'use strict';

// Formats from MeshMapper's Custom API Endpoint guide (wiki.meshmapper.net/app_third_party_api).
const { translatePings, parseHeardRepeats, parseScope, mergeRepeaters } = require('../routes/meshmapper');

const SPOKANE = { lat: 47.6588, lon: -117.426 };
const T = 1765580000;   // a Unix timestamp in seconds
const ping = (type, extra = {}) => ({ type, ...SPOKANE, timestamp: T, ...extra });
const only = (coverage) => Object.values(coverage)[0];

describe('parseHeardRepeats', () => {
  test('reads ids and SNRs, upper-cases ids, keeps CARpeater null SNR', () => {
    expect(parseHeardRepeats('4e(12.25),77(-3.00),A1B2(null)')).toEqual([
      { id: '4E', snr: 12.25 }, { id: '77', snr: -3 }, { id: 'A1B2', snr: null },
    ]);
  });
  test('"None" and junk give nothing', () => {
    expect(parseHeardRepeats('None')).toEqual([]);
    expect(parseHeardRepeats('')).toEqual([]);
    expect(parseHeardRepeats('zz(1)')).toEqual([]);
  });
});

describe('translatePings', () => {
  test('TX heard = received, TX "None" = lost', () => {
    const { coverage } = translatePings([ping('TX', { heard_repeats: '4E(10.00)' }), ping('TX', { heard_repeats: 'None', timestamp: T + 30 })]);
    expect(only(coverage)).toMatchObject({ received: 1, lost: 1, samples: 2 });
    expect(only(coverage).repeaters['4E']).toMatchObject({ snr: 10, rssi: null });
  });

  test('RX echoes of a TX (same place and second) add repeaters but are not counted again', () => {
    const { coverage, counts } = translatePings([
      ping('RX', { heard_repeats: '77(5.00)' }),            // order must not matter
      ping('TX', { heard_repeats: '4E(10.00)' }),
      ping('RX', { heard_repeats: 'A1(2.00)' }),
    ]);
    const c = only(coverage);
    expect(c).toMatchObject({ received: 1, lost: 0, samples: 1 });
    expect(Object.keys(c.repeaters).sort()).toEqual(['4E', '77', 'A1']);
    expect(counts.RX).toEqual({ used: 2, skipped: 0 });
  });

  test('a passive RX on its own counts as received', () => {
    const { coverage } = translatePings([ping('RX', { heard_repeats: 'B5(-4.50)' })]);
    expect(only(coverage)).toMatchObject({ received: 1, samples: 1 });
  });

  test('DISC answered = received with RSSI; 0 means unknown; failed DISC = lost', () => {
    const { coverage } = translatePings([
      ping('DISC', { repeater_id: 'f5592f', node_type: 'REPEATER', local_snr: 7.25, local_rssi: -98, remote_snr: 5, public_key: 'F5'.repeat(32) }),
      ping('DISC', { repeater_id: 'BA8F71', local_snr: 0, local_rssi: 0, remote_snr: 0, timestamp: T + 5 }),
      ping('DISC', { repeater_id: 'None', timestamp: T + 10 }),
    ]);
    const c = only(coverage);
    expect(c).toMatchObject({ received: 2, lost: 1, samples: 3 });
    expect(c.repeaters.F5592F).toMatchObject({ snr: 7.25, rssi: -98 });
    expect(c.repeaters.BA8F71).toMatchObject({ snr: null, rssi: null });
  });

  test('DISC records the full public key on the reading (INWW-61); a short id has none', () => {
    const { coverage } = translatePings([
      ping('DISC', { repeater_id: 'BA5E', local_snr: 7, local_rssi: -80, public_key: 'ba5e' + 'cd'.repeat(30) }),
      ping('DISC', { repeater_id: '4E', local_snr: 3, local_rssi: -95, timestamp: T + 5 }),
    ]);
    const c = only(coverage);
    expect(c.repeaters.BA5E.key).toBe(('ba5e' + 'cd'.repeat(30)).toUpperCase());
    expect(c.repeaters['4E'].key).toBeUndefined();
  });

  test('a known full key is not dropped by a later keyless reading of the same id', () => {
    const KEY = 'BA5E' + 'CD'.repeat(30);
    expect(mergeRepeaters(
      { BA5E: { name: 'BA5E', snr: 7, rssi: -80, lastSeen: 'x', key: KEY } },
      { BA5E: { name: 'BA5E', snr: 3, rssi: -90, lastSeen: 'y' } },
    ).BA5E).toMatchObject({ snr: 3, key: KEY });
  });

  test('TRACE answered = received; lower-case id is normalised', () => {
    const { coverage } = translatePings([ping('TRACE', { repeater_id: '4e2f', local_snr: 9.5, local_rssi: -90, remote_snr: 8 })]);
    expect(only(coverage)).toMatchObject({ received: 1, samples: 1 });
    expect(only(coverage).repeaters['4E2F']).toMatchObject({ snr: 9.5, rssi: -90 });
  });

  test('DEFER and unknown types are skipped and counted, never fatal; none make coverage', () => {
    const { coverage, counts } = translatePings([
      { type: 'DEFER', ...SPOKANE, timestamp: T, held: 'tx' },
      { type: 'SOMETHING_NEW', ...SPOKANE, timestamp: T },
      null,
    ]);
    expect(coverage).toEqual({});
    expect(counts.DEFER).toEqual({ used: 0, skipped: 1 });
    expect(counts.other).toEqual({ used: 0, skipped: 2 });
  });

  test('SCOPES is captured, not coverage (INWW-66); newest per key wins, invalid skipped', () => {
    const { coverage, scopes, counts } = translatePings([
      { type: 'SCOPES', ...SPOKANE, timestamp: T, public_key: 'AB'.repeat(32), scopes: ['*', 'wa', 'wa', ''], iata: 'GEG', radio_freq: '910.525,62.5,7,5', contact: 'BAD1DEA5' },
      { type: 'SCOPES', ...SPOKANE, timestamp: T + 100, public_key: 'AB'.repeat(32), scopes: ['*', 'wa', 'e-wa'], iata: 'GEG', radio_freq: '910.525,62.5,7,5' },
      { type: 'SCOPES', ...SPOKANE, timestamp: T, public_key: 'short', scopes: ['*'] },        // bad key
      { type: 'SCOPES', ...SPOKANE, timestamp: T, public_key: 'CD'.repeat(32) },                // no scopes
    ]);
    expect(coverage).toEqual({});
    expect(counts.SCOPES).toEqual({ used: 2, skipped: 2 });
    const rec = scopes['AB'.repeat(32).toUpperCase()];
    expect(rec.scopes).toEqual(['*', 'wa', 'e-wa']);   // the T+100 reading, deduped/trimmed
    expect(rec).toMatchObject({ iata: 'GEG', radioFreq: '910.525,62.5,7,5' });
  });

  test('parseScope dedupes/trims the list and needs a full key', () => {
    expect(parseScope({ public_key: 'EF'.repeat(32), scopes: [' wa ', 'wa', 'pnw'] }, 'N').scopes).toEqual(['wa', 'pnw']);
    expect(parseScope({ public_key: 'EF', scopes: ['wa'] }, 'N')).toBeNull();
    expect(parseScope({ public_key: 'EF'.repeat(32), scopes: [] }, 'N')).toBeNull();
  });

  test('pings outside the 200-mile area or without coordinates are skipped', () => {
    const { coverage, counts } = translatePings([
      ping('TX', { heard_repeats: '4E(1.00)', lat: 34.05, lon: -118.24 }),
      ping('TX', { heard_repeats: '4E(1.00)', lat: 0, lon: 0 }),
      { type: 'TX', heard_repeats: '4E(1.00)', timestamp: T },
    ]);
    expect(coverage).toEqual({});
    expect(counts.TX).toEqual({ used: 0, skipped: 3 });
  });

  test('lastUpdate is the newest ping time', () => {
    const { coverage } = translatePings([ping('TX', { heard_repeats: 'None' }), ping('DISC', { repeater_id: '4E', local_snr: 1, local_rssi: -100, timestamp: T + 60 })]);
    expect(only(coverage).lastUpdate).toBe(new Date((T + 60) * 1000).toISOString());
  });
});
