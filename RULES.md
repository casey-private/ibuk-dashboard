# IBUK Quantitative Investment Portfolio Dashboard — Project Rules

## 1. Project Architecture
- **Repo**: `casey-private/ibuk-dashboard` (Public repo, deployed via GitHub Pages on `main` branch)
- **Live URL**: `https://casey-private.github.io/ibuk-dashboard/`
- **Core Files**:
  - `index.html`: Single-file frontend dashboard (HTML / React / Tailwind CSS). Automatically reads `data.json` on load with LocalStorage fallback (must wrap LocalStorage reads in `try/catch`).
  - `scripts/sync_portfolio.py`: Automated Python backend that pulls IBKR Flex Query CSV + Yahoo Finance LSE (`.L`) historical daily # IBUK Quantitative Investment Portfolio Dashboard — Project Rules

## 1. Project Architecture
- **Repo**: `casey-private/ibuk-dashboard` (Public repo, deployed via GitHub Pages on `main` branch)
- **Live URL**: `https://casey-private.github.io/ibuk-dashboard/`
- **Core Files**:
  - `index.html`: Single-file frontend dashboard (HTML / React / Tailwind CSS). Automatically reads `data.json` on load with LocalStorage fallback (must wrap LocalStorage reads in `try/catch`).
  - `scripts/sync_portfolio.py`: Automated Python backend that pulls IBKR Flex Query CSV + Yahoo Finance LSE (`.L`) historical daily closes (**minimum 15 months / ≥ 250 trading days** to compute `MA200` and `DD20`), computes Wilder's Smoothing indicators, and outputs `data.json`.
  - `.github/workflows/daily_sync.yml`: Automated GitHub Actions cron running Mon–Fri at 17:30 UTC (London close) and 21:30 UTC (US close), committing updated `data.json` via `github-actions[bot]`.
  - `data.json`: Auto-generated portfolio snapshot.

## 2. Security, Data Integrity & Git Workflow Rules (CRITICAL)
- **NEVER hardcode secrets**: `IBKR_TOKEN`, `IBKR_QUERY_ID`, and any API keys must NEVER be committed to code or `RULES.md`. They live in GitHub Repository Secrets. For local Python testing, use a local `.env` file and ensure `.env` is listed in `.gitignore`.
- **Always `git pull` before editing or pushing**: `github-actions[bot]` commits `data.json` twice daily. Always pull latest `main` first to avoid merge conflicts.
- **Anti-wipe protection in `sync_portfolio.py`**: IBKR Flex servers occasionally time out. Never overwrite `ibkrPositions` or `freeCash` in `data.json` with empty/null values; always inherit the previous valid `data.json` values if IBKR fails.
- **Zero look-ahead / Close-price integrity**: All technical indicators (`RSI(2)`, `RSI(14)`, `MA4`, `MA30`, `MA200`, `DD20`) must be calculated strictly from **T-1 official daily closing prices**. NEVER overwrite the previous trading day's official close with intraday `regularMarketPrice` if today's daily bar has not yet closed.

## 3. Quantitative Investment Rules (v3.0 — Standalone Option 4A)
- **Account**: Interactive Brokers UK (IBUK) — UK Stocks & Shares ISA, base currency GBP, Tiered commissions. Operated as a **100% standalone global portfolio**.
- **Unified Denominator (Total NAV = 100.0%)**: ALL asset weights, funding gaps (`Difference`), and `CSH2` ladder tiers are calculated strictly against **Total NAV**. The legacy dual-denominator `True CSH2 %` formula is permanently retired.
- **Currency & Indicators**:
  - Core Portfolio is **100% GBP-settled** on LSE. Only Accelerator Runway B (`CRUD.L`) is USD-quoted and requires `GBPUSD=X` conversion.
  - LSE tickers quoted in pence (GBp: `CSH2.L`, `SJPA.L`, `SGLN.L`, `LQQ3.L`) must be divided by `100` to display prices, `MA4`, `MA30`, and `MA200` consistently in GBP (£).
  - `RSI(2)` and `RSI(14)` must use **Wilder's Smoothing** on daily closes; `DD20` is percentage drawdown from the rolling 20-trading-day highest close (`(Close / Rolling20DMaxClose) - 1`).
- **Execution Cadence & Priority Order (Unified T+1)**:
  - Check T-1 close signals after market close; execute orders on **T+1 during London 14:30–16:00 GMT** using Limit Orders (no intraday monitoring, no pre-placed GTC buy grids).
  - Daily capital priority order: **(1) Exits / Take-Profits (replenish `CSH2`) ➔ (2) Core Rebalancing Buys ➔ (3) Accelerator Entries**.

### Core Portfolio (95.0% Target Allocation — 100% GBP LSE)
- **Regional Backbone (52.0%)**:
  - **VNRT** (`VNRT.L`, North America Large Cap, GBP): **20.0%**
  - **EXCS** (`EXCS.L`, EM ex-China, GBP): **12.0%**
  - **SJPA** (`SJPA.L`, Japan, GBp ÷ 100): **10.0%**
  - **VERX** (`VERX.L`, Europe ex-UK, GBP): **10.0%**
- **Defensive / Cyclical Sector Shields (18.0%)**:
  - **XWHS** (`XWHS.L`, Global Health Care, GBP): **6.0%**
  - **XWUS** (`XWUS.L`, Global Utilities, GBP): **6.0%**
  - **XWES** (`XWES.L`, Global Energy, GBP): **6.0%**
- **Real Asset Hedge (5.0%)**:
  - **SGLN** (`SGLN.L`, Physical Gold ETC GBP, GBp ÷ 100 — replaces `IGLN`): **5.0%**
- **Defense & Ammo Pool (20.0% Baseline)**:
  - **CSH2** (`CSH2.L`, GBP Overnight Money Market, GBp ÷ 100): **20.0%** (Also parks idle 5.0% Accelerator capital; displays ~25.0% when both Accelerator runways are flat.)
- *(Retired & removed from active targets: `MIDD`, `SAUS`, `IGLN`.)*

### Core Trading Signals
- **CSH2 Two-Tier Buy Ladder (on Total NAV)**:
  - **`CSH2 >= 17.5%` (Normal Mode)**: Buy if T-1 `RSI(2) < 15` AND `Difference <= -£200`.
  - **`15.0% <= CSH2 < 17.5%` (Tightened Defense)**: Buy ONLY if T-1 `RSI(2) < 5` AND `Difference <= -£300`. Pause all new Accelerator entries.
  - **`CSH2 < 15.0%` (Hard Circuit Breaker)**: **HALT ALL BUYS**. No single trade may push `CSH2` below `15.0%`.
- **Core Take-Profit / Lock-In Signal (Anti-Churn)**:
  - Trigger Sell (trim excess back to target weight, min trade `>= £200`) if EITHER:
    1. **Momentum Lock-In**: Overweight `>= +1.0%` of Total NAV AND T-1 `RSI(2) > 85`; OR
    2. **Hard Drift Trim**: Overweight `>= +2.0%` of Total NAV (unconditional).
  - Proceeds first fund any qualifying same-day Core Buy; remainder sweeps into `CSH2`.
- **Sector Shield 3-Layer Anti-Falling-Knife Lock (Applies ONLY to `XWHS`, `XWUS`, `XWES`)**:
  1. **10-Trading-Day Cooldown**: After any mechanical buy on a sector shield, block further buys on that same ticker for **10 trading days**.
  2. **Deep Bear Halt**: If T-1 close `< MA200 * 0.85`, halt mechanical buys and flag for manual review until price recovers `>= MA200 * 0.85`.
  3. **Max 2 Buys Below `MA200`**: Unlimited buys while T-1 close `>= MA200` (subject to 10-TD cooldown). While T-1 close `< MA200`, cap mechanical buys at **2 total**; automatically reset counter to `0` once T-1 close recovers `>= MA200`.

### Dual-Engine Accelerator Pool (5.0% Total Cap — 2.5% + 2.5% Single-Shot)
- **Strict Isolation & No Idle Cash**: Excluded from Core Rebalancing. Idle capital stays in `CSH2` earning interest. Never pre-place GTC buy grids and never average down. Upon any exit, sweep 100% of proceeds (principal + P&L) back into `CSH2` immediately.
- **Post-Trade `CSH2 >= 17.5%` Gate & Tie-Breaker**:
  - Always deduct same-day Core Buys first, then check Accelerator runways sequentially.
  - Each 2.5% single-shot entry MUST leave **post-trade `CSH2 >= 17.5%`** (i.e., `>= 20.0%` pre-trade to open 1 runway; `>= 22.5%` pre-trade to open both on the same day).
  - **Same-Day Dual-Trigger Tie-Breaker**: If both `LQQ3` and `CRUD` trigger on the same day and post-Core `CSH2` is `20.0% – 22.4%` (only enough for 1 shot), prioritize **`CRUD`** and skip `LQQ3`.

- **Runway A — `LQQ3` (`LQQ3.L`, 3x NASDAQ 100, Max 2.5% Total NAV)**:
  - **Trend Gate**: `VNRT` T-1 close `>= VNRT MA200 * 0.97` (prevents catching knives in prolonged bear markets).
  - **Entry (Single-Shot 2.5%)**: `LQQ3 DD20 <= -18%` AND `LQQ3 RSI(2) < 15` (and not in cooldown).
  - **Take Profit**: Return `>= +18%` OR (`VNRT RSI(2) > 85` AND return `>= +5%`) ➔ sell **50%** back to `CSH2`, move stop on remaining 50% to **breakeven (avg. cost)**, full exit on breakeven hit or Day 30.
  - **Hard Price Stop-Loss**: Return `<= -20%` ➔ unconditional full exit to `CSH2` + **15-trading-day cooldown**.
  - **Hard Time Stop-Loss**: **30 trading days** (excluding weekends) from entry ➔ unconditional full exit to `CSH2` (health-check alert at Day 15).

- **Runway B — `CRUD` (`CRUD.L`, WTI Crude Oil ETC, Max 2.5% Total NAV)**:
  - **Trend Gate**: None (near-zero correlation with equities).
  - **Entry (Single-Shot 2.5%)**: `CRUD DD20 <= -10%` AND `CRUD RSI(2) < 10` (and not in cooldown).
  - **Take Profit**: Return `>= +10%` OR (`CRUD RSI(2) > 85` AND return `>= +3%`) ➔ **100% full exit** to `CSH2`.
  - **Hard Price Stop-Loss**: Return `<= -15%` ➔ unconditional full exit to `CSH2` + **10-trading-day cooldown**.
  - **Hard Time Stop-Loss**: **30 trading days** from entry ➔ unconditional full exit to `CSH2` (prevents futures contango decay).

- **Legacy Transition Clause (Current `LQQ3` Position Opened `2026-11-17`)**:
  - Let the existing `LQQ3` swing position (originally 21 shares, ~3.7% NAV, avg. cost ~20,287 GBp) exit naturally under legacy levels: TP1 at ~23,930 GBp (`+18%`) or `VNRT RSI(2) > 85` (w/ `>= +5%` return) to sell half & push stop to breakeven; Hard Price SL at `16,200 GBp`; Hard Time SL at **30 trading days** from `2026-11-17`.
  - **2026-12-01 Update**: During the afternoon rebalancing on `2026-11-30`, anticipating `VNRT RSI(2) > 85` alongside `> +10%` unrealized gain, executed TP1 by selling **11 shares** of `LQQ3` at `22,350 GBp` (`£2,458.50`). Remaining **10 shares** now carry an updated cost basis of **`£2,029`**, protected by an active OCA bracket order: upper Take-Profit Limit at **`26,373 GBp`** and lower Breakeven Stop-Limit (**Stop `20,287 GBp` / Limit `20,000 GBp`**). The **30-trading-day** hard time stop (with `2026-11-17` as Day 0) remains in effect.
  - Pause new `CRUD` entries while this remaining legacy `LQQ3` position remains open. Once fully exited to `CSH2`, transition permanently to the 2.5% + 2.5% single-shot rules above.

## 4. UI/UX & Engineering Standards
- Must stay mobile-friendly (iPhone Safari/Chrome).
- Keep the first column (Ticker / Name) frozen (`sticky left-0`) for horizontal scrolling on mobile.
- Prevent awkward line breaks (`whitespace-nowrap`) on currency gaps, weights, and status badges.
- **Input & Calculation Guards**: Block `<= 0` inline price edits to prevent `Infinity`/`NaN` share calculations; use UTC-safe date parsing for trading-day counters; allow editable tracking fields for Sector Shield cooldown dates / below-`MA200` buy counts and Accelerator entry / cooldown dates.closes (**minimum 15 months / ≥ 250 trading days** to compute `MA200` and `DD20`), computes Wilder's Smoothing indicators, and outputs `data.json`.
  - `.github/workflows/daily_sync.yml`: Automated GitHub Actions cron running Mon–Fri at 17:30 UTC (London close) and 21:30 UTC (US close), committing updated `data.json` via `github-actions[bot]`.
  - `data.json`: Auto-generated portfolio snapshot.

## 2. Security, Data Integrity & Git Workflow Rules (CRITICAL)
- **NEVER hardcode secrets**: `IBKR_TOKEN`, `IBKR_QUERY_ID`, and any API keys must NEVER be committed to code or `RULES.md`. They live in GitHub Repository Secrets. For local Python testing, use a local `.env` file and ensure `.env` is listed in `.gitignore`.
- **Always `git pull` before editing or pushing**: `github-actions[bot]` commits `data.json` twice daily. Always pull latest `main` first to avoid merge conflicts.
- **Anti-wipe protection in `sync_portfolio.py`**: IBKR Flex servers occasionally time out. Never overwrite `ibkrPositions` or `freeCash` in `data.json` with empty/null values; always inherit the previous valid `data.json` values if IBKR fails.
- **Zero look-ahead / Close-price integrity**: All technical indicators (`RSI(2)`, `RSI(14)`, `MA4`, `MA30`, `MA200`, `DD20`) must be calculated strictly from **T-1 official daily closing prices**. NEVER overwrite the previous trading day's official close with intraday `regularMarketPrice` if today's daily bar has not yet closed.

## 3. Quantitative Investment Rules (v3.0 — Standalone Option 4A)
- **Account**: Interactive Brokers UK (IBUK) — UK Stocks & Shares ISA, base currency GBP, Tiered commissions. Operated as a **100% standalone global portfolio**.
- **Unified Denominator (Total NAV = 100.0%)**: ALL asset weights, funding gaps (`Difference`), and `CSH2` ladder tiers are calculated strictly against **Total NAV**. The legacy dual-denominator `True CSH2 %` formula is permanently retired.
- **Currency & Indicators**:
  - Core Portfolio is **100% GBP-settled** on LSE. Only Accelerator Runway B (`CRUD.L`) is USD-quoted and requires `GBPUSD=X` conversion.
  - LSE tickers quoted in pence (GBp: `CSH2.L`, `SJPA.L`, `SGLN.L`, `LQQ3.L`) must be divided by `100` to display prices, `MA4`, `MA30`, and `MA200` consistently in GBP (£).
  - `RSI(2)` and `RSI(14)` must use **Wilder's Smoothing** on daily closes; `DD20` is percentage drawdown from the rolling 20-trading-day highest close (`(Close / Rolling20DMaxClose) - 1`).
- **Execution Cadence & Priority Order (Unified T+1)**:
  - Check T-1 close signals after market close; execute orders on **T+1 during London 14:30–16:00 GMT** using Limit Orders (no intraday monitoring, no pre-placed GTC buy grids).
  - Daily capital priority order: **(1) Exits / Take-Profits (replenish `CSH2`) ➔ (2) Core Rebalancing Buys ➔ (3) Accelerator Entries**.

### Core Portfolio (95.0% Target Allocation — 100% GBP LSE)
- **Regional Backbone (52.0%)**:
  - **VNRT** (`VNRT.L`, North America Large Cap, GBP): **20.0%**
  - **EXCS** (`EXCS.L`, EM ex-China, GBP): **12.0%**
  - **SJPA** (`SJPA.L`, Japan, GBp ÷ 100): **10.0%**
  - **VERX** (`VERX.L`, Europe ex-UK, GBP): **10.0%**
- **Defensive / Cyclical Sector Shields (18.0%)**:
  - **XWHS** (`XWHS.L`, Global Health Care, GBP): **6.0%**
  - **XWUS** (`XWUS.L`, Global Utilities, GBP): **6.0%**
  - **XWES** (`XWES.L`, Global Energy, GBP): **6.0%**
- **Real Asset Hedge (5.0%)**:
  - **SGLN** (`SGLN.L`, Physical Gold ETC GBP, GBp ÷ 100 — replaces `IGLN`): **5.0%**
- **Defense & Ammo Pool (20.0% Baseline)**:
  - **CSH2** (`CSH2.L`, GBP Overnight Money Market, GBp ÷ 100): **20.0%** (Also parks idle 5.0% Accelerator capital; displays ~25.0% when both Accelerator runways are flat.)
- *(Retired & removed from active targets: `MIDD`, `SAUS`, `IGLN`.)*

### Core Trading Signals
- **CSH2 Two-Tier Buy Ladder (on Total NAV)**:
  - **`CSH2 >= 17.5%` (Normal Mode)**: Buy if T-1 `RSI(2) < 15` AND `Difference <= -£200`.
  - **`15.0% <= CSH2 < 17.5%` (Tightened Defense)**: Buy ONLY if T-1 `RSI(2) < 5` AND `Difference <= -£300`. Pause all new Accelerator entries.
  - **`CSH2 < 15.0%` (Hard Circuit Breaker)**: **HALT ALL BUYS**. No single trade may push `CSH2` below `15.0%`.
- **Core Take-Profit / Lock-In Signal (Anti-Churn)**:
  - Trigger Sell (trim excess back to target weight, min trade `>= £200`) if EITHER:
    1. **Momentum Lock-In**: Overweight `>= +1.0%` of Total NAV AND T-1 `RSI(2) > 85`; OR
    2. **Hard Drift Trim**: Overweight `>= +2.0%` of Total NAV (unconditional).
  - Proceeds first fund any qualifying same-day Core Buy; remainder sweeps into `CSH2`.
- **Sector Shield 3-Layer Anti-Falling-Knife Lock (Applies ONLY to `XWHS`, `XWUS`, `XWES`)**:
  1. **10-Trading-Day Cooldown**: After any mechanical buy on a sector shield, block further buys on that same ticker for **10 trading days**.
  2. **Deep Bear Halt**: If T-1 close `< MA200 * 0.85`, halt mechanical buys and flag for manual review until price recovers `>= MA200 * 0.85`.
  3. **Max 2 Buys Below `MA200`**: Unlimited buys while T-1 close `>= MA200` (subject to 10-TD cooldown). While T-1 close `< MA200`, cap mechanical buys at **2 total**; automatically reset counter to `0` once T-1 close recovers `>= MA200`.

### Dual-Engine Accelerator Pool (5.0% Total Cap — 2.5% + 2.5% Single-Shot)
- **Strict Isolation & No Idle Cash**: Excluded from Core Rebalancing. Idle capital stays in `CSH2` earning interest. Never pre-place GTC buy grids and never average down. Upon any exit, sweep 100% of proceeds (principal + P&L) back into `CSH2` immediately.
- **Post-Trade `CSH2 >= 17.5%` Gate & Tie-Breaker**:
  - Always deduct same-day Core Buys first, then check Accelerator runways sequentially.
  - Each 2.5% single-shot entry MUST leave **post-trade `CSH2 >= 17.5%`** (i.e., `>= 20.0%` pre-trade to open 1 runway; `>= 22.5%` pre-trade to open both on the same day).
  - **Same-Day Dual-Trigger Tie-Breaker**: If both `LQQ3` and `CRUD` trigger on the same day and post-Core `CSH2` is `20.0% – 22.4%` (only enough for 1 shot), prioritize **`CRUD`** and skip `LQQ3`.

- **Runway A — `LQQ3` (`LQQ3.L`, 3x NASDAQ 100, Max 2.5% Total NAV)**:
  - **Trend Gate**: `VNRT` T-1 close `>= VNRT MA200 * 0.97` (prevents catching knives in prolonged bear markets).
  - **Entry (Single-Shot 2.5%)**: `LQQ3 DD20 <= -18%` AND `LQQ3 RSI(2) < 15` (and not in cooldown).
  - **Take Profit**: Return `>= +18%` OR (`VNRT RSI(2) > 85` AND return `>= +5%`) ➔ sell **50%** back to `CSH2`, move stop on remaining 50% to **breakeven (avg. cost)**, full exit on breakeven hit or Day 30.
  - **Hard Price Stop-Loss**: Return `<= -20%` ➔ unconditional full exit to `CSH2` + **15-trading-day cooldown**.
  - **Hard Time Stop-Loss**: **30 trading days** (excluding weekends) from entry ➔ unconditional full exit to `CSH2` (health-check alert at Day 15).

- **Runway B — `CRUD` (`CRUD.L`, WTI Crude Oil ETC, Max 2.5% Total NAV)**:
  - **Trend Gate**: None (near-zero correlation with equities).
  - **Entry (Single-Shot 2.5%)**: `CRUD DD20 <= -10%` AND `CRUD RSI(2) < 10` (and not in cooldown).
  - **Take Profit**: Return `>= +10%` OR (`CRUD RSI(2) > 85` AND return `>= +3%`) ➔ **100% full exit** to `CSH2`.
  - **Hard Price Stop-Loss**: Return `<= -15%` ➔ unconditional full exit to `CSH2` + **10-trading-day cooldown**.
  - **Hard Time Stop-Loss**: **30 trading days** from entry ➔ unconditional full exit to `CSH2` (prevents futures contango decay).

- **Legacy Transition Clause (Current 21-Share `LQQ3` Position Opened `2026-11-17`)**:
  - Let the existing 21 shares of `LQQ3` (~3.7% NAV, avg. cost ~20,287 GBp) exit naturally under legacy levels: TP1 at ~23,930 GBp (`+18%`) or `VNRT RSI(2) > 85` (w/ `>= +5%` return) to sell half & push stop to breakeven; Hard Price SL at `16,200 GBp`; Hard Time SL at **30 trading days** from `2026-11-17`.
  - Pause new `CRUD` entries while this legacy 21-share `LQQ3` position remains open. Once fully exited to `CSH2`, transition permanently to the 2.5% + 2.5% single-shot rules above.

## 4. UI/UX & Engineering Standards
- Must stay mobile-friendly (iPhone Safari/Chrome).
- Keep the first column (Ticker / Name) frozen (`sticky left-0`) for horizontal scrolling on mobile.
- Prevent awkward line breaks (`whitespace-nowrap`) on currency gaps, weights, and status badges.
- **Input & Calculation Guards**: Block `<= 0` inline price edits to prevent `Infinity`/`NaN` share calculations; use UTC-safe date parsing for trading-day counters; allow editable tracking fields for Sector Shield cooldown dates / below-`MA200` buy counts and Accelerator entry / cooldown dates.
