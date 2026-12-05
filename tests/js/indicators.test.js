'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  computeExcelIndicators,
  extractCompletedDailyCloses
} = require('../../js/engine.js');

describe('computeExcelIndicators', () => {
  it('returns null when closes is missing or shorter than 16', () => {
    assert.equal(computeExcelIndicators(null), null);
    assert.equal(computeExcelIndicators([]), null);
    assert.equal(computeExcelIndicators(Array(15).fill(100)), null);
  });

  it('computes neutral RSI=50 and DD20=0 for flat prices (<200 bars)', () => {
    const closes = Array(30).fill(50);
    const res = computeExcelIndicators(closes);
    assert.ok(res);
    assert.equal(res.latestRawClose, 50);
    assert.equal(res.rsi2, 50);
    assert.equal(res.rsi14, 50);
    assert.equal(res.ma4, 50);
    assert.equal(res.ma30, 50);
    assert.equal(res.ma200, null);
    assert.equal(res.dd20Pct, 0);
  });

  it('computes RSI=100 for strictly rising series and RSI=0 for strictly falling series', () => {
    const rising = Array.from({ length: 40 }, (_, i) => 100 + i);
    const r = computeExcelIndicators(rising);
    assert.equal(r.rsi2, 100);
    assert.equal(r.rsi14, 100);
    assert.equal(r.dd20Pct, 0);
    assert.equal(r.ma4, 137.5);

    const falling = Array.from({ length: 40 }, (_, i) => 200 - i * 2);
    const f = computeExcelIndicators(falling);
    assert.equal(f.rsi2, 0);
    assert.equal(f.rsi14, 0);
    // Last 20 closes are indices 20..39 -> 160 down to 122
    const expectedDd20 = Number((((122 / 160) - 1) * 100).toFixed(2));
    assert.equal(f.dd20Pct, expectedDd20);
  });

  it('computes exact Wilder RSI(2), RSI(14), MA4, MA30, MA200, and DD20 on >=200 bars', () => {
    // Deterministic oscillating series of 210 bars
    const closes = [];
    let p = 100;
    for (let i = 0; i < 210; i++) {
      const delta = (i % 5 === 0) ? -3 : (i % 3 === 0 ? 2.5 : 1);
      p = Number((p + delta).toFixed(4));
      closes.push(p);
    }

    // Independent reference calculation
    const expectedMa4 = closes.slice(-4).reduce((a, b) => a + b, 0) / 4;
    const expectedMa30 = closes.slice(-30).reduce((a, b) => a + b, 0) / 30;
    const expectedMa200 = closes.slice(-200).reduce((a, b) => a + b, 0) / 200;
    const max20 = Math.max(...closes.slice(-20));
    const expectedDd20 = ((closes[closes.length - 1] / max20) - 1) * 100;

    const gains = [];
    const losses = [];
    for (let i = 1; i < closes.length; i++) {
      const d = closes[i] - closes[i - 1];
      gains.push(d > 0 ? d : 0);
      losses.push(d < 0 ? -d : 0);
    }
    let g2 = (gains[0] + gains[1]) / 2;
    let l2 = (losses[0] + losses[1]) / 2;
    for (let i = 2; i < gains.length; i++) {
      g2 = (g2 + gains[i]) / 2;
      l2 = (l2 + losses[i]) / 2;
    }
    const expectedRsi2 = 100 - 100 / (1 + g2 / l2);

    let g14 = gains.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
    let l14 = losses.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
    for (let i = 14; i < gains.length; i++) {
      g14 = (g14 * 13 + gains[i]) / 14;
      l14 = (l14 * 13 + losses[i]) / 14;
    }
    const expectedRsi14 = 100 - 100 / (1 + g14 / l14);

    const res = computeExcelIndicators(closes);
    assert.equal(res.latestRawClose, closes[closes.length - 1]);
    assert.equal(res.ma4, Number(expectedMa4.toFixed(4)));
    assert.equal(res.ma30, Number(expectedMa30.toFixed(4)));
    assert.equal(res.ma200, Number(expectedMa200.toFixed(4)));
    assert.equal(res.dd20Pct, Number(expectedDd20.toFixed(2)));
    assert.equal(res.rsi2, Number(expectedRsi2.toFixed(2)));
    assert.equal(res.rsi14, Number(expectedRsi14.toFixed(2)));
  });
  it('returns null for dd20Pct when <20 bars and null for ma30 when <30 bars (F8 parity)', () => {
    const closes18 = Array.from({ length: 18 }, (_, i) => 100 + i);
    const res18 = computeExcelIndicators(closes18);
    assert.ok(res18);
    assert.equal(res18.ma30, null);
    assert.equal(res18.dd20Pct, null);
    assert.equal(res18.ma200, null);

    const closes25 = Array.from({ length: 25 }, (_, i) => 100 + i);
    const res25 = computeExcelIndicators(closes25);
    assert.ok(res25);
    assert.equal(res25.ma30, null);
    assert.equal(res25.dd20Pct, 0);
    assert.equal(res25.ma200, null);

    const closes30 = Array.from({ length: 30 }, (_, i) => 100 + i);
    const res30 = computeExcelIndicators(closes30);
    assert.ok(res30);
    assert.equal(res30.ma30, 114.5);
    assert.equal(res30.dd20Pct, 0);
  });
});

describe('extractCompletedDailyCloses', () => {
  it('returns empty array for null/empty chart result', () => {
    assert.deepEqual(extractCompletedDailyCloses(null), []);
    assert.deepEqual(extractCompletedDailyCloses({}), []);
  });

  it('drops unclosed intraday session bar (zero look-ahead) when nowTs < regular.end', () => {
    const day1 = Date.UTC(2026, 11, 2, 16, 30) / 1000; // Dec 2
    const day2 = Date.UTC(2026, 11, 3, 16, 30) / 1000; // Dec 3
    const day3Open = Date.UTC(2026, 11, 4, 8, 0) / 1000;
    const day3Mid = Date.UTC(2026, 11, 4, 12, 0) / 1000;
    const day3Close = Date.UTC(2026, 11, 4, 16, 30) / 1000;

    const result = {
      meta: {
        gmtoffset: 0,
        currentTradingPeriod: {
          regular: { start: day3Open, end: day3Close }
        }
      },
      timestamp: [day1, day2, day3Mid],
      indicators: { quote: [{ close: [100, 102, 115] }] }
    };

    // During Dec 4 trading hours: must exclude the intraday 115 bar
    assert.deepEqual(extractCompletedDailyCloses(result, day3Mid), [100, 102]);

    // After Dec 4 market close: must include Dec 4 close
    assert.deepEqual(extractCompletedDailyCloses(result, day3Close + 60), [100, 102, 115]);
  });

  it('deduplicates multiple entries on the same exchange-local day and skips invalid closes', () => {
    const day1a = Date.UTC(2026, 11, 1, 9, 0) / 1000;
    const day1b = Date.UTC(2026, 11, 1, 16, 30) / 1000;
    const day2 = Date.UTC(2026, 11, 2, 16, 30) / 1000;
    const day3 = Date.UTC(2026, 11, 3, 16, 30) / 1000;

    const result = {
      meta: { gmtoffset: 0 },
      timestamp: [day1a, day1b, day2, day3],
      indicators: { quote: [{ close: [100, 101.5, null, -5] }] }
    };

    assert.deepEqual(extractCompletedDailyCloses(result, day3 + 3600), [101.5]);
  });

  it('returns daily closes in chronological order even if Yahoo timestamps arrive unordered', () => {
    const d1 = Date.UTC(2026, 11, 1, 16, 30) / 1000;
    const d2 = Date.UTC(2026, 11, 2, 16, 30) / 1000;
    const d3 = Date.UTC(2026, 11, 3, 16, 30) / 1000;
    const result = {
      meta: { gmtoffset: 0 },
      timestamp: [d3, d1, d2],
      indicators: { quote: [{ close: [103, 101, 102] }] }
    };
    assert.deepEqual(extractCompletedDailyCloses(result, d3 + 3600), [101, 102, 103]);
  });

  it('respects gmtoffset when grouping bars into exchange-local calendar days', () => {
    // 23:30 UTC on Dec 1 is 00:30 local on Dec 2 if gmtoffset = +3600
    const ts1 = Date.UTC(2026, 11, 1, 22, 0) / 1000; // 23:00 local Dec 1
    const ts2 = Date.UTC(2026, 11, 1, 23, 30) / 1000; // 00:30 local Dec 2
    const result = {
      meta: { gmtoffset: 3600 },
      timestamp: [ts1, ts2],
      indicators: { quote: [{ close: [50, 52] }] }
    };

    assert.deepEqual(extractCompletedDailyCloses(result, ts2 + 7200), [50, 52]);
  });

  it('falls back to filtering raw closes when timestamps are absent', () => {
    const result = {
      timestamp: [],
      indicators: { quote: [{ close: [10, null, 0, -2, NaN, Infinity, 12.5] }] }
    };
    assert.deepEqual(extractCompletedDailyCloses(result), [10, 12.5]);
  });
});
