import os
import tempfile
import unittest

from extract import extract, oneway_of, select_fixture, split_refs, way_kind

try:
    import osmium
except ImportError:
    osmium = None

SMALL_MAP = """<osm version="0.6">
  <node id="1" version="1" lat="52.0" lon="-1.0"/>
  <node id="2" version="1" lat="52.1" lon="-1.0"><tag k="highway" v="motorway_junction"/><tag k="ref" v=" 7 "/></node>
  <node id="3" version="1" lat="52.2" lon="-1.0"/>
  <node id="4" version="1" lat="53.0" lon="-1.0"><tag k="highway" v="motorway_junction"/><tag k="ref" v="8"/></node>
  <way id="10" version="1"><nd ref="1"/><nd ref="2"/><nd ref="3"/>
    <tag k="highway" v="motorway"/><tag k="ref" v="M1"/><tag k="oneway" v="-1"/></way>
  <way id="11" version="1"><nd ref="1"/><nd ref="3"/>
    <tag k="highway" v="trunk"/><tag k="ref" v="A1(M)"/></way>
  <way id="12" version="1"><nd ref="3"/><nd ref="99"/><tag k="highway" v="motorway_link"/></way>
  <way id="13" version="1"><nd ref="1"/><nd ref="4"/><tag k="highway" v="primary"/></way>
  <node id="20" version="1" lat="52.3" lon="-0.5"/>
  <node id="21" version="1" lat="52.3" lon="-0.4"><tag k="highway" v="motorway_junction"/><tag k="ref" v="12"/></node>
  <node id="22" version="1" lat="52.31" lon="-0.4"/>
  <node id="23" version="1" lat="52.32" lon="-0.4"/>
  <node id="24" version="1" lat="52.33" lon="-0.4"/>
  <node id="25" version="1" lat="52.34" lon="-0.4"/>
  <node id="26" version="1" lat="52.35" lon="-0.4"/>
  <way id="20" version="1"><nd ref="20"/><nd ref="21"/><tag k="highway" v="trunk"/><tag k="ref" v="A14"/><tag k="oneway" v="yes"/></way>
  <way id="21" version="1"><nd ref="22"/><nd ref="23"/><tag k="highway" v="trunk_link"/><tag k="oneway" v="yes"/></way>
  <way id="22" version="1"><nd ref="21"/><nd ref="22"/><tag k="highway" v="trunk_link"/><tag k="oneway" v="yes"/></way>
  <way id="24" version="1"><nd ref="20"/><nd ref="24"/><nd ref="20"/><tag k="highway" v="trunk"/><tag k="junction" v="circular"/></way>
  <way id="25" version="1"><nd ref="23"/><nd ref="25"/><tag k="highway" v="trunk"/></way>
  <way id="23" version="1"><nd ref="25"/><nd ref="26"/><tag k="highway" v="trunk_link"/><tag k="oneway" v="yes"/></way>
</osm>"""


def way(id, kind, refs, nodes):
    return {"id": id, "kind": kind, "refs": refs, "oneway": True, "nodes": nodes}


class Tests(unittest.TestCase):
    def test_split_refs(self):
        self.assertEqual(split_refs("M6;A74(M)"), ["M6", "A74(M)"])
        self.assertEqual(split_refs(None), [])

    def test_way_kind(self):
        self.assertEqual(way_kind({"highway": "motorway"}), "motorway")
        self.assertEqual(way_kind({"highway": "motorway_link"}), "link")
        self.assertEqual(way_kind({"highway": "trunk", "ref": "A404(M)"}), "motorway")
        self.assertIsNone(way_kind({"highway": "trunk", "ref": "A12"}))
        self.assertEqual(way_kind({"highway": "trunk", "ref": "A14"}), "motorway")
        self.assertEqual(way_kind({"highway": "trunk", "ref": "A14;A45"}), "motorway")
        self.assertIsNone(way_kind({"highway": "trunk", "ref": "A140"}))
        self.assertIsNone(way_kind({"highway": "primary", "ref": "A14"}))
        self.assertIsNone(way_kind({"highway": "primary", "ref": "A1(M)"}))

    def test_oneway(self):
        self.assertEqual(oneway_of({}), (True, False))
        self.assertEqual(oneway_of({"oneway": "no"}), (False, False))
        self.assertEqual(oneway_of({"oneway": "-1"}), (True, True))
        # Unlike a motorway, an A road is two-way unless it says so.
        self.assertEqual(oneway_of({"highway": "trunk", "ref": "A14"}), (False, False))
        self.assertEqual(oneway_of({"highway": "trunk", "ref": "A14", "oneway": "yes"}), (True, False))
        self.assertEqual(oneway_of({"highway": "trunk", "ref": "A14", "junction": "roundabout"}), (True, False))
        self.assertEqual(oneway_of({"highway": "trunk", "ref": "A1(M)"}), (True, False))
        self.assertEqual(oneway_of({"highway": "trunk_link"}), (False, False))

    def test_fixture_selection(self):
        data = {
            "osmDate": "d",
            "ways": [
                way(1, "motorway", ["M6"], [1, 2]),
                way(2, "link", [], [2, 3]),      # touches M6
                way(3, "link", [], [3, 4]),      # joined through link 2
                way(4, "link", [], [8, 9]),      # unrelated
                way(5, "motorway", ["M6 Toll"], [10, 11]),
                way(6, "motorway", ["M60"], [12, 13]),
                way(7, "motorway", ["M5", "M42"], [20, 21]),
            ],
            "nodes": {str(n): [0, 0] for n in (1, 2, 3, 4, 8, 9, 10, 11, 12, 13, 20, 21)},
            "junctions": {"2": "1", "9": "2", "21": "3"},
        }
        out = select_fixture(data)
        self.assertEqual([w["id"] for w in out["ways"]], [1, 2, 3, 7])
        self.assertEqual(sorted(out["nodes"], key=int), ["1", "2", "3", "4", "20", "21"])
        self.assertEqual(out["junctions"], {"2": "1", "21": "3"})

    @unittest.skipIf(osmium is None, "osmium is not installed")
    def test_extract(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "small.osm")
            with open(path, "w") as f:
                f.write(SMALL_MAP)
            out, stats = extract(path)
        self.assertEqual(out["ways"], [
            way(10, "motorway", ["M1"], [3, 2, 1]),  # oneway=-1, so turned round
            way(11, "motorway", ["A1(M)"], [1, 3]),
            way(20, "motorway", ["A14"], [20, 21]),
            way(21, "link", [], [22, 23]),  # joined to the A14 through link 22; link 23 is not
            way(22, "link", [], [21, 22]),
            way(24, "link", [], [20, 24, 20]),  # a roundabout on the A14, which has no number of its own
        ])
        self.assertEqual(sorted(out["nodes"], key=int), ["1", "2", "3", "20", "21", "22", "23", "24"])
        self.assertEqual(out["nodes"]["2"], [52.1, -1.0])
        self.assertEqual(out["junctions"], {"2": "7", "21": "12"})  # node 4 is on no motorway
        self.assertEqual(stats, {"numbered": 3, "trunk": 1, "aRoads": 1, "skipped": [(12, "link", "")]})


if __name__ == "__main__":
    unittest.main()
