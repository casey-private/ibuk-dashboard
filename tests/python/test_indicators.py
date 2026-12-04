import os
import sys
import unittest

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import sync_portfolio as sp


class TestComputeWilderIndicators(unittest.TestCase):
    def test_returns_none_for_insufficient_data(self):
        self.assertIsNone(sp.compute_wilder_indicators(None))
        self.assertIsNone(sp.compute_wilder_indicators([]))
        self.assertIsNone(sp.compute_wilder_indicators([100.0] * 15))

    def test_closed_form_wilder_rsi2_rsi14_ma4_on_16_bars(self):
        # 16 closes -> 15 diffs: 13 zeros, then +10, then -5
        # Hand-derived exact values:
        #   RSI(2)  = 50.0   (avg_g2 = 2.5, avg_l2 = 2.5)
        #   RSI(14) = 65.0   (avg_g14 = 130/196, avg_l14 = 70/196 -> RS = 13/7)
        #   MA4     = 103.75
        #   MA30    = None (< 30 bars)
        #   MA200   = None (< 200 bars)
        #   DD20    = None (< 20 bars)
        closes = [100.0] * 14 + [110.0, 105.0]
        ind = sp.compute_wilder_indicators(closes)
        self.assertIsNotNone(ind)
        self.assertEqual(ind["latestRaw"], 105.0)
        self.assertEqual(ind["rsi2"], 50.0)
        self.assertEqual(ind["rsi14"], 65.0)
        self.assertEqual(ind["ma4"], 103.75)
        self.assertIsNone(ind["ma30"])
        self.assertIsNone(ind["ma200"])
        self.assertIsNone(ind["dd20Pct"])

    def test_window_length_boundaries_dd20_ma30_ma200(self):
        # 19 bars -> dd20Pct is None, ma30 is None, ma200 is None
        ind19 = sp.compute_wilder_indicators([100.0] * 18 + [90.0])
        self.assertIsNone(ind19["dd20Pct"])
        self.assertIsNone(ind19["ma30"])
        self.assertIsNone(ind19["ma200"])

        # 20 bars -> dd20Pct computed (-10.0%), ma30 still None
        ind20 = sp.compute_wilder_indicators([100.0] * 19 + [90.0])
        self.assertEqual(ind20["dd20Pct"], -10.0)
        self.assertIsNone(ind20["ma30"])
        self.assertIsNone(ind20["ma200"])

        # 29 bars -> ma30 still None
        ind29 = sp.compute_wilder_indicators([100.0] * 29)
        self.assertIsNone(ind29["ma30"])

        # 30 bars -> ma30 computed, ma200 still None
        ind30 = sp.compute_wilder_indicators([100.0] * 29 + [130.0])
        self.assertEqual(ind30["ma30"], 101.0)
        self.assertIsNone(ind30["ma200"])

    def test_flat_series_gives_neutral_rsi_and_zero_dd(self):
        closes = [50.0] * 35
        ind = sp.compute_wilder_indicators(closes)
        self.assertEqual(ind["rsi2"], 50.0)
        self.assertEqual(ind["rsi14"], 50.0)
        self.assertEqual(ind["ma4"], 50.0)
        self.assertEqual(ind["ma30"], 50.0)
        self.assertIsNone(ind["ma200"])
        self.assertEqual(ind["dd20Pct"], 0.0)

    def test_strictly_rising_and_falling_series(self):
        rising = [100.0 + i for i in range(30)]
        ind_up = sp.compute_wilder_indicators(rising)
        self.assertEqual(ind_up["rsi2"], 100.0)
        self.assertEqual(ind_up["rsi14"], 100.0)
        self.assertEqual(ind_up["dd20Pct"], 0.0)

        falling = [200.0 - i for i in range(30)]
        ind_dn = sp.compute_wilder_indicators(falling)
        self.assertEqual(ind_dn["rsi2"], 0.0)
        self.assertEqual(ind_dn["rsi14"], 0.0)
        # Last 20 closes are 190..171 -> (171 / 190 - 1) * 100 = -10.0%
        self.assertEqual(ind_dn["dd20Pct"], -10.0)

    def test_ma200_boundary_and_rolling_windows(self):
        # 199 bars -> ma200 is None
        self.assertIsNone(sp.compute_wilder_indicators([10.0] * 199)["ma200"])

        # 250 bars:
        # - first 50 bars at 999.0 (outside MA200 window)
        # - next 170 bars at 100.0
        # - next 10 bars at 500.0 (inside MA30 & MA200, outside DD20 window)
        # - last 20 bars: 16 bars at 200.0, then last 4 bars at [160.0, 160.0, 160.0, 160.0]
        closes = [999.0] * 50 + [100.0] * 170 + [500.0] * 10 + [200.0] * 16 + [160.0] * 4
        self.assertEqual(len(closes), 250)

        ind = sp.compute_wilder_indicators(closes)
        # MA4 = 160.0
        self.assertEqual(ind["ma4"], 160.0)
        # MA30 = (10*500 + 16*200 + 4*160) / 30 = 8840 / 30 = 294.6667
        self.assertEqual(ind["ma30"], round(8840.0 / 30.0, 4))
        # MA200 = (170*100 + 10*500 + 16*200 + 4*160) / 200 = 25840 / 200 = 129.2
        self.assertEqual(ind["ma200"], 129.2)
        # DD20 ignores the 500.0 spike (21+ bars ago); max in last 20 is 200.0 -> (160/200 - 1)*100 = -20.0%
        self.assertEqual(ind["dd20Pct"], -20.0)


if __name__ == "__main__":
    unittest.main()
