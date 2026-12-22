"""Turn an England OpenStreetMap file into motorway ways, links and numbered junctions.

Usage:
  extract.py <in.osm.pbf> <out.json>
  extract.py --fixture <full-extract.json> <out.json.gz>   (small test file, see README)
"""
import gzip
import json
import sys

# A roads with junction numbers like a motorway's, which their signs use. The same list is in src/network/place.ts.
NUMBERED_A_ROADS = {"A14"}

FIXTURE_REFS = {"M5", "M6", "M50"}


def split_refs(value):
    """'M6;A74(M)' -> ['M6', 'A74(M)']. Missing ref gives an empty list."""
    return [r.strip() for r in (value or "").split(";") if r.strip()]


def way_kind(tags):
    """'motorway', 'link' or None when the way is not wanted."""
    highway = tags.get("highway")
    if highway == "motorway":
        return "motorway"
    if highway == "motorway_link":
        return "link"
    # Some motorways (A(M) roads) are tagged trunk; the "(M)" in the ref gives them away.
    if highway == "trunk" and "(M)" in (tags.get("ref") or ""):
        return "motorway"
    if is_numbered_a_road(tags):
        return "motorway"
    return None


def is_numbered_a_road(tags):
    """An A road that is treated as a motorway; not where it shares road with an A(M)."""
    ref = tags.get("ref") or ""
    return tags.get("highway") == "trunk" and "(M)" not in ref and bool(NUMBERED_A_ROADS.intersection(split_refs(ref)))


def joins_a_road(tags):
    """A slip road of an A road, or a roundabout on one: those have no road number, as at the A14's J60 and J62."""
    highway = tags.get("highway")
    return highway == "trunk_link" or (highway == "trunk" and not tags.get("ref") and is_ring(tags))


def is_ring(tags):
    return tags.get("junction") in ("roundabout", "circular")


def oneway_of(tags):
    """Returns (oneway, reversed). Motorways and their links are one-way unless oneway=no, A roads and
    theirs only when tagged so, or on a roundabout.
    reversed is True for oneway=-1, so the caller flips the nodes."""
    value = (tags.get("oneway") or "").lower()
    if value in ("no", "false", "0"):
        return False, False
    if value in ("-1", "reverse"):
        return True, True
    if joins_a_road(tags) or is_numbered_a_road(tags):
        return value in ("yes", "true", "1") or is_ring(tags), False
    return True, False


def select_fixture(data, refs=FIXTURE_REFS):
    """Ways whose ref is exactly one of refs, plus every link joined to them,
    directly or through other links, so interchanges can be tested."""
    ways = data["ways"]
    kept = [w for w in ways if w["kind"] == "motorway" and refs.intersection(w["refs"])]
    kept_ids = {w["id"] for w in kept}
    used = {n for w in kept for n in w["nodes"]}
    links = [w for w in ways if w["kind"] == "link"]
    grew = True
    while grew:
        grew = False
        for w in links:
            if w["id"] not in kept_ids and used.intersection(w["nodes"]):
                kept.append(w)
                kept_ids.add(w["id"])
                used.update(w["nodes"])
                grew = True
    kept = [w for w in ways if w["id"] in kept_ids]  # keep original order
    return {
        "osmDate": data["osmDate"],
        "ways": kept,
        "nodes": {str(n): data["nodes"][str(n)] for n in sorted(used)},
        "junctions": {n: r for n, r in data["junctions"].items() if int(n) in used},
    }


def joined_links(links, used):
    """Those of `links` that join the nodes in `used`, directly or through one another."""
    at = {}
    for link in links:
        for n in link["nodes"]:
            at.setdefault(n, []).append(link)
    kept, todo = {}, list(used)
    while todo:
        for link in at.get(todo.pop(), ()):
            if link["id"] not in kept:
                kept[link["id"]] = link
                todo.extend(link["nodes"])
    return kept


def extract(src):
    import osmium  # imported here so the pure functions work without osmium

    reader = osmium.io.Reader(src)
    stamp = reader.header().get("osmosis_replication_timestamp") or ""
    reader.close()

    # Ways first, then only the nodes they use: the whole node table would take gigabytes.
    ways, a_road_links, trunk, a_nodes, a_roads = [], [], 0, set(), 0
    for w in osmium.FileProcessor(src, osmium.osm.WAY).with_filter(osmium.filter.KeyFilter("highway")):
        kind = way_kind(w.tags)
        is_a_link = joins_a_road(w.tags)
        if kind is None and not is_a_link:
            continue
        oneway, flip = oneway_of(w.tags)
        nodes = [n.ref for n in w.nodes]
        if flip:
            nodes.reverse()
        way = {"id": w.id, "kind": kind or "link", "refs": split_refs(w.tags.get("ref")), "oneway": oneway, "nodes": nodes}
        if is_a_link:
            a_road_links.append(way)
            continue
        ways.append(way)
        if is_numbered_a_road(w.tags):
            a_roads += 1
            # "A14;A45" is only the A14 here: the A45 is not one of ours.
            way["refs"] = [ref for ref in way["refs"] if ref in NUMBERED_A_ROADS]
            a_nodes.update(nodes)
        elif w.tags.get("highway") == "trunk":
            trunk += 1
    kept = joined_links(a_road_links, a_nodes)
    ways = sorted(ways + list(kept.values()), key=lambda way: way["id"])

    nodes, junctions, numbered = {}, {}, 0
    wanted = {n for way in ways for n in way["nodes"]}
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(osmium.filter.IdFilter(wanted)):
        nodes[n.id] = [round(n.lat, 6), round(n.lon, 6)]
    for n in osmium.FileProcessor(src, osmium.osm.NODE).with_filter(osmium.filter.KeyFilter("highway")):
        if n.tags.get("highway") == "motorway_junction" and n.tags.get("ref"):
            numbered += 1
            junctions[n.id] = n.tags.get("ref").strip()

    # A node outside the file: skip the way rather than guess, but say so.
    skipped = [(way["id"], way["kind"], ";".join(way["refs"])) for way in ways if any(n not in nodes for n in way["nodes"])]
    lost = {id for id, _, _ in skipped}
    ways = [way for way in ways if way["id"] not in lost]
    used = {n for way in ways for n in way["nodes"]}
    return {
        "osmDate": stamp,
        "ways": ways,
        "nodes": {str(n): at for n, at in nodes.items() if n in used},
        "junctions": {str(n): ref for n, ref in junctions.items() if n in used},
    }, {"numbered": numbered, "trunk": trunk, "aRoads": a_roads, "skipped": skipped}


def main(argv):
    if len(argv) == 4 and argv[1] == "--fixture":
        with open(argv[2]) as f:
            out = select_fixture(json.load(f))
        # mtime 0 so the same input always gives the same bytes
        with open(argv[3], "wb") as raw, gzip.GzipFile(fileobj=raw, mode="wb", mtime=0, filename="") as gz:
            gz.write(json.dumps(out, separators=(",", ":")).encode())
        print(f"fixture: {len(out['ways'])} ways, {len(out['nodes'])} nodes, {len(out['junctions'])} junctions")
        return 0
    if len(argv) != 3:
        print(__doc__, file=sys.stderr)
        return 2
    out, stats = extract(argv[1])
    with open(argv[2], "w") as f:
        json.dump(out, f, separators=(",", ":"))
    ways = out["ways"]
    mway = [w for w in ways if w["kind"] == "motorway"]
    print(f"osmDate: {out['osmDate'] or '(none in header)'}")
    print(f"motorway ways (highway=motorway): {len(mway) - stats['trunk'] - stats['aRoads']}")
    print(f"trunk (M) ways, kind motorway: {stats['trunk']}")
    print(f"A road ways with junction numbers, kind motorway: {stats['aRoads']}")
    print(f"link ways: {len(ways) - len(mway)}")
    print(f"nodes: {len(out['nodes'])}")
    print(f"numbered junctions on kept ways: {len(out['junctions'])}")
    print(f"numbered junction nodes in file: {stats['numbered']}")
    print(f"skipped ways (a node missing from the file): {len(stats['skipped'])}")
    for way_id, kind, ref in stats["skipped"]:
        print(f"  way {way_id} ({kind}, ref {ref or 'none'})")
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
