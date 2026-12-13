# Coverage-guided route planner

Plans drives through the squares the network needs: never driven first, then old data
(not driven in 90 days), weighted by how many people live there. Plane: INWW-69 (epic),
INWW-70 to 73 (server), INWW-74 (app screens).

## Modes

- **Route to a place** (`destination`): the fastest route plus detours through valuable
  squares, within the extra minutes the driver will spend (default 20). Optional cap on extra
  miles as a percentage.
- **Sunday Drive** (`loop`): a drive of up to `max_miles` (optionally `max_minutes`) back to
  the start, or to `end` if given.

## API

All plan and search calls need a contributor token (`X-Contributor-Token: <token>`, what the
app already has) or a site login (`Authorization: Bearer <jwt>`).

| Call | What it does |
|---|---|
| `GET /api/plan/status` | `{routing, configured}`; 503 if the engine is configured but down |
| `POST /api/plan` | Plan a drive (30 per 10 minutes per IP) |
| `GET /api/plan/geocode?q=...` | Address search in the wardrive area (Nominatim, cached 7 days) |
| `GET /api/plan/targets?bbox=s,w,n,e` | The planner's target areas (no login; for maps and debugging) |

`POST /api/plan` body:

```json
{
  "mode": "loop",                      // or "destination"
  "start": {"lat": 47.6588, "lon": -117.426},
  "destination": {"lat": 47.67, "lon": -117.24},   // destination mode
  "extra_minutes": 20,                 // destination mode, 0-240, default 20
  "detour_pct": 30,                    // destination mode, optional extra-miles cap
  "max_miles": 30,                     // loop mode, 3-300
  "max_minutes": 120,                  // optional, 10-720, either mode
  "end": {"lat": 0, "lon": 0},         // loop mode, optional (default: back to start)
  "avoid_highways": false,
  "avoid_unpaved": true,               // default true
  "prefer": "balanced"                 // or "never" (empty squares first) or "old"
}
```

Response (abridged):

```json
{
  "mode": "loop", "budget_mi": 30, "max_minutes": null,
  "route": {
    "distance_mi": 29.1, "time_min": 179, "within_budget": true,
    "shape": [[47.6588, -117.426], ...],          // the line to draw
    "maneuvers": [{"text": "Turn right onto North Division Street.", "verbal": "...",
                   "distance_mi": 0.4, "time_s": 70, "type": 10, "street": "...",
                   "begin": 12}],                  // begin = index into shape
    "stops": [{"lat": 47.67, "lon": -117.41, "g6": "c2kx9p"}]
  },
  "value": {"never_populated": 105, "never_empty": 134, "stale": 116, "thin": 0,
            "people": 13109, "score": 12922},
  "squares": [["c2kx9pb", "n"], ...],   // n never driven (people), e empty road, s old, t thin
  "fastest": {"distance_mi": 10.4, "time_min": 17, "value": {...}},   // destination mode
  "notice": "...",                      // e.g. start on an unpaved road
  "attribution": "Routing: Valhalla. Map data © OpenStreetMap contributors."
}
```

Errors: 400 bad input, 401 no token, 422 no route fits, 429 too many plans, 502/504 the
engine failed, 503 routing not configured.

## How it plans

1. **Square value** (`lib/route_value.js`, rebuilt every 10 minutes): street-level squares
   are never driven (or older than a year), old (over 90 days), thin (1-2 pings) or done.
   Never driven with people = people + 2 × growth; old = 0.3-0.8 × that, rising with age;
   thin = 0.15 ×; empty road squares nobody drove = 3 each. Only squares a public road
   crosses count (`data/drivable-geohash.json`). Summed per geohash-6 area (about 1.2 ×
   0.6 km).
2. **Pick stops** (`lib/planner.js`): cheapest insertion, best value per extra mile, until the
   miles budget is used; the straight-line → road factor is corrected from the engine's real
   answer (up to 3 rounds).
3. **Trim to fit**: if the real route is too long or too slow, keep the best k stops (binary
   search on k, one engine call per try). Neighbourhood streets average 10-12 mph, so time is
   usually what limits a drive.
4. **Measure** the real route square by square for the summary and `squares`.

Stops are pass-through points (no turning around); if the engine can't pass one it tries
turn-around stops, then drops stops it can't reach. A start on an unpaved road retries with
unpaved roads allowed (and says so in `notice`).

## Data and engine

- **Routing engine:** Valhalla (`docker-compose.routing.yml`), internal only, `VALHALLA_URL`.
  Road data: `scripts/routing/refresh-osm.sh` (WA, ID, OR, MT from Geofabrik, clipped to
  -121.75,44.75 to -113.1,50.55). deploy.sh starts the engine only once that data exists.
- **Drivable squares:** `scripts/build_drivable_squares.py <region.osm.pbf>
  data/population-geohash7.json data/drivable-geohash.json` (run in the
  `scripts/routing/Dockerfile.osm` image). Re-run when roads change a lot; commit the file.
- **On vps004** (root crontab): `scripts/routing/refresh-osm.sh` monthly (1st, 04:00 UTC) and
  `scripts/routing/check-routing.py` daily (06:00 UTC), which reports to the NOC as check
  `wardrive-routing` (engine answering, road data under 45 days old).
- **Address search:** Nominatim (`NOMINATIM_URL`), at most 1 request a second, identifying
  user agent, as its usage policy requires.
