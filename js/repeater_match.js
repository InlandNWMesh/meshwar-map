// Match the short repeater IDs the map stores (1 to 4+ bytes of the public key, as hex)
// to repeaters with a known location from CoreScope. Shared by the browser (window.
// RepeaterMatch) and the server tests (require).
(function (root) {
  'use strict';

  // Furthest a short, ambiguous ID may be matched: beyond this a "nearest repeater with
  // the same first byte" is a guess, not a match.
  const MAX_AMBIGUOUS_KM = 60;

  function distanceKm(lat1, lon1, lat2, lon2) {
    const R = 6371, toRad = d => d * Math.PI / 180;
    const dLat = toRad(lat2 - lat1), dLon = toRad(lon2 - lon1);
    const a = Math.sin(dLat / 2) ** 2 +
      Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
    return 2 * R * Math.asin(Math.sqrt(a));
  }

  // repeaters: [{ k: key prefix hex, n: name, la, lo }]
  function buildIndex(repeaters) {
    const byFirstByte = new Map();
    for (const r of repeaters || []) {
      if (!r || typeof r.k !== 'string' || r.k.length < 2) continue;
      const key = r.k.toUpperCase();
      const first = key.slice(0, 2);
      if (!byFirstByte.has(first)) byFirstByte.set(first, []);
      byFirstByte.get(first).push({ ...r, k: key });
    }
    return byFirstByte;
  }

  // nodeId: the map's repeater id ("BA", "F5592F", ...). near: {lat, lon} of the square.
  // Returns { repeater, km, certain } or null. certain=false when other repeaters share
  // the ID and the nearest was chosen.
  function match(index, nodeId, near) {
    const id = String(nodeId || '').toUpperCase().replace(/[^0-9A-F]/g, '');
    if (id.length < 2 || !index) return null;
    const pool = (index.get(id.slice(0, 2)) || []).filter(r => r.k.startsWith(id) || id.startsWith(r.k));
    if (!pool.length) return null;
    const withKm = pool.map(r => ({
      repeater: r,
      km: near ? distanceKm(near.lat, near.lon, r.la, r.lo) : null,
    }));
    if (withKm.length === 1) return { ...withKm[0], certain: true };
    if (!near) return null;
    withKm.sort((a, b) => a.km - b.km);
    if (withKm[0].km > MAX_AMBIGUOUS_KM) return null;
    return { ...withKm[0], certain: false };
  }

  const api = { buildIndex, match, distanceKm, MAX_AMBIGUOUS_KM };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RepeaterMatch = api;
})(typeof window !== 'undefined' ? window : globalThis);
