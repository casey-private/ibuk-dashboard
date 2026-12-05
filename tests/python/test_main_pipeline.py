import json
import os
import sys
import tempfile
import unittest
from unittest import mock

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import sync_portfolio as sp


def _flat_series(val, n=210):
    return [float(val)] * n


def _sample_prev_data():
    return {
        "updatedAt": "2026-12-03 21:30 UTC",
        "ibkrSyncStatus": "LIVE",
        "ibkrError": None,
        "ibkrPositionsUpdatedAt": "2026-12-03 21:30 UTC",
        "costBasisUpdatedAt": "2026-12-03 21:30 UTC",
        "costBasisFallback": None,
        "gbpUsdRate": 1.3000,
        "freeCash": 250.0,
        "ibkrPositions": {
            "CSH2": {"position": 5000.0, "avgPrice": 4.95, "costBasis": 24750.0},
            "VNRT": {"position": 100.0, "avgPrice": 120.0, "costBasis": 12000.0},
            "LQQ3": {"position": 10.0, "avgPrice": 190.9237, "costBasis": 1909.24},
        },
        "marketData": {
            "CSH2": {"priceGbp": 4.99, "rsi2": 50.0, "rsi14": 50.0, "ma4": 4.99, "ma30": 4.98, "ma200": 4.90, "dd20Pct": 0.0},
            "MIDD": {"priceGbp": 10.0, "rsi2": 50.0, "rsi14": 50.0, "ma4": 10.0, "ma30": 10.0, "ma200": 10.0, "dd20Pct": 0.0},
            "IGLN": {"priceGbp": 40.0, "rsi2": 50.0, "rsi14": 50.0, "ma4": 40.0, "ma30": 40.0, "ma200": 40.0, "dd20Pct": 0.0},
        },
    }


class TestMainPipeline(unittest.TestCase):
    def _run_main_with_mocks(self, prev_data, ibkr_return, fx_rate=1.25, series_map=None):
        series_map = series_map or {}

        def fake_series(symbol):
            if symbol in series_map:
                val = series_map[symbol]
                if isinstance(val, Exception):
                    raise val
                return val
            return _flat_series(100.0)

        def fake_fx(symbol="GBPUSD=X"):
            if isinstance(fx_rate, Exception):
                raise fx_rate
            return fx_rate

        with tempfile.TemporaryDirectory() as tmpdir:
            data_path = os.path.join(tmpdir, "data.json")
            if prev_data is not None:
                with open(data_path, "w", encoding="utf-8") as f:
                    json.dump(prev_data, f)

            with mock.patch.object(sp, "fetch_ibkr_flex_positions", return_value=ibkr_return), \
                 mock.patch.object(sp, "fetch_yahoo_fx_rate", side_effect=fake_fx), \
                 mock.patch.object(sp, "fetch_yahoo_lse_series", side_effect=fake_series):
                sp.main(data_path=data_path)

            with open(data_path, "r", encoding="utf-8") as f:
                return json.load(f)

    def test_anti_wipe_fallback_on_ibkr_error_preserves_positions_and_cash(self):
        prev = _sample_prev_data()
        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=({}, None, "IBKR Flex GetStatement timeout"),
        )
        self.assertEqual(out["ibkrSyncStatus"], "CACHED_FALLBACK")
        self.assertEqual(out["ibkrError"], "IBKR Flex GetStatement timeout")
        self.assertEqual(out["ibkrPositions"], prev["ibkrPositions"])
        self.assertEqual(out["freeCash"], 250.0)
        self.assertEqual(out["ibkrPositionsUpdatedAt"], "2026-12-03 21:30 UTC")
        self.assertEqual(out["costBasisUpdatedAt"], "2026-12-03 21:30 UTC")

    def test_anti_wipe_fallback_on_empty_positions_without_error(self):
        prev = _sample_prev_data()
        # Even if ibkr_err is None, empty ibkr_pos must NEVER wipe previous positions
        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=({}, 0.0, None),
        )
        self.assertEqual(out["ibkrSyncStatus"], "CACHED_FALLBACK")
        self.assertEqual(out["ibkrPositions"], prev["ibkrPositions"])
        # Legitimate 0.0 freeCash must NOT be overwritten by cached 250.0
        self.assertEqual(out["freeCash"], 0.0)

    def test_cost_basis_zero_guard_same_qty_and_changed_qty(self):
        prev = _sample_prev_data()
        live_pos = {
            # Same qty (100), zero cost -> restore exact prev avgPrice (120.0) and prev costBasis (12000.0)
            "VNRT": {"position": 100.0, "avgPrice": 0.0, "costBasis": 0.0},
            # Changed qty (5100 vs 5000), missing cost -> restore prev avgPrice (4.95), recalc costBasis = 5100 * 4.95 = 25245.0
            "CSH2": {"position": 5100.0, "avgPrice": None, "costBasis": None},
            # Healthy live cost basis
            "LQQ3": {"position": 10.0, "avgPrice": 195.0, "costBasis": 1950.0},
        }
        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=(live_pos, 180.5, None),
        )
        self.assertEqual(out["ibkrSyncStatus"], "LIVE")
        self.assertEqual(out["ibkrPositions"]["VNRT"], {"position": 100.0, "avgPrice": 120.0, "costBasis": 12000.0})
        self.assertEqual(out["ibkrPositions"]["CSH2"], {"position": 5100.0, "avgPrice": 4.95, "costBasis": 25245.0})
        self.assertEqual(out["ibkrPositions"]["LQQ3"], {"position": 10.0, "avgPrice": 195.0, "costBasis": 1950.0})
        self.assertEqual(out["costBasisUpdatedAt"], "2026-12-03 21:30 UTC")
        self.assertIsNotNone(out["costBasisFallback"])
        self.assertCountEqual(out["costBasisFallback"]["tickers"], ["VNRT", "CSH2"])
        self.assertEqual(out["costBasisFallback"]["fromUpdatedAt"], "2026-12-03 21:30 UTC")

    def test_live_cost_basis_clears_previous_fallback_flag(self):
        prev = _sample_prev_data()
        prev["costBasisFallback"] = {"tickers": ["VNRT"], "fromUpdatedAt": "2026-12-01 21:30 UTC", "reason": "old"}
        live_pos = {
            "VNRT": {"position": 100.0, "avgPrice": 125.0, "costBasis": 12500.0},
        }
        out = self._run_main_with_mocks(prev_data=prev, ibkr_return=(live_pos, 100.0, None))
        self.assertEqual(out["ibkrSyncStatus"], "LIVE")
        self.assertIsNone(out["costBasisFallback"])
        self.assertEqual(out["costBasisUpdatedAt"], out["updatedAt"])

    def test_pence_div100_and_crud_usd_to_gbp_conversion_and_retired_pruning(self):
        prev = _sample_prev_data()
        # Use a series with non-trivial RSI/DD20 to confirm dimensionless indicators are NOT scaled
        # 200 bars of 1000, then 9 bars of 1100, then 1 bar of 990 -> DD20 = (990/1100 - 1)*100 = -10.0%
        base_series = [1000.0] * 200 + [1100.0] * 9 + [990.0]
        base_ind = sp.compute_wilder_indicators(base_series)

        # GBp tickers (÷100): CSH2.L, SJPA.L, SGLN.L, LQQ3.L
        # USD ticker (÷gbpUsdRate=1.25): CRUD.L -> raw 25.0 USD => 20.0 GBP
        # GBP tickers (no scaling): VNRT.L etc. -> raw 125.0 GBP => 125.0 GBP
        crud_series = [25.0] * 200 + [30.0] * 9 + [27.0]
        crud_ind = sp.compute_wilder_indicators(crud_series)

        series_map = {
            "CSH2.L": base_series,
            "SJPA.L": [5400.0] * 210,
            "SGLN.L": [5500.0] * 210,
            "LQQ3.L": [20000.0] * 210,
            "CRUD.L": crud_series,
            "VNRT.L": [125.0] * 210,
            "EXCS.L": RuntimeError("temporary yahoo outage"),
        }

        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=(prev["ibkrPositions"], 250.0, None),
            fx_rate=1.25,
            series_map=series_map,
        )

        self.assertEqual(out["gbpUsdRate"], 1.25)

        # Pence ÷100: CSH2
        csh2 = out["marketData"]["CSH2"]
        self.assertEqual(csh2["priceGbp"], round(base_ind["latestRaw"] / 100.0, 4))
        self.assertEqual(csh2["ma4"], round(base_ind["ma4"] / 100.0, 4))
        self.assertEqual(csh2["ma30"], round(base_ind["ma30"] / 100.0, 4))
        self.assertEqual(csh2["ma200"], round(base_ind["ma200"] / 100.0, 4))
        self.assertEqual(csh2["rsi2"], base_ind["rsi2"])
        self.assertEqual(csh2["rsi14"], base_ind["rsi14"])
        self.assertEqual(csh2["dd20Pct"], -10.0)

        # Other GBp tickers
        self.assertEqual(out["marketData"]["SJPA"]["priceGbp"], 54.0)
        self.assertEqual(out["marketData"]["SGLN"]["priceGbp"], 55.0)
        self.assertEqual(out["marketData"]["LQQ3"]["priceGbp"], 200.0)

        # USD -> GBP for CRUD (÷ 1.25)
        crud = out["marketData"]["CRUD"]
        self.assertEqual(crud["priceGbp"], round(27.0 / 1.25, 4))
        self.assertEqual(crud["ma4"], round(crud_ind["ma4"] / 1.25, 4))
        self.assertEqual(crud["ma30"], round(crud_ind["ma30"] / 1.25, 4))
        self.assertEqual(crud["ma200"], round(crud_ind["ma200"] / 1.25, 4))
        self.assertEqual(crud["rsi2"], crud_ind["rsi2"])
        self.assertEqual(crud["rsi14"], crud_ind["rsi14"])
        self.assertEqual(crud["dd20Pct"], -10.0)

        # GBP ticker unscaled
        self.assertEqual(out["marketData"]["VNRT"]["priceGbp"], 125.0)
        self.assertEqual(out["marketData"]["VNRT"]["ma200"], 125.0)

        # Retired tickers (MIDD, IGLN) pruned from marketData
        self.assertNotIn("MIDD", out["marketData"])
        self.assertNotIn("IGLN", out["marketData"])

    def test_fx_failure_falls_back_to_prev_rate_or_default(self):
        prev = _sample_prev_data()
        prev["gbpUsdRate"] = 1.285
        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=(prev["ibkrPositions"], 250.0, None),
            fx_rate=RuntimeError("FX unavailable"),
            series_map={"CRUD.L": [25.7] * 210},
        )
        self.assertEqual(out["gbpUsdRate"], 1.285)
        self.assertEqual(out["marketData"]["CRUD"]["priceGbp"], round(25.7 / 1.285, 4))

        # Invalid previous gbpUsdRate (bool/negative) falls back to 1.318
        prev["gbpUsdRate"] = True
        out2 = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=(prev["ibkrPositions"], 250.0, None),
            fx_rate=RuntimeError("FX unavailable"),
        )
        self.assertEqual(out2["gbpUsdRate"], 1.318)

    def test_brand_new_zero_cost_ticker_not_reported_as_restored_fallback(self):
        prev = _sample_prev_data()
        live_pos = {
            "VNRT": {"position": 100.0, "avgPrice": 125.0, "costBasis": 12500.0},
            # Brand-new CRUD position with 0 cost and no prior snapshot to restore from
            "CRUD": {"position": 10.0, "avgPrice": 0.0, "costBasis": 0.0},
        }
        out = self._run_main_with_mocks(prev_data=prev, ibkr_return=(live_pos, 100.0, None))
        self.assertIsNone(out["costBasisFallback"])
        self.assertEqual(out["costBasisUpdatedAt"], out["updatedAt"])

    def test_short_series_with_null_ma30_and_dd20_scales_cleanly_in_main(self):
        prev = _sample_prev_data()
        short_16 = [500.0] * 16
        out = self._run_main_with_mocks(
            prev_data=prev,
            ibkr_return=(prev["ibkrPositions"], 250.0, None),
            fx_rate=1.25,
            series_map={"CSH2.L": short_16, "CRUD.L": [25.0] * 16},
        )
        self.assertEqual(out["marketData"]["CSH2"]["priceGbp"], 5.0)
        self.assertIsNone(out["marketData"]["CSH2"]["ma30"])
        self.assertIsNone(out["marketData"]["CSH2"]["ma200"])
        self.assertIsNone(out["marketData"]["CSH2"]["dd20Pct"])
        self.assertEqual(out["marketData"]["CRUD"]["priceGbp"], 20.0)
        self.assertIsNone(out["marketData"]["CRUD"]["ma30"])
        self.assertIsNone(out["marketData"]["CRUD"]["dd20Pct"])

    def test_main_passes_live_fx_rate_into_ibkr_fetch(self):
        prev = _sample_prev_data()
        captured_kwargs = {}

        def fake_ibkr(**kwargs):
            captured_kwargs.update(kwargs)
            return prev["ibkrPositions"], 250.0, None

        with tempfile.TemporaryDirectory() as tmpdir:
            data_path = os.path.join(tmpdir, "data.json")
            with open(data_path, "w", encoding="utf-8") as f:
                json.dump(prev, f)
            with mock.patch.object(sp, "fetch_ibkr_flex_positions", side_effect=fake_ibkr), \
                 mock.patch.object(sp, "fetch_yahoo_fx_rate", return_value=1.2654), \
                 mock.patch.object(sp, "fetch_yahoo_lse_series", return_value=_flat_series(100.0)):
                sp.main(data_path=data_path)

        self.assertEqual(captured_kwargs.get("gbp_usd"), 1.2654)

    def test_main_writes_optional_last_bar_date_from_yahoo_chart(self):
        prev = _sample_prev_data()
        # 20 bars ending 2026-12-03 08:00:00 UTC (1796284800)
        end_ts = 1796284800
        timestamps = [end_ts - (19 - i) * 86400 for i in range(20)]
        closes = [100.0] * 20
        yahoo_payload = json.dumps({
            "chart": {
                "result": [{
                    "meta": {"gmtoffset": 0},
                    "timestamp": timestamps,
                    "indicators": {"quote": [{"close": closes}]},
                }]
            }
        })

        with tempfile.TemporaryDirectory() as tmpdir:
            data_path = os.path.join(tmpdir, "data.json")
            with open(data_path, "w", encoding="utf-8") as f:
                json.dump(prev, f)
            with mock.patch.object(sp, "fetch_ibkr_flex_positions", return_value=(prev["ibkrPositions"], 250.0, None)), \
                 mock.patch.object(sp, "fetch_yahoo_fx_rate", return_value=1.25), \
                 mock.patch.object(sp, "http_get_text", return_value=yahoo_payload):
                sp.main(data_path=data_path)
            with open(data_path, "r", encoding="utf-8") as f:
                out = json.load(f)

        self.assertEqual(out["marketData"]["VNRT"]["lastBarDate"], "2026-12-03")
        self.assertEqual(out["marketData"]["CSH2"]["lastBarDate"], "2026-12-03")


if __name__ == "__main__":
    unittest.main()
