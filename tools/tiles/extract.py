"""Turn an OpenStreetMap file into the roads, junctions and places of the map.

Usage:
  extract.py <in.osm.pbf> <out dir>

Writes roads.geojsonl, junctions.geojsonl, places.geojsonl, carriageways.jsonl (for bearings.py)
and source.json. Every point of every road is kept: lines are only thinned when the tiles are made.
"""
import json
import math
import os
import sys

FIRST_ZOOM = {"motorway": 4, "trunk": 6, "primary": 8, "secondary": 11}
BACKGROUND = "secondary"  # B roads: only drawn, as they have no signs and no numbered junctions
LINK_ZOOM = 10
JUNCTION_ZOOM = 9
PLACE_ZOOM = {"city": 5, "town": 9}
MAX_TURN = 90  # degrees; a sharper turn is where two carriageways meet, not one road going on


def clean_ref(value):
    """'M6 ; A74(M)' -> 'M6;A74(M)'. A missing ref gives ''."""
    return ";".join(r.strip() for r in (value or "").split(";") if r.strip())


def road_kind(tags):
    """(kind, is it a slip road), or None when the way is not drawn."""
    highway = tags.get("highway") or ""
    kind = highway.removesuffix("_link")
    if kind not in FIRST_ZOOM:
        return None
    # Some motorways (A(M) roads) are tagged trunk; the "(M)" in the ref gives them away.
    if highway == "trunk" and "(M)" in (tags.get("ref") or ""):
        kind = "motorway"
    return kind, highway.endswith("_link")


def is_oneway(tags):
    """(one-way, reversed). Motorways and roundabouts are one-way without saying so."""
    value = (tags.get("oneway") or "").lower()
    if value in ("-1", "reverse"):
        return True, True
    if value in ("no", "false", "0"):
        return False, False
    kind = road_kind(tags)
    implied = (kind is not None and kind[0] == "motorway") or tags.get("junction") in ("roundabout", "circular")
    return value in ("yes", "true", "1") or implied, False


def first_zoom(kind, link):
    return max(LINK_ZOOM, FIRST_ZOOM[kind]) if link else FIRST_ZOOM[kind]


def heading(a, b):
    """Degrees from a to b, both (lon, lat); 0 is north."""
    east = (b[0] - a[0]) * math.cos(math.radians((a[1] + b[1]) / 2))
    return math.degrees(math.atan2(east, b[1] - a[1])) % 360


def join_ways(ways, locations):
    """Join ways with the same properties end to end, without adding, moving or dropping a point.

    OpenStreetMap cuts a road into many short ways. Where several could follow, the straightest does.
    One-way roads are only joined in the direction of travel.
    """
    groups = {}
    for way in ways:
        groups.setdefault((way["k"], way["link"], way["ref"], way["oneway"]), []).append(way)
    out = []
    for (kind, link, ref, oneway), group in groups.items():
        lines = [way["nodes"] for way in group]
        for nodes in _join(lines, oneway, locations):
            out.append({"k": kind, "link": link, "ref": ref, "oneway": oneway, "nodes": nodes})
    return out


def _join(lines, oneway, locations):
    ends = {}  # node -> [(line, 0 for its start or 1 for its end)]
    for i, nodes in enumerate(lines):
        if nodes[0] == nodes[-1]:
            continue  # already a ring
        ends.setdefault(nodes[0], []).append((i, 0))
        ends.setdefault(nodes[-1], []).append((i, 1))

    def away(i, end):
        """Heading from the end of a line back along it."""
        nodes = lines[i] if end == 0 else lines[i][::-1]
        return heading(locations[nodes[0]], locations[nodes[1]])

    partner = {}
    for here in ends.values():
        pairs = []
        for n, a in enumerate(here):
            for b in here[n + 1:]:
                if a[0] == b[0] or (oneway and a[1] == b[1]):
                    continue
                turn = abs((away(*a) - away(*b)) % 360 - 180)
                if turn < MAX_TURN:
                    pairs.append((turn, a, b))
        for _, a, b in sorted(pairs):
            if a not in partner and b not in partner:
                partner[a] = b
                partner[b] = a

    used = set()

    def walk(i, start):
        """Follow the partners from one end of a line to the last line of the chain."""
        nodes = []
        while i not in used:
            used.add(i)
            part = lines[i] if start == 0 else lines[i][::-1]
            nodes.extend(part[1:] if nodes else part)
            following = partner.get((i, 1 - start))
            if following is None:
                break
            i, start = following
        return nodes

    # Chains with a loose end first, from that end; one-way ones only from their start.
    for i in range(len(lines)):
        for start in (0,) if oneway else (0, 1):
            if i not in used and (i, start) not in partner:
                yield walk(i, start)
    for i in range(len(lines)):  # only rings are left
        if i not in used:
            yield walk(i, 0)


def _feature(kind, coordinates, properties, minzoom):
    return {
        "type": "Feature",
        "tippecanoe": {"minzoom": minzoom},
        "properties": properties,
        "geometry": {"type": kind, "coordinates": coordinates},
    }


def _write(path, rows):
    with open(path, "w", encoding="utf-8") as f:
        for row in rows:
            f.write(json.dumps(row, separators=(",", ":"), ensure_ascii=False) + "\n")


def extract(src, out_dir):
    import osmium

    reader = osmium.io.Reader(src)
    stamp = reader.header().get("osmosis_replication_timestamp") or ""
    reader.close()

    # Ways first, then only the nodes they use: the whole node table would take gigabytes.
    ways = []
    wanted = osmium.filter.KeyFilter("highway")
    for w in osmium.FileProcessor(src, osmium.osm.WAY).with_filter(wanted):
        kind = road_kind(w.tags)
        if kind is None or len(w.nodes) < 2:
            continue
        oneway, flip = is_oneway(w.tags)
        nodes = [n.ref for n in w.nodes]
        if flip:
            nodes.reverse()
        ways.append({"id": w.id, "k": kind[0], "link": kind[1], "ref": clean_ref(w.tags.get("ref")),
                     "oneway": oneway, "nodes": nodes})

    locations = {}
    needed = osmium.filter.IdFilter({n for way in ways for n in way["nodes"]})
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(needed):
        locations[n.id] = (round(n.lon, 7), round(n.lat, 7))

    # A way with a node outside the file cannot be drawn properly: leave it out, and say so.
    skipped = [way["id"] for way in ways if any(n not in locations for n in way["nodes"])]
    ways = [way for way in ways if way["id"] not in set(skipped)]

    road_at = {}  # node -> the road whose junctions it can carry; motorways win
    for way in sorted(ways, key=lambda way: FIRST_ZOOM[way["k"]]):
        if not way["link"] and way["k"] != BACKGROUND:
            for n in way["nodes"]:
                road_at.setdefault(n, way["ref"])

    junctions, places = [], []
    off_road = 0
    wanted = osmium.filter.KeyFilter("highway", "place")
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(wanted):
        at = [round(n.lon, 7), round(n.lat, 7)]
        ref = clean_ref(n.tags.get("ref"))
        if n.tags.get("highway") == "motorway_junction" and ref:
            if n.id in road_at:
                junctions.append(_feature("Point", at, {"ref": ref, "road": road_at[n.id]}, JUNCTION_ZOOM))
            else:
                off_road += 1
        place, name = n.tags.get("place"), n.tags.get("name")
        if place in PLACE_ZOOM and name:
            places.append(_feature("Point", at, {"name": name, "k": place}, PLACE_ZOOM[place]))

    def roads():
        for way in join_ways(ways, locations):
            properties = {"k": way["k"], "link": way["link"]}
            if way["ref"]:
                properties["ref"] = way["ref"]
            yield _feature("LineString", [locations[n] for n in way["nodes"]], properties,
                           first_zoom(way["k"], way["link"]))

    def carriageways():
        for way in ways:
            if way["oneway"] and way["ref"] and way["k"] != BACKGROUND:
                yield {"refs": way["ref"].split(";"), "line": [locations[n] for n in way["nodes"]]}

    _write(os.path.join(out_dir, "roads.geojsonl"), roads())
    _write(os.path.join(out_dir, "junctions.geojsonl"), junctions)
    _write(os.path.join(out_dir, "places.geojsonl"), places)
    _write(os.path.join(out_dir, "carriageways.jsonl"), carriageways())
    with open(os.path.join(out_dir, "source.json"), "w") as f:
        json.dump({"osmDate": stamp}, f)
    return {"osmDate": stamp, "ways": len(ways), "nodes": len(locations), "junctions": len(junctions),
            "junctions on no main road": off_road, "places": len(places), "skipped": skipped}


def main(argv):
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    os.makedirs(argv[2], exist_ok=True)
    for name, value in extract(argv[1], argv[2]).items():
        print(f"{name}: {value}")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
