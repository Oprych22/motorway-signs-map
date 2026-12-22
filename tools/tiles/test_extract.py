import json
import os
import tempfile
import unittest

from extract import clean_ref, extract, first_zoom, is_oneway, join_ways, road_kind

SMALL_MAP = """<osm version="0.6">
  <node id="1" version="1" lat="52.0" lon="-1.0"/>
  <node id="2" version="1" lat="52.1" lon="-1.0"><tag k="highway" v="motorway_junction"/><tag k="ref" v=" 7 "/></node>
  <node id="3" version="1" lat="52.2" lon="-1.0"/>
  <node id="4" version="1" lat="53.0" lon="-1.0"><tag k="highway" v="motorway_junction"/><tag k="ref" v="8"/></node>
  <node id="5" version="1" lat="52.3" lon="-1.0"/>
  <node id="6" version="1" lat="52.4" lon="-1.0"><tag k="place" v="town"/><tag k="name" v="Anytown"/></node>
  <node id="7" version="1" lat="52.5" lon="-1.0"><tag k="place" v="village"/><tag k="name" v="Little"/></node>
  <node id="8" version="1" lat="52.5" lon="-1.1"><tag k="place" v="city"/><tag k="name" v="Big"/></node>
  <node id="9" version="1" lat="52.1" lon="-1.0"><tag k="highway" v="motorway_junction"/></node>
  <way id="10" version="1"><nd ref="3"/><nd ref="2"/><nd ref="1"/>
    <tag k="highway" v="motorway"/><tag k="ref" v="M1"/><tag k="oneway" v="-1"/></way>
  <way id="11" version="1"><nd ref="3"/><nd ref="5"/><tag k="highway" v="motorway"/><tag k="ref" v="M1"/></way>
  <way id="12" version="1"><nd ref="3"/><nd ref="99"/><tag k="highway" v="motorway_link"/></way>
  <way id="13" version="1"><nd ref="1"/><nd ref="5"/><tag k="highway" v="primary"/><tag k="ref" v="A5"/></way>
  <way id="14" version="1"><nd ref="1"/><nd ref="5"/><tag k="highway" v="residential"/></way>
  <way id="15" version="1"><nd ref="2"/><nd ref="5"/><tag k="highway" v="motorway_link"/></way>
  <way id="16" version="1"><nd ref="4"/><nd ref="5"/><tag k="highway" v="secondary"/><tag k="ref" v="B1"/><tag k="oneway" v="yes"/></way>
</osm>"""


def way(nodes, oneway=True, **key):
    return {"k": "motorway", "link": False, "ref": "M1", "oneway": oneway, "nodes": nodes, **key}


def line(*ids):
    """Nodes in a straight row, one step east of each other."""
    return {i: (i / 100, 52.0) for i in ids}


class Tags(unittest.TestCase):
    def test_road_kind(self):
        self.assertEqual(road_kind({"highway": "motorway"}), ("motorway", False))
        self.assertEqual(road_kind({"highway": "motorway_link"}), ("motorway", True))
        self.assertEqual(road_kind({"highway": "trunk", "ref": "A12"}), ("trunk", False))
        self.assertEqual(road_kind({"highway": "trunk", "ref": "A1(M)"}), ("motorway", False))
        self.assertEqual(road_kind({"highway": "trunk_link"}), ("trunk", True))
        self.assertEqual(road_kind({"highway": "primary", "ref": "A1(M)"}), ("primary", False))
        self.assertEqual(road_kind({"highway": "primary_link"}), ("primary", True))
        self.assertEqual(road_kind({"highway": "secondary"}), ("secondary", False))
        self.assertIsNone(road_kind({"highway": "tertiary"}))
        self.assertIsNone(road_kind({}))

    def test_clean_ref(self):
        self.assertEqual(clean_ref("M6 ; A74(M)"), "M6;A74(M)")
        self.assertEqual(clean_ref(None), "")

    def test_oneway(self):
        self.assertEqual(is_oneway({"highway": "motorway"}), (True, False))
        self.assertEqual(is_oneway({"highway": "motorway_link"}), (True, False))
        self.assertEqual(is_oneway({"highway": "motorway", "oneway": "no"}), (False, False))
        self.assertEqual(is_oneway({"highway": "motorway", "oneway": "-1"}), (True, True))
        self.assertEqual(is_oneway({"highway": "trunk", "ref": "A1(M)"}), (True, False))
        self.assertEqual(is_oneway({"highway": "trunk", "ref": "A12"}), (False, False))
        self.assertEqual(is_oneway({"highway": "trunk", "oneway": "yes"}), (True, False))
        self.assertEqual(is_oneway({"highway": "primary", "junction": "roundabout"}), (True, False))

    def test_first_zoom(self):
        self.assertEqual([first_zoom(k, False) for k in ("motorway", "trunk", "primary", "secondary")], [4, 6, 8, 11])
        self.assertEqual([first_zoom(k, True) for k in ("motorway", "trunk", "primary", "secondary")], [10, 10, 10, 11])


class Joining(unittest.TestCase):
    def test_joins_ways_end_to_end(self):
        out = join_ways([way([3, 4]), way([1, 2, 3]), way([4, 5])], line(1, 2, 3, 4, 5))
        self.assertEqual([w["nodes"] for w in out], [[1, 2, 3, 4, 5]])

    def test_keeps_different_roads_apart(self):
        out = join_ways([way([1, 2]), way([2, 3], ref="M2"), way([3, 4], link=True)], line(1, 2, 3, 4))
        self.assertEqual(sorted(w["nodes"] for w in out), [[1, 2], [2, 3], [3, 4]])

    def test_never_joins_against_the_traffic(self):
        out = join_ways([way([1, 2]), way([3, 2])], line(1, 2, 3))
        self.assertEqual(sorted(w["nodes"] for w in out), [[1, 2], [3, 2]])

    def test_turns_two_way_roads_round_to_join_them(self):
        out = join_ways([way([1, 2], oneway=False), way([3, 2], oneway=False)], line(1, 2, 3))
        self.assertEqual(len(out), 1)
        self.assertIn(out[0]["nodes"], ([1, 2, 3], [3, 2, 1]))

    def test_goes_straight_on_where_a_road_forks(self):
        nodes = {**line(1, 2, 3), 9: (0.021, 52.01)}
        out = join_ways([way([1, 2]), way([2, 9]), way([2, 3])], nodes)
        self.assertEqual(sorted(w["nodes"] for w in out), [[1, 2, 3], [2, 9]])

    def test_does_not_double_back(self):
        # Two carriageways that meet where a dual road ends.
        nodes = {1: (0.0, 52.0), 2: (0.01, 52.0), 3: (0.0, 52.0001)}
        out = join_ways([way([1, 2]), way([2, 3])], nodes)
        self.assertEqual(len(out), 2)

    def test_closes_a_ring_once(self):
        nodes = {1: (0.0, 52.0), 2: (0.01, 52.0), 3: (0.015, 52.005), 4: (0.01, 52.01), 5: (0.0, 52.01), 6: (-0.005, 52.005)}
        out = join_ways([way([1, 2, 3, 4]), way([4, 5, 6, 1])], nodes)
        self.assertEqual(len(out), 1)
        ring = out[0]["nodes"]
        self.assertEqual(ring[0], ring[-1])
        self.assertEqual(len(ring), 7)

    def test_loses_no_segment(self):
        ways = [way([1, 2]), way([2, 3]), way([2, 4]), way([4, 1]), way([5, 2])]
        nodes = {1: (0, 52), 2: (0.01, 52), 3: (0.02, 52), 4: (0.01, 52.01), 5: (0.01, 51.99)}
        pairs = lambda ws: sorted(p for w in ws for p in zip(w["nodes"], w["nodes"][1:]))
        self.assertEqual(pairs(join_ways(ways, nodes)), pairs(ways))


class Extract(unittest.TestCase):
    def test_extract(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "small.osm")
            with open(path, "w") as f:
                f.write(SMALL_MAP)
            stats = extract(path, folder)

            def read(name):
                with open(os.path.join(folder, name)) as f:
                    return [json.loads(row) for row in f]

            roads = read("roads.geojsonl")
            by_kind = {(f["properties"]["k"], f["properties"]["link"]): f for f in roads}
            self.assertEqual(len(roads), 4)
            m1 = by_kind["motorway", False]
            # oneway=-1 turned round, then joined to the next way; every point kept
            self.assertEqual(m1["geometry"]["coordinates"], [[-1.0, 52.0], [-1.0, 52.1], [-1.0, 52.2], [-1.0, 52.3]])
            self.assertEqual(m1["properties"], {"k": "motorway", "link": False, "ref": "M1"})
            self.assertEqual(m1["tippecanoe"], {"minzoom": 4})
            self.assertEqual(by_kind["motorway", True]["properties"], {"k": "motorway", "link": True})
            self.assertEqual(by_kind["motorway", True]["tippecanoe"], {"minzoom": 10})
            self.assertEqual(by_kind["primary", False]["tippecanoe"], {"minzoom": 8})

            self.assertEqual(by_kind["secondary", False]["properties"], {"k": "secondary", "link": False, "ref": "B1"})
            self.assertEqual(by_kind["secondary", False]["tippecanoe"], {"minzoom": 11})

            # 8 is only on a B road, which has no junctions; 9 has no number
            junctions = read("junctions.geojsonl")
            self.assertEqual([f["properties"] for f in junctions], [{"ref": "7", "road": "M1"}])
            self.assertEqual(junctions[0]["geometry"]["coordinates"], [-1.0, 52.1])
            self.assertEqual(junctions[0]["tippecanoe"], {"minzoom": 9})

            places = read("places.geojsonl")
            self.assertEqual([(f["properties"], f["tippecanoe"]["minzoom"]) for f in places],
                             [({"name": "Anytown", "k": "town"}, 9), ({"name": "Big", "k": "city"}, 5)])

            # The two-way primary and the unnumbered link are no use for headings, and no sign stands on the B road.
            self.assertEqual(read("carriageways.jsonl"), [
                {"refs": ["M1"], "line": [[-1.0, 52.0], [-1.0, 52.1], [-1.0, 52.2]]},
                {"refs": ["M1"], "line": [[-1.0, 52.2], [-1.0, 52.3]]},
            ])
        self.assertEqual(stats["skipped"], [12])


if __name__ == "__main__":
    unittest.main()
