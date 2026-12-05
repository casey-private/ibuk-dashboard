'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { evaluate } = require('../../js/engine.js');

// Helper: build a clean £100,000 Total NAV baseline portfolio (exact target weights,
// 25% CSH2 when both Accelerator runways are flat, 0 free cash unless overridden)
function makeBaselineHoldings(overrides = {}) {
  const base = [
    { ticker: 'CSH2', targetPct: 20.0, position: 5000, avgPrice: 5, price: 5, costBasis: 25000, rsi2: 50, rsi14: 50, ma4: 5, ma30: 5, ma200: 5, dd20Pct: 0, category: 'defensive' },
    { ticker: 'VNRT', targetPct: 20.0, position: 200, avgPrice: 100, price: 100, costBasis: 20000, rsi2: 50, rsi14: 50, ma4: 100, ma30: 100, ma200: 100, dd20Pct: 0, category: 'core' },
    { ticker: 'EXCS', targetPct: 12.0, position: 1200, avgPrice: 10, price: 10, costBasis: 12000, rsi2: 50, rsi14: 50, ma4: 10, ma30: 10, ma200: 10, dd20Pct: 0, category: 'core' },
    { ticker: 'SJPA', targetPct: 10.0, position: 200, avgPrice: 50, price: 50, costBasis: 10000, rsi2: 50, rsi14: 50, ma4: 50, ma30: 50, ma200: 50, dd20Pct: 0, category: 'core' },
    { ticker: 'VERX', targetPct: 10.0, position: 250, avgPrice: 40, price: 40, costBasis: 10000, rsi2: 50, rsi14: 50, ma4: 40, ma30: 40, ma200: 40, dd20Pct: 0, category: 'core' },
    { ticker: 'XWHS', targetPct: 6.0, position: 120, avgPrice: 50, price: 50, costBasis: 6000, rsi2: 50, rsi14: 50, ma4: 50, ma30: 50, ma200: 50, dd20Pct: 0, category: 'shield' },
    { ticker: 'XWUS', targetPct: 6.0, position: 150, avgPrice: 40, price: 40, costBasis: 6000, rsi2: 50, rsi14: 50, ma4: 40, ma30: 40, ma200: 40, dd20Pct: 0, category: 'shield' },
    { ticker: 'XWES', targetPct: 6.0, position: 120, avgPrice: 50, price: 50, costBasis: 6000, rsi2: 50, rsi14: 50, ma4: 50, ma30: 50, ma200: 50, dd20Pct: 0, category: 'shield' },
    { ticker: 'SGLN', targetPct: 5.0, position: 100, avgPrice: 50, price: 50, costBasis: 5000, rsi2: 50, rsi14: 50, ma4: 50, ma30: 50, ma200: 50, dd20Pct: 0, category: 'hedge' },
    { ticker: 'LQQ3', targetPct: 0.0, position: 0, avgPrice: 0, price: 200, costBasis: 0, rsi2: 50, rsi14: 50, ma4: 200, ma30: 200, ma200: 200, dd20Pct: 0, category: 'accelerator' },
    { ticker: 'CRUD', targetPct: 0.0, position: 0, avgPrice: 0, price: 10, costBasis: 0, rsi2: 50, rsi14: 50, ma4: 10, ma30: 10, ma200: 10, dd20Pct: 0, category: 'accelerator' }
  ];
  return base.map(h => (overrides[h.ticker] ? { ...h, ...overrides[h.ticker] } : h));
}

function defaultShieldState(overrides = {}) {
  return {
    XWHS: { lastBuyDate: '', belowMa200Buys: 0 },
    XWUS: { lastBuyDate: '', belowMa200Buys: 0 },
    XWES: { lastBuyDate: '', belowMa200Buys: 0 },
    ...overrides
  };
}

function defaultAccelConfig(overrides = {}) {
  return {
    legacyLqq3Active: false,
    lqq3EntryDate: '',
    lqq3Tp1Executed: false,
    lqq3LegacyCostBasisGbp: 2029.0,
    lqq3LegacyUpperTpGbp: 263.73,
    lqq3LegacyBeStopGbp: 202.87,
    lqq3LegacyBeLimitGbp: 200.00,
    lqq3CooldownStartDate: '',
    crudEntryDate: '',
    crudCooldownStartDate: '',
    ...overrides
  };
}

function rowOf(res, ticker) {
  return res.rows.find(r => r.ticker === ticker);
}

describe('RULES.md §3 — CSH2 Two-Tier Buy Ladder & 15% Hard Floor', () => {
  it('Normal Mode (CSH2 >= 17.5%): buys when RSI(2) < 15 and gap >= £200; WATCH_BUY if gap < £200', () => {
    // Total NAV = £100,000; VNRT target £20,000 -> hold £19,000 (gap £1,000, RSI=10) => BUY 10 shares
    // EXCS target £12,000 -> hold £11,850 (gap £150, RSI=10) => WATCH_BUY
    const holdings = makeBaselineHoldings({
      CSH2: { position: 5230 }, // £26,150 = 26.15%
      VNRT: { position: 190, rsi2: 10 }, // £19,000
      EXCS: { position: 1185, rsi2: 10 } // £11,850
    });
    const res = evaluate({
      holdings,
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(res.currentLadderTier, 'NORMAL');
    assert.equal(res.effectiveLadderTier, 'NORMAL');
    assert.equal(rowOf(res, 'CSH2').signal.code, 'NORMAL_POOL');
    assert.equal(rowOf(res, 'VNRT').signal.code, 'BUY');
    assert.equal(res.totalCoreBuySpend, 1000);
    assert.equal(rowOf(res, 'EXCS').signal.code, 'WATCH_BUY');
  });

  it('Tightened Defense (15.0% <= CSH2 < 17.5%): requires RSI(2) < 5 and gap >= £300, pauses accelerators', () => {
    // Total NAV = £100,000; CSH2 = £16,500 (16.5%)
    // VNRT underweight £500 with RSI=4 -> BUY_TIGHTENED
    // EXCS underweight £500 with RSI=10 -> TIGHTENED_FILTER
    // SJPA underweight £250 with RSI=3 -> WATCH_BUY (< £300)
    // CRUD technically triggered -> GATE_BLOCKED
    const holdings = makeBaselineHoldings({
      CSH2: { position: 3300 }, // £16,500 (16.5%)
      VNRT: { position: 195, rsi2: 4 }, // £19,500 (gap £500)
      EXCS: { position: 1150, rsi2: 10 }, // £11,500 (gap £500)
      SJPA: { position: 195, rsi2: 3 }, // £9,750 (gap £250)
      VERX: { position: 493.75 } // £19,750 to keep NAV £100k (WAIT: VERX would trigger TP! Use freeCash instead!)
    });
    // Better: keep other core at target and use freeCash to keep NAV = £100,000 without triggering TP
    const cleanHoldings = makeBaselineHoldings({
      CSH2: { position: 3300 }, // £16,500
      VNRT: { position: 195, rsi2: 4 }, // £19,500 (gap £500)
      EXCS: { position: 1150, rsi2: 10 }, // £11,500 (gap £500)
      SJPA: { position: 195, rsi2: 3 }, // £9,750 (gap £250)
      CRUD: { dd20Pct: -12, rsi2: 5 }
    });
    // Sum of positions = 100000 - 8500 - 500 - 500 - 250 = 90250; add freeCash = 9750 -> NAV = 100000
    const res = evaluate({
      holdings: cleanHoldings,
      freeCash: 9750,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(res.currentLadderTier, 'TIGHTENED');
    assert.equal(res.effectiveLadderTier, 'TIGHTENED');
    assert.equal(res.buyRsiThreshold, 5);
    assert.equal(res.buyMinGapGbp, 300);
    assert.equal(rowOf(res, 'CSH2').signal.code, 'TIGHTENED');
    assert.equal(rowOf(res, 'VNRT').signal.code, 'BUY_TIGHTENED');
    assert.equal(rowOf(res, 'EXCS').signal.code, 'TIGHTENED_FILTER');
    assert.equal(rowOf(res, 'SJPA').signal.code, 'WATCH_BUY');
    assert.equal(rowOf(res, 'CRUD').signal.code, 'GATE_BLOCKED');
    assert.equal(res.maxAccelShots, 0);
  });

  it('Hard Circuit Breaker (CSH2 < 15.0%): halts all core buys and never breaches 15% floor', () => {
    const holdings = makeBaselineHoldings({
      CSH2: { position: 2900 }, // £14,500 (14.5%)
      VNRT: { position: 190, rsi2: 3 } // gap £1,000
    });
    const res = evaluate({
      holdings,
      freeCash: 11500, // NAV = £100,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(res.currentLadderTier, 'CIRCUIT_BREAKER');
    assert.equal(res.effectiveLadderTier, 'CIRCUIT_BREAKER');
    assert.equal(rowOf(res, 'CSH2').signal.code, 'CIRCUIT_BREAKER');
    assert.equal(rowOf(res, 'VNRT').signal.code, 'HALTED_CB');
    assert.equal(res.totalCoreBuySpend, 0);
  });

  it('15.0% hard floor caps single buy and blocks subsequent buys (lowest RSI first)', () => {
    // NAV = £100,000; CSH2 = £18,000 (18.0% -> NORMAL, £3,000 above 15% floor)
    // EXCS: gap £2,500, RSI=2 (priority 1) -> buys £2,500 (drops CSH2 to 15.5% TIGHTENED, £500 above floor)
    // VNRT: gap £1,000, RSI=4 (priority 2, passes TIGHTENED RSI<5 & gap>=£300) -> capped to £500 (5 shares @ £100 -> BUY_CAPPED)
    // SJPA: gap £500, RSI=4.5 (priority 3) -> FLOOR_BLOCKED (0 budget left)
    const holdings = makeBaselineHoldings({
      CSH2: { position: 3600 }, // £18,000
      EXCS: { position: 950, rsi2: 2 }, // £9,500 (gap £2,500)
      VNRT: { position: 190, rsi2: 4 }, // £19,000 (gap £1,000)
      SJPA: { position: 190, rsi2: 4.5 } // £9,500 (gap £500)
    });
    const res = evaluate({
      holdings,
      freeCash: 11000, // NAV = £100,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(rowOf(res, 'EXCS').signal.code, 'BUY');
    assert.equal(rowOf(res, 'VNRT').signal.code, 'BUY_CAPPED');
    assert.equal(rowOf(res, 'SJPA').signal.code, 'FLOOR_BLOCKED');
    assert.equal(res.totalCoreBuySpend, 3000);
    assert.equal(res.postCoreCsh2Pct, 15.0);
  });

  it('F3: re-evaluates 17.5% Tightened Defense tier dynamically across sequential Core buys', () => {
    // NAV = £100,000; CSH2 = £18,000 (18.0% -> NORMAL)
    // Priority 1: SJPA RSI=3, gap £1,500 -> BUY £1,500 (CSH2 drops to 16.5% -> now TIGHTENED!)
    // Priority 2: EXCS RSI=4, gap £500 -> passes TIGHTENED (RSI<5 & gap>=£300) -> BUY_TIGHTENED £500 (CSH2 -> 16.0%)
    // Priority 3: VNRT RSI=12, gap £1,000 -> filtered by TIGHTENED (RSI>=5) -> TIGHTENED_FILTER (NOT bought!)
    const holdings = makeBaselineHoldings({
      CSH2: { position: 3600 }, // £18,000
      SJPA: { position: 170, rsi2: 3 }, // £8,500 (gap £1,500)
      EXCS: { position: 1150, rsi2: 4 }, // £11,500 (gap £500)
      VNRT: { position: 190, rsi2: 12 } // £19,000 (gap £1,000)
    });
    const res = evaluate({
      holdings,
      freeCash: 10000, // NAV = £100,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(rowOf(res, 'SJPA').signal.code, 'BUY');
    assert.equal(rowOf(res, 'EXCS').signal.code, 'BUY_TIGHTENED');
    assert.equal(rowOf(res, 'VNRT').signal.code, 'TIGHTENED_FILTER');
    assert.equal(res.totalCoreBuySpend, 2000);
    assert.equal(res.postCoreCsh2Pct, 16.0);
  });
});

describe('RULES.md §3 — Core Take-Profit & Priority Order (Step 1 -> Step 2 -> Step 3)', () => {
  it('triggers Momentum Lock-In (>=+1% & RSI>85 & >=£200) and Hard Drift Trim (>=+2% & >=£200)', () => {
    // NAV = £100,000
    // VNRT: target 20% (£20,000), hold £21,200 (+1.2%), RSI=88 -> TAKE_PROFIT (momentum)
    // EXCS: target 12% (£12,000), hold £14,500 (+2.5%), RSI=40 -> TAKE_PROFIT (hard drift)
    // SJPA: target 10% (£10,000), hold £11,200 (+1.2%), RSI=70 -> HOLD (not >=+2%, RSI<=85)
    const holdings = makeBaselineHoldings({
      CSH2: { position: 4020 }, // £20,100
      VNRT: { position: 212, rsi2: 88 }, // £21,200
      EXCS: { position: 1450, rsi2: 40 }, // £14,500
      SJPA: { position: 224, rsi2: 70 } // £11,200
    });
    const res = evaluate({
      holdings,
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(rowOf(res, 'VNRT').signal.code, 'TAKE_PROFIT');
    assert.equal(rowOf(res, 'EXCS').signal.code, 'TAKE_PROFIT');
    assert.equal(rowOf(res, 'SJPA').signal.code, 'HOLD');
    assert.equal(res.step1CoreExitProceeds, 1200 + 2500);
  });

  it('F6: ensures Core TP integer share count executes >= £200 on high-priced ETFs like VNRT', () => {
    // Small NAV = £10,000; VNRT target 20% (£2,000), price £137.78, hold 16 shares (£2,204.48, +2.04% overweight, diff £204.48 >= £200)
    // Math.round(204.48 / 137.78) = 1 (£137.78 < £200), so must ceil to 2 shares (£275.56 >= £200)
    const holdings = [
      { ticker: 'CSH2', targetPct: 20, position: 500, avgPrice: 5, price: 5, costBasis: 2500, rsi2: 50, ma200: 5, dd20Pct: 0 },
      { ticker: 'VNRT', targetPct: 20, position: 16, avgPrice: 120, price: 137.78, costBasis: 1920, rsi2: 50, ma200: 130, dd20Pct: 0 }
    ];
    const res = evaluate({
      holdings,
      freeCash: 5295.52, // NAV = £10,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(rowOf(res, 'VNRT').signal.code, 'TAKE_PROFIT');
    assert.match(rowOf(res, 'VNRT').signal.label, /~2 股/);
    assert.equal(Number(res.step1CoreExitProceeds.toFixed(2)), 275.56);
  });

  it('enforces anti-churn £200 minimum on small portfolios (WATCH_TP)', () => {
    // Small NAV = £5,000; VNRT target £1,000 (20%), hold £1,120 (22.4%, +2.4% overweight, but diff £120 < £200)
    const holdings = [
      { ticker: 'CSH2', targetPct: 20, position: 200, avgPrice: 5, price: 5, costBasis: 1000, rsi2: 50, ma200: 5, dd20Pct: 0 },
      { ticker: 'VNRT', targetPct: 20, position: 11.2, avgPrice: 100, price: 100, costBasis: 1120, rsi2: 90, ma200: 100, dd20Pct: 0 }
    ];
    const res = evaluate({
      holdings,
      freeCash: 2880, // NAV = £5,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(rowOf(res, 'VNRT').signal.code, 'WATCH_TP');
    assert.equal(res.step1CoreExitProceeds, 0);
  });

  it('Step 1 TP proceeds lift CSH2 before Step 2 Core Buy and Step 3 Accelerator checks (F5 consistent CSH2 row)', () => {
    // NAV = £100,000; Current CSH2 = £14,500 (14.5% -> CIRCUIT_BREAKER)
    // EXCS overweight +8% (£20,000 vs £12,000) -> Step 1 sells £8,000 -> csh2AfterStep1 = £22,500 (22.5% NORMAL!)
    // VNRT underweight £1,000, RSI=8 -> Step 2 buys £1,000 -> postCoreCsh2 = £21,500 (21.5% -> 1 accel shot!)
    // CRUD triggered (DD20=-12, RSI=5) -> Step 3 approves CRUD 2.5% shot (£2,500) -> final CSH2 = 19.0% >= 17.5%
    const holdings = makeBaselineHoldings({
      CSH2: { position: 2900 }, // £14,500
      EXCS: { position: 2000, rsi2: 50 }, // £20,000 (+8% drift trim £8,000)
      VNRT: { position: 190, rsi2: 8 }, // £19,000 (gap £1,000)
      CRUD: { dd20Pct: -12, rsi2: 5 }
    });
    const res = evaluate({
      holdings,
      freeCash: 3500, // NAV = £100,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });

    assert.equal(res.currentLadderTier, 'CIRCUIT_BREAKER');
    assert.equal(res.effectiveLadderTier, 'NORMAL');
    // F5: CSH2 row displays effective tier with pre->post transition instead of contradicting Core BUY
    assert.equal(rowOf(res, 'CSH2').signal.code, 'NORMAL_POOL');
    assert.match(rowOf(res, 'CSH2').signal.label, /14\.5%→22\.5%/);
    assert.equal(res.step1CoreExitProceeds, 8000);
    assert.equal(res.csh2PctAfterStep1, 22.5);
    assert.equal(rowOf(res, 'VNRT').signal.code, 'BUY');
    assert.equal(res.totalCoreBuySpend, 1000);
    assert.equal(res.postCoreCsh2Pct, 21.5);
    assert.equal(rowOf(res, 'CRUD').signal.code, 'ACCEL_BUY');
    assert.equal(res.finalPostTradeCsh2Pct, 19.0);
  });
});

describe('RULES.md §3 — Sector Shield 3-Layer Anti-Falling-Knife Lock', () => {
  it('Layer 1: blocks shield buy during 10-TD cooldown (respecting UK bank holidays), unlocks on Day 10', () => {
    const holdings = makeBaselineHoldings({
      CSH2: { position: 5200 }, // £26,000
      XWHS: { position: 100, price: 50, ma200: 50, rsi2: 8 } // £5,000 (gap £1,000)
    });
    // Last buy on 2026-04-01; Easter holidays Apr 3 & Apr 6 are skipped:
    // Apr 2(1), Apr 7(2), 8(3), 9(4), 10(5), 13(6), 14(7), 15(8), 16(9), 17(10)
    const shieldState = defaultShieldState({
      XWHS: { lastBuyDate: '2026-04-01', belowMa200Buys: 0 }
    });

    const day9 = evaluate({
      holdings,
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-04-16' // 9 trading days elapsed (with Easter skipped)
    });
    assert.equal(day9.shieldStatusMap.XWHS.cooldownRem, 1);
    assert.equal(rowOf(day9, 'XWHS').signal.code, 'SHIELD_COOLDOWN');

    const day10 = evaluate({
      holdings,
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-04-17' // 10 trading days elapsed
    });
    assert.equal(day10.shieldStatusMap.XWHS.cooldownRem, 0);
    assert.equal(rowOf(day10, 'XWHS').signal.code, 'BUY');
  });

  it('Layer 2: Deep Bear Halt when T-1 close < MA200 * 0.85, clears when >= MA200 * 0.85', () => {
    const holdingsDeepBear = makeBaselineHoldings({
      CSH2: { position: 5400 },
      XWUS: { position: 100, price: 42.4, ma200: 50, rsi2: 5 } // 42.4 < 42.5 (0.85 * 50)
    });
    const resHalted = evaluate({
      holdings: holdingsDeepBear,
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(resHalted.shieldStatusMap.XWUS.isDeepBear, true);
    assert.equal(rowOf(resHalted, 'XWUS').signal.code, 'DEEP_BEAR_HALT');

    const holdingsRecovered = makeBaselineHoldings({
      CSH2: { position: 5400 },
      XWUS: { position: 100, price: 42.5, ma200: 50, rsi2: 5 } // == 0.85 * 50
    });
    const resRecovered = evaluate({
      holdings: holdingsRecovered,
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(resRecovered.shieldStatusMap.XWUS.isDeepBear, false);
    assert.equal(rowOf(resRecovered, 'XWUS').signal.code, 'BUY');
  });

  it('Layer 3: caps buys at 2 while below MA200 and auto-resets effective count once price >= MA200', () => {
    const shieldState = defaultShieldState({
      XWES: { lastBuyDate: '', belowMa200Buys: 2 }
    });

    const belowMa = evaluate({
      holdings: makeBaselineHoldings({
        CSH2: { position: 5300 },
        XWES: { position: 100, price: 45, ma200: 50, rsi2: 5 } // 45 < 50 (above 42.5 deep bear)
      }),
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(belowMa.shieldStatusMap.XWES.isMax2Locked, true);
    assert.equal(rowOf(belowMa, 'XWES').signal.code, 'SHIELD_MAX2');

    const aboveMa = evaluate({
      holdings: makeBaselineHoldings({
        CSH2: { position: 5200 },
        XWES: { position: 100, price: 50, ma200: 50, rsi2: 5 } // recovered >= MA200
      }),
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(aboveMa.shieldStatusMap.XWES.effectiveBelowCount, 0);
    assert.equal(aboveMa.shieldStatusMap.XWES.isMax2Locked, false);
    assert.equal(rowOf(aboveMa, 'XWES').signal.code, 'BUY');
  });

  it('F1: fails CLOSED (WAIT_DATA) when MA200 is missing on a Sector Shield and preserves belowMa200Buys', () => {
    const shieldState = defaultShieldState({
      XWHS: { lastBuyDate: '', belowMa200Buys: 1 }
    });
    const res = evaluate({
      holdings: makeBaselineHoldings({
        CSH2: { position: 5200 },
        XWHS: { position: 100, price: 50, ma200: null, rsi2: 5 } // gap £1,000, missing MA200
      }),
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(res.shieldStatusMap.XWHS.hasMa200, false);
    assert.equal(res.shieldStatusMap.XWHS.lockReason, 'WAIT_DATA');
    assert.equal(res.shieldStatusMap.XWHS.effectiveBelowCount, 1);
    assert.equal(rowOf(res, 'XWHS').signal.code, 'WAIT_DATA');
    assert.equal(res.totalCoreBuySpend, 0);
  });

  it('F10: does not flash SHIELD_COOLDOWN or SHIELD_MAX2 when underweight gap is below minimum £200 threshold', () => {
    const shieldState = defaultShieldState({
      XWHS: { lastBuyDate: '2026-12-03', belowMa200Buys: 0 },
      XWES: { lastBuyDate: '', belowMa200Buys: 2 }
    });
    const res = evaluate({
      holdings: makeBaselineHoldings({
        CSH2: { position: 5020 }, // £25,100
        XWHS: { position: 119, price: 50, ma200: 50, rsi2: 8 }, // £5,950 (gap £50 < £200)
        XWES: { position: 119, price: 50, ma200: 55, rsi2: 8 }  // £5,950 (< MA200, >= 85% MA200, gap £50 < £200)
      }),
      freeCash: 0,
      sectorShieldState: shieldState,
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(res, 'XWHS').signal.code, 'WATCH_BUY');
    assert.equal(rowOf(res, 'XWES').signal.code, 'WATCH_BUY');
  });
});

describe('RULES.md §3 — Dual-Engine Accelerator Pool (LQQ3 & CRUD)', () => {
  it('LQQ3 Trend Gate blocks entry when VNRT < VNRT MA200 * 0.97 and allows when >= 0.97', () => {
    const blocked = evaluate({
      holdings: makeBaselineHoldings({
        VNRT: { price: 96.9, ma200: 100 }, // < 97
        LQQ3: { dd20Pct: -20, rsi2: 10 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(blocked.vnrtTrendGatePass, false);
    assert.equal(rowOf(blocked, 'LQQ3').signal.code, 'TREND_BLOCKED');

    const allowed = evaluate({
      holdings: makeBaselineHoldings({
        VNRT: { price: 97.0, ma200: 100 }, // == 97
        LQQ3: { dd20Pct: -18, rsi2: 14.9 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(allowed.vnrtTrendGatePass, true);
    assert.equal(rowOf(allowed, 'LQQ3').signal.code, 'ACCEL_BUY');
  });

  it('Same-day dual-trigger tie-breaker: 20.0%-22.4% prioritizes CRUD and skips LQQ3; >=22.5% approves both', () => {
    // Case A: postCoreCsh2 = 21.0% (£21,000 of £100,000 NAV)
    const tieHoldings = makeBaselineHoldings({
      CSH2: { position: 4200 }, // £21,000 = 21.0%
      LQQ3: { dd20Pct: -22, rsi2: 8 },
      CRUD: { dd20Pct: -12, rsi2: 6 }
    });
    const resTie = evaluate({
      holdings: tieHoldings,
      freeCash: 4000, // NAV = £100,000
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(resTie.maxAccelShots, 1);
    assert.equal(resTie.accelEntryDecisions.CRUD.approved, true);
    assert.equal(resTie.accelEntryDecisions.CRUD.reason, 'TIE_BREAKER_WIN');
    assert.equal(rowOf(resTie, 'CRUD').signal.code, 'ACCEL_BUY');
    assert.equal(resTie.accelEntryDecisions.LQQ3.approved, false);
    assert.equal(resTie.accelEntryDecisions.LQQ3.reason, 'TIE_BREAKER_SKIP');
    assert.equal(rowOf(resTie, 'LQQ3').signal.code, 'TIE_SKIP');
    assert.ok(resTie.finalPostTradeCsh2Pct >= 17.5);

    // Case B: postCoreCsh2 = 25.0% (£25,000 of £100,000 NAV) -> approves both
    const bothHoldings = makeBaselineHoldings({
      LQQ3: { dd20Pct: -22, rsi2: 8 },
      CRUD: { dd20Pct: -12, rsi2: 6 }
    });
    const resBoth = evaluate({
      holdings: bothHoldings,
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig(),
      asOfDate: '2026-12-04'
    });
    assert.equal(resBoth.maxAccelShots, 2);
    assert.equal(resBoth.accelEntryDecisions.CRUD.reason, 'BOTH_APPROVED');
    assert.equal(resBoth.accelEntryDecisions.LQQ3.reason, 'BOTH_APPROVED');
    assert.equal(rowOf(resBoth, 'CRUD').signal.code, 'ACCEL_BUY');
    assert.equal(rowOf(resBoth, 'LQQ3').signal.code, 'ACCEL_BUY');
    assert.ok(resBoth.finalPostTradeCsh2Pct >= 17.5);
  });

  it('Standard LQQ3 exits: TP1 (+18% or VNRT RSI>85 & +5% sells integer 50%), BE stop after TP1, Hard SL <=-20%, 30-TD Time Stop, 15-TD Cooldown', () => {
    // 1. TP1 via +18% return on odd lot (21 shares) -> sells integer Math.ceil(21/2) = 11 shares (F7)
    const tpReturn = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 21, avgPrice: 200, price: 236, costBasis: 4200 } // +18%
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3EntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tpReturn, 'LQQ3').signal.code, 'TAKE_PROFIT');
    assert.equal(rowOf(tpReturn, 'LQQ3').signal.estShares, 11);
    assert.equal(tpReturn.step1AccelExitProceeds, 11 * 236);
    assert.match(rowOf(tpReturn, 'LQQ3').signal.label, /~11股/);

    // 1b. TP1 on 1-share lot -> sells 1 integer share (never 0.5)
    const tpSingleShare = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 1, avgPrice: 200, price: 236, costBasis: 200 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3EntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tpSingleShare, 'LQQ3').signal.code, 'TAKE_PROFIT');
    assert.equal(rowOf(tpSingleShare, 'LQQ3').signal.estShares, 1);
    assert.equal(tpSingleShare.step1AccelExitProceeds, 236);

    // 2. TP1 via VNRT RSI(2) > 85 & LQQ3 return >= +5%
    const tpVnrt = evaluate({
      holdings: makeBaselineHoldings({
        VNRT: { rsi2: 88 },
        LQQ3: { position: 10, avgPrice: 200, price: 210, costBasis: 2000 } // +5%
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3EntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tpVnrt, 'LQQ3').signal.code, 'TAKE_PROFIT');

    // 3. After TP1 executed, price <= avgPrice -> BE_STOP (100% remaining exit)
    const beStop = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 5, avgPrice: 200, price: 200, costBasis: 1000 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3EntryDate: '2026-12-01', lqq3Tp1Executed: true }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(beStop, 'LQQ3').signal.code, 'BE_STOP');
    assert.equal(beStop.step1AccelExitProceeds, 1000);

    // 4. Hard Price SL <= -20%
    const hardSl = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 200, price: 160, costBasis: 2000 } // -20%
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3EntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(hardSl, 'LQQ3').signal.code, 'HARD_SL');
    assert.equal(hardSl.step1AccelExitProceeds, 1600);

    // 5. 15-TD Cooldown blocks flat re-entry
    const inCooldown = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 0, dd20Pct: -25, rsi2: 5 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ lqq3CooldownStartDate: '2026-11-25' }),
      asOfDate: '2026-12-04' // 7 TD elapsed -> 8 TD remaining
    });
    assert.equal(inCooldown.lqq3CooldownRem, 8);
    assert.equal(rowOf(inCooldown, 'LQQ3').signal.code, 'COOLDOWN');
  });

  it('Standard CRUD exits: TP (+10% or RSI>85 & +3% sells 100%), Hard SL <=-15%, 30-TD Time Stop, 10-TD Cooldown', () => {
    // 1. TP via +10%
    const tp10 = evaluate({
      holdings: makeBaselineHoldings({
        CRUD: { position: 200, avgPrice: 10, price: 11, costBasis: 2000, rsi2: 50 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ crudEntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tp10, 'CRUD').signal.code, 'TAKE_PROFIT');
    assert.equal(tp10.step1AccelExitProceeds, 2200);

    // 2. TP via CRUD RSI > 85 & +3%
    const tpRsi = evaluate({
      holdings: makeBaselineHoldings({
        CRUD: { position: 200, avgPrice: 10, price: 10.3, costBasis: 2000, rsi2: 86 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ crudEntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tpRsi, 'CRUD').signal.code, 'TAKE_PROFIT');

    // 3. Hard Price SL <= -15%
    const hardSl = evaluate({
      holdings: makeBaselineHoldings({
        CRUD: { position: 200, avgPrice: 10, price: 8.5, costBasis: 2000 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ crudEntryDate: '2026-12-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(hardSl, 'CRUD').signal.code, 'HARD_SL');

    // 4. 30-TD Time Stop
    const timeStop = evaluate({
      holdings: makeBaselineHoldings({
        CRUD: { position: 200, avgPrice: 10, price: 10.1, costBasis: 2000 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ crudEntryDate: '2026-10-01' }),
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(timeStop, 'CRUD').signal.code, 'TIME_STOP');

    // 5. 10-TD Cooldown blocks flat re-entry
    const cooldown = evaluate({
      holdings: makeBaselineHoldings({
        CRUD: { position: 0, dd20Pct: -15, rsi2: 4 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: defaultAccelConfig({ crudCooldownStartDate: '2026-12-01' }),
      asOfDate: '2026-12-04' // 3 TD elapsed -> 7 TD remaining
    });
    assert.equal(cooldown.crudCooldownRem, 7);
    assert.equal(rowOf(cooldown, 'CRUD').signal.code, 'COOLDOWN');
  });

  it('Legacy Transition Clause (LQQ3 opened 2026-11-17): pauses CRUD, monitors OCA stops, and counts 30 TD skipping UK holidays', () => {
    const legacyCfg = defaultAccelConfig({
      legacyLqq3Active: true,
      lqq3EntryDate: '2026-11-17',
      lqq3Tp1Executed: true,
      lqq3LegacyUpperTpGbp: 263.73,
      lqq3LegacyBeStopGbp: 202.87
    });

    // Mid-hold on 2026-12-04 (13 TD -> LEGACY_HOLD; CRUD paused despite trigger)
    const holdRes = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 190.92, price: 223.71, costBasis: 1909.24 },
        CRUD: { position: 0, dd20Pct: -15, rsi2: 5 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: legacyCfg,
      asOfDate: '2026-12-04'
    });
    assert.equal(holdRes.legacyOpen, true);
    assert.equal(holdRes.lqq3DaysHeld, 13);
    assert.equal(rowOf(holdRes, 'LQQ3').signal.code, 'LEGACY_HOLD');
    assert.equal(rowOf(holdRes, 'CRUD').signal.code, 'LEGACY_PAUSE');

    // OCA Breakeven Stop hit (<= 202.87)
    const beRes = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 190.92, price: 202.87, costBasis: 1909.24 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: legacyCfg,
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(beRes, 'LQQ3').signal.code, 'LEGACY_BE_STOP');

    // OCA Upper TP hit (>= 263.73)
    const tpRes = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 190.92, price: 263.73, costBasis: 1909.24 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: legacyCfg,
      asOfDate: '2026-12-04'
    });
    assert.equal(rowOf(tpRes, 'LQQ3').signal.code, 'LEGACY_UPPER_TP');

    // 30-TD Time Stop with UK bank holidays (Dec 25 & Dec 28 skipped -> Dec 29 is Day 28, Dec 31 is Day 30)
    const day28Res = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 190.92, price: 220, costBasis: 1909.24 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: legacyCfg,
      asOfDate: '2026-12-29'
    });
    assert.equal(day28Res.lqq3DaysHeld, 28);
    assert.equal(rowOf(day28Res, 'LQQ3').signal.code, 'LEGACY_HEALTH_CHECK');

    const day30Res = evaluate({
      holdings: makeBaselineHoldings({
        LQQ3: { position: 10, avgPrice: 190.92, price: 220, costBasis: 1909.24 }
      }),
      freeCash: 0,
      sectorShieldState: defaultShieldState(),
      accelConfig: legacyCfg,
      asOfDate: '2026-12-31'
    });
    assert.equal(day30Res.lqq3DaysHeld, 30);
    assert.equal(rowOf(day30Res, 'LQQ3').signal.code, 'TIME_STOP');
  });
});
