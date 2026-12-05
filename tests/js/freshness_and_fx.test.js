'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  extractCompletedDailyCloses,
  extractLatestFxRate,
  evaluateDataFreshness
} = require('../../js/engine.js');

describe('extractLatestFxRate (Python extract_latest_fx_rate parity)', () => {
  it('prefers meta.regularMarketPrice > 0 even during an unclosed 24h FX session', () => {
    const day1 = Date.UTC(2026, 11, 3, 0, 0) / 1000;
    const day2Start = day1 + 86400;
    const day2End = day2Start + 86340;
    const now1730Utc = day2Start + 17 * 3600 + 1800;

    const result = {
      meta: {
        gmtoffset: 0,
        regularMarketPrice: 1.3142,
        chartPreviousClose: 1.28,
        currentTradingPeriod: {
          regular: { start: day2Start, end: day2End }
        }
      },
      timestamp: [day1, day2Start],
      indicators: { quote: [{ close: [1.28, 1.3125] }] }
    };

    // Equity close extractor drops the unclosed day2 bar
    assert.deepEqual(extractCompletedDailyCloses(result, now1730Utc), [1.28]);
    // FX extractor uses fresh spot rate directly
    assert.equal(extractLatestFxRate(result), 1.3142);
  });

  it('falls back to latest positive finite close in quote[0].close without unclosed-session filtering', () => {
    const result = {
      meta: {
        regularMarketPrice: null,
        chartPreviousClose: 1.27,
        currentTradingPeriod: {
          regular: { start: 90000, end: 176340 }
        }
      },
      timestamp: [1000, 90000],
      indicators: { quote: [{ close: [1.29, 1.3055, null, 0, -1.2, NaN, Infinity] }] }
    };

    assert.equal(extractLatestFxRate(result), 1.3055);
  });

  it('falls back to meta.chartPreviousClose and then meta.previousClose when spot and closes are invalid', () => {
    const withChartPrev = {
      meta: {
        regularMarketPrice: 0,
        chartPreviousClose: 1.2777,
        previousClose: 1.265
      },
      timestamp: [1000],
      indicators: { quote: [{ close: [null, -2, NaN] }] }
    };
    assert.equal(extractLatestFxRate(withChartPrev), 1.2777);

    const withPrevCloseOnly = {
      meta: {
        regularMarketPrice: -1,
        chartPreviousClose: null,
        previousClose: 1.265
      },
      indicators: { quote: [{ close: [] }] }
    };
    assert.equal(extractLatestFxRate(withPrevCloseOnly), 1.265);
  });

  it('accepts numeric strings like Python float() and rejects booleans/empty strings/non-numeric inputs', () => {
    assert.equal(extractLatestFxRate({ meta: { regularMarketPrice: ' 1.3185 ' } }), 1.3185);
    assert.equal(
      extractLatestFxRate({
        meta: { regularMarketPrice: true, chartPreviousClose: '', previousClose: false },
        indicators: { quote: [{ close: [false, true, '', '   ', {}, [], '1.294'] }] }
      }),
      1.294
    );
  });

  it('returns null for null, undefined, empty objects, or all-invalid inputs', () => {
    assert.equal(extractLatestFxRate(null), null);
    assert.equal(extractLatestFxRate(undefined), null);
    assert.equal(extractLatestFxRate('not-an-object'), null);
    assert.equal(extractLatestFxRate({}), null);
    assert.equal(
      extractLatestFxRate({
        meta: {
          regularMarketPrice: NaN,
          chartPreviousClose: Infinity,
          previousClose: -0.5
        },
        indicators: { quote: [{ close: [null, 0, -1, Infinity, -Infinity, NaN, 'abc'] }] }
      }),
      null
    );
  });
});

describe('evaluateDataFreshness (UK/LSE trading-day calendar)', () => {
  it('marks Friday 21:30 UTC snapshot as fresh through the weekend and on Monday morning (0-1 UK TD)', () => {
    const fridayCloud = { updatedAt: '2026-12-04 21:30 UTC' };

    // Same day (Fri) -> 0 TD -> fresh
    const fri = evaluateDataFreshness(fridayCloud, '2026-12-04');
    assert.equal(fri.status, 'fresh');
    assert.equal(fri.severity, 'ok');
    assert.equal(fri.isFresh, true);
    assert.equal(fri.isStale, false);
    assert.equal(fri.tradingDaysElapsed, 0);
    assert.equal(fri.snapshotDate, '2026-12-04');

    // Weekend (Sat & Sun) -> 0 TD -> fresh
    assert.equal(evaluateDataFreshness(fridayCloud, '2026-12-05').isFresh, true);
    assert.equal(evaluateDataFreshness(fridayCloud, '2026-12-06').tradingDaysElapsed, 0);

    // Monday morning -> 1 UK trading day elapsed -> MUST be fresh
    const mon = evaluateDataFreshness(fridayCloud, '2026-12-07 08:30 UTC');
    assert.equal(mon.status, 'fresh');
    assert.equal(mon.severity, 'ok');
    assert.equal(mon.isFresh, true);
    assert.equal(mon.isStale, false);
    assert.equal(mon.tradingDaysElapsed, 1);
    assert.equal(mon.reason, 'FRESH');
  });

  it('keeps Friday snapshot fresh on UK bank holiday Monday and Tuesday morning, then flags Wednesday as stale', () => {
    // 2026-05-04 is Early May Bank Holiday (UK/LSE closed)
    const friBeforeHoliday = { updatedAt: '2026-05-01 21:30 UTC' };

    const bankHolidayMon = evaluateDataFreshness(friBeforeHoliday, '2026-05-04');
    assert.equal(bankHolidayMon.status, 'fresh');
    assert.equal(bankHolidayMon.isFresh, true);
    assert.equal(bankHolidayMon.tradingDaysElapsed, 0);

    const tueMorning = evaluateDataFreshness(friBeforeHoliday, '2026-05-05');
    assert.equal(tueMorning.status, 'fresh');
    assert.equal(tueMorning.isFresh, true);
    assert.equal(tueMorning.tradingDaysElapsed, 1);

    const wed = evaluateDataFreshness(friBeforeHoliday, '2026-05-06');
    assert.equal(wed.status, 'stale');
    assert.equal(wed.severity, 'warning');
    assert.equal(wed.isFresh, false);
    assert.equal(wed.isStale, true);
    assert.equal(wed.tradingDaysElapsed, 2);
    assert.equal(wed.reason, 'STALE_DATA');
  });

  it('handles Easter 4-day LSE closure (Good Friday + Easter Monday)', () => {
    // 2026-04-03 Good Friday, 2026-04-06 Easter Monday
    const thuBeforeEaster = { updatedAt: '2026-04-02 21:30 UTC' };

    const tueAfterEaster = evaluateDataFreshness(thuBeforeEaster, '2026-04-07');
    assert.equal(tueAfterEaster.status, 'fresh');
    assert.equal(tueAfterEaster.tradingDaysElapsed, 1);

    const wedAfterEaster = evaluateDataFreshness(thuBeforeEaster, '2026-04-08');
    assert.equal(wedAfterEaster.status, 'stale');
    assert.equal(wedAfterEaster.tradingDaysElapsed, 2);
  });

  it('flags >=2 UK trading days elapsed as stale warning and >=5 UK trading days as critical', () => {
    const fridayCloud = { updatedAt: '2026-12-04 21:30 UTC' };

    // Tue 2026-12-08 -> 2 UK TD -> stale warning
    const tue = evaluateDataFreshness(fridayCloud, '2026-12-08');
    assert.equal(tue.status, 'stale');
    assert.equal(tue.severity, 'warning');
    assert.equal(tue.isFresh, false);
    assert.equal(tue.isStale, true);
    assert.equal(tue.tradingDaysElapsed, 2);

    // Thu 2026-12-10 -> 4 UK TD -> still warning
    const thu = evaluateDataFreshness(fridayCloud, '2026-12-10');
    assert.equal(thu.status, 'stale');
    assert.equal(thu.severity, 'warning');
    assert.equal(thu.tradingDaysElapsed, 4);

    // Fri 2026-12-11 -> 5 UK TD -> critical
    const nextFri = evaluateDataFreshness(fridayCloud, '2026-12-11');
    assert.equal(nextFri.status, 'stale');
    assert.equal(nextFri.severity, 'critical');
    assert.equal(nextFri.isStale, true);
    assert.equal(nextFri.tradingDaysElapsed, 5);
  });

  it('respects custom holidays parameter and supports ISO 8601 UTC and offset timestamps', () => {
    const customHolidays = new Set(['2026-12-07']);
    // With Mon Dec 7 treated as holiday, Fri Dec 4 -> Tue Dec 8 is only 1 TD -> fresh
    const res = evaluateDataFreshness({ updatedAt: '2026-12-04T21:30:00Z' }, '2026-12-08', customHolidays);
    assert.equal(res.status, 'fresh');
    assert.equal(res.tradingDaysElapsed, 1);

    // Offset timestamp 2026-12-04T23:30:00-02:00 is 2026-12-05T01:30:00Z (Saturday)
    const offsetRes = evaluateDataFreshness({ updatedAt: '2026-12-04T23:30:00-02:00' }, '2026-12-07');
    assert.equal(offsetRes.snapshotDate, '2026-12-05');
    assert.equal(offsetRes.status, 'fresh');
    assert.equal(offsetRes.tradingDaysElapsed, 1);
  });

  it('returns unknown warning for missing cloud data, missing timestamps, or corrupt timestamps', () => {
    const missingCloud = evaluateDataFreshness(null, '2026-12-07');
    assert.equal(missingCloud.status, 'unknown');
    assert.equal(missingCloud.severity, 'warning');
    assert.equal(missingCloud.isFresh, false);
    assert.equal(missingCloud.isStale, false);
    assert.equal(missingCloud.reason, 'MISSING_CLOUD_DATA');

    const missingTs = evaluateDataFreshness({}, '2026-12-07');
    assert.equal(missingTs.status, 'unknown');
    assert.equal(missingTs.reason, 'MISSING_TIMESTAMP');

    const blankTs = evaluateDataFreshness({ updatedAt: '   ' }, '2026-12-07');
    assert.equal(blankTs.status, 'unknown');
    assert.equal(blankTs.reason, 'MISSING_TIMESTAMP');

    for (const bad of ['not-a-date', '2026-02-30 21:30 UTC', '2026-12-04 25:00 UTC', '2026-13-01', 12345]) {
      const corrupt = evaluateDataFreshness({ updatedAt: bad }, '2026-12-07');
      assert.equal(corrupt.status, 'unknown', `Expected unknown for ${String(bad)}`);
      assert.equal(corrupt.severity, 'warning');
      assert.equal(corrupt.isFresh, false);
      assert.equal(corrupt.reason, 'INVALID_TIMESTAMP');
    }

    const badAsOf = evaluateDataFreshness({ updatedAt: '2026-12-04 21:30 UTC' }, 'not-a-date');
    assert.equal(badAsOf.status, 'unknown');
    assert.equal(badAsOf.reason, 'INVALID_AS_OF_DATE');
  });

  it('handles minor forward clock skew safely as fresh (0 TD)', () => {
    const futureSnap = evaluateDataFreshness({ updatedAt: '2026-12-08 21:30 UTC' }, '2026-12-07');
    assert.equal(futureSnap.status, 'fresh');
    assert.equal(futureSnap.tradingDaysElapsed, 0);
  });
});
