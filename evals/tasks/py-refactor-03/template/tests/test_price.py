import unittest

from price import calc_total


class TestCalcTotal(unittest.TestCase):
    def test_sum(self):
        items = [{"price_cents": 100, "qty": 2}, {"price_cents": 50, "qty": 1}]
        self.assertEqual(calc_total(items), 250)

    def test_empty(self):
        self.assertEqual(calc_total([]), 0)


if __name__ == "__main__":
    unittest.main()
