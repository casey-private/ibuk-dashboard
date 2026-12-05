import json
import math
import os
import sys
import unittest
from unittest import mock

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import sync_portfolio as sp


def _make_yahoo_result(timestamps, closes, reg_start=None, reg_end=None, gmtoffset=0, regular_market_price=None, prev_close=None):
    meta = {"gmtoffset": gmtoffset}
    if reg_start is not None or reg_end is not None:
        meta["currentTradingPeriod"] = {
            "regular": {"start": reg_start, "end": reg_end}
        }
    if regular_market_price is not None:
        meta["regularMarketPrice"] = regular_market_price
    if prev_close is not None:
        meta["chartPreviousClose"] = prev_close
    return {
        "meta": meta,
        "timestamp": timestamps,
        "indicators": {"quote": [{"close": closes}]},
    }


class TestExtractCompletedDailyCloses(unittest.TestCase):
    def test_empty_and_none_inputs(self):
        self.assertEqual(sp.extract_completed_daily_closes(None), [])
        self.assertEqual(sp.extract_completed_daily_closes({}), [])

    def test_zero_lookahead_drops_unclosed_intraday_bar_and_ignores_regular_market_price(self):
        # Day 1: 2026-12-02 08:00 UTC, Day 2: 2026-12-03 08:00 UTC, Day 3 (unclosed): 2026-12-04 08:00 UTC
        day1 = 1796198400
        day2 = day1 + 86400
        day3_start = day2 + 86400
        day3_end = day3_start + 30600  # 16:30 UTC (London close)
        now_intraday = day3_start + 14400  # 12:00 UTC (session still open)

        result = _make_yahoo_result(
            timestamps=[day1, day2, day3_start + 14400],
            closes=[100.0, 102.5, 109.9],
            reg_start=day3_start,
            reg_end=day3_end,
            regular_market_price=111.1,
        )
        closes = sp.extract_completed_daily_closes(result, now_ts=now_intraday)
        self.assertEqual(closes, [100.0, 102.5])

    def test_includes_today_bar_after_session_closes(self):
        day1 = 1796198400
        day2 = day1 + 86400
        day3_start = day2 + 86400
        day3_end = day3_start + 30600
        now_after_close = day3_end + 3600  # 17:30 UTC (after close)

        result = _make_yahoo_result(
            timestamps=[day1, day2, day3_start],
            closes=[100.0, 102.5, 104.0],
            reg_start=day3_start,
            reg_end=day3_end,
            regular_market_price=199.9,  # Must NEVER overwrite official close
        )
        closes = sp.extract_completed_daily_closes(result, now_ts=now_after_close)
        self.assertEqual(closes, [100.0, 102.5, 104.0])

    def test_deduplicates_same_local_calendar_day_with_gmtoffset(self):
        # BST (UTC+1 = 3600): 2026-06-01 23:30 UTC is 2026-06-02 00:30 local (same local day as 2026-06-02 15:30 UTC)
        base_day = 1780272000  # 2026-06-01 00:00 UTC
        ts_day1 = base_day + 8 * 3600          # Jun 1 09:00 BST
        ts_day2_a = base_day + 23 * 3600 + 1800  # Jun 2 00:30 BST
        ts_day2_b = base_day + 39 * 3600 + 1800  # Jun 2 16:30 BST (same local day)
        ts_day3 = base_day + 56 * 3600         # Jun 3 09:00 BST

        result = _make_yahoo_result(
            timestamps=[ts_day1, ts_day2_a, ts_day2_b, ts_day3],
            closes=[50.0, 51.0, 52.5, 53.0],
            reg_start=ts_day3,
            reg_end=ts_day3 + 30600,
            gmtoffset=3600,
        )
        closes = sp.extract_completed_daily_closes(result, now_ts=ts_day3 + 40000)
        self.assertEqual(closes, [50.0, 52.5, 53.0])

    def test_filters_null_nonpositive_and_nonfinite_closes(self):
        day = 1796198400
        result = _make_yahoo_result(
            timestamps=[day, day + 86400, day + 2 * 86400, day + 3 * 86400, day + 4 * 86400, day + 5 * 86400, None],
            closes=[10.0, None, 0.0, -5.0, float("nan"), float("inf"), 20.0],
        )
        self.assertEqual(sp.extract_completed_daily_closes(result, now_ts=day + 10 * 86400), [10.0])

    def test_without_timestamps_filters_invalid_values(self):
        result = _make_yahoo_result(
            timestamps=[],
            closes=[12.5, None, 0, -1.0, math.nan, math.inf, 13.25],
        )
        self.assertEqual(sp.extract_completed_daily_closes(result), [12.5, 13.25])

    def test_unordered_timestamps_are_sorted_chronologically(self):
        day1 = 1796198400
        day2 = day1 + 86400
        day3 = day2 + 86400
        result = _make_yahoo_result(
            timestamps=[day3, day1, day2],
            closes=[103.0, 101.0, 102.0],
        )
        self.assertEqual(sp.extract_completed_daily_closes(result, now_ts=day3 + 86400), [101.0, 102.0, 103.0])


class TestExtractLatestFxRate(unittest.TestCase):
    def test_24h_fx_session_returns_fresh_spot_rate_when_regular_session_unclosed(self):
        # Simulate GBPUSD=X at 17:30 UTC when its 24h session [00:00, 23:59] is still unclosed.
        day1 = 1796256000  # yesterday 00:00 UTC
        day2_start = day1 + 86400  # today 00:00 UTC
        day2_end = day2_start + 86340  # today 23:59 UTC
        now_1730_utc = day2_start + 17 * 3600 + 1800

        result = _make_yahoo_result(
            timestamps=[day1, day2_start],
            closes=[1.2800, 1.3125],
            reg_start=day2_start,
            reg_end=day2_end,
            regular_market_price=1.3142,
        )
        # Confirm equity extractor would have dropped today's bar and returned stale yesterday rate
        self.assertEqual(sp.extract_completed_daily_closes(result, now_ts=now_1730_utc), [1.2800])
        # FX extractor returns today's fresh rate instead of stale prior-day rate
        self.assertEqual(sp.extract_latest_fx_rate(result), 1.3142)

    def test_fx_falls_back_to_latest_bar_then_previous_close(self):
        # Missing regularMarketPrice -> uses latest positive bar (including today's 24h bar)
        r1 = _make_yahoo_result(
            timestamps=[1000, 90000],
            closes=[1.2900, 1.3055],
            reg_start=90000,
            reg_end=176340,
            regular_market_price=None,
        )
        self.assertEqual(sp.extract_latest_fx_rate(r1), 1.3055)

        # Invalid closes + missing spot -> falls back to chartPreviousClose
        r2 = _make_yahoo_result(
            timestamps=[1000],
            closes=[None],
            regular_market_price=0,
            prev_close=1.2777,
        )
        self.assertEqual(sp.extract_latest_fx_rate(r2), 1.2777)

        # Completely empty -> None
        self.assertIsNone(sp.extract_latest_fx_rate({}))
        self.assertIsNone(sp.extract_latest_fx_rate(None))

    def test_fetch_yahoo_fx_rate_fallback_to_query2(self):
        payload = json.dumps({
            "chart": {
                "result": [
                    _make_yahoo_result([1000], [1.3010], regular_market_price=1.3025)
                ]
            }
        })
        calls = []

        def fake_get(url, **kwargs):
            calls.append(url)
            if "query1" in url:
                raise RuntimeError("query1 timeout")
            return payload

        with mock.patch.object(sp, "http_get_text", side_effect=fake_get):
            rate = sp.fetch_yahoo_fx_rate("GBPUSD=X")

        self.assertEqual(rate, 1.3025)
        self.assertEqual(len(calls), 2)
        self.assertIn("range=5d&interval=1d", calls[0])
        self.assertIn("query2.finance.yahoo.com", calls[1])

    def test_fetch_yahoo_lse_series_fallback_to_query2(self):
        day1 = 1796198400
        payload = json.dumps({
            "chart": {
                "result": [
                    _make_yahoo_result([day1, day1 + 86400], [100.0, 101.5])
                ]
            }
        })
        calls = []

        def fake_get(url, **kwargs):
            calls.append(url)
            if "query1" in url:
                raise RuntimeError("503")
            return payload

        with mock.patch.object(sp, "http_get_text", side_effect=fake_get):
            closes = sp.fetch_yahoo_lse_series("VNRT.L")

        self.assertEqual(closes, [100.0, 101.5])
        self.assertEqual(len(calls), 2)
        self.assertIn("range=2y&interval=1d", calls[0])

    def test_extract_completed_daily_closes_with_date_zero_lookahead_and_edges(self):
        # Empty / None -> ([], None)
        self.assertEqual(sp.extract_completed_daily_closes_with_date(None), ([], None))
        self.assertEqual(sp.extract_completed_daily_closes_with_date({}), ([], None))

        # No timestamps -> (closes, None)
        no_ts = _make_yahoo_result(timestamps=[], closes=[10.0, 11.0])
        self.assertEqual(sp.extract_completed_daily_closes_with_date(no_ts), ([10.0, 11.0], None))

        # Open session: 2026-12-02 08:00 UTC, 2026-12-03 08:00 UTC, 2026-12-04 08:00 UTC (unclosed)
        day1 = 1796198400  # 2026-12-02 08:00:00 UTC
        day2 = day1 + 86400  # 2026-12-03 08:00:00 UTC
        day3_start = day2 + 86400  # 2026-12-04 08:00:00 UTC
        day3_end = day3_start + 30600  # 16:30 UTC
        now_intraday = day3_start + 14400  # 12:00 UTC

        res_open = _make_yahoo_result(
            timestamps=[day1, day2, day3_start + 14400],
            closes=[100.0, 102.5, 109.9],
            reg_start=day3_start,
            reg_end=day3_end,
        )
        closes_open, bar_date_open = sp.extract_completed_daily_closes_with_date(res_open, now_ts=now_intraday)
        self.assertEqual(closes_open, [100.0, 102.5])
        self.assertEqual(bar_date_open, "2026-12-03")
        # Preserve existing extract_completed_daily_closes contract
        self.assertEqual(sp.extract_completed_daily_closes(res_open, now_ts=now_intraday), [100.0, 102.5])

        # After close -> includes day3
        closes_closed, bar_date_closed = sp.extract_completed_daily_closes_with_date(res_open, now_ts=day3_end + 3600)
        self.assertEqual(closes_closed, [100.0, 102.5, 109.9])
        self.assertEqual(bar_date_closed, "2026-12-04")

        # Unordered timestamps -> picks chronologically latest bar date
        res_unordered = _make_yahoo_result(
            timestamps=[day2, day1],
            closes=[102.5, 100.0],
        )
        closes_unord, bar_date_unord = sp.extract_completed_daily_closes_with_date(res_unordered, now_ts=day3_end)
        self.assertEqual(closes_unord, [100.0, 102.5])
        self.assertEqual(bar_date_unord, "2026-12-03")

    def test_fetch_yahoo_lse_series_with_date_returns_closes_and_utc_date(self):
        day1 = 1796198400  # 2026-12-02 08:00:00 UTC
        day2 = day1 + 86400  # 2026-12-03 08:00:00 UTC
        payload = json.dumps({
            "chart": {
                "result": [
                    _make_yahoo_result([day1, day2], [100.0, 101.5])
                ]
            }
        })
        with mock.patch.object(sp, "http_get_text", return_value=payload):
            closes, last_bar_date = sp.fetch_yahoo_lse_series_with_date("VNRT.L")
        self.assertEqual(closes, [100.0, 101.5])
        self.assertEqual(last_bar_date, "2026-12-03")


if __name__ == "__main__":
    unittest.main()
