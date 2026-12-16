'use strict';

const { secretMatches } = require('../lib/auth');

// secretMatches gates the server-to-server shared secret on the private impact
// endpoints (INWW-62). It must accept only an exact match, and stay disabled
// unless a strong enough secret is configured.
describe('secretMatches (shared-secret auth)', () => {
  const good = 'a-sixteen-char-or-longer-secret';

  test('accepts an exact match', () => {
    expect(secretMatches(good, good)).toBe(true);
  });

  test('rejects a wrong value', () => {
    expect(secretMatches('not-the-secret-value-x', good)).toBe(false);
  });

  test('rejects a prefix or a longer value (no length confusion)', () => {
    expect(secretMatches(good.slice(0, 20), good)).toBe(false);
    expect(secretMatches(good + 'extra', good)).toBe(false);
  });

  test('is disabled when the secret is unset, empty, or too short', () => {
    expect(secretMatches('anything', undefined)).toBe(false);
    expect(secretMatches('anything', '')).toBe(false);
    expect(secretMatches('short', 'short')).toBe(false); // under 16 chars
    expect(secretMatches('fifteen-chars-x', 'fifteen-chars-x')).toBe(false); // 15
  });

  test('rejects a missing or non-string provided value', () => {
    expect(secretMatches(undefined, good)).toBe(false);
    expect(secretMatches('', good)).toBe(false);
    expect(secretMatches(123, good)).toBe(false);
    expect(secretMatches(['x'], good)).toBe(false);
  });

  test('a 16-char secret is the shortest accepted', () => {
    const sixteen = '0123456789abcdef';
    expect(sixteen.length).toBe(16);
    expect(secretMatches(sixteen, sixteen)).toBe(true);
  });
});
