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


if __name__ == "__main__":
    unittest.main()
