'use strict';

const { computeImpact, computeSPOF } = require('../lib/repeater_impact');

// population: geohash → [people, growth]
const pop = { AAAA: [100, 0], BBBB: [50, 0], CCCC: [0, 0], DDDD: [200, 0] };
const K = 'BA5E' + 'CD'.repeat(30);    // full 64-hex key
const K2 = 'F555' + 'AB'.repeat(30);

describe('computeImpact', () => {
  test('sole vs shared vs absent squares; population summed', () => {
    const rows = [
      { geohash: 'AAAA', repeaters: { BA5E: { key: K } } },                 // sole K → 100
      { geohash: 'BBBB', repeaters: { BA5E: { key: K }, '77': {} } },       // K + other → covered, not sole
      { geohash: 'CCCC', repeaters: { '99': {} } },                         // not K → skipped
      { geohash: 'DDDD', repeaters: { BA5E: {} } },                         // sole, short-id match → 200
    ];
    expect(computeImpact(rows, pop, K)).toMatchObject({
      coveredSquares: 3, soleSquares: 2, peopleCovered: 350, peopleSole: 300,
    });
  });

  test('a 12-hex prefix matches the full-key reading', () => {
    const rows = [{ geohash: 'AAAA', repeaters: { BA5E: { key: K } } }];
    expect(computeImpact(rows, pop, 'BA5ECDCDCDCD').soleSquares).toBe(1);
  });
});

describe('computeSPOF', () => {
  test('ranks repeaters by sole-coverage population; shared squares attribute to nobody', () => {
    const rows = [
      { geohash: 'AAAA', repeaters: { BA5E: { key: K } } },                 // K sole 100
      { geohash: 'DDDD', repeaters: { BA5E: { key: K } } },                 // K sole 200
      { geohash: 'BBBB', repeaters: { F555: { key: K2 } } },                // K2 sole 50
      { geohash: 'CCCC', repeaters: { BA5E: { key: K }, F555: { key: K2 } } }, // shared → ignored
    ];
    const spof = computeSPOF(rows, pop);
    expect(spof[0]).toMatchObject({ key: K, soleSquares: 2, peopleSole: 300 });
    expect(spof[1]).toMatchObject({ key: K2, soleSquares: 1, peopleSole: 50 });
  });
});
