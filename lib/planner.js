'use strict';

// Coverage-guided route planning (INWW-72 "Route to a place", INWW-73 "Sunday Drive").
//
// 1. Candidates: geohash-6 squares with value (lib/route_value.js) that fit the distance budget
//    (inside the ellipse around start and end, by straight-line distance × a road factor).
// 2. Cheapest insertion: keep adding the candidate with the best value per extra mile until
//    the estimated length reaches the budget, then tidy the order (2-opt).
// 3. Ask the routing engine (Valhalla, VALHALLA_URL) for the real roads through them. If the
//    real length misses the budget, correct the road factor and plan again (a few rounds).
// 4. Measure what the real route passes through, square by square, for the summary.

const ngeohash = require('ngeohash');
const { getTargets, classify } = require('./route_value');

const VALHALLA_URL = process.env.VALHALLA_URL || '';
const MAX_VIA = Number(process.env.ROUTE_MAX_STOPS || 100); // stops per plan; long plans go to the engine in pieces
const ENGINE_LOCATIONS = Number(process.env.VALHALLA_MAX_LOCATIONS || 20);   // its auto max_locations
const CAPTURE = 0.4;          // share of a 1.2 km square's value one pass through it collects
const STEP_M = 25;

function miles(a, b) {
  const R = 3958.8, toR = Math.PI / 180;
  const dLat = (b.lat - a.lat) * toR, dLon = (b.lon - a.lon) * toR;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * toR) * Math.cos(b.lat * toR) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

function decodePolyline6(str) {
  const pts = []; let i = 0, lat = 0, lon = 0;
  while (i < str.length) {
    for (const which of [0, 1]) {
      let shift = 0, result = 0, b;
      do { b = str.charCodeAt(i++) - 63; result |= (b & 0x1f) << shift; shift += 5; } while (b >= 0x20);
      const d = (result & 1) ? ~(result >> 1) : (result >> 1);
      if (which === 0) lat += d; else lon += d;
    }
    pts.push({ lat: lat / 1e6, lon: lon / 1e6 });
  }
  return pts;
}

// --- choosing and ordering stops ---------------------------------------------------------

function routeLength(pts, factor) {
  let s = 0; for (let i = 1; i < pts.length; i++) s += miles(pts[i - 1], pts[i]) * factor; return s;
}

function twoOpt(pts, factor) {
  // pts[0] and pts[last] are fixed (start and end).
  let improved = true, guard = 0;
  while (improved && guard++ < 50) {
    improved = false;
    for (let i = 1; i < pts.length - 2; i++) {
      for (let j = i + 1; j < pts.length - 1; j++) {
        const before = miles(pts[i - 1], pts[i]) + miles(pts[j], pts[j + 1]);
        const after = miles(pts[i - 1], pts[j]) + miles(pts[i], pts[j + 1]);
        if (after < before - 1e-6) {
          const seg = pts.slice(i, j + 1).reverse();
          pts.splice(i, seg.length, ...seg); improved = true;
        }
      }
    }
  }
  return pts;
}

// Estimated road miles of a route: the real base trip (the fastest route, for "Route to a
// place"; 0 for a loop) plus the straight-line extra of the detours × the detour road factor.
function estimate(route, factor, base) {
  return base + (routeLength(route, 1) - miles(route[0], route[route.length - 1])) * factor;
}

function chooseStops(start, end, candidates, budgetMi, factor, base = 0) {
  const route = [start, end];
  let length = estimate(route, factor, base);
  const used = new Set();
  const order = [];
  // Spread stops out on long drives, so the stop limit doesn't run out a few miles from home.
  const spacing = Math.min(3, Math.max(0.25, budgetMi / (MAX_VIA * 1.5)));
  let sinceOpt = 0;
  while (route.length - 2 < MAX_VIA) {
    let best = null;
    for (const c of candidates) {
      if (used.has(c.g6)) continue;
      if (route.some(r => r.g6 && miles(r, c) < spacing)) continue;
      let add = Infinity, pos = -1;
      for (let i = 0; i < route.length - 1; i++) {
        const a = (miles(route[i], c) + miles(c, route[i + 1]) - miles(route[i], route[i + 1])) * factor;
        if (a < add) { add = a; pos = i + 1; }
      }
      if (length + add > budgetMi) continue;
      const ratio = (c.value * CAPTURE) / (add + 0.25);
      if (!best || ratio > best.ratio) best = { c, add, pos, ratio };
    }
    if (!best) break;
    route.splice(best.pos, 0, best.c); used.add(best.c.g6);
    if (++sinceOpt >= 4) { twoOpt(route, factor); sinceOpt = 0; }
    length = estimate(route, factor, base);
    order.push(best.c);
  }
  const out = twoOpt(route, factor);
  out.order = order;              // stops in the order they were picked: best first
  return out;
}

// The best k stops (the first k picked), in a sensible driving order.
function routeFromPrefix(start, end, order, k, factor) {
  const route = [start, end];
  for (const c of order.slice(0, k)) {
    let add = Infinity, pos = 1;
    for (let i = 0; i < route.length - 1; i++) {
      const a = miles(route[i], c) + miles(c, route[i + 1]) - miles(route[i], route[i + 1]);
      if (a < add) { add = a; pos = i + 1; }
    }
    route.splice(pos, 0, c);
  }
  return twoOpt(route, factor);
}

// --- routing engine ----------------------------------------------------------------------

function costing(opts) {
  return {
    auto: {
      use_highways: opts.avoid_highways ? 0.1 : 0.5,
      use_tracks: opts.avoid_unpaved ? 0 : 0.3,
      exclude_unpaved: !!opts.avoid_unpaved,
      use_tolls: 0.2,
    },
  };
}

// Stops are pass-through points (no turning around at them). If the engine can't pass through
// one (a dead end), retry with stops it may turn around at.
async function valhallaRoute(points, opts) {
  if (points.length <= ENGINE_LOCATIONS) return valhallaRouteChunk(points, opts);
  // More stops than the engine takes in one request: route consecutive pieces that share
  // their end points, then join them into one trip.
  const pieces = [];
  for (let i = 0; i < points.length - 1; i += ENGINE_LOCATIONS - 1) {
    pieces.push(points.slice(i, Math.min(points.length, i + ENGINE_LOCATIONS)));
  }
  const trips = await Promise.all(pieces.map(p => valhallaRouteChunk(p, opts)));
  return {
    legs: trips.flatMap(t => t.legs),
    summary: { length: trips.reduce((a, t) => a + t.summary.length, 0), time: trips.reduce((a, t) => a + t.summary.time, 0) },
  };
}

async function valhallaRouteChunk(points, opts) {
  try { return await valhallaRouteOnce(points, opts); }
  catch (err) {
    if (err.status !== 422 || points.length <= 2) throw err;
  }
  try { return await valhallaRouteOnce(points, { ...opts, _via: true }); }
  catch (err) {
    if (err.status !== 422) throw err;
  }
  // Still no route: some stop can't be reached (a road the costing rules out, a gated
  // scrap of road). Test each step on its own and drop the stops that fail.
  const keep = [points[0]];
  for (let i = 1; i < points.length; i++) {
    const last = i === points.length - 1;
    try { await valhallaRouteOnce([keep[keep.length - 1], points[i]], { ...opts, _via: true }); keep.push(points[i]); }
    catch (err) {
      if (err.status !== 422) throw err;
      if (last) { if (keep.length > 1) { keep.pop(); i--; continue; } throw err; }
      points[i]._dropped = true;
    }
  }
  if (keep.length < 2) { const e = new Error('No path could be found'); e.status = 422; throw e; }
  return valhallaRouteOnce(keep, { ...opts, _via: true });
}

async function valhallaRouteOnce(points, opts) {
  if (!VALHALLA_URL) { const e = new Error('Routing is not configured on this server'); e.status = 503; throw e; }
  const locations = points.map((p, i) => {
    const end = i === 0 || i === points.length - 1;
    const loc = { lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6), type: end ? 'break' : (opts._via ? 'via' : 'through'),
                  minimum_reachability: 500 };   // don't snap to a disconnected scrap of road
    // Stops snap to neighbourhood streets, not a freeway passing nearby.
    if (!end) { loc.search_filter = { max_road_class: 'secondary', exclude_ramp: true }; loc.radius = 400; }
    return loc;
  });
  const body = { locations, costing: 'auto', costing_options: costing(opts), units: 'miles',
                 directions_options: { units: 'miles', language: 'en-US' } };
  const ctrl = new AbortController(); const t = setTimeout(() => ctrl.abort(), 20000);
  try {
    const r = await fetch(`${VALHALLA_URL}/route`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: ctrl.signal });
    const d = await r.json().catch(() => ({}));
    if (!r.ok || !d.trip) {
      const e = new Error(d.error || `routing engine HTTP ${r.status}`);
      e.status = r.status === 400 ? 422 : 502; throw e;
    }
    return d.trip;
  } catch (err) {
    if (err.name === 'AbortError') { const e = new Error('routing engine timed out'); e.status = 504; throw e; }
    if (!err.status) { const e = new Error('The routing engine is not available right now'); e.status = 502; throw e; }
    throw err;
  } finally { clearTimeout(t); }
}

function flattenTrip(trip) {
  const shape = []; const maneuvers = [];
  for (const leg of trip.legs) {
    const offset = shape.length ? shape.length - 1 : 0;
    const pts = decodePolyline6(leg.shape);
    shape.push(...(shape.length ? pts.slice(1) : pts));
    for (const m of leg.maneuvers) {
      // Where pieces join: drop the extra "arrive" and "depart" instructions.
      if (m.type >= 4 && m.type <= 6 && leg !== trip.legs[trip.legs.length - 1]) continue;
      if (m.type >= 1 && m.type <= 3 && leg !== trip.legs[0]) continue;
      maneuvers.push({
        text: m.instruction,
        verbal: m.verbal_pre_transition_instruction || m.instruction,
        distance_mi: Math.round(m.length * 100) / 100,
        time_s: Math.round(m.time),
        type: m.type,
        street: (m.street_names || [])[0] || null,
        begin: m.begin_shape_index + offset,
      });
    }
  }
  return { shape, maneuvers, distance_mi: trip.summary.length, time_s: trip.summary.time };
}

// --- measuring a route -------------------------------------------------------------------

function squaresAlong(shape) {
  const seen = new Set(); const order = [];
  for (let i = 1; i < shape.length; i++) {
    const a = shape[i - 1], b = shape[i];
    const n = Math.max(1, Math.ceil(miles(a, b) * 1609.34 / STEP_M));
    for (let k = 0; k <= n; k++) {
      const g = ngeohash.encode(a.lat + (b.lat - a.lat) * k / n, a.lon + (b.lon - a.lon) * k / n, 7);
      if (!seen.has(g)) { seen.add(g); order.push(g); }
    }
  }
  return order;
}

function measure(shape, coverage, now, opts) {
  const v = { never_populated: 0, never_empty: 0, stale: 0, thin: 0, people: 0, score: 0 };
  const squares = [];
  for (const g of squaresAlong(shape)) {
    const c = classify(g, coverage.get(g), now, opts);
    if (!c.kind) continue;
    if (c.kind === 'never') {
      if (c.people >= 10) { v.never_populated++; v.people += c.people; squares.push([g, 'n']); }
      else { v.never_empty++; squares.push([g, 'e']); }
    } else if (c.kind === 'stale') { v.stale++; v.people += c.people; squares.push([g, 's']); }
    else { v.thin++; squares.push([g, 't']); }
    v.score += c.value;
  }
  v.people = Math.round(v.people); v.score = Math.round(v.score);
  return { value: v, squares };
}

// --- the two modes -----------------------------------------------------------------------

function candidatesWithin(targets, start, end, budgetMi, factor, opts, base = 0) {
  const reach = (budgetMi - base) / factor + miles(start, end);
  const list = [];
  for (const t of targets) {
    if (opts.avoid_unpaved && t.unpavedShare > 0.8 && !t.never && !t.stale) continue;
    if (miles(start, t) + miles(t, end) > reach) continue;
    let value = t.value;
    if (opts.prefer === 'never') value -= t.stale * 0.5 * (t.value / Math.max(1, t.never + t.stale + t.thin));
    list.push({ ...t, value });
  }
  list.sort((a, b) => b.value - a.value);
  return list.slice(0, 400);
}

// The start or end on an unpaved road makes "avoid unpaved" impossible: plan again with
// unpaved roads allowed and say so.
async function plan(req) {
  try { return await planOnce(req); }
  catch (err) {
    if (err.status !== 422 || !req.opts.avoid_unpaved) throw err;
    const r = await planOnce({ ...req, opts: { ...req.opts, avoid_unpaved: false } });
    r.notice = 'Your start or destination is on an unpaved road, so this route may use unpaved roads.';
    return r;
  }
}

async function planOnce(req) {
  const { mode, start } = req;
  const end = mode === 'loop' ? (req.end || start) : req.destination;
  const { targets, coverage } = await getTargets();
  const now = Date.now();

  let fastest = null, budget, factor = 1.3, base = 0, baseMin = 0, fastestTrip = null, fastestMeasure = null;
  let opts = req.opts;
  if (mode === 'destination') {
    const trip = flattenTrip(await valhallaRoute([start, end], opts));
    fastestTrip = trip; fastestMeasure = measure(trip.shape, coverage, now, opts);
    base = trip.distance_mi;
    fastest = { distance_mi: round1(trip.distance_mi), time_min: Math.round(trip.time_s / 60), value: fastestMeasure.value };
    // Time is the main limit: the fastest time + the extra minutes the driver will spend.
    // Miles: the optional percentage, else generous (time binds first on city streets).
    baseMin = trip.time_s / 60;
    if (!opts.max_minutes) opts = { ...opts, max_minutes: baseMin + opts.extra_minutes };
    budget = opts.detour_pct !== undefined
      ? Math.max(trip.distance_mi * (1 + opts.detour_pct / 100), trip.distance_mi + 0.5)
      : trip.distance_mi + Math.max(1, opts.extra_minutes / 2);
  } else {
    budget = opts.max_miles;
  }

  const maxMin = opts.max_minutes || 0;
  const fits = r => r.trip.distance_mi <= budget * 1.05 && (!maxMin || r.trip.time_s / 60 <= maxMin * 1.05);
  const run = async stops => {
    stops.forEach(s => { delete s._dropped; });
    const trip = flattenTrip(await valhallaRoute(stops, opts));
    const used = stops.filter(s => !s._dropped);
    used.order = stops.order;
    return { trip, stops: used, m: measure(trip.shape, coverage, now, opts) };
  };
  const debug = (label, r) => process.env.PLAN_DEBUG && console.log(
    `  ${label}: stops ${r.stops.length - 2} ${r.trip.distance_mi.toFixed(1)} mi ${(r.trip.time_s / 60).toFixed(0)} min fits ${fits(r)} factor ${factor.toFixed(2)}`);

  // Phase 1: pick stops for the miles budget, correcting the straight-line → road factor
  // from the engine's real answer until the miles land close to the budget.
  let full = null;
  for (let round = 0; round < 3; round++) {
    const cands = candidatesWithin(targets, start, end, budget, factor, opts, base);
    const stops = chooseStops(start, end, cands, budget, factor, base);
    const estimated = estimate(stops, factor, base);
    const r = await run(stops);
    debug(`miles round ${round}`, r);
    if (!full || r.trip.distance_mi <= budget * 1.05 || r.trip.distance_mi < full.trip.distance_mi) full = r;
    const real = r.trip.distance_mi;
    const extraEst = estimated - base, extraReal = real - base;
    if (extraEst > 0.2 && extraReal > 0) factor = Math.min(4, Math.max(1.05, factor * (extraReal / extraEst)));
    const closeEnough = real <= budget * 1.05 && (real >= budget * 0.8 || stops.length - 2 >= MAX_VIA || mode !== 'loop');
    if (closeEnough || stops.length <= 2) break;
  }

  // Phase 2: if it's too long or too slow, keep the best k stops, the largest k that fits
  // (binary search, one engine call per try).
  let best = full;
  if (!fits(full)) {
    const order = full.stops.order || [];
    let lo = 0, hi = order.length;                 // k = lo fits (0 = no stops), k = hi doesn't
    best = mode === 'destination' ? { trip: fastestTrip, stops: [start, end], m: fastestMeasure } : null;
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2);
      const r = await run(routeFromPrefix(start, end, order, mid, factor));
      debug(`trim k=${mid}`, r);
      if (fits(r)) { lo = mid; best = r; } else hi = mid;
    }
    if (!best) {
      const e = new Error(maxMin ? `No drive from here fits in ${Math.round(maxMin)} minutes` : `No drive from here fits in ${budget} miles`);
      e.status = 422; throw e;
    }
  }
  best.within = fits(best);

  const { trip, stops, m } = best;
  return {
    mode,
    budget_mi: round1(budget),
    max_minutes: maxMin || null,
    route: {
      distance_mi: round1(trip.distance_mi),
      time_min: Math.round(trip.time_s / 60),
      within_budget: best.within,
      shape: trip.shape.map(p => [+p.lat.toFixed(6), +p.lon.toFixed(6)]),
      maneuvers: trip.maneuvers,
      stops: stops.slice(1, -1).map(s => ({ lat: +s.lat.toFixed(5), lon: +s.lon.toFixed(5), g6: s.g6 })),
    },
    value: m.value,
    squares: m.squares,
    fastest,
    attribution: 'Routing: Valhalla. Map data © OpenStreetMap contributors.',
  };
}

function round1(x) { return Math.round(x * 10) / 10; }

module.exports = { plan, decodePolyline6, chooseStops, routeFromPrefix, twoOpt, squaresAlong, miles, VALHALLA_URL };
