import json
import os
import subprocess
import sys
import unittest
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
FIXTURES_DIR = REPO_ROOT / "tests" / "fixtures"
ENGINE_JS = REPO_ROOT / "js" / "engine.js"

if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from scripts import sync_portfolio  # noqa: E402


NODE_PARITY_SCRIPT = r"""
const fs = require('fs');
const vm = require('vm');
const engine = require(process.argv[1]);

const input = JSON.parse(fs.readFileSync(0, 'utf8'));
if (input.mode === 'indicators') {
  const res = engine.computeExcelIndicators(input.closes);
  if (res === null) {
    process.stdout.write(JSON.stringify(null));
  } else {
    process.stdout.write(JSON.stringify({
      price: res.latestRawClose,
      rsi2: res.rsi2,
      rsi14: res.rsi14,
      ma4: res.ma4,
      ma30: res.ma30,
      ma200: res.ma200,
      dd20Pct: res.dd20Pct,
    }));
  }
} else if (input.mode === 'closes') {
  const res = engine.extractCompletedDailyCloses(input.result, input.now_ts);
  process.stdout.write(JSON.stringify(res));
} else if (input.mode === 'fx') {
  const res = engine.extractLatestFxRate(input.result);
  process.stdout.write(JSON.stringify(res));
} else if (input.mode === 'fx_non_finite') {
  const res = engine.extractLatestFxRate({
    meta: { regularMarketPrice: NaN, chartPreviousClose: Infinity, previousClose: -Infinity },
    indicators: { quote: [{ close: [NaN, Infinity] }] },
  });
  process.stdout.write(JSON.stringify(res));
} else if (input.mode === 'lse_meta') {
  const html = fs.readFileSync(input.indexHtmlPath, 'utf8');
  const m = /\bconst\s+LSE_TICKER_META\s*=\s*(\{[\s\S]*?\})\s*;/.exec(html);
  if (!m) {
    throw new Error('Could not find LSE_TICKER_META in index.html');
  }
  const meta = vm.runInNewContext('(' + m[1] + ')');
  process.stdout.write(JSON.stringify({
    lseTickerMeta: meta,
    activeTickers: Array.from(engine.ACTIVE_TICKERS),
  }));
} else {
  throw new Error('Unknown mode: ' + input.mode);
}
"""


def run_node_engine(payload):
    proc = subprocess.run(
        ["node", "-e", NODE_PARITY_SCRIPT, str(ENGINE_JS)],
        input=json.dumps(payload),
        text=True,
        capture_output=True,
        check=True,
    )
    return json.loads(proc.stdout)


def normalize_py_indicators(py_res):
    if py_res is None:
        return None
    return {
        "price": py_res["latestRaw"],
        "rsi2": py_res["rsi2"],
        "rsi14": py_res["rsi14"],
        "ma4": py_res["ma4"],
        "ma30": py_res["ma30"],
        "ma200": py_res["ma200"],
        "dd20Pct": py_res["dd20Pct"],
    }


class TestPythonJsParity(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        if not FIXTURES_DIR.is_dir():
            raise RuntimeError(f"Missing fixtures directory: {FIXTURES_DIR}")
        cls.closes_fixtures = sorted(FIXTURES_DIR.glob("closes_*.json"))
        cls.yahoo_fixtures = sorted(FIXTURES_DIR.glob("yahoo_*.json"))
        if not cls.closes_fixtures:
            raise RuntimeError("No closes_*.json fixtures found")
        if not cls.yahoo_fixtures:
            raise RuntimeError("No yahoo_*.json fixtures found")

    def test_indicator_parity_across_all_closes_fixtures(self):
        expected_fields = ("price", "rsi2", "rsi14", "ma4", "ma30", "ma200", "dd20Pct")
        for fixture_path in self.closes_fixtures:
            with self.subTest(fixture=fixture_path.name):
                data = json.loads(fixture_path.read_text(encoding="utf-8"))
                closes = data["closes"]

                py_norm = normalize_py_indicators(
                    sync_portfolio.compute_wilder_indicators(closes)
                )
                js_norm = run_node_engine({"mode": "indicators", "closes": closes})

                if len(closes) < 16:
                    self.assertIsNone(py_norm, f"{fixture_path.name}: Python should return None")
                    self.assertIsNone(js_norm, f"{fixture_path.name}: JS should return null")
                else:
                    self.assertIsNotNone(py_norm, f"{fixture_path.name}: Python returned None")
                    self.assertIsNotNone(js_norm, f"{fixture_path.name}: JS returned null")
                    for field in expected_fields:
                        self.assertEqual(
                            py_norm[field],
                            js_norm[field],
                            f"{fixture_path.name} mismatch on '{field}': py={py_norm[field]!r} js={js_norm[field]!r}",
                        )

    def test_indicator_parity_empty_and_single_bar(self):
        for closes in ([], [100.0]):
            with self.subTest(length=len(closes)):
                py_norm = normalize_py_indicators(
                    sync_portfolio.compute_wilder_indicators(closes)
                )
                js_norm = run_node_engine({"mode": "indicators", "closes": closes})
                self.assertIsNone(py_norm)
                self.assertIsNone(js_norm)

    def test_completed_daily_closes_parity_across_all_yahoo_fixtures(self):
        for fixture_path in self.yahoo_fixtures:
            with self.subTest(fixture=fixture_path.name):
                data = json.loads(fixture_path.read_text(encoding="utf-8"))
                result = data["result"]
                now_ts = data["now_ts"]

                py_closes = sync_portfolio.extract_completed_daily_closes(
                    result, now_ts=now_ts
                )
                js_closes = run_node_engine(
                    {"mode": "closes", "result": result, "now_ts": now_ts}
                )
                self.assertEqual(
                    py_closes,
                    js_closes,
                    f"{fixture_path.name}: Python vs JS extracted closes mismatch",
                )

    def test_completed_daily_closes_parity_null_result(self):
        py_closes = sync_portfolio.extract_completed_daily_closes(None, now_ts=1795000000)
        js_closes = run_node_engine(
            {"mode": "closes", "result": None, "now_ts": 1795000000}
        )
        self.assertEqual(py_closes, [])
        self.assertEqual(js_closes, [])

    def test_fx_rate_parity_across_all_fallback_branches_and_invalid_inputs(self):
        fx_fixture_path = FIXTURES_DIR / "fx_cases.json"
        self.assertTrue(fx_fixture_path.is_file(), f"Missing FX fixture: {fx_fixture_path}")
        cases = json.loads(fx_fixture_path.read_text(encoding="utf-8"))["cases"]
        self.assertGreaterEqual(len(cases), 6)

        for case in cases:
            with self.subTest(case=case["name"]):
                py_rate = sync_portfolio.extract_latest_fx_rate(case["result"])
                js_rate = run_node_engine({"mode": "fx", "result": case["result"]})
                self.assertEqual(
                    py_rate,
                    js_rate,
                    f"{case['name']}: Python ({py_rate!r}) != JS ({js_rate!r})",
                )
                self.assertEqual(
                    py_rate,
                    case["expected"],
                    f"{case['name']}: expected {case['expected']!r}, got {py_rate!r}",
                )

    def test_fx_rate_parity_non_finite_values(self):
        py_rate = sync_portfolio.extract_latest_fx_rate({
            "meta": {
                "regularMarketPrice": float("nan"),
                "chartPreviousClose": float("inf"),
                "previousClose": float("-inf"),
            },
            "indicators": {"quote": [{"close": [float("nan"), float("inf")]}]},
        })
        js_rate = run_node_engine({"mode": "fx_non_finite"})
        self.assertIsNone(py_rate)
        self.assertIsNone(js_rate)

    def test_lse_assets_parity_with_index_html_meta(self):
        index_html = REPO_ROOT / "index.html"
        js_payload = run_node_engine({"mode": "lse_meta", "indexHtmlPath": str(index_html)})
        js_meta = js_payload["lseTickerMeta"]
        js_active = set(js_payload["activeTickers"])

        py_assets = {a["ticker"]: a for a in sync_portfolio.LSE_ASSETS}
        py_active = set(sync_portfolio.ACTIVE_TICKERS)

        self.assertEqual(len(sync_portfolio.LSE_ASSETS), 11)
        self.assertEqual(len(py_assets), 11)
        self.assertEqual(py_active, set(py_assets.keys()))
        self.assertEqual(js_active, set(js_meta.keys()))
        self.assertEqual(set(py_assets.keys()), set(js_meta.keys()))

        for ticker, py_entry in py_assets.items():
            with self.subTest(ticker=ticker):
                js_entry = js_meta[ticker]
                self.assertEqual(py_entry["yahoo"], js_entry["yahoo"])
                self.assertEqual(py_entry["is_pence"], js_entry["isPence"])
                self.assertEqual(py_entry["is_usd"], js_entry["isUsd"])


if __name__ == "__main__":
    unittest.main()
