const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const engine = require('../../js/engine.js');

const REPO_ROOT = path.resolve(__dirname, '..', '..');
const INDEX_HTML_PATH = path.join(REPO_ROOT, 'index.html');

function readIndexHtml() {
  return fs.readFileSync(INDEX_HTML_PATH, 'utf8');
}

function extractBalancedArrayLiteral(source, declarationPattern) {
  const match = declarationPattern.exec(source);
  assert.ok(match, `Could not find declaration matching ${declarationPattern}`);
  const startBracket = source.indexOf('[', match.index);
  assert.notEqual(startBracket, -1, 'Expected opening "[" for array literal');

  let depth = 0;
  let inString = null;
  let escaped = false;
  for (let i = startBracket; i < source.length; i++) {
    const ch = source[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === inString) {
        inString = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'" || ch === '`') {
      inString = ch;
    } else if (ch === '[') {
      depth++;
    } else if (ch === ']') {
      depth--;
      if (depth === 0) {
        return source.slice(startBracket, i + 1);
      }
    }
  }
  assert.fail('Unterminated array literal');
}

test('index.html loads ./js/engine.js before the Babel app script', () => {
  const html = readIndexHtml();
  const engineScriptMatch = /<script\b[^>]*\bsrc=["']\.\/js\/engine\.js["'][^>]*>\s*<\/script>/i.exec(html);
  const babelScriptMatch = /<script\b[^>]*\btype=["']text\/babel["'][^>]*>/i.exec(html);

  assert.ok(engineScriptMatch, 'index.html must include <script src="./js/engine.js"></script>');
  assert.ok(babelScriptMatch, 'index.html must include <script type="text/babel">');
  assert.ok(
    engineScriptMatch.index < babelScriptMatch.index,
    'index.html must load ./js/engine.js before the Babel app script'
  );
});

test('every symbol destructured from window.IBUKQuantEngine in index.html exists on js/engine.js', () => {
  const html = readIndexHtml();
  const destructureMatch = /const\s*\{([^{}]*?)\}\s*=\s*window\.IBUKQuantEngine\s*;?/.exec(html);
  assert.ok(destructureMatch, 'Could not find window.IBUKQuantEngine destructuring in index.html');

  const rawBody = destructureMatch[1]
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '');

  const importedNames = rawBody
    .split(',')
    .map((entry) => entry.trim())
    .filter(Boolean)
    .map((entry) => {
      const colonIdx = entry.indexOf(':');
      const eqIdx = entry.indexOf('=');
      let key = entry;
      if (colonIdx !== -1) {
        key = entry.slice(0, colonIdx);
      } else if (eqIdx !== -1) {
        key = entry.slice(0, eqIdx);
      }
      return key.trim();
    });

  assert.ok(importedNames.length > 0, 'Expected at least one symbol destructured from window.IBUKQuantEngine');

  for (const sym of importedNames) {
    assert.ok(
      Object.prototype.hasOwnProperty.call(engine, sym) && engine[sym] !== undefined,
      `Symbol "${sym}" destructured from window.IBUKQuantEngine in index.html is missing from js/engine.js`
    );
  }
});

test('INITIAL_HOLDINGS in index.html matches exact 11 ACTIVE_TICKERS and RULES.md target sums', () => {
  const html = readIndexHtml();
  const arrayLiteral = extractBalancedArrayLiteral(html, /\bconst\s+INITIAL_HOLDINGS\s*=\s*\[/);
  const initialHoldings = vm.runInNewContext(`(${arrayLiteral})`);

  assert.ok(Array.isArray(initialHoldings), 'INITIAL_HOLDINGS must be an array');
  assert.equal(initialHoldings.length, 11, 'INITIAL_HOLDINGS must contain exactly 11 active tickers');

  const tickers = initialHoldings.map((h) => h.ticker);
  const tickerSet = new Set(tickers);
  assert.equal(tickerSet.size, 11, 'INITIAL_HOLDINGS must not contain duplicate tickers');

  assert.equal(engine.ACTIVE_TICKERS.size, 11, 'ACTIVE_TICKERS must contain 11 tickers');
  for (const active of engine.ACTIVE_TICKERS) {
    assert.ok(tickerSet.has(active), `INITIAL_HOLDINGS is missing active ticker ${active}`);
  }
  for (const ticker of tickerSet) {
    assert.ok(engine.ACTIVE_TICKERS.has(ticker), `INITIAL_HOLDINGS contains non-active ticker ${ticker}`);
  }

  const forbiddenRetired = ['IUKD', 'VEVE', 'SGLD', '3USL', 'MIDD', 'SAUS', 'IGLN'];
  for (const retired of forbiddenRetired) {
    assert.ok(!tickerSet.has(retired), `INITIAL_HOLDINGS must not contain retired ticker ${retired}`);
  }

  const accelSet = new Set(engine.ACCELERATOR_TICKERS);
  let coreTargetSum = 0;
  let accelTargetSum = 0;
  for (const h of initialHoldings) {
    assert.equal(typeof h.targetPct, 'number', `${h.ticker} targetPct must be a number`);
    if (accelSet.has(h.ticker)) {
      assert.equal(h.targetPct, 0.0, `Accelerator ${h.ticker} targetPct must be 0.0`);
      accelTargetSum += h.targetPct;
    } else {
      coreTargetSum += h.targetPct;
    }
  }

  assert.ok(Math.abs(coreTargetSum - 95.0) < 1e-9, `Core targetPct sum must be 95.0%, got ${coreTargetSum}`);
  assert.equal(accelTargetSum, 0.0, `Accelerator targetPct sum must be 0.0%, got ${accelTargetSum}`);
});
