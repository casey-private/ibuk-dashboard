# IBUK Quantitative Investment Portfolio Dashboard / IBUK 量化投資組合儀表板

A static, zero-build web dashboard and automated Python sync pipeline for tracking a standalone **Interactive Brokers UK (IBUK) Stocks & Shares ISA** portfolio (GBP base currency) of London Stock Exchange (`.L`) ETFs/ETCs.

Live dashboard: **<https://casey-private.github.io/ibuk-dashboard/>**

> **Trading & Engineering Rules / 投資與工程規則**
> All target allocations, rebalancing bands, indicator definitions, signal thresholds, cooldowns, and engineering standards are specified in **[`RULES.md`](./RULES.md)** (the single source of truth). This README covers architecture, data schema, local workflows, testing, and deployment only.

---

## Purpose / 項目目的

- **Automated T-1 Snapshot**: Pulls IBKR Open Positions & Cash Report via the IBKR Flex Web Service together with 2-year daily closing prices from Yahoo Finance (`.L` listings and `GBPUSD=X`).
- **Zero-Look-Ahead Technical Indicators**: Computes Wilder's Smoothing `RSI(2)` / `RSI(14)`, simple moving averages (`MA4`, `MA30`, `MA200`), and 20-trading-day drawdown (`DD20`) strictly from completed official daily closes.
- **Actionable T+1 Signals**: Evaluates the rules defined in [`RULES.md`](./RULES.md) inside the browser—covering Core Portfolio rebalancing, Sector Shield locks, and the Dual-Engine Accelerator Pool—with mobile-friendly horizontal tables, inline editing guards, and JSON backup/restore.

---

## Architecture / 系統架構

The project uses a **static, zero-build architecture** with **`data.json` as the sole interface** between the backend sync job and the browser frontend:

```text
IBKR Flex Web Service (CSV) ──┐
                              ├──▶ scripts/sync_portfolio.py ──▶ data.json ──▶ index.html + js/engine.js
Yahoo Finance Chart API (2y) ─┘      (GitHub Actions cron)       (interface)     (GitHub Pages / Browser)
```

### Components / 核心組件

| Path | Role |
| :--- | :--- |
| [`index.html`](./index.html) | Browser UI built with React 18, Tailwind CSS, and Babel Standalone CDN (no bundler or build step). Fetches `./data.json` on load, merges with optional browser-local manual overrides, and persists UI tracking state (e.g., Sector Shield cooldown dates, Accelerator tracking, overrides) in `try/catch`-wrapped `localStorage`. |
| `js/engine.js` | Pure JavaScript rules and indicator module loaded as a plain global script by `index.html` and importable in Node.js via a `module.exports` guard. Houses Wilder indicator math, completed-close extraction, UK/LSE trading-day calculation (skipping weekends and UK bank holidays), and the signal evaluation engine. |
| [`scripts/sync_portfolio.py`](./scripts/sync_portfolio.py) | Standard-library-only Python 3.12 backend script (no third-party `pip` packages). Parses IBKR Flex CSVs (both multi-section `HEADER`/`DATA` format and plain CSV), fetches 2-year daily closes from Yahoo Finance, normalizes GBp (`÷ 100`) and USD (`÷ gbpUsdRate`) prices into GBP, applies anti-wipe and cost-basis zero guards against the previous snapshot, and writes `data.json`. |
| [`.github/workflows/daily_sync.yml`](./.github/workflows/daily_sync.yml) | Scheduled GitHub Actions workflow running Mon–Fri at `17:30 UTC` (London close) and `21:30 UTC` (US close), plus manual `workflow_dispatch`. Executes `scripts/sync_portfolio.py` using repository secrets and commits updated `data.json` via `github-actions[bot]`. |
| `.github/workflows/ci.yml` | Continuous integration workflow running on push and pull requests to check Python compilation and execute the Python and JavaScript test suites. |
| [`data.json`](./data.json) | Auto-generated portfolio & market-data snapshot committed by the sync workflow. The only contract between backend and frontend. |
| [`RULES.md`](./RULES.md) | Authoritative specification for all investment rules and engineering standards. |

### `data.json` as the Interface / `data.json` 介面約定

- **Producer**: `scripts/sync_portfolio.py` reads the existing `data.json` first (for anti-wipe and zero-cost-basis fallbacks) and writes a refreshed snapshot.
- **Consumer**: `index.html` fetches `./data.json?t=<timestamp>` with `cache: 'no-store'` on startup. When IBKR sync degrades to `CACHED_FALLBACK` or returns zero cost basis, the UI surfaces banner notices using the metadata fields below rather than silently overwriting user data.
- **Browser-local state**: Tracking fields not present in IBKR Flex (such as Sector Shield cooldown dates / below-`MA200` buy counts, Accelerator entry/cooldown dates, and manual overrides) live in browser `localStorage` and can be exported/imported as JSON from the dashboard UI.

---

## `data.json` Schema / `data.json` 資料結構

### Top-Level Fields

| Field | Type | Nullable | Description |
| :--- | :--- | :---: | :--- |
| `updatedAt` | `string` | No | UTC timestamp when `data.json` was generated (`"YYYY-MM-DD HH:MM UTC"`). |
| `ibkrSyncStatus` | `"LIVE" \| "CACHED_FALLBACK"` | No | `"LIVE"` when IBKR Flex returned fresh positions without error; `"CACHED_FALLBACK"` when previous positions were retained due to missing credentials, timeout, or API error. |
| `ibkrError` | `string` | Yes | Error message from the IBKR Flex sync attempt, or `null` when live sync succeeded. |
| `ibkrPositionsUpdatedAt` | `string` | Yes | UTC timestamp of the snapshot from which `ibkrPositions` originated (carries forward the last good timestamp during fallback). |
| `costBasisUpdatedAt` | `string` | Yes | UTC timestamp of the snapshot from which valid non-zero cost-basis figures originated. |
| `costBasisFallback` | `CostBasisFallback` | Yes | Present when IBKR returned `0`/missing cost basis for one or more open positions and previous valid values were carried forward; `null` otherwise. |
| `gbpUsdRate` | `number` | No | Latest completed daily close for `GBPUSD=X` (4 decimal places), used to convert USD-quoted tickers (e.g., `CRUD.L`) into GBP. |
| `freeCash` | `number` | Yes | Account ending/settled cash in GBP from the IBKR Cash Report (`BASE_SUMMARY` / `GBP`), rounded to 2 decimal places. |
| `ibkrPositions` | `Record<string, PositionEntry>` | No | Map of normalized uppercase ticker symbol to IBKR position and cost-basis data. |
| `marketData` | `Record<string, MarketDataEntry>` | No | Map of active LSE ticker symbol to GBP-normalized T-1 closing price and Wilder technical indicators. |

### Nested Objects

#### `CostBasisFallback` (`costBasisFallback`, when non-null)

| Field | Type | Description |
| :--- | :--- | :--- |
| `tickers` | `string[]` | Tickers whose `avgPrice`/`costBasis` fell back to the previous valid snapshot. |
| `fromUpdatedAt` | `string` | Timestamp of the snapshot whose cost basis was carried forward. |
| `reason` | `string` | Human-readable explanation shown in the dashboard status banner. |

#### `PositionEntry` (`ibkrPositions[ticker]`)

| Field | Type | Nullable | Description |
| :--- | :--- | :---: | :--- |
| `position` | `number` | No | Share quantity held. |
| `avgPrice` | `number` | Yes | Average cost-basis price per share (`CostBasisPrice`, or derived `costBasis / position`), rounded to 4 decimal places. |
| `costBasis` | `number` | Yes | Total cost basis (`CostBasisMoney`, or derived `position * avgPrice`), rounded to 2 decimal places. |

#### `MarketDataEntry` (`marketData[ticker]`)

All price and moving-average fields are normalized to **GBP (`£`)**—GBp-quoted LSE tickers are divided by `100`, and USD-quoted tickers are divided by `gbpUsdRate`.

| Field | Type | Nullable | Description |
| :--- | :--- | :---: | :--- |
| `priceGbp` | `number` | No | Latest completed T-1 official daily closing price in GBP (4 decimal places). |
| `rsi2` | `number` | No | 2-period Wilder's Smoothing RSI (`0`–`100`, 2 decimal places). |
| `rsi14` | `number` | No | 14-period Wilder's Smoothing RSI (`0`–`100`, 2 decimal places). |
| `ma4` | `number` | No | 4-day simple moving average in GBP (4 decimal places). |
| `ma30` | `number` | No | 30-day simple moving average in GBP (4 decimal places). |
| `ma200` | `number` | Yes | 200-day simple moving average in GBP (4 decimal places), or `null` if fewer than 200 completed daily bars are available. |
| `dd20Pct` | `number` | No | Percentage drawdown from the rolling 20-trading-day highest close: `((close / max20) - 1) * 100` (e.g., `-4.5` means `-4.50%`, 2 decimal places). |
| `lastBarDate` | `string` (optional) | Yes | UTC date (`"YYYY-MM-DD"`) of the latest completed T-1 official daily close bar used to compute the indicators above. Omitted if bar timestamps are unavailable. |

### Illustrative Example (Synthetic Placeholder Values)

```json
{
  "updatedAt": "2026-01-15 17:30 UTC",
  "ibkrSyncStatus": "LIVE",
  "ibkrError": null,
  "ibkrPositionsUpdatedAt": "2026-01-15 17:30 UTC",
  "costBasisUpdatedAt": "2026-01-15 17:30 UTC",
  "costBasisFallback": null,
  "gbpUsdRate": 1.25,
  "freeCash": 0.0,
  "ibkrPositions": {
    "EXAMPLE_ETF": {
      "position": 100.0,
      "avgPrice": 50.0,
      "costBasis": 5000.0
    }
  },
  "marketData": {
    "EXAMPLE_ETF": {
      "priceGbp": 52.5,
      "rsi2": 45.25,
      "rsi14": 53.1,
      "ma4": 52.1,
      "ma30": 51.4,
      "ma200": 49.8,
      "dd20Pct": -1.25,
      "lastBarDate": "2026-01-14"
    }
  }
}
```

---

## Local Preview / 本地預覽

Opening `index.html` directly via `file://` prevents `fetch('./data.json')` from loading due to browser origin restrictions. Serve the repository root with Python's built-in HTTP server instead:

```bash
python3 -m http.server 8000
```

Then open **<http://localhost:8000/>** in your browser.

> **Git Tip**: Because `github-actions[bot]` commits updated `data.json` snapshots twice per weekday, always run `git pull` before editing or pushing changes.

---

## Running the Sync Script & Secrets / 執行同步腳本與密鑰設定

### Required Secrets

`scripts/sync_portfolio.py` reads two environment variables (configured as **GitHub Repository Secrets** under *Settings → Secrets and variables → Actions*):

| Variable | Description |
| :--- | :--- |
| `IBKR_TOKEN` | IBKR Flex Web Service token (Account Management → Flex Web Service Configuration). |
| `IBKR_QUERY_ID` | IBKR Activity Flex Query ID configured to export **Open Positions** and **Cash Report** in CSV format. |

- **Never hardcode or commit secrets** to any tracked file (including `RULES.md` or `README.md`).
- For local testing, create a `.env` file in the repository root (already listed in [`.gitignore`](./.gitignore)):

```dotenv
IBKR_TOKEN=your_flex_token_here
IBKR_QUERY_ID=your_flex_query_id_here
```

`scripts/sync_portfolio.py` automatically loads `.env` if present without overriding environment variables already set by the shell or GitHub Actions.

### Running Locally

Requires **Python 3.12+** (standard library only; no `pip install` needed):

```bash
python3 scripts/sync_portfolio.py
```

- If `IBKR_TOKEN` and `IBKR_QUERY_ID` are unset, the script skips the IBKR Flex request, preserves cached `ibkrPositions` and `freeCash` from the existing `data.json` (`ibkrSyncStatus: "CACHED_FALLBACK"`), and still refreshes Yahoo Finance LSE market data.
- **NEVER commit a locally generated `data.json`**: running the script locally overwrites `data.json` in place. Discard local snapshot changes after testing (`git checkout -- data.json`) and let the GitHub Actions workflow manage `data.json` commits on `main`.

---

## Running Tests / 執行測試

All test suites run completely offline with zero external package installs (Python stdlib `unittest` and Node.js built-in `node:test`):

```bash
# 1. Python syntax check
python3 -m py_compile scripts/sync_portfolio.py

# 2. Python sync & indicator tests
python3 -m unittest discover tests/python

# 3. JavaScript rules engine & indicator tests (Node.js 18+)
node --test tests/js/
```

These checks are also automated on every push and pull request by `.github/workflows/ci.yml`.

---

## Deployment via GitHub Pages / GitHub Pages 部署

The dashboard is deployed directly as a static site from the **`main`** branch root (`/`) via **GitHub Pages**:

1. In GitHub repository **Settings → Pages**, set **Source** to **Deploy from a branch**, branch **`main`**, folder **`/ (root)`**.
2. Configure `IBKR_TOKEN` and `IBKR_QUERY_ID` under **Settings → Secrets and variables → Actions** and ensure Actions workflows have `contents: write` permission (already declared in `daily_sync.yml`).
3. On weekdays at `17:30 UTC` and `21:30 UTC`—or whenever triggered manually via **Actions → Daily IBUK & LSE Portfolio Sync → Run workflow**—GitHub Actions updates `data.json` on `main`, which automatically triggers a GitHub Pages redeploy to `https://casey-private.github.io/ibuk-dashboard/`.
4. Keep feature work on feature branches and merge into `main` only after CI passes; never push directly to `main` during development.