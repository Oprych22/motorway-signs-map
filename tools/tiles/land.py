"""Make the land of Great Britain and Ireland, with England marked.

Usage:
  land.py <land-polygons-complete-4326.zip> <in.osm.pbf> <out dir>

Writes land.geojsonl. The coast is the OpenStreetMap coastline, so it fits the roads; England is
boundary relation 58447. No point is dropped here: lines are only thinned when the tiles are made.
"""
import json
import math
import os
import sys
from collections import Counter

import shapely
from shapely.geometry import MultiLineString, Polygon, mapping
from shapely.ops import polygonize_full

ENGLAND = 58447
ISLES = (-11.0, 49.8, 1.8, 61.0)  # Great Britain, Ireland, Man, Orkney, Shetland, Scilly
MAX_GAP = 100  # metres
FRANCE = (1.3, 51.05)  # inside that box, east and south of this is France


def in_isles(bounds):
    west, south, east, north = bounds
    inside = west >= ISLES[0] and south >= ISLES[1] and east <= ISLES[2] and north <= ISLES[3]
    return inside and not (west > FRANCE[0] and north < FRANCE[1])


def close_gap(ways):
    """Regional extracts can lack a short way of the boundary. Close one such gap with a straight line."""
    ends = Counter(end for way in ways for end in (tuple(way[0]), tuple(way[-1])))
    loose = [end for end, times in ends.items() if times % 2]
    if len(loose) == 2:
        (x1, y1), (x2, y2) = loose
        metres = 111_195 * math.hypot((x2 - x1) * math.cos(math.radians(y1)), y2 - y1)
        if metres <= MAX_GAP:
            print(f"Closed a gap of {metres:.0f} m in the boundary at {y1}, {x1}")
            return [*ways, loose]
    return ways


def boundary_area(ways):
    """The area inside a boundary given as lines in any order. Refuses one that does not close."""
    ways = close_gap(ways)
    polygons, cuts, dangles, invalid = polygonize_full(MultiLineString(ways))
    if polygons.is_empty or not (cuts.is_empty and dangles.is_empty and invalid.is_empty):
        raise ValueError("The boundary of England does not close; is the OpenStreetMap file whole?")
    return shapely.union_all(list(polygons.geoms))


def split_land(islands, england):
    """(polygon, is it in England) for every piece of land."""
    shapely.prepare(england)
    for island in islands:
        if england.contains(island):
            yield island, True
        elif not england.intersects(island):
            yield island, False
        else:
            for part, inside in ((island & england, True), (island - england, False)):
                for piece in getattr(part, "geoms", [part]):
                    if piece.geom_type == "Polygon" and not piece.is_empty:
                        yield piece, inside


def read_boundary(src, relation_id):
    """The outer ways of a boundary relation, as lists of (lon, lat)."""
    import osmium

    members = set()
    only = osmium.filter.IdFilter([relation_id])
    for r in osmium.FileProcessor(src, osmium.osm.RELATION).with_filter(only):
        members = {m.ref for m in r.members if m.type == "w" and m.role in ("outer", "")}
    ways = {}
    for w in osmium.FileProcessor(src, osmium.osm.WAY).with_filter(osmium.filter.IdFilter(members)):
        ways[w.id] = [n.ref for n in w.nodes]
    print(f"Boundary {relation_id}: {len(ways)} of its {len(members)} ways are in the file")
    at = {}
    needed = osmium.filter.IdFilter({n for nodes in ways.values() for n in nodes})
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(needed):
        at[n.id] = (round(n.lon, 7), round(n.lat, 7))
    return [[at[n] for n in nodes] for nodes in ways.values()]


def read_islands(path):
    import shapefile

    with shapefile.Reader(path) as shapes:
        for shape in shapes.iterShapes(bbox=ISLES):
            if not in_isles(shape.bbox):
                continue
            starts = [*shape.parts, len(shape.points)]
            rings = [[(p[0], p[1]) for p in shape.points[a:b]] for a, b in zip(starts, starts[1:])]
            yield Polygon(rings[0], rings[1:])  # one outer ring each in this data


def main(argv):
    if len(argv) != 4:
        print(__doc__, file=sys.stderr)
        return 2
    england = boundary_area(read_boundary(argv[2], ENGLAND))
    print(f"England boundary: {shapely.get_num_coordinates(england)} points")
    count = {True: 0, False: 0}
    with open(os.path.join(argv[3], "land.geojsonl"), "w") as f:
        for piece, inside in split_land(read_islands(argv[1]), england):
            if not piece.is_valid:
                raise ValueError(f"Bad land polygon near {piece.bounds}")
            count[inside] += 1
            f.write(json.dumps({
                "type": "Feature",
                "properties": {"england": inside},
                "geometry": mapping(piece),
            }, separators=(",", ":")) + "\n")
    print(f"pieces of land: {count[True]} in England, {count[False]} outside")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
