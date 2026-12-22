"""One point for every junction number, for the page.

Usage:
  junctions.py <junctions.geojsonl> <out.json>

OpenStreetMap marks a junction once for each direction, where the slip road leaves, often more than
a kilometre apart. The page would show the number twice, so this puts it once, in the middle.
"""
import json
import sys

import numpy as np

SAME_JUNCTION = 3600  # metres between two points of one junction; the widest real one is 3.5 km
SAME_PLACE = 400  # metres within which another road's point with the same number is a repeat
METRES_PER_DEGREE = 111_195


def _metres(a, b):
    east = (a[0] - b[0]) * np.cos(np.radians(a[1]))
    return float(np.hypot(east, a[1] - b[1])) * METRES_PER_DEGREE


def _groups(points):
    """Points chained together by steps of at most SAME_JUNCTION."""
    groups = []
    for point in points:
        near = [g for g in groups if any(_metres(point, p) <= SAME_JUNCTION for p in g)]
        groups = [g for g in groups if g not in near] + [[point, *(p for g in near for p in g)]]
    return groups


def merge(points):
    """[(ref, road, lon, lat)] -> the same, once per junction, sorted."""
    roads = {}
    for ref, road, lon, lat in points:
        for one in ref.split(";"):
            roads.setdefault((one.strip(), road), []).append((lon, lat))
    found = []
    # Motorways first, roads without a number last, so the repeat that goes is the lesser road's.
    for ref, road in sorted(roads, key=lambda key: (not key[1].startswith("M"), not key[1], key)):
        for group in _groups(roads[ref, road]):
            lon, lat = (round(float(v), 5) for v in np.mean(group, axis=0))
            if not any(ref == r and _metres((lon, lat), (x, y)) <= SAME_PLACE for r, _, x, y in found):
                found.append((ref, road, lon, lat))
    return sorted(found)


def main(argv):
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    points = []
    with open(argv[1]) as f:
        for row in f:
            feature = json.loads(row)
            points.append((feature["properties"]["ref"], feature["properties"].get("road", ""), *feature["geometry"]["coordinates"]))
    merged = merge(points)
    rows = [
        json.dumps({"type": "Feature", "properties": {"ref": ref}, "geometry": {"type": "Point", "coordinates": [lon, lat]}})
        for ref, _, lon, lat in merged
    ]
    with open(argv[2], "w") as f:
        f.write('{"type": "FeatureCollection", "features": [\n' + ",\n".join(rows) + "\n]}\n")
    print(f"{len(points)} points, {len(merged)} junction numbers")


if __name__ == "__main__":
    sys.exit(main(sys.argv))
