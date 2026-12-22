import unittest

from bearings import angle_between, find_headings, road_number


def sign(id, lat, lon, road="M1", direction="northBound"):
    return {"id": id, "road": road, "direction": direction, "lat": lat, "lon": lon}


# A short dual carriageway: north on the west side, south about 27 m to the east.
NORTH = {"refs": ["M1"], "line": [[-1.0, 52.0], [-1.0, 52.02]]}
SOUTH = {"refs": ["M1"], "line": [[-0.9996, 52.02], [-0.9996, 52.0]]}


class Bearings(unittest.TestCase):
    def test_angle_between_goes_the_short_way_round(self):
        self.assertEqual(angle_between(350, 10), 20)
        self.assertEqual(angle_between(10, 350), 20)
        self.assertEqual(angle_between(0, 180), 180)
        self.assertEqual(angle_between(0, 360), 0)

    def test_road_number(self):
        self.assertEqual(road_number("A1M"), "A1(M)")
        self.assertEqual(road_number("A1(M)"), "A1(M)")
        self.assertEqual(road_number("M6"), "M6")
        self.assertEqual(road_number("A14"), "A14")
        self.assertEqual(road_number("M600"), "M6 Toll")

    def test_heading_of_the_nearest_carriageway(self):
        self.assertEqual(find_headings([sign("a", 52.01, -1.0001)], [NORTH, SOUTH]), {"a": 0})

    def test_direction_word_beats_distance(self):
        # Drawn right on the southbound side, but it is a northbound sign.
        self.assertEqual(find_headings([sign("a", 52.01, -0.9996)], [NORTH, SOUTH]), {"a": 0})
        self.assertEqual(find_headings([sign("b", 52.01, -1.0, direction="southBound")], [NORTH, SOUTH]), {"b": 180})

    def test_headings_either_side_of_north(self):
        # About 350 and 10 degrees; both are northbound.
        west = {"refs": ["M1"], "line": [[-1.0, 52.0], [-1.00573, 52.02]]}
        east = {"refs": ["M1"], "line": [[-1.0, 52.0], [-0.99427, 52.02]]}
        self.assertEqual(find_headings([sign("a", 52.01, -1.0029)], [west]), {"a": 350})
        self.assertEqual(find_headings([sign("a", 52.01, -0.9971)], [east]), {"a": 10})

    def test_westbound_matches_up_to_100_degrees_away(self):
        # 270 to 8 is 98 degrees, 270 to 12 is 102.
        near = {"refs": ["M1"], "line": [[-1.0, 52.0], [-0.99544, 52.02]]}
        far = {"refs": ["M1"], "line": [[-1.0, 52.0], [-0.9931, 52.02]]}
        self.assertEqual(find_headings([sign("a", 52.01, -0.99772, direction="westBound")], [near]), {"a": 8})
        self.assertEqual(find_headings([sign("a", 52.01, -0.99655, direction="westBound")], [far]), {})

    def test_clockwise_takes_the_nearest(self):
        self.assertEqual(find_headings([sign("a", 52.01, -0.9996, direction="clockwise")], [NORTH, SOUTH]), {"a": 180})

    def test_leaves_out_what_does_not_match(self):
        self.assertEqual(find_headings([sign("far", 52.01, -1.0032)], [NORTH]), {})  # about 219 m
        self.assertEqual(find_headings([sign("near", 52.01, -1.0028)], [NORTH]), {"near": 0})  # about 192 m
        self.assertEqual(find_headings([sign("road", 52.01, -1.0, road="M2")], [NORTH]), {})
        self.assertEqual(find_headings([sign("past", 52.025, -1.0)], [NORTH]), {})  # beyond the end

    def test_never_writes_360(self):
        almost = {"refs": ["M1"], "line": [[-1.0, 52.0], [-1.00005, 52.02]]}
        self.assertEqual(find_headings([sign("a", 52.01, -1.0)], [almost]), {"a": 0})

    def test_a_road_with_two_numbers(self):
        both = {"refs": ["M60", "M62"], "line": NORTH["line"]}
        self.assertEqual(find_headings([sign("a", 52.01, -1.0, road="M62")], [both]), {"a": 0})


if __name__ == "__main__":
    unittest.main()
