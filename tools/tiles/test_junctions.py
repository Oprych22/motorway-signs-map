import unittest

from junctions import merge


class Junctions(unittest.TestCase):
    def test_one_number_for_the_two_directions(self):
        # Two diverges of one junction, about 1.1 km apart: one number, halfway.
        self.assertEqual(merge([("6", "M6", -1.86, 52.50), ("6", "M6", -1.86, 52.51)]), [("6", "M6", -1.86, 52.505)])

    def test_same_number_on_another_road_or_far_away_stays(self):
        points = [("8", "M5", -2.15, 52.02), ("8", "M5", -2.00, 52.50), ("8", "M6", -1.98, 52.55)]
        self.assertEqual(len(merge(points)), 3)

    def test_chained_points_are_one_junction(self):
        points = [("1", "M60", -2.16 + i * 0.03, 53.40) for i in range(3)]  # 2 km steps
        self.assertEqual(merge(points), [("1", "M60", -2.13, 53.4)])

    def test_the_crossing_road_does_not_repeat_the_number(self):
        points = [("5", "", -1.9, 52.48), ("5", "A4540", -1.9, 52.4801), ("2", "M67", -1.9, 52.48), ("2", "A57", -1.9, 52.4801)]
        self.assertEqual([(ref, road) for ref, road, _, _ in merge(points)], [("2", "M67"), ("5", "A4540")])

    def test_two_numbers_on_one_point_count_for_both(self):
        points = [("7", "M60", -2.3, 53.43), ("7;8", "M60", -2.3, 53.44), ("8", "M60", -2.3, 53.45)]
        self.assertEqual([ref for ref, *_ in merge(points)], ["7", "8"])


if __name__ == "__main__":
    unittest.main()
