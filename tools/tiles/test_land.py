import unittest

from shapely.geometry import Point, box

from land import boundary_area, in_isles, split_land


class Land(unittest.TestCase):
    def test_boundary_from_ways_in_any_order(self):
        ways = [[(0, 0), (4, 0)], [(0, 4), (0, 0)], [(4, 0), (4, 4), (0, 4)]]
        self.assertTrue(boundary_area(ways).equals(box(0, 0, 4, 4)))

    def test_boundary_with_a_gap_is_refused(self):
        with self.assertRaises(ValueError):
            boundary_area([[(0, 0), (4, 0)], [(4, 0), (4, 4)]])

    def test_a_small_hole_in_the_boundary_is_closed(self):
        # About 70 m is missing from the last side.
        ways = [[(0, 0), (4, 0)], [(4, 0), (4, 4), (0, 4)], [(0, 4), (0, 0.0006)]]
        self.assertTrue(boundary_area(ways).equals(box(0, 0, 4, 4)))

    def test_boundary_with_a_loose_way_is_refused(self):
        with self.assertRaises(ValueError):
            boundary_area([[(0, 0), (4, 0), (4, 4), (0, 0)], [(9, 9), (10, 10)]])

    def test_isles(self):
        self.assertTrue(in_isles((-6.4, 49.95, -5.0, 58.7)))  # Great Britain, roughly
        self.assertTrue(in_isles((-0.9, 60.6, -0.7, 60.9)))  # Unst, Shetland
        self.assertFalse(in_isles((-9.5, 36.0, 180.0, 77.7)))  # the mainland of Europe
        self.assertFalse(in_isles((-2.7, 49.4, -2.5, 49.5)))  # Guernsey
        self.assertFalse(in_isles((1.6, 50.7, 1.61, 50.71)))  # a harbour wall at Boulogne

    def test_split_land(self):
        england = box(0, 0, 10, 10)
        # One island across the border, one all in England, one all outside.
        pieces = list(split_land([box(5, 5, 15, 8), box(1, 1, 2, 2), box(20, 20, 21, 21)], england))
        self.assertEqual(sorted((p.bounds, e) for p, e in pieces), [
            ((1, 1, 2, 2), True), ((5, 5, 10, 8), True), ((10, 5, 15, 8), False), ((20, 20, 21, 21), False),
        ])
        for piece, _ in pieces:
            self.assertEqual(piece.geom_type, "Polygon")

    def test_split_land_keeps_lakes_open(self):
        ring = box(0, 0, 4, 4) - box(1, 1, 2, 2)
        pieces = list(split_land([ring], box(-5, -5, 5, 5)))
        self.assertEqual(len(pieces), 1)
        self.assertFalse(pieces[0][0].contains(Point(1.5, 1.5)))


if __name__ == "__main__":
    unittest.main()
