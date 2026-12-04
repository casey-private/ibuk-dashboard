import os
import sys
import unittest
from unittest import mock

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
SCRIPTS_DIR = os.path.join(REPO_ROOT, "scripts")
FIXTURES_DIR = os.path.join(os.path.dirname(__file__), "fixtures")
if SCRIPTS_DIR not in sys.path:
    sys.path.insert(0, SCRIPTS_DIR)

import sync_portfolio as sp


class TestSymbolNormalizationAndFloat(unittest.TestCase):
    def test_normalize_ibkr_symbol_preserves_active_and_L_ending_tickers(self):
        # All 11 active RULES.md tickers stay intact
        for asset in sp.LSE_ASSETS:
            t = asset["ticker"]
            self.assertEqual(sp.normalize_ibkr_symbol(t), t)
            self.assertEqual(sp.normalize_ibkr_symbol(f"{t}.L"), t)
            self.assertEqual(sp.normalize_ibkr_symbol(f"{t.lower()}.l"), t)
            self.assertEqual(sp.normalize_ibkr_symbol(f"{t}L"), t)

        # Genuine tickers ending in 'L' must NOT be corrupted (risk #8)
        self.assertEqual(sp.normalize_ibkr_symbol("AAPL"), "AAPL")
        self.assertEqual(sp.normalize_ibkr_symbol("ASML"), "ASML")
        self.assertEqual(sp.normalize_ibkr_symbol("IWVL"), "IWVL")
        self.assertEqual(sp.normalize_ibkr_symbol("INTL"), "INTL")
        self.assertEqual(sp.normalize_ibkr_symbol("AAPL.L"), "AAPL")

        # IBKR lowercase LSE disambiguation suffix on all-caps stem
        self.assertEqual(sp.normalize_ibkr_symbol("MIDDl"), "MIDD")

        # Edge cases
        self.assertEqual(sp.normalize_ibkr_symbol(""), "")
        self.assertEqual(sp.normalize_ibkr_symbol("  "), "")
        self.assertEqual(sp.normalize_ibkr_symbol("L"), "L")
        self.assertEqual(sp.normalize_ibkr_symbol(".L"), ".L")

    def test_parse_float_handles_commas_and_blanks(self):
        self.assertEqual(sp.parse_float("27,079.37"), 27079.37)
        self.assertEqual(sp.parse_float(" 0 "), 0.0)
        self.assertIsNone(sp.parse_float(None))
        self.assertIsNone(sp.parse_float(""))
        self.assertIsNone(sp.parse_float("-"))
        self.assertIsNone(sp.parse_float("N/A"))
        self.assertIsNone(sp.parse_float("not-a-number"))


class TestParseFlexCsv(unittest.TestCase):
    def _read_fixture(self, name):
        with open(os.path.join(FIXTURES_DIR, name), "r", encoding="utf-8") as f:
            return f.read()

    def test_multisection_header_data_fixture(self):
        csv_txt = self._read_fixture("flex_multisection.csv")
        positions, free_cash = sp.parse_flex_csv(csv_txt)

        # Exact active tickers + comma numbers
        self.assertEqual(positions["CSH2"], {"position": 5455.0, "avgPrice": 4.9641, "costBasis": 27079.37})
        # .L suffix stripped & costBasis derived from qty * avgPrice
        self.assertEqual(positions["VNRT"], {"position": 179.0, "avgPrice": 127.067, "costBasis": 22744.99})
        # Trailing L stripped for known ticker SGLN & avgPrice derived from costBasis / qty
        self.assertEqual(positions["SGLN"], {"position": 113.0, "avgPrice": 54.2706, "costBasis": 6132.58})
        # Duplicate lot/summary zero-cost row did NOT clobber valid cost, and TRNT trade (-11) did NOT overwrite POST
        self.assertEqual(positions["LQQ3"], {"position": 10.0, "avgPrice": 190.9237, "costBasis": 1909.24})
        # Genuine L-ending symbol AAPL preserved intact (not truncated to AAP)
        self.assertIn("AAPL", positions)
        self.assertNotIn("AAP", positions)
        self.assertEqual(positions["AAPL"], {"position": 5.0, "avgPrice": 180.5, "costBasis": 902.5})
        # Lowercase IBKR LSE disambiguation suffix MIDDl -> MIDD
        self.assertIn("MIDD", positions)
        self.assertEqual(positions["MIDD"]["position"], 20.0)

        # Cash: BASE_SUMMARY (321.45) takes precedence over GBP rows before and after it, and ignores USD
        self.assertEqual(free_cash, 321.45)

    def test_plain_csv_fixture_and_bom(self):
        csv_txt = "\ufeff" + self._read_fixture("flex_plain.csv")
        positions, free_cash = sp.parse_flex_csv(csv_txt)

        self.assertEqual(positions["CSH2"], {"position": 5455.0, "avgPrice": 4.9641, "costBasis": 27079.37})
        self.assertEqual(positions["EXCS"], {"position": 2332.0, "avgPrice": 5.3137, "costBasis": 12391.64})
        # ASML must not be stripped to ASM
        self.assertIn("ASML", positions)
        self.assertNotIn("ASM", positions)
        # CRUDL -> CRUD and avgPrice derived from 188.16 / 15 = 12.544
        self.assertEqual(positions["CRUD"], {"position": 15.0, "avgPrice": 12.544, "costBasis": 188.16})
        # Plain CSV trades section ignored (CSH2 stayed 5455, not overwritten with 100)
        self.assertEqual(positions["CSH2"]["position"], 5455.0)
        # EUR ignored; GBP EndingCash empty -> falls back to EndingSettledCash (412.75)
        self.assertEqual(free_cash, 412.75)

    def test_empty_csv_returns_empty_and_none(self):
        self.assertEqual(sp.parse_flex_csv(""), ({}, None))
        self.assertEqual(sp.parse_flex_csv("\n  \n"), ({}, None))

    def test_usd_position_cost_basis_converted_to_gbp_via_fx_rate_to_base_or_gbp_usd(self):
        # Case 1: FXRateToBase column present -> uses IBKR's exact FXRateToBase
        csv_with_fx = "\n".join([
            '"HEADER","POST","CurrencyPrimary","FXRateToBase","Symbol","Quantity","CostBasisPrice","CostBasisMoney"',
            '"DATA","POST","USD","0.80","CRUD","100","25.00","2500.00"',
            '"DATA","POST","GBP","1.0","VNRT","10","120.00","1200.00"',
        ])
        pos1, _ = sp.parse_flex_csv(csv_with_fx)
        self.assertEqual(pos1["CRUD"], {"position": 100.0, "avgPrice": 20.0, "costBasis": 2000.0})
        self.assertEqual(pos1["VNRT"], {"position": 10.0, "avgPrice": 120.0, "costBasis": 1200.0})

        # Case 2: No FXRateToBase column -> falls back to dividing USD cost by gbp_usd
        csv_no_fx = "\n".join([
            '"HEADER","POST","CurrencyPrimary","Symbol","Quantity","CostBasisPrice","CostBasisMoney"',
            '"DATA","POST","USD","CRUD","100","25.00","2500.00"',
            '"DATA","POST","GBP","VNRT","10","120.00","1200.00"',
        ])
        pos2, _ = sp.parse_flex_csv(csv_no_fx, gbp_usd=1.25)
        self.assertEqual(pos2["CRUD"], {"position": 100.0, "avgPrice": 20.0, "costBasis": 2000.0})
        self.assertEqual(pos2["VNRT"], {"position": 10.0, "avgPrice": 120.0, "costBasis": 1200.0})

    def test_plain_csv_resets_active_section_on_other_ibkr_headers(self):
        csv_txt = "\n".join([
            '"Symbol","Quantity","CostBasisPrice","CostBasisMoney"',
            '"VNRT","100","120.00","12000.00"',
            '"ClientAccountID","CurrencyPrimary","ExDate","PayDate","GrossRate"',
            '"U9999999","GBP","20261201","20261215","0.45"',
            '"ActionID","Symbol","Description","Type"',
            '"12345","VNRT","Split","RS"',
        ])
        positions, free_cash = sp.parse_flex_csv(csv_txt)
        self.assertEqual(list(positions.keys()), ["VNRT"])
        self.assertEqual(positions["VNRT"]["position"], 100.0)
        self.assertIsNone(free_cash)


class TestFetchIbkrFlexPositionsMocked(unittest.TestCase):
    def test_missing_credentials_skips_network(self):
        with mock.patch.object(sp, "http_get_text") as m_http:
            pos, cash, err = sp.fetch_ibkr_flex_positions(token="", query_id="")
        self.assertEqual(pos, {})
        self.assertIsNone(cash)
        self.assertIsNotNone(err)
        m_http.assert_not_called()

    def test_swapped_credentials_retry_1019_and_parse(self):
        with open(os.path.join(FIXTURES_DIR, "flex_multisection.csv"), "r", encoding="utf-8") as f:
            sample_csv = f.read()

        xml_busy = "<FlexStatementResponse><Status>Fail</Status><ErrorCode>1019</ErrorCode><ErrorMessage>Statement generation in progress</ErrorMessage></FlexStatementResponse>"
        xml_ok = "<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF12345</ReferenceCode></FlexStatementResponse>"

        urls_called = []
        responses = iter([xml_busy, xml_ok, "<FlexStatementResponse><Status>Warn</Status></FlexStatementResponse>", sample_csv])

        def fake_http(url, **kwargs):
            urls_called.append(url)
            return next(responses)

        # Intentionally pass short query_id as token and long token as query_id to verify auto-swap
        with mock.patch.object(sp, "http_get_text", side_effect=fake_http), \
             mock.patch.object(sp.time, "sleep"):
            pos, cash, err = sp.fetch_ibkr_flex_positions(token="123456", query_id="99999999999999999999")

        self.assertIsNone(err)
        self.assertEqual(cash, 321.45)
        self.assertIn("VNRT", pos)
        # Verify swapped parameters were placed into t=<long>&q=<short>
        self.assertIn("t=99999999999999999999&q=123456", urls_called[0])
        self.assertIn("GetStatement?q=REF12345", urls_called[-1])

    def test_get_statement_network_exception_returns_error_instead_of_crashing(self):
        xml_ok = "<FlexStatementResponse><Status>Success</Status><ReferenceCode>REF999</ReferenceCode></FlexStatementResponse>"

        def fake_http(url, **kwargs):
            if "SendRequest" in url:
                return xml_ok
            raise OSError("connection reset by peer")

        with mock.patch.object(sp, "http_get_text", side_effect=fake_http), \
             mock.patch.object(sp.time, "sleep"):
            pos, cash, err = sp.fetch_ibkr_flex_positions(token="99999999999999999999", query_id="123456")

        self.assertEqual(pos, {})
        self.assertIsNone(cash)
        self.assertIn("connection reset by peer", err)

    def test_permanent_error_fails_without_spinning(self):
        xml_bad_token = "<FlexStatementResponse><Status>Fail</Status><ErrorCode>1012</ErrorCode><ErrorMessage>Token has expired</ErrorMessage></FlexStatementResponse>"
        calls = []

        def fake_http(url, **kwargs):
            calls.append(url)
            return xml_bad_token

        with mock.patch.object(sp, "http_get_text", side_effect=fake_http), \
             mock.patch.object(sp.time, "sleep"):
            pos, cash, err = sp.fetch_ibkr_flex_positions(token="99999999999999999999", query_id="123456")

        self.assertEqual(pos, {})
        self.assertIsNone(cash)
        self.assertIn("1012", err)
        # Only 1 attempt per endpoint (2 endpoints total), not 4*2=8
        self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
