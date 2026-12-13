'use strict';

// Formats from MeshMapper's Custom API Endpoint guide (wiki.meshmapper.net/app_third_party_api).
const { translatePings, parseHeardRepeats } = require('../routes/meshmapper');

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

  test('TRACE answered = received; lower-case id is normalised', () => {
    const { coverage } = translatePings([ping('TRACE', { repeater_id: '4e2f', local_snr: 9.5, local_rssi: -90, remote_snr: 8 })]);
    expect(only(coverage)).toMatchObject({ received: 1, samples: 1 });
    expect(only(coverage).repeaters['4E2F']).toMatchObject({ snr: 9.5, rssi: -90 });
  });

  test('DEFER, SCOPES and unknown types are skipped and counted, never fatal', () => {
    const { coverage, counts } = translatePings([
      { type: 'DEFER', ...SPOKANE, timestamp: T, held: 'tx' },
      { type: 'SCOPES', ...SPOKANE, timestamp: T, public_key: 'AB'.repeat(32), scopes: ['*'] },
      { type: 'SOMETHING_NEW', ...SPOKANE, timestamp: T },
      null,
    ]);
    expect(coverage).toEqual({});
    expect(counts.DEFER).toEqual({ used: 0, skipped: 1 });
    expect(counts.SCOPES).toEqual({ used: 0, skipped: 1 });
    expect(counts.other).toEqual({ used: 0, skipped: 2 });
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
