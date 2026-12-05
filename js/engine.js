(function (root, factory) {
  const exportsObj = factory();
  if (typeof module === 'object' && module.exports) {
    module.exports = exportsObj;
  }
  if (root) {
    root.IBUKQuantEngine = exportsObj;
  }
})(typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  // --- RULES.md v3.0 (Standalone Option 4A) 常量定義 ---
  const SECTOR_SHIELD_TICKERS = ['XWHS', 'XWUS', 'XWES'];
  const ACCELERATOR_TICKERS = ['LQQ3', 'CRUD'];
  const RETIRED_TICKERS = new Set(['MIDD', 'SAUS', 'IGLN']);
  const ACTIVE_TICKERS = new Set([
    'CSH2', 'VNRT', 'EXCS', 'SJPA', 'VERX',
    'XWHS', 'XWUS', 'XWES', 'SGLN', 'LQQ3', 'CRUD'
  ]);

  // --- UK (England & Wales) / London Stock Exchange 全日休市銀行假期表 (2025-2027) ---
  // 註：聖誕前夕 (12/24) 與除夕 (12/31) 為 LSE 半日市 (12:30 提早收市)，仍計為交易日。
  const UK_BANK_HOLIDAYS = new Set([
    // 2025
    '2025-01-01', // New Year's Day
    '2025-04-18', // Good Friday
    '2025-04-21', // Easter Monday
    '2025-05-05', // Early May bank holiday
    '2025-05-26', // Spring bank holiday
    '2025-08-25', // Summer bank holiday
    '2025-12-25', // Christmas Day
    '2025-12-26', // Boxing Day
    // 2026
    '2026-01-01', // New Year's Day
    '2026-04-03', // Good Friday
    '2026-04-06', // Easter Monday
    '2026-05-04', // Early May bank holiday
    '2026-05-25', // Spring bank holiday
    '2026-08-31', // Summer bank holiday
    '2026-12-25', // Christmas Day
    '2026-12-28', // Boxing Day (substitute day)
    // 2027
    '2027-01-01', // New Year's Day
    '2027-03-26', // Good Friday
    '2027-03-29', // Easter Monday
    '2027-05-03', // Early May bank holiday
    '2027-05-31', // Spring bank holiday
    '2027-08-30', // Summer bank holiday
    '2027-12-27', // Christmas Day (substitute day)
    '2027-12-28'  // Boxing Day (substitute day)
  ]);

  // --- UTC-Safe 交易日計算器 (扣除星期六、日及英國 LSE 銀行假期，杜絕本地時區差一日 Bug) ---
  function parseUtcDateMs(dateStr) {
    if (!dateStr || typeof dateStr !== 'string') return null;
    const match = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(dateStr.trim());
    if (!match) return null;
    const y = Number(match[1]);
    const m = Number(match[2]);
    const d = Number(match[3]);
    if (y < 1970 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const ms = Date.UTC(y, m - 1, d);
    const dt = new Date(ms);
    if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== m - 1 || dt.getUTCDate() !== d) {
      return null;
    }
    return ms;
  }

  function formatUtcDateStr(dateInput) {
    const dt = dateInput instanceof Date ? dateInput : new Date(dateInput);
    const y = dt.getUTCFullYear();
    const m = String(dt.getUTCMonth() + 1).padStart(2, '0');
    const d = String(dt.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }

  function getTodayUtcDateStr() {
    return formatUtcDateStr(new Date());
  }

  function isUkBankHoliday(dateStr, holidays) {
    const holidaySet = holidays instanceof Set
      ? holidays
      : (Array.isArray(holidays) ? new Set(holidays) : UK_BANK_HOLIDAYS);
    if (!dateStr || typeof dateStr !== 'string') return false;
    const ms = parseUtcDateMs(dateStr);
    if (ms === null) return false;
    return holidaySet.has(formatUtcDateStr(ms));
  }

  function calcTradingDays(startDateStr, endDateStr, holidays) {
    const startMs = parseUtcDateMs(startDateStr);
    if (startMs === null) return 0;
    const endMs = endDateStr ? parseUtcDateMs(endDateStr) : parseUtcDateMs(getTodayUtcDateStr());
    if (endMs === null || startMs >= endMs) return 0;

    const holidaySet = holidays === null
      ? null
      : (holidays instanceof Set
        ? holidays
        : (Array.isArray(holidays) ? new Set(holidays) : UK_BANK_HOLIDAYS));

    const DAY_MS = 86400000;
    let count = 0;
    for (let cur = startMs + DAY_MS; cur <= endMs; cur += DAY_MS) {
      const dt = new Date(cur);
      const day = dt.getUTCDay();
      if (day === 0 || day === 6) continue;
      if (holidaySet && holidaySet.has(formatUtcDateStr(dt))) continue;
      count++;
    }
    return count;
  }

  // --- 格式化工具 ---
  const fmtGBP = (val) => {
    if (val === undefined || val === null || isNaN(val)) return '£0.00';
    return new Intl.NumberFormat('en-GB', {
      style: 'currency',
      currency: 'GBP',
      minimumFractionDigits: 2,
      maximumFractionDigits: 2
    }).format(val);
  };

  const fmtNum = (val, decimals = 2) => {
    if (val === undefined || val === null || isNaN(val)) return '0.00';
    return Number(val).toLocaleString('en-GB', {
      minimumFractionDigits: decimals,
      maximumFractionDigits: decimals
    });
  };

  // --- Wilder's 平滑 RSI(2), RSI(14) 與 MA4, MA30, MA200, DD20 引擎 (與 sync_portfolio.py 100% 一致) ---
  function computeExcelIndicators(closes) {
    if (!closes || closes.length < 16) return null;

    const last4 = closes.slice(-4);
    const ma4 = last4.reduce((a, b) => a + b, 0) / last4.length;
    const ma30 = closes.length >= 30
      ? closes.slice(-30).reduce((a, b) => a + b, 0) / 30
      : null;
    const ma200 = closes.length >= 200
      ? closes.slice(-200).reduce((a, b) => a + b, 0) / 200
      : null;

    const latestClose = closes[closes.length - 1];
    let dd20Pct = null;
    if (closes.length >= 20) {
      const last20 = closes.slice(-20);
      const rolling20Max = Math.max(...last20);
      dd20Pct = rolling20Max > 0 ? Number((((latestClose / rolling20Max) - 1) * 100).toFixed(2)) : 0;
    }

    const gains = [];
    const losses = [];
    for (let i = 1; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      gains.push(diff > 0 ? diff : 0);
      losses.push(diff < 0 ? Math.abs(diff) : 0);
    }

    // Wilder RSI(2)
    let avgGain2 = (gains[0] + gains[1]) / 2;
    let avgLoss2 = (losses[0] + losses[1]) / 2;
    for (let i = 2; i < gains.length; i++) {
      avgGain2 = (avgGain2 * 1 + gains[i]) / 2;
      avgLoss2 = (avgLoss2 * 1 + losses[i]) / 2;
    }
    const rsi2 = avgLoss2 === 0
      ? (avgGain2 === 0 ? 50 : 100)
      : 100 - (100 / (1 + (avgGain2 / avgLoss2)));

    // Wilder RSI(14)
    let avgGain14 = gains.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
    let avgLoss14 = losses.slice(0, 14).reduce((a, b) => a + b, 0) / 14;
    for (let i = 14; i < gains.length; i++) {
      avgGain14 = (avgGain14 * 13 + gains[i]) / 14;
      avgLoss14 = (avgLoss14 * 13 + losses[i]) / 14;
    }
    const rsi14 = avgLoss14 === 0
      ? (avgGain14 === 0 ? 50 : 100)
      : 100 - (100 / (1 + (avgGain14 / avgLoss14)));

    return {
      latestRawClose: latestClose,
      rsi2: Number(rsi2.toFixed(2)),
      rsi14: Number(rsi14.toFixed(2)),
      ma4: Number(ma4.toFixed(4)),
      ma30: ma30 !== null ? Number(ma30.toFixed(4)) : null,
      ma200: ma200 !== null ? Number(ma200.toFixed(4)) : null,
      dd20Pct
    };
  }

  // --- Zero Look-Ahead: 嚴格萃取已完成之官方日線收市價 (絕不以盤中價覆蓋 T-1 收市價) ---
  function extractCompletedDailyCloses(result, nowTs = Math.floor(Date.now() / 1000)) {
    if (!result) return [];
    const meta = result.meta || {};
    const gmtoffset = typeof meta.gmtoffset === 'number' ? meta.gmtoffset : 0;
    const regular = meta.currentTradingPeriod?.regular || {};
    const regStart = typeof regular.start === 'number' ? regular.start : null;
    const regEnd = typeof regular.end === 'number' ? regular.end : null;

    const timestamps = result.timestamp || [];
    const rawCloses = result.indicators?.quote?.[0]?.close || [];

    if (!timestamps.length) {
      return rawCloses.filter((v) => typeof v === 'number' && Number.isFinite(v) && v > 0);
    }

    const isSessionUnclosed = regStart !== null && regEnd !== null && nowTs < regEnd;
    const dailyByDay = new Map();

    const len = Math.min(timestamps.length, rawCloses.length);
    for (let i = 0; i < len; i++) {
      const ts = timestamps[i];
      const c = rawCloses[i];
      if (typeof ts !== 'number' || typeof c !== 'number' || !Number.isFinite(c) || c <= 0) continue;
      if (isSessionUnclosed && ts >= regStart) continue;
      const dayKey = Math.floor((ts + gmtoffset) / 86400);
      dailyByDay.set(dayKey, c);
    }

    return Array.from(dailyByDay.entries())
      .sort((a, b) => a[0] - b[0])
      .map(([, closeVal]) => closeVal);
  }

  // --- 24 小時外匯匯率萃取 (與 scripts/sync_portfolio.py extract_latest_fx_rate 100% 一致) ---
  function asPositiveFinite(val) {
    if (val === null || val === undefined || typeof val === 'boolean') return null;
    if (typeof val === 'number') {
      return Number.isFinite(val) && val > 0 ? val : null;
    }
    if (typeof val === 'string') {
      const trimmed = val.trim();
      if (!trimmed) return null;
      const n = Number(trimmed);
      return Number.isFinite(n) && n > 0 ? n : null;
    }
    return null;
  }

  function extractLatestFxRate(result) {
    if (!result || typeof result !== 'object') return null;
    const meta = (result.meta && typeof result.meta === 'object') ? result.meta : {};
    const spot = asPositiveFinite(meta.regularMarketPrice);
    if (spot !== null) return spot;

    const quotes = Array.isArray(result.indicators?.quote) ? result.indicators.quote : [];
    const rawCloses = Array.isArray(quotes[0]?.close) ? quotes[0].close : [];
    for (let i = rawCloses.length - 1; i >= 0; i--) {
      const cVal = asPositiveFinite(rawCloses[i]);
      if (cVal !== null) return cVal;
    }

    for (const key of ['chartPreviousClose', 'previousClose']) {
      const prev = asPositiveFinite(meta[key]);
      if (prev !== null) return prev;
    }
    return null;
  }

  // --- 雲端 data.json 新鮮度檢核 (依英國 LSE 交易日曆判定：0-1 TD 新鮮 / >=2 TD 過時警告 / 缺失或無效時間戳記警告) ---
  function parseUtcSnapshotDateStr(tsInput) {
    if (tsInput instanceof Date) {
      return Number.isFinite(tsInput.getTime()) ? formatUtcDateStr(tsInput) : null;
    }
    if (typeof tsInput !== 'string') return null;
    const trimmed = tsInput.trim();
    if (!trimmed) return null;

    // 支援 "YYYY-MM-DD", "YYYY-MM-DD HH:MM UTC", "YYYY-MM-DD HH:MM:SS UTC", "YYYY-MM-DDTHH:MM:SSZ"
    const utcMatch = /^(\d{4})-(\d{2})-(\d{2})(?:[T\s](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(?:\s*UTC|Z))?$/i.exec(trimmed);
    if (utcMatch) {
      const dateStr = `${utcMatch[1]}-${utcMatch[2]}-${utcMatch[3]}`;
      if (parseUtcDateMs(dateStr) === null) return null;
      if (utcMatch[4] !== undefined) {
        const hh = Number(utcMatch[4]);
        const mm = Number(utcMatch[5]);
        const ss = utcMatch[6] !== undefined ? Number(utcMatch[6]) : 0;
        if (hh > 23 || mm > 59 || ss > 59) return null;
      }
      return dateStr;
    }

    // 支援含明確時區偏移之 ISO 8601 (例: "2026-12-04T23:30:00-02:00") 並換算為 UTC 日期
    const offsetMatch = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?([+-])(\d{2}):?(\d{2})$/.exec(trimmed);
    if (offsetMatch) {
      const dateStr = `${offsetMatch[1]}-${offsetMatch[2]}-${offsetMatch[3]}`;
      const baseMs = parseUtcDateMs(dateStr);
      if (baseMs === null) return null;
      const hh = Number(offsetMatch[4]);
      const mm = Number(offsetMatch[5]);
      const ss = offsetMatch[6] !== undefined ? Number(offsetMatch[6]) : 0;
      const sign = offsetMatch[7] === '+' ? 1 : -1;
      const offH = Number(offsetMatch[8]);
      const offM = Number(offsetMatch[9]);
      if (hh > 23 || mm > 59 || ss > 59 || offH > 23 || offM > 59) return null;
      const localMs = baseMs + ((hh * 3600 + mm * 60 + ss) * 1000);
      const utcMs = localMs - (sign * (offH * 60 + offM) * 60000);
      return formatUtcDateStr(utcMs);
    }

    return null;
  }

  function evaluateDataFreshness(cloud, asOfDateStr, holidays) {
    const resolvedAsOfDate = (asOfDateStr === undefined || asOfDateStr === null || asOfDateStr === '')
      ? getTodayUtcDateStr()
      : parseUtcSnapshotDateStr(asOfDateStr);

    if (!resolvedAsOfDate) {
      return {
        status: 'unknown',
        severity: 'warning',
        isFresh: false,
        isStale: false,
        tradingDaysElapsed: null,
        snapshotDate: null,
        asOfDate: null,
        updatedAt: (cloud && typeof cloud === 'object' && typeof cloud.updatedAt === 'string') ? cloud.updatedAt : null,
        reason: 'INVALID_AS_OF_DATE'
      };
    }

    if (!cloud || typeof cloud !== 'object') {
      return {
        status: 'unknown',
        severity: 'warning',
        isFresh: false,
        isStale: false,
        tradingDaysElapsed: null,
        snapshotDate: null,
        asOfDate: resolvedAsOfDate,
        updatedAt: null,
        reason: 'MISSING_CLOUD_DATA'
      };
    }

    const rawUpdatedAt = cloud.updatedAt;
    if (rawUpdatedAt === undefined || rawUpdatedAt === null || (typeof rawUpdatedAt === 'string' && !rawUpdatedAt.trim())) {
      return {
        status: 'unknown',
        severity: 'warning',
        isFresh: false,
        isStale: false,
        tradingDaysElapsed: null,
        snapshotDate: null,
        asOfDate: resolvedAsOfDate,
        updatedAt: null,
        reason: 'MISSING_TIMESTAMP'
      };
    }

    const snapshotDate = parseUtcSnapshotDateStr(rawUpdatedAt);
    const updatedAtLabel = typeof rawUpdatedAt === 'string'
      ? rawUpdatedAt.trim()
      : (rawUpdatedAt instanceof Date && Number.isFinite(rawUpdatedAt.getTime()) ? rawUpdatedAt.toISOString() : String(rawUpdatedAt));

    if (!snapshotDate) {
      return {
        status: 'unknown',
        severity: 'warning',
        isFresh: false,
        isStale: false,
        tradingDaysElapsed: null,
        snapshotDate: null,
        asOfDate: resolvedAsOfDate,
        updatedAt: updatedAtLabel,
        reason: 'INVALID_TIMESTAMP'
      };
    }

    const tradingDaysElapsed = calcTradingDays(snapshotDate, resolvedAsOfDate, holidays);
    if (tradingDaysElapsed <= 1) {
      return {
        status: 'fresh',
        severity: 'ok',
        isFresh: true,
        isStale: false,
        tradingDaysElapsed,
        snapshotDate,
        asOfDate: resolvedAsOfDate,
        updatedAt: updatedAtLabel,
        reason: 'FRESH'
      };
    }

    return {
      status: 'stale',
      severity: tradingDaysElapsed >= 5 ? 'critical' : 'warning',
      isFresh: false,
      isStale: true,
      tradingDaysElapsed,
      snapshotDate,
      asOfDate: resolvedAsOfDate,
      updatedAt: updatedAtLabel,
      reason: 'STALE_DATA'
    };
  }

  // --- CSV / 剪貼簿匯入純函數工具 (支援雙引號含千分位逗號、安全 LSE 代號標準化、精準均價/成本判別) ---
  function parseCsvLine(line) {
    if (typeof line !== 'string') return [];
    const cols = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (inQuotes) {
        if (ch === '"') {
          if (line[i + 1] === '"') {
            cur += '"';
            i++;
          } else {
            inQuotes = false;
          }
        } else {
          cur += ch;
        }
      } else {
        if (ch === '"' && cur.trim() === '') {
          cur = '';
          inQuotes = true;
        } else if (ch === ',' || ch === '\t' || ch === ';') {
          cols.push(cur.trim());
          cur = '';
        } else {
          cur += ch;
        }
      }
    }
    cols.push(cur.trim());
    return cols;
  }

  function parseNumericField(raw) {
    if (typeof raw === 'number') return Number.isFinite(raw) ? raw : NaN;
    if (typeof raw !== 'string') return NaN;
    const cleaned = raw.trim().replace(/^[£$€]\s*/, '').replace(/,/g, '');
    if (!cleaned) return NaN;
    return parseFloat(cleaned);
  }

  function normalizeTickerSymbol(rawSymbol, knownTickers = ACTIVE_TICKERS) {
    if (!rawSymbol || typeof rawSymbol !== 'string') return '';
    let sym = rawSymbol.trim().toUpperCase();
    if (sym.endsWith('.L')) {
      sym = sym.slice(0, -2);
    }
    if (sym === 'GBP' || sym === 'CASH') return sym;
    const knownSet = knownTickers instanceof Set ? knownTickers : new Set(knownTickers || []);
    if (knownSet.has(sym)) return sym;
    if (sym.endsWith('L') && knownSet.has(sym.slice(0, -1))) {
      return sym.slice(0, -1);
    }
    return sym;
  }

  function resolveCsvCostAndAvg(pos, costOrAvg, mktPrice, fallbackPrice) {
    if (!Number.isFinite(costOrAvg) || costOrAvg <= 0) return null;
    const refPrice = (Number.isFinite(mktPrice) && mktPrice > 0)
      ? mktPrice
      : (Number.isFinite(fallbackPrice) && fallbackPrice > 0 ? fallbackPrice : 0);
    // 預設第 3 欄為均價 (avgPrice)；僅在股數 > 1 且有參考價、數值 > 參考價 2 倍且除以股數更貼近參考價時才視為總成本 (costBasis)
    if (pos > 1 && refPrice > 0 && costOrAvg > refPrice * 2) {
      const impliedAvg = costOrAvg / pos;
      if (Math.abs(impliedAvg - refPrice) < Math.abs(costOrAvg - refPrice)) {
        return { avgPrice: impliedAvg, costBasis: costOrAvg };
      }
    }
    return { avgPrice: costOrAvg, costBasis: pos * costOrAvg };
  }

  // --- 各持倉市值與盈虧計算 ---
  function calculateHoldingsMetrics(holdings) {
    if (!Array.isArray(holdings)) return [];
    return holdings.map(h => {
      const safePrice = h.price > 0 ? h.price : 0;
      const mktVal = h.position * safePrice;
      const costVal = h.costBasis > 0 ? h.costBasis : (h.position * h.avgPrice);
      const pnl = mktVal - costVal;
      const pnlPct = costVal > 0 ? (pnl / costVal) * 100 : 0;
      return { ...h, mktVal, costVal, pnl, pnlPct };
    });
  }

  // --- v3.0 完整量化引擎：純函數 evaluate(inputs) -> signals ---
  // 嚴格執行每日資金優先序 (1) 止賺/離場 -> (2) 核心買入 -> (3) 加速器進場
  function evaluate(inputs) {
    const cfg = inputs || {};
    const calculatedHoldings = Array.isArray(cfg.calculatedHoldings)
      ? cfg.calculatedHoldings
      : calculateHoldingsMetrics(cfg.holdings || []);
    const freeCash = Number.isFinite(Number(cfg.freeCash)) ? Number(cfg.freeCash) : 0;
    const totalPositionsVal = calculatedHoldings.reduce((sum, item) => sum + item.mktVal, 0);
    const totalNAV = typeof cfg.totalNAV === 'number' ? cfg.totalNAV : (totalPositionsVal + freeCash);

    const byTicker = {};
    calculatedHoldings.forEach(item => { byTicker[item.ticker] = item; });

    const csh2Item = byTicker['CSH2'];
    const csh2Value = typeof cfg.csh2Value === 'number' ? cfg.csh2Value : (csh2Item ? csh2Item.mktVal : 0);
    const csh2Pct = typeof cfg.csh2Pct === 'number'
      ? cfg.csh2Pct
      : (totalNAV > 0 ? (csh2Value / totalNAV) * 100 : 0);

    const sectorShieldState = cfg.sectorShieldState || {};
    const accelConfig = cfg.accelConfig || {};
    const asOfDate = cfg.asOfDate || undefined;
    const holidays = cfg.holidays;

    const vnrtItem = byTicker['VNRT'];
    const lqq3Item = byTicker['LQQ3'];
    const crudItem = byTicker['CRUD'];

    const legacyOpen = Boolean(accelConfig.legacyLqq3Active && lqq3Item && lqq3Item.position > 0);
    const lqq3DaysHeld = (lqq3Item && lqq3Item.position > 0)
      ? calcTradingDays(accelConfig.lqq3EntryDate, asOfDate, holidays)
      : 0;
    const crudDaysHeld = (crudItem && crudItem.position > 0)
      ? calcTradingDays(accelConfig.crudEntryDate, asOfDate, holidays)
      : 0;

    const lqq3CooldownElapsed = accelConfig.lqq3CooldownStartDate
      ? calcTradingDays(accelConfig.lqq3CooldownStartDate, asOfDate, holidays)
      : 999;
    const lqq3CooldownRem = accelConfig.lqq3CooldownStartDate
      ? Math.max(0, 15 - lqq3CooldownElapsed)
      : 0;
    const crudCooldownElapsed = accelConfig.crudCooldownStartDate
      ? calcTradingDays(accelConfig.crudCooldownStartDate, asOfDate, holidays)
      : 999;
    const crudCooldownRem = accelConfig.crudCooldownStartDate
      ? Math.max(0, 10 - crudCooldownElapsed)
      : 0;

    // --- STEP (1): 計算當日 Core Take-Profit 與 Accelerator Exits 回補 CSH2 金額 ---
    const coreTakeProfitMap = {};
    let step1CoreExitProceeds = 0;

    calculatedHoldings.forEach(item => {
      if (item.ticker === 'CSH2' || ACCELERATOR_TICKERS.includes(item.ticker)) return;
      const currentWeight = totalNAV > 0 ? (item.mktVal / totalNAV) * 100 : 0;
      const overweightPct = currentWeight - item.targetPct;
      const targetValue = totalNAV * (item.targetPct / 100);
      const difference = item.mktVal - targetValue;

      const isMomentumTP = overweightPct >= 1.0 && item.rsi2 > 85 && difference >= 200;
      const isHardDriftTrim = overweightPct >= 2.0 && difference >= 200;
      if (isMomentumTP || isHardDriftTrim) {
        let estShares = item.price > 0 ? Math.max(1, Math.round(difference / item.price)) : 0;
        // 確保減倉執行股數對應金額符合 RULES.md 最低 £200 門檻，且不超過現有持倉
        if (item.price > 0 && estShares * item.price < 200) {
          estShares = Math.ceil(200 / item.price);
        }
        if (item.position > 0) {
          estShares = Math.min(item.position, estShares);
        }
        const estProceeds = estShares * item.price;
        step1CoreExitProceeds += estProceeds;
        coreTakeProfitMap[item.ticker] = {
          isMomentumTP,
          isHardDriftTrim,
          estShares,
          estProceeds,
          overweightPct
        };
      }
    });

    // 檢查 Accelerator 現有持倉是否觸發離場 / 止賺 (同樣屬於 Step 1 回補 CSH2)
    let step1AccelExitProceeds = 0;
    const accelExitSignals = {};

    // LQQ3 持倉監控
    if (lqq3Item && lqq3Item.position > 0) {
      if (legacyOpen) {
        const beStop = accelConfig.lqq3LegacyBeStopGbp || 202.87;
        const upperTp = accelConfig.lqq3LegacyUpperTpGbp || 263.73;
        if (lqq3Item.price <= beStop) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'LEGACY_BE_STOP',
            label: `🚨 觸發OCA平手止損 (≤£${fmtNum(beStop, 2)}) → 全清回CSH2`,
            color: 'bg-rose-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if (lqq3Item.price >= upperTp) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'LEGACY_UPPER_TP',
            label: `🎯 觸發OCA上限止賺 (≥£${fmtNum(upperTp, 2)}) → 全清回CSH2`,
            color: 'bg-emerald-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if (lqq3DaysHeld >= 30) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'TIME_STOP',
            label: `⏰ 30日硬時間止損 (${lqq3DaysHeld}/30TD) → 無條件全清回CSH2`,
            color: 'bg-amber-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if (lqq3DaysHeld >= 15) {
          accelExitSignals.LQQ3 = {
            code: 'LEGACY_HEALTH_CHECK',
            label: `🟠 過渡倉Day15健檢 (${lqq3DaysHeld}/30TD・OCA保護中)`,
            color: 'bg-amber-500/20 text-amber-200 border border-amber-500/50 font-semibold',
            exitProceeds: 0
          };
        } else {
          accelExitSignals.LQQ3 = {
            code: 'LEGACY_HOLD',
            label: `🔄 過渡倉OCA保護中 (${lqq3DaysHeld}/30TD・餘${fmtNum(lqq3Item.position, 0)}股)`,
            color: 'bg-indigo-900/80 text-indigo-200 border border-indigo-500/50',
            exitProceeds: 0
          };
        }
      } else {
        // 標準 v3.0 Runway A (LQQ3) 持倉出場規則
        const isBeHitAfterTp1 = Boolean(accelConfig.lqq3Tp1Executed && lqq3Item.avgPrice > 0 && lqq3Item.price <= lqq3Item.avgPrice);
        const isHardPriceSL = lqq3Item.pnlPct <= -20.0;
        const isTimeSL = lqq3DaysHeld >= 30;
        const isVnrtOverboughtTP = Boolean(vnrtItem && vnrtItem.rsi2 > 85 && lqq3Item.pnlPct >= 5.0);
        const isReturnTP = lqq3Item.pnlPct >= 18.0;

        if (isHardPriceSL) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'HARD_SL',
            label: `🚨 觸發硬止損 (≤-20%) → 全清回CSH2 + 15TD冷卻`,
            color: 'bg-rose-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if (isBeHitAfterTp1) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'BE_STOP',
            label: `🚨 觸發平手止損 (≤均價) → 剩餘50%全清回CSH2`,
            color: 'bg-rose-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if (isTimeSL) {
          step1AccelExitProceeds += lqq3Item.mktVal;
          accelExitSignals.LQQ3 = {
            code: 'TIME_STOP',
            label: `⏰ 30日硬時間止損 (${lqq3DaysHeld}/30TD) → 無條件全清回CSH2`,
            color: 'bg-amber-600 text-white font-bold animate-pulse',
            exitProceeds: lqq3Item.mktVal
          };
        } else if ((isReturnTP || isVnrtOverboughtTP) && !accelConfig.lqq3Tp1Executed) {
          const sellShares = Math.min(lqq3Item.position, Math.max(1, Math.ceil(lqq3Item.position / 2)));
          const halfVal = sellShares * lqq3Item.price;
          step1AccelExitProceeds += halfVal;
          const reason = isReturnTP ? `+${fmtNum(lqq3Item.pnlPct, 1)}%` : `VNRT RSI>85 & +${fmtNum(lqq3Item.pnlPct, 1)}%`;
          accelExitSignals.LQQ3 = {
            code: 'TAKE_PROFIT',
            label: `🎯 觸發止賺 (${reason}) → 沽50% (~${fmtNum(sellShares, 0)}股) 回CSH2 + 移平手止損`,
            color: 'bg-emerald-600 text-white font-bold animate-pulse',
            exitProceeds: halfVal,
            estShares: sellShares
          };
        } else if (lqq3DaysHeld >= 15) {
          accelExitSignals.LQQ3 = {
            code: 'HEALTH_CHECK',
            label: `🟠 Day15健檢提示 (${lqq3DaysHeld}/30TD${accelConfig.lqq3Tp1Executed ? '・已沽半倉' : ''})`,
            color: 'bg-amber-500/20 text-amber-200 border border-amber-500/50 font-semibold',
            exitProceeds: 0
          };
        } else {
          accelExitSignals.LQQ3 = {
            code: 'HOLD_ACCEL',
            label: `🚀 跑道A持倉 (${lqq3DaysHeld}/30TD${accelConfig.lqq3Tp1Executed ? '・平手保護' : ''})`,
            color: 'bg-indigo-900/80 text-indigo-200 border border-indigo-500/50',
            exitProceeds: 0
          };
        }
      }
    }

    // CRUD 持倉監控 (標準 v3.0 Runway B)
    if (crudItem && crudItem.position > 0) {
      const isHardPriceSL = crudItem.pnlPct <= -15.0;
      const isTimeSL = crudDaysHeld >= 30;
      const isRsiTP = crudItem.rsi2 > 85 && crudItem.pnlPct >= 3.0;
      const isReturnTP = crudItem.pnlPct >= 10.0;

      if (isHardPriceSL) {
        step1AccelExitProceeds += crudItem.mktVal;
        accelExitSignals.CRUD = {
          code: 'HARD_SL',
          label: `🚨 觸發硬止損 (≤-15%) → 全清回CSH2 + 10TD冷卻`,
          color: 'bg-rose-600 text-white font-bold animate-pulse',
          exitProceeds: crudItem.mktVal
        };
      } else if (isTimeSL) {
        step1AccelExitProceeds += crudItem.mktVal;
        accelExitSignals.CRUD = {
          code: 'TIME_STOP',
          label: `⏰ 30日硬時間止損 (${crudDaysHeld}/30TD) → 無條件全清回CSH2`,
          color: 'bg-amber-600 text-white font-bold animate-pulse',
          exitProceeds: crudItem.mktVal
        };
      } else if (isReturnTP || isRsiTP) {
        step1AccelExitProceeds += crudItem.mktVal;
        const reason = isReturnTP ? `+${fmtNum(crudItem.pnlPct, 1)}%` : `CRUD RSI>85 & +${fmtNum(crudItem.pnlPct, 1)}%`;
        accelExitSignals.CRUD = {
          code: 'TAKE_PROFIT',
          label: `🎯 觸發止賺 (${reason}) → 100%全清回CSH2`,
          color: 'bg-emerald-600 text-white font-bold animate-pulse',
          exitProceeds: crudItem.mktVal
        };
      } else {
        accelExitSignals.CRUD = {
          code: 'HOLD_ACCEL',
          label: `🛢️ 跑道B持倉 (${crudDaysHeld}/30TD)`,
          color: 'bg-amber-950/70 text-amber-200 border border-amber-500/40',
          exitProceeds: 0
        };
      }
    }

    const totalStep1Proceeds = step1CoreExitProceeds + step1AccelExitProceeds;
    const csh2AfterStep1 = csh2Value + totalStep1Proceeds;
    const csh2PctAfterStep1 = totalNAV > 0 ? (csh2AfterStep1 / totalNAV) * 100 : 0;

    // --- STEP (2): CSH2 兩級階梯判定 + 板塊盾牌三層鎖 + 15.0% 硬底線保護 ---
    const currentLadderTier = csh2Pct < 15.0 ? 'CIRCUIT_BREAKER' : (csh2Pct < 17.5 ? 'TIGHTENED' : 'NORMAL');
    const effectiveLadderTier = csh2PctAfterStep1 < 15.0 ? 'CIRCUIT_BREAKER' : (csh2PctAfterStep1 < 17.5 ? 'TIGHTENED' : 'NORMAL');
    const buyRsiThreshold = effectiveLadderTier === 'TIGHTENED' ? 5 : 15;
    const buyMinGapGbp = effectiveLadderTier === 'TIGHTENED' ? 300 : 200;

    // 評估三個板塊盾牌狀態 (XWHS, XWUS, XWES) — 缺少 MA200 時採 Fail-Closed (WAIT_DATA) 暫停機械買入
    const shieldStatusMap = {};
    SECTOR_SHIELD_TICKERS.forEach(t => {
      const item = byTicker[t];
      const st = sectorShieldState[t] || { lastBuyDate: '', belowMa200Buys: 0 };
      const hasMa200 = Boolean(item && item.ma200 !== null && item.ma200 > 0);
      const deepBearLine = hasMa200 ? item.ma200 * 0.85 : null;
      const isDeepBear = Boolean(hasMa200 && item.price < deepBearLine);
      const isBelowMa200 = Boolean(hasMa200 && item.price < item.ma200);
      const effectiveBelowCount = hasMa200
        ? (isBelowMa200 ? (st.belowMa200Buys || 0) : 0)
        : (st.belowMa200Buys || 0);
      const isMax2Locked = Boolean(isBelowMa200 && effectiveBelowCount >= 2);
      const cooldownElapsed = st.lastBuyDate
        ? calcTradingDays(st.lastBuyDate, asOfDate, holidays)
        : 999;
      const cooldownRem = st.lastBuyDate ? Math.max(0, 10 - cooldownElapsed) : 0;
      const isCooldownLocked = cooldownRem > 0;

      let lockReason = null;
      if (!hasMa200) lockReason = 'WAIT_DATA';
      else if (isDeepBear) lockReason = 'DEEP_BEAR';
      else if (isCooldownLocked) lockReason = 'COOLDOWN';
      else if (isMax2Locked) lockReason = 'MAX_2_BELOW_MA200';

      shieldStatusMap[t] = {
        hasMa200,
        ma200: item?.ma200 ?? null,
        deepBearLine,
        isDeepBear,
        isBelowMa200,
        effectiveBelowCount,
        isMax2Locked,
        cooldownRem,
        isCooldownLocked,
        lockReason,
        lastBuyDate: st.lastBuyDate || ''
      };
    });

    // 篩選符合條件之 Core 買入候選，並依 15.0% 硬底線預算及動態 17.5% 階梯逐筆分配 (優先最低 RSI(2)，其次最大缺口)
    const csh2HardFloorGbp = totalNAV * 0.15;
    let remainingCoreBuyBudget = Math.max(0, csh2AfterStep1 - csh2HardFloorGbp);

    const coreBuyCandidates = [];
    calculatedHoldings.forEach(item => {
      if (item.ticker === 'CSH2' || ACCELERATOR_TICKERS.includes(item.ticker)) return;
      if (coreTakeProfitMap[item.ticker]) return;
      const targetValue = totalNAV * (item.targetPct / 100);
      const difference = item.mktVal - targetValue;
      const gap = -difference;
      if (gap <= 0) return;

      const shield = shieldStatusMap[item.ticker];
      if (shield && shield.lockReason) return;
      if (effectiveLadderTier === 'CIRCUIT_BREAKER') return;

      if (item.rsi2 < buyRsiThreshold && gap >= buyMinGapGbp) {
        coreBuyCandidates.push({ item, gap });
      }
    });

    coreBuyCandidates.sort((a, b) => (a.item.rsi2 - b.item.rsi2) || (b.gap - a.gap));

    const coreBuyAllocationMap = {};
    let totalCoreBuySpend = 0;

    coreBuyCandidates.forEach(({ item, gap }) => {
      if (item.price <= 0) return;
      const liveCsh2Val = Math.max(0, csh2AfterStep1 - totalCoreBuySpend);
      const liveCsh2Pct = totalNAV > 0 ? (liveCsh2Val / totalNAV) * 100 : 0;
      const liveTier = liveCsh2Pct < 15.0 ? 'CIRCUIT_BREAKER' : (liveCsh2Pct < 17.5 ? 'TIGHTENED' : 'NORMAL');
      const liveRsiLimit = liveTier === 'TIGHTENED' ? 5 : 15;
      const liveMinGap = liveTier === 'TIGHTENED' ? 300 : 200;

      if (liveTier === 'CIRCUIT_BREAKER') {
        coreBuyAllocationMap[item.ticker] = {
          blockedByFloor: true,
          filteredByTightened: false,
          estShares: 0,
          spend: 0,
          tierUsed: liveTier
        };
        return;
      }

      if (liveTier === 'TIGHTENED' && !(item.rsi2 < liveRsiLimit && gap >= liveMinGap)) {
        coreBuyAllocationMap[item.ticker] = {
          blockedByFloor: false,
          filteredByTightened: true,
          estShares: 0,
          spend: 0,
          tierUsed: liveTier
        };
        return;
      }

      if (remainingCoreBuyBudget < liveMinGap) {
        coreBuyAllocationMap[item.ticker] = {
          blockedByFloor: true,
          filteredByTightened: false,
          estShares: 0,
          spend: 0,
          tierUsed: liveTier
        };
        return;
      }

      const cappedBudget = Math.min(gap, remainingCoreBuyBudget);
      let estShares = Math.round(cappedBudget / item.price);
      // 嚴格確保此單筆交易不會將 CSH2 推低至 15.0% 以下
      if (estShares * item.price > remainingCoreBuyBudget) {
        estShares = Math.floor(remainingCoreBuyBudget / item.price);
      }
      if (estShares <= 0) {
        coreBuyAllocationMap[item.ticker] = {
          blockedByFloor: true,
          filteredByTightened: false,
          estShares: 0,
          spend: 0,
          tierUsed: liveTier
        };
        return;
      }

      const actualSpend = estShares * item.price;
      const wasCapped = actualSpend + 1 < gap && gap > remainingCoreBuyBudget;
      remainingCoreBuyBudget = Math.max(0, remainingCoreBuyBudget - actualSpend);
      totalCoreBuySpend += actualSpend;

      coreBuyAllocationMap[item.ticker] = {
        blockedByFloor: false,
        filteredByTightened: false,
        wasCapped,
        estShares,
        spend: actualSpend,
        tierUsed: liveTier
      };
    });

    // --- STEP (3): 扣除同日核心買入後，檢核雙引擎加速器 (2.5% + 2.5%，須買後 CSH2 >= 17.5%) ---
    const postCoreCsh2Value = Math.max(0, csh2AfterStep1 - totalCoreBuySpend);
    const postCoreCsh2Pct = totalNAV > 0 ? (postCoreCsh2Value / totalNAV) * 100 : 0;
    const singleShotBudgetGbp = totalNAV * 0.025;

    // LQQ3 趨勢濾網: VNRT T-1 Close >= VNRT MA200 * 0.97
    const vnrtHasMa200 = Boolean(vnrtItem && vnrtItem.ma200 !== null && vnrtItem.ma200 > 0);
    const vnrtTrendGateLine = vnrtHasMa200 ? vnrtItem.ma200 * 0.97 : null;
    const vnrtTrendGatePass = Boolean(vnrtHasMa200 && vnrtItem.price >= vnrtTrendGateLine);

    // LQQ3 進場資格 (僅空倉且非 Legacy 過渡倉)
    const lqq3IsFlat = Boolean(lqq3Item && lqq3Item.position <= 0);
    const lqq3HasDd20 = Boolean(lqq3Item && lqq3Item.dd20Pct !== null && lqq3Item.dd20Pct !== undefined);
    const lqq3TechTriggered = Boolean(
      lqq3IsFlat &&
      !legacyOpen &&
      vnrtTrendGatePass &&
      lqq3CooldownRem === 0 &&
      lqq3HasDd20 &&
      lqq3Item.dd20Pct <= -18.0 &&
      lqq3Item.rsi2 < 15.0
    );

    // CRUD 進場資格 (僅空倉、無趨勢濾網、但 Legacy LQQ3 未平倉時暫停)
    const crudIsFlat = Boolean(crudItem && crudItem.position <= 0);
    const crudHasDd20 = Boolean(crudItem && crudItem.dd20Pct !== null && crudItem.dd20Pct !== undefined);
    const crudTechTriggered = Boolean(
      crudIsFlat &&
      !legacyOpen &&
      crudCooldownRem === 0 &&
      crudHasDd20 &&
      crudItem.dd20Pct <= -10.0 &&
      crudItem.rsi2 < 10.0
    );

    // 資金閘門與同日雙觸發優先序 (Tie-Breaker: 20.0%-22.4% 優先 CRUD、跳過 LQQ3)
    let maxAccelShots = 0;
    if (effectiveLadderTier === 'NORMAL') {
      if (postCoreCsh2Pct >= 22.5) maxAccelShots = 2;
      else if (postCoreCsh2Pct >= 20.0) maxAccelShots = 1;
    }

    const accelEntryDecisions = { LQQ3: null, CRUD: null };
    const csh2AccelFloorGbp = totalNAV * 0.175;
    let plannedAccelSpend = 0;
    let shotsUsed = 0;

    // 嚴格單注 2.5% 計算（不強制 Math.max(1, ...)；若不足 1 股則不核准且不扣預算，並雙重校驗買後 CSH2 >= 17.5%）
    const evaluateAccelShot = (item, isDualTrigger) => {
      if (maxAccelShots <= 0) {
        return { approved: false, shares: 0, spend: 0, reason: 'CSH2_GATE_BLOCKED' };
      }
      const shares = item && item.price > 0 ? Math.floor(singleShotBudgetGbp / item.price) : 0;
      if (shares < 1) {
        return { approved: false, shares: 0, spend: 0, reason: 'INSUFFICIENT_SHOT_BUDGET' };
      }
      if (shotsUsed >= maxAccelShots) {
        return { approved: false, shares: 0, spend: 0, reason: isDualTrigger ? 'TIE_BREAKER_SKIP' : 'CSH2_GATE_BLOCKED' };
      }
      const spend = shares * item.price;
      if ((postCoreCsh2Value - plannedAccelSpend - spend) < csh2AccelFloorGbp - 1e-6) {
        return { approved: false, shares: 0, spend: 0, reason: 'CSH2_GATE_BLOCKED' };
      }
      shotsUsed += 1;
      plannedAccelSpend += spend;
      const reason = isDualTrigger
        ? (maxAccelShots >= 2 ? 'BOTH_APPROVED' : 'TIE_BREAKER_WIN')
        : 'APPROVED';
      return { approved: true, shares, spend, reason };
    };

    // 同日雙觸發優先序：先評估 CRUD，再評估 LQQ3
    const isDualTrigger = lqq3TechTriggered && crudTechTriggered;
    if (crudTechTriggered) {
      accelEntryDecisions.CRUD = evaluateAccelShot(crudItem, isDualTrigger);
    }
    if (lqq3TechTriggered) {
      accelEntryDecisions.LQQ3 = evaluateAccelShot(lqq3Item, isDualTrigger);
    }

    const finalPostTradeCsh2Pct = totalNAV > 0
      ? (Math.max(0, postCoreCsh2Value - plannedAccelSpend) / totalNAV) * 100
      : 0;

    // --- 產出主矩陣每行完整訊號 ---
    const rows = calculatedHoldings.map(item => {
      const currentWeight = totalNAV > 0 ? (item.mktVal / totalNAV) * 100 : 0;
      const targetValue = totalNAV * (item.targetPct / 100);
      const difference = item.mktVal - targetValue;
      const overweightPct = currentWeight - item.targetPct;

      let signal = { code: 'HOLD', label: '⏸️ 按兵不動', color: 'bg-slate-800 text-slate-300' };

      if (item.ticker === 'CSH2') {
        const tierTransition = currentLadderTier !== effectiveLadderTier
          ? ` (${fmtNum(csh2Pct, 1)}%→${fmtNum(csh2PctAfterStep1, 1)}% 回補後)`
          : '';
        if (effectiveLadderTier === 'CIRCUIT_BREAKER') {
          signal = {
            code: 'CIRCUIT_BREAKER',
            label: '🚨 硬斷路器 (<15.0%・全面停買)',
            color: 'bg-rose-600 text-white font-bold animate-pulse'
          };
        } else if (effectiveLadderTier === 'TIGHTENED') {
          signal = {
            code: 'TIGHTENED',
            label: `⚠️ 收緊防禦 (15–17.5%・暫停加速器${tierTransition})`,
            color: 'bg-amber-600 text-white font-bold'
          };
        } else {
          signal = {
            code: 'NORMAL_POOL',
            label: tierTransition
              ? `🛡️ 正常彈藥池${tierTransition}`
              : `🛡️ 正常彈藥池 (${fmtNum(csh2Pct, 1)}% NAV)`,
            color: 'bg-emerald-500/15 text-emerald-300 border border-emerald-500/30 font-medium'
          };
        }
      } else if (item.ticker === 'LQQ3') {
        if (item.position > 0 && accelExitSignals.LQQ3) {
          signal = accelExitSignals.LQQ3;
        } else if (accelEntryDecisions.LQQ3?.approved) {
          signal = {
            code: 'ACCEL_BUY',
            label: `🟢 單注2.5%進場 ~${accelEntryDecisions.LQQ3.shares} 股`,
            color: 'bg-emerald-600 text-white font-bold animate-pulse'
          };
        } else if (accelEntryDecisions.LQQ3?.reason === 'INSUFFICIENT_SHOT_BUDGET') {
          signal = {
            code: 'SHOT_TOO_SMALL',
            label: `⚠️ 單注2.5%不足1股 (${fmtGBP(singleShotBudgetGbp)})`,
            color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
          };
        } else if (accelEntryDecisions.LQQ3?.reason === 'TIE_BREAKER_SKIP') {
          signal = {
            code: 'TIE_SKIP',
            label: '⏭️ 雙觸發跳過 (20–22.4% 優先CRUD)',
            color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
          };
        } else if (accelEntryDecisions.LQQ3?.reason === 'CSH2_GATE_BLOCKED') {
          signal = {
            code: 'GATE_BLOCKED',
            label: `🛡️ 暫停進場 (扣核心後CSH2 ${fmtNum(postCoreCsh2Pct, 1)}%<20%)`,
            color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
          };
        } else if (lqq3CooldownRem > 0) {
          signal = {
            code: 'COOLDOWN',
            label: `❄️ 止損冷卻中 (尚餘 ${lqq3CooldownRem} 交易日)`,
            color: 'bg-cyan-950/80 text-cyan-300 border border-cyan-700/50'
          };
        } else if (!vnrtHasMa200 || !lqq3HasDd20) {
          signal = {
            code: 'WAIT_DATA',
            label: '⏳ 待同步 MA200 / DD20',
            color: 'bg-slate-800 text-slate-400 border border-slate-700'
          };
        } else if (!vnrtTrendGatePass) {
          signal = {
            code: 'TREND_BLOCKED',
            label: '🚫 VNRT 趨勢濾網關閉 (<97% MA200)',
            color: 'bg-rose-950/70 text-rose-300 border border-rose-700/40'
          };
        } else {
          signal = {
            code: 'STANDBY',
            label: '⏳ 空倉待命 (DD20≤-18% & RSI<15)',
            color: 'bg-slate-800 text-slate-300 border border-slate-700'
          };
        }
      } else if (item.ticker === 'CRUD') {
        if (item.position > 0 && accelExitSignals.CRUD) {
          signal = accelExitSignals.CRUD;
        } else if (legacyOpen) {
          signal = {
            code: 'LEGACY_PAUSE',
            label: '⏸️ 暫停進場 (Legacy LQQ3 尚未平倉)',
            color: 'bg-indigo-950/70 text-indigo-300 border border-indigo-500/40'
          };
        } else if (accelEntryDecisions.CRUD?.approved) {
          const tag = accelEntryDecisions.CRUD.reason === 'TIE_BREAKER_WIN' ? ' [優先權]' : '';
          signal = {
            code: 'ACCEL_BUY',
            label: `🟢 單注2.5%進場${tag} ~${accelEntryDecisions.CRUD.shares} 股`,
            color: 'bg-emerald-600 text-white font-bold animate-pulse'
          };
        } else if (accelEntryDecisions.CRUD?.reason === 'INSUFFICIENT_SHOT_BUDGET') {
          signal = {
            code: 'SHOT_TOO_SMALL',
            label: `⚠️ 單注2.5%不足1股 (${fmtGBP(singleShotBudgetGbp)})`,
            color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
          };
        } else if (accelEntryDecisions.CRUD?.reason === 'CSH2_GATE_BLOCKED') {
          signal = {
            code: 'GATE_BLOCKED',
            label: `🛡️ 暫停進場 (扣核心後CSH2 ${fmtNum(postCoreCsh2Pct, 1)}%<20%)`,
            color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
          };
        } else if (crudCooldownRem > 0) {
          signal = {
            code: 'COOLDOWN',
            label: `❄️ 止損冷卻中 (尚餘 ${crudCooldownRem} 交易日)`,
            color: 'bg-cyan-950/80 text-cyan-300 border border-cyan-700/50'
          };
        } else if (!crudHasDd20) {
          signal = {
            code: 'WAIT_DATA',
            label: '⏳ 待同步 DD20 (請抓 Yahoo LSE)',
            color: 'bg-slate-800 text-slate-400 border border-slate-700'
          };
        } else {
          signal = {
            code: 'STANDBY',
            label: '⏳ 空倉待命 (DD20≤-10% & RSI<10)',
            color: 'bg-slate-800 text-slate-300 border border-slate-700'
          };
        }
      } else {
        // Core Non-CSH2 Assets (VNRT, EXCS, SJPA, VERX, XWHS, XWUS, XWES, SGLN)
        const tpInfo = coreTakeProfitMap[item.ticker];
        const shield = shieldStatusMap[item.ticker];
        const buyAlloc = coreBuyAllocationMap[item.ticker];
        const gap = -difference;

        if (tpInfo) {
          const tpLabel = (tpInfo.isHardDriftTrim && tpInfo.isMomentumTP)
            ? `🔴 硬超重+超買減倉 ~${tpInfo.estShares} 股`
            : tpInfo.isHardDriftTrim
            ? `🔴 硬超重減倉 (≥+2%) ~${tpInfo.estShares} 股`
            : `🔴 動能止賺 (+1% & RSI>85) ~${tpInfo.estShares} 股`;
          signal = {
            code: 'TAKE_PROFIT',
            label: tpLabel,
            color: 'bg-rose-500/20 text-rose-300 border border-rose-500/40 font-bold'
          };
        } else if (shield && shield.isDeepBear) {
          signal = {
            code: 'DEEP_BEAR_HALT',
            label: '🛑 深熊熔斷 (<85% MA200・須人工審核)',
            color: 'bg-rose-950 text-rose-300 border border-rose-500/60 font-bold'
          };
        } else if (difference < 0) {
          if (effectiveLadderTier === 'CIRCUIT_BREAKER') {
            if (item.rsi2 < 15 && gap >= 200) {
              signal = {
                code: 'HALTED_CB',
                label: '🚨 斷路器停買 (CSH2 < 15.0%)',
                color: 'bg-rose-950/90 text-rose-300 border border-rose-600/60 font-bold'
              };
            }
          } else if (shield && !shield.hasMa200 && item.rsi2 < buyRsiThreshold && gap >= buyMinGapGbp) {
            signal = {
              code: 'WAIT_DATA',
              label: '⏳ 待同步 MA200 (暫停板塊買入)',
              color: 'bg-slate-800 text-slate-400 border border-slate-700'
            };
          } else if (shield && shield.isCooldownLocked && item.rsi2 < buyRsiThreshold && gap >= buyMinGapGbp) {
            signal = {
              code: 'SHIELD_COOLDOWN',
              label: `❄️ 盾牌冷卻中 (尚餘 ${shield.cooldownRem} 交易日)`,
              color: 'bg-cyan-950/80 text-cyan-300 border border-cyan-700/50'
            };
          } else if (shield && shield.isMax2Locked && item.rsi2 < buyRsiThreshold && gap >= buyMinGapGbp) {
            signal = {
              code: 'SHIELD_MAX2',
              label: '🔒 MA200下已滿2次買入 (待收復重置)',
              color: 'bg-amber-950/80 text-amber-300 border border-amber-600/50'
            };
          } else if (buyAlloc) {
            if (buyAlloc.filteredByTightened) {
              signal = {
                code: 'TIGHTENED_FILTER',
                label: '🛡️ 連買觸及收緊防禦 (15–17.5% 須 RSI<5 & -£300)',
                color: 'bg-slate-800 text-amber-300 border border-amber-700/40'
              };
            } else if (buyAlloc.blockedByFloor) {
              signal = {
                code: 'FLOOR_BLOCKED',
                label: '⚠️ 買入受限 (將觸及 CSH2 15% 硬底線)',
                color: 'bg-amber-950/90 text-amber-300 border border-amber-500/50 font-semibold'
              };
            } else if (buyAlloc.wasCapped) {
              signal = {
                code: 'BUY_CAPPED',
                label: `🟢 限額買入 ~${buyAlloc.estShares} 股 (守15%底線)`,
                color: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
              };
            } else if (buyAlloc.tierUsed === 'TIGHTENED' || effectiveLadderTier === 'TIGHTENED') {
              signal = {
                code: 'BUY_TIGHTENED',
                label: `🟡 防禦極端買入 ~${buyAlloc.estShares} 股 (RSI<5)`,
                color: 'bg-amber-500/20 text-amber-200 border border-amber-400/50 font-bold'
              };
            } else {
              signal = {
                code: 'BUY',
                label: `🟢 建議買入 ~${buyAlloc.estShares} 股`,
                color: 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40 font-bold'
              };
            }
          } else if (item.rsi2 < buyRsiThreshold && gap < buyMinGapGbp) {
            signal = {
              code: 'WATCH_BUY',
              label: `👀 超賣觀察 (缺口 < £${buyMinGapGbp})`,
              color: 'bg-cyan-950/80 text-cyan-300 border border-cyan-700/50'
            };
          } else if (effectiveLadderTier === 'TIGHTENED' && item.rsi2 < 15 && item.rsi2 >= 5 && gap >= 200) {
            signal = {
              code: 'TIGHTENED_FILTER',
              label: '🛡️ 收緊過濾 (15–17.5% 須 RSI<5)',
              color: 'bg-slate-800 text-amber-300 border border-amber-700/40'
            };
          }
        } else if (difference > 0 && ((overweightPct >= 1.0 && item.rsi2 > 85) || overweightPct >= 2.0) && difference < 200) {
          signal = {
            code: 'WATCH_TP',
            label: '👀 超重觀察 (溢額 < £200)',
            color: 'bg-slate-800 text-slate-300 border border-slate-700'
          };
        }
      }

      return {
        ...item,
        currentWeight,
        targetValue,
        difference,
        overweightPct,
        shieldStatus: shieldStatusMap[item.ticker] || null,
        signal
      };
    });

    return {
      rows,
      currentLadderTier,
      effectiveLadderTier,
      buyRsiThreshold,
      buyMinGapGbp,
      step1CoreExitProceeds,
      step1AccelExitProceeds,
      totalStep1Proceeds,
      csh2AfterStep1,
      csh2PctAfterStep1,
      totalCoreBuySpend,
      postCoreCsh2Value,
      postCoreCsh2Pct,
      plannedAccelSpend,
      finalPostTradeCsh2Pct,
      singleShotBudgetGbp,
      maxAccelShots,
      legacyOpen,
      lqq3DaysHeld,
      crudDaysHeld,
      lqq3CooldownRem,
      crudCooldownRem,
      vnrtItem,
      vnrtHasMa200,
      vnrtTrendGateLine,
      vnrtTrendGatePass,
      lqq3TechTriggered,
      crudTechTriggered,
      accelEntryDecisions,
      shieldStatusMap
    };
  }

  return {
    SECTOR_SHIELD_TICKERS,
    ACCELERATOR_TICKERS,
    RETIRED_TICKERS,
    ACTIVE_TICKERS,
    UK_BANK_HOLIDAYS,
    parseUtcDateMs,
    formatUtcDateStr,
    getTodayUtcDateStr,
    isUkBankHoliday,
    calcTradingDays,
    fmtGBP,
    fmtNum,
    computeExcelIndicators,
    extractCompletedDailyCloses,
    extractLatestFxRate,
    evaluateDataFreshness,
    parseCsvLine,
    parseNumericField,
    normalizeTickerSymbol,
    resolveCsvCostAndAvg,
    calculateHoldingsMetrics,
    evaluate
  };
});
