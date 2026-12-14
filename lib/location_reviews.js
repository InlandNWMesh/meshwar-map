'use strict';

// Admin-only data for the repeater location check (INWW-60): loads every hearing, runs
// lib/location_check.js against CoreScope's full repeater list, and merges the admin's
// reviews. Cached CACHE_MS (about 50k hearings take ~0.3 s). Nothing here is public.

const db = require('./db');
const corescope = require('./corescope_repeaters');
const { checkLocations, cellsFor } = require('./location_check');
const { distanceKm } = require('../js/repeater_match');
const EXPIRY_DAYS = 365;      // same as routes/samples.js and the map

const CACHE_MS = 10 * 60 * 1000;
let cache = null;   // { at, rows, repeaters }

async function loadInputs({ force = false } = {}) {
  if (!force && cache && Date.now() - cache.at < CACHE_MS) return cache;
  const [hearings, repeaters] = await Promise.all([
    db.query(
      `SELECT c.geohash AS c, r.key AS id, r.value->>'name' AS name,
              (r.value->>'rssi')::float AS rssi, (r.value->>'snr')::float AS snr,
              r.value->>'lastSeen' AS t
       FROM coverage_cells c, jsonb_each(c.repeaters) r
       WHERE c.last_update > NOW() - make_interval(days => $1)`, [EXPIRY_DAYS]),
    corescope.getAllRepeaters(),
  ]);
  cache = { at: Date.now(), rows: hearings.rows, repeaters };
  return cache;
}

async function loadReviews() {
  const r = await db.query(
    `SELECT ref, status, lat, lon, privacy_km, note, reviewed_by, reviewed_at FROM repeater_location_reviews`);
  return new Map(r.rows.map(x => [x.ref, x]));
}

function approvedMap(reviews) {
  const m = new Map();
  for (const [ref, r] of reviews) if (r.status === 'approved') m.set(ref, { lat: r.lat, lon: r.lon });
  return m;
}

function reviewOut(r, item) {
  if (!r) return null;
  const out = { status: r.status, note: r.note, by: r.reviewed_by, at: r.reviewed_at };
  if (r.status === 'approved') { out.position = { lat: r.lat, lon: r.lon }; out.privacyKm = r.privacy_km; }
  // How far the current estimate is from the approved spot; the page compares it with
  // privacyKm to tell whether new drives moved the estimate.
  if (item && item.estimate && r.status === 'approved') {
    out.estimateMovedKm = Math.round(distanceKm(r.lat, r.lon, item.estimate.lat, item.estimate.lon) * 10) / 10;
  }
  return out;
}

async function list({ force = false } = {}) {
  const [{ rows, repeaters, at }, reviews] = await Promise.all([loadInputs({ force }), loadReviews()]);
  const out = checkLocations(rows, repeaters, { approved: approvedMap(reviews) });
  const items = out.items.map(i => ({ ...i, review: reviewOut(reviews.get(i.ref), i) }));
  return { generatedAt: new Date(at).toISOString(), stats: out.stats, items };
}

async function cells(ref) {
  const [{ rows, repeaters }, reviews] = await Promise.all([loadInputs(), loadReviews()]);
  const r = cellsFor(rows, repeaters, ref, { approved: approvedMap(reviews) });
  if (!r) return null;
  return { ...r, item: { ...r.item, review: reviewOut(reviews.get(r.item.ref), r.item) } };
}

module.exports = { list, cells, loadInputs };
