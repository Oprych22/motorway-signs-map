"""Find which way the traffic runs at every sign.

Usage:
  bearings.py <carriageways.jsonl> <signs pages.json.gz> <out.json>

Writes { "<sign id>": <degrees of travel, 0 is north> }. A sign that matches no carriageway is left out.
"""
import gzip
import json
import re
import sys

import numpy as np

MAX_METRES = 200
MAX_TURN = 100  # degrees between the road and the sign's direction word; roads wind
COMPASS = {"northBound": 0, "eastBound": 90, "southBound": 180, "westBound": 270}
METRES_PER_DEGREE = 111_195


def angle_between(a, b):
    """Degrees between two headings, the short way round. Works on numbers and arrays."""
    return abs((a - b + 180) % 360 - 180)


def road_number(road):
    """National Highways writes A1M for the A1(M), and M600 for the M6 Toll."""
    if road == "M600":
        return "M6 Toll"
    return re.sub(r"^(A\d+)M$", r"\1(M)", road)


def _segments(carriageways):
    """Road number -> array of [lon1, lat1, lon2, lat2], one row per straight piece."""
    rows = {}
    for way in carriageways:
        line = way["line"]
        pieces = [(*a, *b) for a, b in zip(line, line[1:]) if a != b]
        for ref in way["refs"]:
            rows.setdefault(ref, []).extend(pieces)
    return {ref: np.array(pieces, dtype=float) for ref, pieces in rows.items() if pieces}


def _heading(sign, segments):
    """Heading of the nearest piece that fits the sign, or None."""
    # Flat metres around the sign: exact enough over 200 m.
    east = METRES_PER_DEGREE * np.cos(np.radians(sign["lat"]))
    x1, x2 = ((segments[:, i] - sign["lon"]) * east for i in (0, 2))
    y1, y2 = ((segments[:, i] - sign["lat"]) * METRES_PER_DEGREE for i in (1, 3))
    dx, dy = x2 - x1, y2 - y1
    along = np.clip(-(x1 * dx + y1 * dy) / (dx * dx + dy * dy), 0, 1)
    metres = np.hypot(x1 + along * dx, y1 + along * dy)
    headings = np.degrees(np.arctan2(dx, dy)) % 360

    fits = metres <= MAX_METRES
    word = COMPASS.get(sign["direction"])
    if word is not None:
        fits &= angle_between(headings, word) <= MAX_TURN
    if not fits.any():
        return None
    return int(round(float(headings[np.argmin(np.where(fits, metres, np.inf))]))) % 360


def find_headings(signs, carriageways):
    segments = _segments(carriageways)
    out = {}
    for sign in signs:
        pieces = segments.get(road_number(sign["road"]))
        found = None if pieces is None else _heading(sign, pieces)
        if found is not None:
            out[sign["id"]] = found
    return out


def read_signs(path):
    """The fixed facts of every sign in a saved capture, sorted by id."""
    with gzip.open(path) as f:
        pages = json.load(f)
    signs = {}
    for page in pages:
        for record in page["D2Payload"]["vmsControllerStatus"]:
            details = record["vmsStatus"][0]["vmsStatus"]["vmsStatusExtensionG"]
            point = details["vmsLocation"]["locPointLocation"]
            coordinates = point["pointByCoordinates"]["pointCoordinates"]
            position = point["supplementaryPositionalDescription"]
            extra = position.get("supplementaryPositionalDescriptionExtensionG") or {}
            signs[details["externalIdentifier"]] = {
                "id": details["externalIdentifier"],
                "road": position["roadInformation"][0]["roadName"],
                "direction": extra.get("direction") or "",
                "lat": coordinates["latitude"],
                "lon": coordinates["longitude"],
            }
    return [signs[id] for id in sorted(signs)]


def main(argv):
    if len(argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    with open(argv[1]) as f:
        carriageways = [json.loads(row) for row in f]
    signs = read_signs(argv[2])
    out = find_headings(signs, carriageways)
    with open(argv[3], "w") as f:
        f.write(json.dumps(out, indent=0) + "\n")
    print(f"{len(out)} of {len(signs)} signs have a heading ({len(out) / len(signs):.1%})")
    for sign in signs:
        if sign["id"] not in out:
            print(f"  none: {sign['id']} on {sign['road']} {sign['direction']}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
