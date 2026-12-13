#!/usr/bin/env python3
"""Daily health check of the route planner's engine, reported to the NOC (check "wardrive-routing").

- crit: /api/plan/status says the routing engine isn't answering, or the site is down.
- warn: the road data is older than 45 days (the monthly refresh-osm.sh cron isn't working).
The NOC hub raises "overdue" if this stops reporting, so a dead cron can't look healthy.

Runs on vps004 from root's crontab (see ROUTE_PLANNER.md). Token: /etc/wardrive/noc-check-token
(root-only; its sha256 is in lab001's noc-hub check_tokens.json).
  python3 scripts/routing/check-routing.py [--emit-only]
"""
import json, os, sys, time, urllib.request
from pathlib import Path

SITE = os.environ.get("WARDRIVE_URL", "https://wardrive.inwmesh.org")
NOC_URL = os.environ.get("NOC_CHECK_URL", "https://noc.lcnb.cc/hub/api/check-report")
TOKEN_FILE = Path(os.environ.get("NOC_CHECK_TOKEN_FILE", "/etc/wardrive/noc-check-token"))
ROAD_DATA = Path(__file__).resolve().parents[2] / "routing" / "valhalla" / "region.osm.pbf"
MAX_AGE_DAYS = 45
UA = "inwmesh-wardrive-routing-check/1.0"


def status():
    req = urllib.request.Request(f"{SITE}/api/plan/status", headers={"User-Agent": UA})
    try:
        with urllib.request.urlopen(req, timeout=20) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        try:
            return e.code, json.loads(e.read())
        except Exception:
            return e.code, {}
    except Exception as e:
        return None, {"error": str(e)}


def main():
    problems, notes = [], []
    code, s = status()
    if code is None:
        problems.append(("crit", f"wardrive site not reachable: {s.get('error')}"))
    elif not s.get("configured"):
        problems.append(("crit", "routing is not configured on the site (VALHALLA_URL missing)"))
    elif not s.get("routing"):
        problems.append(("crit", f"routing engine not answering (HTTP {code}); check container meshwar-map-valhalla-1"))
    else:
        notes.append("routing engine answering")

    if ROAD_DATA.exists():
        age = (time.time() - ROAD_DATA.stat().st_mtime) / 86400
        msg = f"road data {age:.0f} days old ({ROAD_DATA.stat().st_size / 1e6:.0f} MB)"
        if age > MAX_AGE_DAYS:
            problems.append(("warn", f"{msg}: the monthly refresh-osm.sh cron isn't working"))
        else:
            notes.append(msg)
    else:
        problems.append(("crit", f"road data missing: {ROAD_DATA}"))

    crit = [m for lvl, m in problems if lvl == "crit"]
    warn = [m for lvl, m in problems if lvl == "warn"]
    status_, summary = ("crit", crit[0]) if crit else ("warn", warn[0]) if warn else ("ok", "Routing engine up, road data current")
    body = "\n".join([f"! {m}" for m in crit] + [f"- {m}" for m in warn] + [f"  {n}" for n in notes])

    if "--emit-only" in sys.argv:
        print(f"[{status_}] {summary}\n{body}")
        return
    try:
        req = urllib.request.Request(NOC_URL, method="POST",
            data=json.dumps({"status": status_, "summary": summary[:200], "body": body}).encode(),
            headers={"Authorization": f"Bearer {TOKEN_FILE.read_text().strip()}",
                     "Content-Type": "application/json", "User-Agent": UA})
        with urllib.request.urlopen(req, timeout=30) as r:
            r.read()
        print(f"reported {status_}: {summary}")
    except Exception as e:
        print(f"report to {NOC_URL} failed: {e}\n{body}", file=sys.stderr)
        sys.exit(1)


if __name__ == "__main__":
    main()
