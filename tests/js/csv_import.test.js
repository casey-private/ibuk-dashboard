'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const {
  parseCsvLine,
  parseNumericField,
  normalizeTickerSymbol,
  resolveCsvCostAndAvg
} = require('../../js/engine.js');

describe('CSV Import Helpers (F2 & F10)', () => {
  it('parses quoted fields with embedded thousand-separator commas, tabs, and semicolons', () => {
    assert.deepEqual(
      parseCsvLine('CSH2l, "5,455", "27,079.37", 5.055'),
      ['CSH2l', '5,455', '27,079.37', '5.055']
    );
    assert.deepEqual(
      parseCsvLine('VNRT.L\t179\t127.07\t137.78'),
      ['VNRT.L', '179', '127.07', '137.78']
    );
    assert.deepEqual(
      parseCsvLine('LQQ3l; 10; 190.92; 223.71'),
      ['LQQ3l', '10', '190.92', '223.71']
    );
    assert.equal(parseNumericField('27,079.37'), 27079.37);
    assert.equal(parseNumericField('£190.92'), 190.92);
  });

  it('normalizes .L and trailing-L suffixes only for known active tickers without mangling other symbols', () => {
    assert.equal(normalizeTickerSymbol('LQQ3l'), 'LQQ3');
    assert.equal(normalizeTickerSymbol('CSH2L'), 'CSH2');
    assert.equal(normalizeTickerSymbol('VNRT.L'), 'VNRT');
    assert.equal(normalizeTickerSymbol('CRUD.L'), 'CRUD');
    assert.equal(normalizeTickerSymbol('GBP'), 'GBP');
    // Non-active ticker ending in L must NOT have its L stripped
    assert.equal(normalizeTickerSymbol('AAPL'), 'AAPL');
    assert.equal(normalizeTickerSymbol('ASML'), 'ASML');
  });

  it('F2: does NOT corrupt avgPrice on UI placeholder LQQ3l, 10, 190.92, 223.71 or high-price/low-share ETFs', () => {
    const lqq3 = resolveCsvCostAndAvg(10, 190.92, 223.71, 223.71);
    assert.equal(lqq3.avgPrice, 190.92);
    assert.equal(Number(lqq3.costBasis.toFixed(2)), 1909.2);

    const vnrt = resolveCsvCostAndAvg(50, 127.07, 137.78, 137.78);
    assert.equal(vnrt.avgPrice, 127.07);
    assert.equal(Number(vnrt.costBasis.toFixed(2)), 6353.5);
  });

  it('still infers total costBasis when user explicitly pastes total cost far exceeding reference price', () => {
    const vnrtTotalCost = resolveCsvCostAndAvg(50, 6353.50, 137.78, 137.78);
    assert.equal(Number(vnrtTotalCost.avgPrice.toFixed(2)), 127.07);
    assert.equal(vnrtTotalCost.costBasis, 6353.5);
  });
});
