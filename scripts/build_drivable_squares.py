#!/usr/bin/env python3
"""Mark every precision-7 geohash square that a car can reach on a public road.

Input: an OpenStreetMap extract (.osm.pbf) of the area. Output: data/drivable-geohash.json:
  "g6": {"<geohash6>": [paved, unpaved]}: how many of its 32 street-level squares a public road
        crosses (paved = a paved public road; unpaved = only tracks or unpaved roads).
  "populated_no_road": street-level squares with people (data/population-geohash7.json) that no
        public road crosses. Driving can't fill those, so the planner skips them.
The full 2.2 million-square list would cost the server ~150 MB of memory; this is ~2 MB.

Run (needs pyosmium; see INWW-70 in Plane):
  python3 scripts/build_drivable_squares.py region.osm.pbf data/population-geohash7.json data/drivable-geohash.json
"""
import json, math, sys, datetime
import osmium

CENTER = (47.6588, -117.4260)   # Spokane, same as lib/corescope_repeaters.js isWithinArea
RADIUS_MI = 200
STEP_M = 25                     # densify road segments so no 153 m square is skipped

ROADS = {'motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'unclassified', 'residential',
         'motorway_link', 'trunk_link', 'primary_link', 'secondary_link', 'tertiary_link',
         'living_street', 'service', 'road'}
TRACKS = {'track'}
SKIP_SERVICE = {'driveway', 'parking_aisle', 'drive-through', 'emergency_access', 'private'}
NO_ACCESS = {'private', 'no', 'customers', 'delivery', 'agricultural', 'forestry', 'military'}
UNPAVED = {'unpaved', 'gravel', 'dirt', 'ground', 'earth', 'fine_gravel', 'compacted', 'sand',
           'grass', 'mud', 'pebblestone', 'rock'}

B32 = '0123456789bcdefghjkmnpqrstuvwxyz'
def geohash(lat, lon, prec=7):
    lat_r, lon_r, out, bit, ch, even = [-90.0, 90.0], [-180.0, 180.0], [], 0, 0, True
    while len(out) < prec:
        r, v = (lon_r, lon) if even else (lat_r, lat)
        mid = (r[0] + r[1]) / 2
        if v >= mid: ch = ch * 2 + 1; r[0] = mid
        else: ch = ch * 2; r[1] = mid
        even = not even; bit += 1
        if bit == 5: out.append(B32[ch]); bit = 0; ch = 0
    return ''.join(out)

def miles(a, b):
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return 3958.8 * 2 * math.asin(math.sqrt(h))

class Roads(osmium.SimpleHandler):
    def __init__(self):
        super().__init__(); self.cells = {}; self.ways = 0
    def way(self, w):
        t = w.tags; hw = t.get('highway')
        if hw not in ROADS and hw not in TRACKS: return
        if t.get('access') in NO_ACCESS or t.get('motor_vehicle') in NO_ACCESS or t.get('motorcar') in NO_ACCESS: return
        if hw == 'service' and t.get('service') in SKIP_SERVICE: return
        if t.get('area') == 'yes': return
        cls = 2 if (hw in TRACKS or t.get('surface') in UNPAVED) else 1
        try: pts = [(n.lat, n.lon) for n in w.nodes]
        except osmium.InvalidLocationError: return
        self.ways += 1
        for (a, b) in zip(pts, pts[1:]):
            if miles(CENTER, a) > RADIUS_MI + 2: continue
            n = max(1, int(miles(a, b) * 1609.34 / STEP_M))
            for i in range(n + 1):
                f = i / n; lat = a[0] + (b[0] - a[0]) * f; lon = a[1] + (b[1] - a[1]) * f
                g = geohash(lat, lon)
                if self.cells.get(g, 9) > cls: self.cells[g] = cls

src, popf, dst = sys.argv[1], sys.argv[2], sys.argv[3]
h = Roads(); h.apply_file(src, locations=True, idx='flex_mem')
g6 = {}
for g, c in h.cells.items():
    e = g6.setdefault(g[:6], [0, 0]); e[c - 1] += 1
pop = json.load(open(popf))['cells']
no_road = sorted(g for g, v in pop.items() if v[0] >= 10 and g not in h.cells)
json.dump({'source': f'OpenStreetMap ({src.split("/")[-1]}), built {datetime.date.today()}; (c) OpenStreetMap contributors, ODbL',
           'radius_mi': RADIUS_MI, 'g6': dict(sorted(g6.items())), 'populated_no_road': no_road},
          open(dst, 'w'), separators=(',', ':'))
print(f'{h.ways} road ways, {len(h.cells)} drivable squares in {len(g6)} larger squares; '
      f'{len(no_road)} populated squares have no public road')
