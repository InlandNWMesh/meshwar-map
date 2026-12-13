#!/usr/bin/env bash
# Download OpenStreetMap roads for WA, ID, OR and MT, clip them to the 200-mile wardrive box,
# and hand them to the routing engine (INWW-71). Run from the repo root on the server, first
# to set routing up and then monthly (cron). The engine rebuilds its tiles when the file changes.
#   bash scripts/routing/refresh-osm.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
ROOT=$PWD
mkdir -p routing/osm routing/valhalla
BBOX="-121.75,44.75,-113.1,50.55"     # same box as routes/plan.js and the drivable-squares file

docker build -q --network host -t wardrive-osm -f scripts/routing/Dockerfile.osm scripts/routing >/dev/null
docker run --rm --network host -u "$(id -u):$(id -g)" -v "$ROOT/routing/osm:/w" -w /w wardrive-osm sh -c "
  set -e
  for s in washington idaho oregon montana; do
    curl -sfL -o \$s.osm.pbf.new https://download.geofabrik.de/north-america/us/\$s-latest.osm.pbf
    mv \$s.osm.pbf.new \$s.osm.pbf
  done
  osmium merge washington.osm.pbf idaho.osm.pbf oregon.osm.pbf montana.osm.pbf -o merged.osm.pbf --overwrite
  osmium extract --bbox=$BBOX --strategy=smart merged.osm.pbf -o region.osm.pbf --overwrite
  rm -f merged.osm.pbf"
mv routing/osm/region.osm.pbf routing/valhalla/region.osm.pbf
# The engine runs as ROUTING_UID (docker-compose.routing.yml) and writes its tiles here.
[ "$(id -u)" = 0 ] && chown -R "${ROUTING_UID:-59999}:${ROUTING_GID:-59999}" routing/valhalla
echo "road data: $(du -h routing/valhalla/region.osm.pbf | cut -f1), $(date -I)"

# Restart the engine so it rebuilds (only if it is already running; deploy.sh starts it first time).
if docker compose -f docker-compose.yml -f docker-compose.routing.yml ps valhalla --status running 2>/dev/null | grep -q valhalla; then
  docker compose -f docker-compose.yml -f docker-compose.routing.yml restart valhalla
fi
