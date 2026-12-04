'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  UK_BANK_HOLIDAYS,
  parseUtcDateMs,
  formatUtcDateStr,
  isUkBankHoliday,
  calcTradingDays
} = require('../../js/engine.js');

describe('UTC date helpers & UK/LSE bank holiday table (2025-2027)', () => {
  it('parses valid YYYY-MM-DD strings as UTC midnight and rejects invalid dates', () => {
    assert.equal(parseUtcDateMs('2026-11-17'), Date.UTC(2026, 10, 17));
    assert.equal(formatUtcDateStr(Date.UTC(2026, 10, 17)), '2026-11-17');
    assert.equal(parseUtcDateMs(''), null);
    assert.equal(parseUtcDateMs(null), null);
    assert.equal(parseUtcDateMs('2026-02-30'), null);
    assert.equal(parseUtcDateMs('2026-13-01'), null);
    assert.equal(parseUtcDateMs('not-a-date'), null);
  });

  it('contains all 8 annual England & Wales / LSE bank holidays for 2025, 2026, and 2027', () => {
    assert.equal(UK_BANK_HOLIDAYS.size, 24);

    // 2025
    for (const d of ['2025-01-01', '2025-04-18', '2025-04-21', '2025-05-05', '2025-05-26', '2025-08-25', '2025-12-25', '2025-12-26']) {
      assert.equal(isUkBankHoliday(d), true, `${d} should be a 2025 UK bank holiday`);
    }
    // 2026
    for (const d of ['2026-01-01', '2026-04-03', '2026-04-06', '2026-05-04', '2026-05-25', '2026-08-31', '2026-12-25', '2026-12-28']) {
      assert.equal(isUkBankHoliday(d), true, `${d} should be a 2026 UK bank holiday`);
    }
    // 2027
    for (const d of ['2027-01-01', '2027-03-26', '2027-03-29', '2027-05-03', '2027-05-31', '2027-08-30', '2027-12-27', '2027-12-28']) {
      assert.equal(isUkBankHoliday(d), true, `${d} should be a 2027 UK bank holiday`);
    }

    // LSE half-days (Christmas Eve & New Year's Eve) are trading days, not full closures
    assert.equal(isUkBankHoliday('2026-12-24'), false);
    assert.equal(isUkBankHoliday('2026-12-31'), false);
  });
});

describe('calcTradingDays', () => {
  it('follows Day 0 convention and handles reverse/invalid ranges', () => {
    assert.equal(calcTradingDays('2026-11-17', '2026-11-17'), 0);
    assert.equal(calcTradingDays('2026-11-18', '2026-11-17'), 0);
    assert.equal(calcTradingDays('', '2026-11-17'), 0);
    assert.equal(calcTradingDays('2026-11-17', '2026-11-18'), 1);
  });

  it('skips weekends on a normal week', () => {
    // Fri 2026-11-20 -> Mon 2026-11-23 is 1 trading day
    assert.equal(calcTradingDays('2026-11-20', '2026-11-23'), 1);
    // Tue 2026-11-17 -> Tue 2026-11-24 is 5 trading days
    assert.equal(calcTradingDays('2026-11-17', '2026-11-24'), 5);
  });

  it('skips Easter 2025, 2026, and 2027 Good Friday + Easter Monday', () => {
    // Thu 2025-04-17 -> Tue 2025-04-22: Fri 18 & Mon 21 are holidays -> 1 TD
    assert.equal(calcTradingDays('2025-04-17', '2025-04-22'), 1);
    // Thu 2026-04-02 -> Tue 2026-04-07: Fri 3 & Mon 6 are holidays -> 1 TD
    assert.equal(calcTradingDays('2026-04-02', '2026-04-07'), 1);
    // Thu 2027-03-25 -> Tue 2027-03-30: Fri 26 & Mon 29 are holidays -> 1 TD
    assert.equal(calcTradingDays('2027-03-25', '2027-03-30'), 1);
  });

  it('skips UK bank holidays across Christmas 2026 & New Year 2027 (Legacy LQQ3 30-TD window)', () => {
    // Dec 24 (Thu) -> Dec 29 (Tue): skips Fri Dec 25 (Christmas), Sat 26, Sun 27, Mon Dec 28 (Boxing Day sub) -> 1 TD
    assert.equal(calcTradingDays('2026-12-24', '2026-12-29'), 1);
    // Dec 31 (Thu) -> Jan 4 (Mon 2027): skips Fri Jan 1 (New Year's Day), Sat 2, Sun 3 -> 1 TD
    assert.equal(calcTradingDays('2026-12-31', '2027-01-04'), 1);

    // From Legacy LQQ3 entry 2026-11-17 (Day 0):
    // Without holidays, 30 weekdays after Nov 17 lands on Tue 2026-12-29.
    // With UK bank holidays (Dec 25, Dec 28, Jan 1 skipped), Dec 29 is only 28 TD,
    // Dec 31 is 30 TD!
    assert.equal(calcTradingDays('2026-11-17', '2026-12-29', null), 30);
    assert.equal(calcTradingDays('2026-11-17', '2026-12-29'), 28);
    assert.equal(calcTradingDays('2026-11-17', '2026-12-30'), 29);
    assert.equal(calcTradingDays('2026-11-17', '2026-12-31'), 30);
  });

  it('skips 2027 substitute Christmas & Boxing Day (Mon Dec 27 & Tue Dec 28)', () => {
    // Fri 2027-12-24 -> Wed 2027-12-29 skips Sat 25, Sun 26, Mon 27, Tue 28 -> 1 TD
    assert.equal(calcTradingDays('2027-12-24', '2027-12-29'), 1);
  });
});
