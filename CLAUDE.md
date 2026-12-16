# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Commands

```bash
# Install dependencies
npm install

# Run locally
node server.js

# Run with hot reload (Node 18+)
node --watch server.js

# Run all tests
npm test

# Run a single test file
npx jest tests/aggregation.test.js

# Run tests matching a description
npx jest --testNamePattern "decayFactor"

# Browser check (Playwright, dev dependency; browsers in ~/.cache/ms-playwright):
# load the pages on wardrive-dev headless and report JS errors and failed requests.
# Write a throwaway script with require('playwright'); see "Browser testing" in ~/dev/CLAUDE.md.
```

All environment variables must be set before running — see Deployment below.

### Required environment variables

| Variable | Default | Notes |
|----------|---------|-------|
| `PG_PASSWORD` | — | Required |
| `ADMIN_TOKEN` | — | Used for `DELETE /api/samples` and initial admin bootstrap |
| `JWT_SECRET` | — | Required for login/session tokens |
| `PG_HOST` | `postgres` | |
| `PG_PORT` | `5432` | |
| `PG_DB` | `wardrive` | |
| `PG_USER` | `wardrive` | |
| `REDIS_HOST` | `redis` | |
| `REDIS_PORT` | `6379` | |
| `PORT` | `3000` | |
| `NTFY_PASSWORD` | — | Optional. Turns on CoreScope outage alerts (`lib/corescope_watch.js`, ntfy topic `mesh-network`, publish-only user `wardrive`). Also `NTFY_URL`, `NTFY_TOPIC`, `NTFY_USER`. On vps004 it's in `.env` plus one line in the local `docker-compose.yml` |
| `IMPACT_TOKEN` | — | Optional (>= 16 chars). Shared secret that lets a co-located service read the private repeater-impact endpoints with the `X-Impact-Token` header instead of a login (INWW-62; CoreScope's outage watcher, both on vps004). Unset = those endpoints stay admin/viewer-JWT only. On vps004 it lives in `.env` (root only) and is mirrored to CoreScope's config |
| `CORESCOPE_URL` | `https://scope.inwmesh.org` | Default CoreScope server; Admin → Integrations overrides it |

## Deployment

Production is **vps004** (NetBird `100.69.69.104`) at `wardrive.inwmesh.org`, Docker Compose in
`/opt/docker/meshwar-map/` (root), since 2026-12-04 (the Vultr VPS was destroyed 2026-12-06).
It runs Forgejo's **`prod`** branch, pulled with a read-only key. Develop on lab003, push to
Forgejo `inwmesh/wardrive` (`origin`; it mirrors to GitHub), move `prod` to what should go live,
then deploy. `prod` can be ahead of the working branch: put new work on top of `origin/prod`.

**Test on wardrive-dev first** (Roger, 2026-12-14; like scope3 for CoreScope): every code change is
committed, deployed to **wardrive-dev** on lab003 and tested there before it goes to `prod`. Deploying to
either needs Roger's OK. wardrive-dev runs only committed code from its own checkout:

```bash
~/wardrive-dev/deploy-dev.sh [ref]   # default: this repo's current branch; https://wardrive-dev.lcnb.cc
~/wardrive-dev/load-coverage.sh      # fresh copy of live coverage (read-only on vps004)
```

Its own database (disposable), admin login `admin` with scope3's password (hash copied; a fresh database starts with `ADMIN_TOKEN`),
the live CoreScope, no alerts. Files: homelab repo `hosts/lab003/wardrive-dev/`.

**WARNING:** vps004's `docker-compose.yml` carries local Traefik labels/networks and
`restart: always`, and `.env` holds the Carto key. They are not in git; never reset the file.

```bash
ssh vps004 'cd /opt/docker/meshwar-map && bash deploy.sh'
ssh vps004 'docker logs -f meshwar-map-app-1'
```

`deploy.sh` automatically:
1. Snapshots the database to `backups/wardrive_YYYYMMDD_HHMMSS.sql.gz` (aborts if this fails)
2. Rotates old backups, keeping the last 10
3. Pulls `prod` (`git pull --ff-only`)
4. Rebuilds with host networking and restarts the app container
5. Checks the public URL and prints a rollback command

## Upstream

[mintylinux/meshwar-map](https://github.com/mintylinux/meshwar-map) is upstream (remote `upstream`,
Cloudflare Functions server; ours is Node/Postgres). Port fixes by hand. We don't follow
george-viaud's fork (2026-12-11). The Android app is `InlandNWMesh/Meshcore-Wardrive-Android`.

**To restore from a backup:**
```bash
ssh vps004
cd /opt/docker/meshwar-map
gunzip -c backups/wardrive_YYYYMMDD_HHMMSS.sql.gz \
  | docker compose exec -T postgres psql -U wardrive wardrive
```

Secrets (`PG_PASSWORD`, `ADMIN_TOKEN`, `JWT_SECRET`, `CARTO_API_KEY`) are in `/opt/docker/meshwar-map/.env`
on vps004 (root only), never in this repo.

Full deployment instructions: `SELF_HOSTING.md`

## Architecture

**Stack:** Node.js/Express (`server.js`) + PostgreSQL 16 + Redis 7, all in `docker-compose.yml`.

The app serves two things from a single port (3001 on apollo → 3000 inside container):
- **Static frontend** — `index.html`, `js/app.js`, `css/style.css` (Leaflet map)
- **REST API** — `GET/POST/DELETE /api/samples`

### API routes

**Coverage data** (`routes/samples.js`):
| Method | Endpoint | Auth | Behaviour |
|--------|----------|------|-----------|
| `GET` | `/api/samples` | none | Shard index (prefix → metadata). ETag + 10s Redis cache. |
| `GET` | `/api/samples?prefixes=xyz,abc` | none | Full cell data for requested shards. Per-shard Redis cache. |
| `GET` | `/api/samples/:key/validate` | contributor token | Validates a contributor token. |
| `POST` | `/api/samples/:key` | contributor token | Deduplicates, aggregates, upserts. Token is the 8-char uppercase key in the path. |
| `DELETE` | `/api/samples` | `Bearer ADMIN_TOKEN` | Wipes all coverage data. |

**Auth & users** (`routes/auth.js`, `routes/me.js`, `routes/tokens.js`, `routes/admin.js`):
| Method | Endpoint | Auth | Behaviour |
|--------|----------|------|-----------|
| `POST` | `/api/auth/login` | none | Returns JWT (24h). Rate-limited 10/min per IP. |
| `GET` | `/api/me` | JWT | Own user info. |
| `GET/POST/DELETE` | `/api/me/token` | JWT | Manage own contributor token. |
| `GET/POST/PATCH/DELETE` | `/api/admin/users` | JWT admin | User management. |
| `GET/PATCH` | `/api/admin/contributors` | JWT admin/viewer | Contributor list. |
| `GET` | `/api/admin/token-search` | JWT admin/viewer | Look up a contributor token. |
| `GET/POST/DELETE` | `/api/admin/invites` | JWT admin | Invite link management. |
| `GET/PUT/DELETE` | `/api/admin/geofence` | JWT admin/viewer | Server geofence polygon. |
| `GET/PUT` | `/api/admin/integration` | JWT admin/viewer (PUT admin) | CoreScope link settings (`lib/integration.js`); PUT `{}` resets to defaults. |
| `POST` | `/api/admin/integration/check` | JWT admin | Fetch CoreScope's node list now; returns the fetch status. |
| `GET` | `/api/admin/repeater-locations` | JWT admin | INWW-60 location check (`lib/location_check.js`): estimates from coverage, merged with reviews. **Private** (owners offset pins on purpose): never expose estimates publicly. |
| `GET` | `/api/admin/repeater-locations/:ref/cells` | JWT admin | The squares behind one item, for the admin map. |
| `PUT` | `/api/admin/repeater-locations/:ref` | JWT admin | Approve (lat/lon = a spot `privacyKm` from the estimate, chosen by the admin; the estimate is never stored), dismiss, `mobile` (never a position), or `{status:null}` to undo. Table `repeater_location_reviews`. |

**Invite flow** (`routes/invite.js`):
| Method | Endpoint | Behaviour |
|--------|----------|-----------|
| `GET` | `/api/invite/:code` | Validate invite link. |
| `POST` | `/api/invite/:code` | Register account + get contributor token. |

**Other:**
- `GET /api/geofence` — public geofence read (for frontend display)
- `GET /api/contributions/:key` — list geohashes contributed by a token

**CoreScope integration** (switches in Admin → Integrations, `lib/integration.js`; no API key, all public):
- `GET /api/integration` — what this server uses from CoreScope and shares with it (CoreScope's admin Check reads it)
- `GET /api/repeaters` — repeater/room positions from CoreScope's `/api/nodes`, 15 min cache; 404 when turned off
- `GET /api/repeaters/:key/coverage` — squares that reached one repeater (12+ hex); 404 when sharing is off
- `GET /api/radios/:key` — drivers who linked that radio and their daily totals, never positions; 404 when sharing is off
- The last two honour the allowed-origins list (CORS); an empty list allows any site

### Data model

Coverage is stored at **geohash precision 7** (~153m × 153m cells) in PostgreSQL, sharded by the first 3 characters of the geohash (~156km × 156km areas). The frontend fetches only shards visible in the current map viewport.

**`coverage_cells`** — one row per geohash-7 cell:
- `received`, `lost` — weighted counts (decay applied on each POST)
- `repeaters` — JSONB `{ nodeId: { name, rssi, snr, lastSeen } }`
- `shard_prefix` — first 3 chars, indexed for shard queries

**`shard_index`** — one row per shard prefix with `cells`, `samples`, `version` (bumped on every write, used for ETag)

**`global_version`** — single-row counter, drives the top-level ETag

### Time decay

On every POST, existing cells for affected shards are fetched and their `received`/`lost` counts are multiplied by a decay factor before merging new data:

| Age | Factor |
|-----|--------|
| < 7 days | 1.0 |
| 7–14 days | 0.85 |
| 14–30 days | 0.7 |
| 30–90 days | 0.5 |
| > 90 days | 0.2 |

Cells older than 90 days are pruned on each POST.

### Redis usage

- `seen:{sampleId}` — deduplication, 90-day TTL
- `shard:{prefix}` — cached shard data, 10s TTL, invalidated on write
- `index` — cached shard index response, 10s TTL, invalidated on write
- `global_version` — cached version counter

### User roles

- `admin` — full access, user/invite management, geofence config
- `viewer` — read-only admin UI (contributors, token search, geofence read)
- `contributor` — uploads coverage data via token-in-path API

On first startup with no users in `admin_users`, a user `admin` is bootstrapped with password equal to `ADMIN_TOKEN`.

### Server modules (`lib/`)

- `lib/db.js` — pg Pool, configured via `PG_*` env vars
- `lib/redis.js` — ioredis client, configured via `REDIS_*` env vars
- `lib/auth.js` — `requireAuth(req, res, roles[])` JWT middleware, `generateKey()` (8-char contributor token), `generateInviteCode()` (24-char), `internalError()`
- `lib/aggregation.js` — `aggregateSamples()`, `decayFactor()`, `computeSampleId()`, `shardPrefix()`
- `lib/rateLimit.js` — Redis-backed sliding window rate limiter

### Database schema

Managed via SQL migration files in `db/migrations/` (applied automatically at startup in filename order). The `schema_migrations` table tracks what's been applied.

**`admin_users`** — accounts with `role` (admin/viewer/contributor), `password_hash`, `enabled`, `invite_id`

**`contributor_tokens`** — 8-char uppercase keys linked to a user; used in POST path (`/api/samples/:key`)

**`invite_links`** — single-use or multi-use invite codes with `uses_remaining` counter; registering via `/api/invite/:code` atomically decrements the counter

**`user_contributions`** — tracks which geohash-7 cells each contributor has uploaded to

**`server_config`** — key/value store for server settings (`geofence`, `app_config`, `integration`, `min_app_version`, `recommended_app_version`)

### Frontend

`js/app.js` fetches the shard index on load, then lazily fetches shard data as the user pans/zooms. It re-aggregates precision-7 cells client-side to coarser precisions (5 or 6) for display at lower zoom levels. The `functions/` directory is legacy Cloudflare Pages Functions — not used by the self-hosted server.


## Upstream contributions (Roger, 2026-12-12)

Improvements that upstream (mintylinux) could use are sent back as small, separate PRs. When you
commit one, file a Plane issue the same day as a child of
[INWW-43](https://plane.lcnb.cc/labcrux/browse/INWW-43/) with the label `upstream`. Give it our commit,
what upstream has today, and the porting effort. Exclusions: our server, branding, app ID, and
anything upstream already fixed. Our code has drifted too far for cherry-picks, so port each change
by hand onto a branch `upstream/<topic>` based on `upstream/main`, and build and test it there. PRs
come from an InlandNWMesh fork of upstream, and each one is opened only with Roger's OK.
