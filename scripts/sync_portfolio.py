import os
import csv
import json
import math
import time
import urllib.request
import urllib.parse
import xml.etree.ElementTree as ET
from datetime import datetime, timezone

def _load_local_dotenv(path=".env"):
    """本地測試時自動讀取 .env（不覆蓋已存在之系統/GitHub Actions 環境變數）"""
    if not os.path.exists(path):
        return
    try:
        with open(path, "r", encoding="utf-8") as f:
            for raw_line in f:
                line = raw_line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                k, v = line.split("=", 1)
                k = k.strip()
                v = v.strip().strip('"').strip("'")
                if k and k not in os.environ:
                    os.environ[k] = v
    except Exception as e:
        print(f"⚠️ 讀取本地 .env 失敗: {e}")

_load_local_dotenv()

# 1. 從環境變數 / GitHub Secrets 讀取加密設定
IBKR_TOKEN = os.environ.get("IBKR_TOKEN", "").strip()
IBKR_QUERY_ID = os.environ.get("IBKR_QUERY_ID", "").strip()

# 2. 倫敦交易所 (LSE) ETF 元數據與單位設定 (RULES.md v3.0 — Standalone Option 4A)
# 核心 9 隻 (100% GBP 結算) + 雙引擎加速器 2 隻 (LQQ3 為 GBp÷100，CRUD 為 USD÷GBPUSD=X)
# 已退場移除：MIDD, SAUS, IGLN
LSE_ASSETS = [
    # Core Portfolio (95.0% Target)
    {"ticker": "CSH2", "yahoo": "CSH2.L", "is_pence": True, "is_usd": False},
    {"ticker": "VNRT", "yahoo": "VNRT.L", "is_pence": False, "is_usd": False},
    {"ticker": "EXCS", "yahoo": "EXCS.L", "is_pence": False, "is_usd": False},
    {"ticker": "SJPA", "yahoo": "SJPA.L", "is_pence": True, "is_usd": False},
    {"ticker": "VERX", "yahoo": "VERX.L", "is_pence": False, "is_usd": False},
    {"ticker": "XWHS", "yahoo": "XWHS.L", "is_pence": False, "is_usd": False},
    {"ticker": "XWUS", "yahoo": "XWUS.L", "is_pence": False, "is_usd": False},
    {"ticker": "XWES", "yahoo": "XWES.L", "is_pence": False, "is_usd": False},
    {"ticker": "SGLN", "yahoo": "SGLN.L", "is_pence": True, "is_usd": False},
    # Dual-Engine Accelerator Pool (5.0% Cap = 2.5% + 2.5%)
    {"ticker": "LQQ3", "yahoo": "LQQ3.L", "is_pence": True, "is_usd": False},
    {"ticker": "CRUD", "yahoo": "CRUD.L", "is_pence": False, "is_usd": True},
]

ACTIVE_TICKERS = frozenset(a["ticker"] for a in LSE_ASSETS)

def http_get_text(url, retries=4, delay=3):
    """帶重試與瀏覽器 User-Agent 的 HTTP GET 工具"""
    headers = {"User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"}
    req = urllib.request.Request(url, headers=headers)
    for attempt in range(retries):
        try:
            with urllib.request.urlopen(req, timeout=15) as resp:
                return resp.read().decode("utf-8", errors="replace")
        except Exception as e:
            if attempt < retries - 1:
                time.sleep(delay)
            else:
                raise e

def parse_float(val):
    if val is None:
        return None
    s = str(val).strip().replace(",", "")
    if not s or s == "-" or s.upper() == "N/A":
        return None
    try:
        return float(s)
    except ValueError:
        return None

def normalize_ibkr_symbol(raw_sym, known_tickers=ACTIVE_TICKERS):
    """正規化 IBKR 標的代號，避免誤刪本身以 'L' 結尾之代號（如 AAPL/ASML/IWVL）"""
    raw = (raw_sym or "").strip()
    if not raw:
        return ""
    upper = raw.upper()
    if upper.endswith(".L") and len(upper) > 2:
        return upper[:-2]
    if upper in known_tickers:
        return upper
    if upper.endswith("L") and upper[:-1] in known_tickers:
        return upper[:-1]
    if len(raw) >= 4 and raw[-1] == "l" and raw[:-1].isupper():
        return raw[:-1]
    return upper

_PLAIN_CSV_OTHER_HEADER_MARKERS = frozenset({
    "ClientAccountID",
    "AccountId",
    "CurrencyPrimary",
    "TradeID",
    "TradePrice",
    "ActionID",
    "ExDate",
    "PayDate",
    "ReportDate",
    "AssetClass",
})

def parse_flex_csv(csv_txt, gbp_usd=None):
    """解析 IBKR Flex CSV（支援多區塊 HEADER/DATA 格式及連續純表格格式），回傳 (positions, free_cash)"""
    positions = {}
    free_cash = None
    found_base_summary = False

    if not csv_txt:
        return positions, free_cash

    section_map = {}  # sec_code -> ('POS' | 'CASH' | 'OTHER', cols)
    pos_headers = None
    cash_headers = None
    active_section = None  # 'POS' or 'CASH'

    cleaned_txt = csv_txt.lstrip("\ufeff")
    reader = csv.reader(cleaned_txt.splitlines())
    for raw_row in reader:
        row = [c.strip() for c in raw_row]
        if not row or not any(row):
            continue

        first = row[0].upper()
        # 跳過 IBKR 報表封裝標記與警告列
        if first in ("BOF", "EOF", "BOA", "EOA", "BOS", "EOS", "MSG"):
            continue

        # 情況 A：IBKR 多區塊標準格式 ("HEADER","POST",... / "DATA","POST",...)
        if first == "HEADER" and len(row) >= 3:
            sec_code = row[1].upper()
            cols = row[2:]
            is_trade_section = sec_code == "TRNT" or "TradeID" in cols or "TradePrice" in cols
            if not is_trade_section and "Symbol" in cols and "Quantity" in cols:
                section_map[sec_code] = ("POS", cols)
                pos_headers = cols
                print(f"📋 偵測到持倉區塊 ({sec_code}): {cols}")
            elif "EndingCash" in cols or "EndingSettledCash" in cols:
                section_map[sec_code] = ("CASH", cols)
                cash_headers = cols
                print(f"💰 偵測到現金區塊 ({sec_code}): {cols}")
            else:
                section_map[sec_code] = ("OTHER", cols)
            continue

        if first == "DATA" and len(row) >= 3:
            sec_code = row[1].upper()
            vals = row[2:]
            sec_info = section_map.get(sec_code)
            if not sec_info:
                continue
            sec_type, sec_cols = sec_info
            if sec_type == "POS":
                row_dict = dict(zip(sec_cols, vals))
                if row_dict.get("Symbol") and parse_float(row_dict.get("Quantity")) is not None:
                    _extract_position(row_dict, positions, gbp_usd=gbp_usd)
            elif sec_type == "CASH":
                row_dict = dict(zip(sec_cols, vals))
                cash_val, is_base = _extract_cash(row_dict)
                if cash_val is not None and (is_base or not found_base_summary):
                    free_cash = cash_val
                    if is_base:
                        found_base_summary = True
            continue

        # 情況 B：無 HEADER/DATA 前綴的連續表格格式
        is_trade_header = "TradeID" in row or "TradePrice" in row
        if not is_trade_header and "Symbol" in row and "Quantity" in row:
            pos_headers = row
            active_section = "POS"
            print(f"📋 偵測到持倉標題列: {row}")
            continue

        if "EndingCash" in row or "EndingSettledCash" in row:
            cash_headers = row
            active_section = "CASH"
            print(f"💰 偵測到現金標題列: {row}")
            continue

        if any(col in _PLAIN_CSV_OTHER_HEADER_MARKERS for col in row):
            active_section = None
            continue

        if active_section == "POS" and pos_headers:
            row_dict = dict(zip(pos_headers, row))
            _extract_position(row_dict, positions, gbp_usd=gbp_usd)
        elif active_section == "CASH" and cash_headers:
            row_dict = dict(zip(cash_headers, row))
            cash_val, is_base = _extract_cash(row_dict)
            if cash_val is not None and (is_base or not found_base_summary):
                free_cash = cash_val
                if is_base:
                    found_base_summary = True

    return positions, free_cash

def fetch_ibkr_flex_positions(token=None, query_id=None, gbp_usd=None):
    """從 IBKR Flex Web Service 抓取最新持倉股數、成本及 Cash Report (Base Currency Summary)"""
    token_val = (IBKR_TOKEN if token is None else str(token)).strip()
    query_val = (IBKR_QUERY_ID if query_id is None else str(query_id)).strip()

    if not token_val or not query_val:
        msg = "未偵測到 IBKR_TOKEN 或 IBKR_QUERY_ID，跳過 IBKR 持倉同步。"
        print(f"⚠️ {msg}")
        return {}, None, msg

    # 自動偵測是否不小心將較短的 Query ID 與較長的 Token 調轉填入 GitHub Secrets
    if len(token_val) <= 10 and len(query_val) >= 15:
        print("🔄 偵測到 IBKR_TOKEN 與 IBKR_QUERY_ID 長度可能調轉，自動互換重試...")
        token_val, query_val = query_val, token_val

    endpoints = [
        "https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService",
        "https://gdcdyn.interactivebrokers.com/Universal/servlet/FlexStatementService",
    ]

    ref_code = None
    active_base = endpoints[0]
    last_ibkr_err = "未能取得 ReferenceCode"

    for base_url in endpoints:
        send_url = (
            f"{base_url}/SendRequest?t={urllib.parse.quote(token_val)}"
            f"&q={urllib.parse.quote(query_val)}&v=3"
        )
        for attempt in range(4):
            try:
                xml_txt = http_get_text(send_url, retries=3, delay=3)
                root = ET.fromstring(xml_txt)
                ref_elem = root.find(".//ReferenceCode")
                if ref_elem is not None and ref_elem.text:
                    ref_code = ref_elem.text.strip()
                    active_base = base_url
                    break

                err_code = (root.findtext(".//ErrorCode") or "").strip()
                err_msg = (root.findtext(".//ErrorMessage") or "").strip()
                if err_code or err_msg:
                    last_ibkr_err = f"IBKR Error {err_code}: {err_msg}"
                    print(f"⚠️ {last_ibkr_err}")
                    # 若為暫時性報表生成中 (1019)，等待重試；若為設定/權限/Token錯誤則直接跳出
                    if err_code not in ("1019", "1003"):
                        break
                else:
                    snippet = xml_txt.strip().replace("\n", " ")[:180]
                    last_ibkr_err = f"未知 XML 回應: {snippet}"
                    print(f"⚠️ {last_ibkr_err}")
            except Exception as e:
                last_ibkr_err = f"連線異常: {e}"
                print(f"⚠️ SendRequest 嘗試 {attempt + 1} 失敗: {e}")
            time.sleep(3)
        if ref_code:
            break

    if not ref_code:
        print(f"❌ IBKR Flex SendRequest 失敗 -> {last_ibkr_err}")
        print(f"ℹ️ Secret 檢查：Token 長度={len(token_val)} 位，Query ID 長度={len(query_val)} 位")
        return {}, None, last_ibkr_err

    time.sleep(4)
    get_url = (
        f"{active_base}/GetStatement?q={urllib.parse.quote(ref_code)}"
        f"&t={urllib.parse.quote(token_val)}&v=3"
    )

    csv_txt = ""
    last_get_err = None
    for attempt in range(8):
        try:
            txt = http_get_text(get_url, retries=4, delay=4)
            if "Symbol" in txt or "Quantity" in txt or "EndingCash" in txt or "EndingSettledCash" in txt:
                csv_txt = txt
                break
        except Exception as e:
            last_get_err = f"GetStatement 連線異常: {e}"
            print(f"⚠️ GetStatement 嘗試 {attempt + 1} 失敗: {e}")
        time.sleep(4)

    if not csv_txt:
        err_timeout = last_get_err or "IBKR Flex GetStatement 逾時或報表格式未含持倉欄位"
        print(f"❌ {err_timeout}")
        return {}, None, err_timeout

    positions, free_cash = parse_flex_csv(csv_txt, gbp_usd=gbp_usd)
    print(f"✅ 成功解析 IBKR 持倉：{len(positions)} 隻標的 | 自由現金 (freeCash): {free_cash}")
    return positions, free_cash, None

def _extract_position(row_dict, positions, gbp_usd=None):
    clean_sym = normalize_ibkr_symbol(row_dict.get("Symbol", ""))
    if not clean_sym:
        return
    qty = parse_float(row_dict.get("Quantity"))
    if qty is None:
        return

    avg_price = parse_float(row_dict.get("CostBasisPrice"))
    cost_basis = parse_float(row_dict.get("CostBasisMoney"))

    if (cost_basis is None or cost_basis <= 0) and avg_price is not None and avg_price > 0:
        cost_basis = qty * avg_price
    elif (avg_price is None or avg_price <= 0) and cost_basis is not None and cost_basis > 0 and qty > 0:
        avg_price = cost_basis / qty

    curr = (
        row_dict.get("CurrencyPrimary")
        or row_dict.get("Currency")
        or ""
    ).strip().upper()
    fx_to_base = parse_float(row_dict.get("FXRateToBase"))
    fx_mult = 1.0
    if curr and curr not in ("GBP", "BASE_SUMMARY", "BASE", "TOTAL"):
        if fx_to_base is not None and math.isfinite(fx_to_base) and fx_to_base > 0:
            fx_mult = fx_to_base
        elif curr == "USD" and gbp_usd is not None and math.isfinite(gbp_usd) and gbp_usd > 0:
            fx_mult = 1.0 / gbp_usd
        elif curr == "GBX":
            fx_mult = 0.01

    if fx_mult != 1.0:
        if avg_price is not None and avg_price > 0:
            avg_price *= fx_mult
        if cost_basis is not None and cost_basis > 0:
            cost_basis *= fx_mult

    existing = positions.get(clean_sym)
    # 防止同一標的於 CSV 中出現多列（如 lot/summary）時，零成本列覆蓋已解析之有效成本
    if existing and existing.get("position") == qty:
        if (avg_price is None or avg_price <= 0) and (existing.get("avgPrice") or 0) > 0:
            avg_price = existing["avgPrice"]
        if (cost_basis is None or cost_basis <= 0) and (existing.get("costBasis") or 0) > 0:
            cost_basis = existing["costBasis"]

    positions[clean_sym] = {
        "position": qty,
        "avgPrice": round(avg_price, 4) if avg_price is not None else None,
        "costBasis": round(cost_basis, 2) if cost_basis is not None else None,
    }

def _extract_cash(row_dict):
    curr = (
        row_dict.get("CurrencyPrimary")
        or row_dict.get("Currency")
        or ""
    ).strip().upper()

    is_base = curr in ("BASE_SUMMARY", "BASE", "TOTAL")
    if curr and not is_base and curr != "GBP":
        return None, False

    val = parse_float(row_dict.get("EndingCash"))
    if val is None:
        val = parse_float(row_dict.get("EndingSettledCash"))

    if val is not None:
        return round(val, 2), is_base
    return None, False

def compute_wilder_indicators(closes):
    """計算 Wilder 平滑 RSI(2), RSI(14) 與 SMA MA4, MA30, MA200 及 DD20 (RULES.md v3.0)"""
    if not closes or len(closes) < 16:
        return None

    ma4 = sum(closes[-4:]) / 4.0
    ma30 = (sum(closes[-30:]) / 30.0) if len(closes) >= 30 else None
    ma200 = (sum(closes[-200:]) / 200.0) if len(closes) >= 200 else None

    if len(closes) >= 20:
        recent_20 = closes[-20:]
        rolling_20_max = max(recent_20)
        dd20 = ((closes[-1] / rolling_20_max) - 1.0) if rolling_20_max > 0 else 0.0
    else:
        dd20 = None

    gains = []
    losses = []
    for i in range(1, len(closes)):
        diff = closes[i] - closes[i - 1]
        gains.append(diff if diff > 0 else 0.0)
        losses.append(abs(diff) if diff < 0 else 0.0)

    # Wilder RSI(2)
    avg_g2 = (gains[0] + gains[1]) / 2.0
    avg_l2 = (losses[0] + losses[1]) / 2.0
    for i in range(2, len(gains)):
        avg_g2 = (avg_g2 * 1.0 + gains[i]) / 2.0
        avg_l2 = (avg_l2 * 1.0 + losses[i]) / 2.0
    if avg_l2 == 0:
        rsi2 = 50.0 if avg_g2 == 0 else 100.0
    else:
        rsi2 = 100.0 - (100.0 / (1.0 + (avg_g2 / avg_l2)))

    # Wilder RSI(14)
    avg_g14 = sum(gains[:14]) / 14.0
    avg_l14 = sum(losses[:14]) / 14.0
    for i in range(14, len(gains)):
        avg_g14 = (avg_g14 * 13.0 + gains[i]) / 14.0
        avg_l14 = (avg_l14 * 13.0 + losses[i]) / 14.0
    if avg_l14 == 0:
        rsi14 = 50.0 if avg_g14 == 0 else 100.0
    else:
        rsi14 = 100.0 - (100.0 / (1.0 + (avg_g14 / avg_l14)))

    return {
        "latestRaw": closes[-1],
        "rsi2": round(rsi2, 2),
        "rsi14": round(rsi14, 2),
        "ma4": round(ma4, 4),
        "ma30": round(ma30, 4) if ma30 is not None else None,
        "ma200": round(ma200, 4) if ma200 is not None else None,
        "dd20Pct": round(dd20 * 100.0, 2) if dd20 is not None else None,
    }

def _as_positive_finite(val):
    if val is None or isinstance(val, bool):
        return None
    try:
        f = float(val)
    except (TypeError, ValueError):
        return None
    return f if (math.isfinite(f) and f > 0) else None

def extract_completed_daily_closes_with_date(result, now_ts=None):
    """
    Zero Look-Ahead / Close-Price Integrity：
    1. 絕不使用 intraday regularMarketPrice 覆蓋官方收市價。
    2. 比對 Yahoo chart meta.currentTradingPeriod.regular 與當前 UTC 時間：
       若最新交易時段尚未結束 (now_ts < regular.end)，排除屬於該未收市時段 (ts >= regular.start) 之日內 K 線，
       確保所有指標嚴格基於已完成之 T-1 官方日線收市價。
    3. 依交易所當地日曆日期去重並按日期遞增排序，避免同日重複或亂序扭曲 RSI/MA/DD20。
    回傳 (closes, last_bar_date)，其中 last_bar_date 為最後一根已完成日線之 UTC 日期 (YYYY-MM-DD) 或 None。
    """
    if not result:
        return [], None
    if now_ts is None:
        now_ts = time.time()

    meta = result.get("meta") or {}
    gmtoffset = meta.get("gmtoffset") or 0
    regular = (meta.get("currentTradingPeriod") or {}).get("regular") or {}
    reg_start = regular.get("start")
    reg_end = regular.get("end")

    timestamps = result.get("timestamp") or []
    quotes = (result.get("indicators") or {}).get("quote") or [{}]
    raw_closes = (quotes[0] or {}).get("close") or []

    if not timestamps:
        closes = []
        for c in raw_closes:
            c_val = _as_positive_finite(c)
            if c_val is not None:
                closes.append(c_val)
        return closes, None

    is_session_unclosed = (
        reg_start is not None
        and reg_end is not None
        and now_ts < reg_end
    )

    daily_by_day = {}
    for ts, c in zip(timestamps, raw_closes):
        if ts is None:
            continue
        c_val = _as_positive_finite(c)
        if c_val is None:
            continue
        if is_session_unclosed and ts >= reg_start:
            continue
        day_key = int((ts + gmtoffset) // 86400)
        daily_by_day[day_key] = (c_val, ts)

    if not daily_by_day:
        return [], None

    sorted_days = sorted(daily_by_day)
    closes = [daily_by_day[d][0] for d in sorted_days]
    last_ts = daily_by_day[sorted_days[-1]][1]
    last_bar_date = None
    if isinstance(last_ts, (int, float)) and not isinstance(last_ts, bool) and math.isfinite(last_ts):
        try:
            last_bar_date = datetime.fromtimestamp(last_ts, tz=timezone.utc).strftime("%Y-%m-%d")
        except (OverflowError, OSError, ValueError):
            last_bar_date = None
    return closes, last_bar_date

def extract_completed_daily_closes(result, now_ts=None):
    """回傳已完成之官方日線收市價陣列（保留既有回傳契約）。"""
    closes, _ = extract_completed_daily_closes_with_date(result, now_ts=now_ts)
    return closes

def extract_latest_fx_rate(result):
    """
    萃取 24 小時外匯 (如 GBPUSD=X) 最新有效匯率。
    外匯 24 小時交易時段於當日結束前皆為未收市狀態，套用股票未收市過濾器會誤刪當日匯率而用上過時匯率。
    優先採用 meta.regularMarketPrice，其次最新有效日線收市價，再其次 previousClose。
    """
    if not result:
        return None
    meta = result.get("meta") or {}
    spot = _as_positive_finite(meta.get("regularMarketPrice"))
    if spot is not None:
        return spot

    quotes = (result.get("indicators") or {}).get("quote") or [{}]
    raw_closes = (quotes[0] or {}).get("close") or []
    for c in reversed(raw_closes):
        c_val = _as_positive_finite(c)
        if c_val is not None:
            return c_val

    for key in ("chartPreviousClose", "previousClose"):
        prev = _as_positive_finite(meta.get(key))
        if prev is not None:
            return prev
    return None

def fetch_yahoo_lse_series_with_date(symbol):
    """直接從伺服器抓取 Yahoo Finance 2 年日線，回傳 (closes, last_bar_date)"""
    endpoints = [
        f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range=2y&interval=1d",
        f"https://query2.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range=2y&interval=1d",
    ]
    last_err = None
    for url in endpoints:
        try:
            raw = http_get_text(url)
            data = json.loads(raw)
            result = data["chart"]["result"][0]
            closes, last_bar_date = extract_completed_daily_closes_with_date(result)
            if closes:
                return closes, last_bar_date
        except Exception as e:
            last_err = e
    raise last_err or RuntimeError(f"無法抓取 {symbol} 日線數據")

def fetch_yahoo_lse_series(symbol):
    """直接從伺服器抓取 Yahoo Finance 2 年日線（≥250 交易日供計算 MA200 與 DD20，嚴格零前瞻）"""
    closes, _ = fetch_yahoo_lse_series_with_date(symbol)
    return closes

_DEFAULT_FETCH_YAHOO_LSE_SERIES = fetch_yahoo_lse_series

def fetch_yahoo_fx_rate(symbol="GBPUSD=X"):
    """抓取 24 小時外匯即時／最新有效匯率（不受股票未收市日線過濾器影響）"""
    endpoints = [
        f"https://query1.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range=5d&interval=1d",
        f"https://query2.finance.yahoo.com/v8/finance/chart/{urllib.parse.quote(symbol)}?range=5d&interval=1d",
    ]
    last_err = None
    for url in endpoints:
        try:
            raw = http_get_text(url)
            data = json.loads(raw)
            result = data["chart"]["result"][0]
            rate = extract_latest_fx_rate(result)
            if rate is not None:
                return rate
        except Exception as e:
            last_err = e
    raise last_err or RuntimeError(f"無法抓取 {symbol} 匯率數據")

def main(data_path="data.json"):
    now_utc = datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")

    # 先讀取上一份 data.json 作為防洗白後備（避免 IBKR 伺服器偶發逾時或回傳 0 覆蓋成空值）
    prev_data = {}
    if os.path.exists(data_path):
        try:
            with open(data_path, "r", encoding="utf-8") as f:
                prev_data = json.load(f)
        except Exception as e:
            print(f"⚠️ 讀取舊 data.json 失敗: {e}")

    # 先取得最新 GBP/USD 匯率，供 USD 報價標的（如 CRUD）之持倉成本與市價一致換算為 GBP
    gbp_usd = _as_positive_finite(prev_data.get("gbpUsdRate")) or 1.318
    try:
        fx_rate = fetch_yahoo_fx_rate("GBPUSD=X")
        if fx_rate and fx_rate > 0:
            gbp_usd = round(fx_rate, 4)
    except Exception as e:
        print(f"⚠️ GBP/USD 匯率抓取失敗，沿用預設值: {e}")

    ibkr_pos, ibkr_cash, ibkr_err = fetch_ibkr_flex_positions(gbp_usd=gbp_usd)

    ibkr_sync_status = "LIVE" if not ibkr_err else "CACHED_FALLBACK"
    used_cached_positions = False
    if not ibkr_pos and prev_data.get("ibkrPositions"):
        ibkr_pos = prev_data["ibkrPositions"]
        ibkr_sync_status = "CACHED_FALLBACK"
        used_cached_positions = True
        print("🛡️ IBKR 持倉本次未有回傳，已自動保留上一次成功同步之持倉數據。")

    if ibkr_cash is None and prev_data.get("freeCash") is not None:
        ibkr_cash = prev_data["freeCash"]
        print(f"🛡️ IBKR 現金本次未有回傳，已自動保留上一次自由現金: {ibkr_cash}")

    prev_positions = prev_data.get("ibkrPositions") or {}
    ibkr_positions_updated_at = (
        prev_data.get("ibkrPositionsUpdatedAt") or prev_data.get("updatedAt")
        if used_cached_positions
        else now_utc
    )

    # 成本價防歸零保護：當 IBKR 回傳 avgPrice/costBasis <= 0 時，沿用上一次有效非零成本並記錄舊快照時間
    cost_basis_fallback_tickers = []
    has_live_cost_basis = False
    if not used_cached_positions and ibkr_pos:
        for sym, pos_obj in ibkr_pos.items():
            qty = pos_obj.get("position") or 0
            if qty <= 0:
                continue
            avg_p = pos_obj.get("avgPrice")
            cost_b = pos_obj.get("costBasis")
            missing_avg = avg_p is None or avg_p <= 0
            missing_cost = cost_b is None or cost_b <= 0
            if missing_avg or missing_cost:
                prev_p = prev_positions.get(sym) or {}
                prev_avg = prev_p.get("avgPrice")
                prev_cost = prev_p.get("costBasis")
                if prev_avg is not None and prev_avg > 0:
                    pos_obj["avgPrice"] = prev_avg
                    if prev_cost is not None and prev_cost > 0 and prev_p.get("position") == qty:
                        pos_obj["costBasis"] = prev_cost
                    else:
                        pos_obj["costBasis"] = round(qty * prev_avg, 2)
                    cost_basis_fallback_tickers.append(sym)
            else:
                has_live_cost_basis = True

    if used_cached_positions:
        cost_basis_updated_at = prev_data.get("costBasisUpdatedAt") or prev_data.get("updatedAt")
        cost_basis_fallback = prev_data.get("costBasisFallback")
    elif cost_basis_fallback_tickers:
        fallback_from = prev_data.get("costBasisUpdatedAt") or prev_data.get("updatedAt") or "上一次有效快照"
        cost_basis_updated_at = fallback_from
        cost_basis_fallback = {
            "tickers": cost_basis_fallback_tickers,
            "fromUpdatedAt": fallback_from,
            "reason": "IBKR Flex 回傳成本價為 0，已沿用上一次有效成本價頂替",
        }
        print(
            f"🛡️ 成本價防歸零保護：IBKR 回傳 0，以下標的沿用 {fallback_from} 之舊成本價 -> "
            f"{', '.join(cost_basis_fallback_tickers)}"
        )
    elif has_live_cost_basis:
        cost_basis_updated_at = now_utc
        cost_basis_fallback = None
    else:
        cost_basis_updated_at = prev_data.get("costBasisUpdatedAt") or prev_data.get("updatedAt")
        cost_basis_fallback = prev_data.get("costBasisFallback")

    prev_market = prev_data.get("marketData") or {}
    market_data = {t: v for t, v in prev_market.items() if t in ACTIVE_TICKERS}

    for asset in LSE_ASSETS:
        t = asset["ticker"]
        try:
            if fetch_yahoo_lse_series is _DEFAULT_FETCH_YAHOO_LSE_SERIES:
                closes, last_bar_date = fetch_yahoo_lse_series_with_date(asset["yahoo"])
            else:
                fetched = fetch_yahoo_lse_series(asset["yahoo"])
                if isinstance(fetched, tuple) and len(fetched) == 2:
                    closes, last_bar_date = fetched
                else:
                    closes, last_bar_date = fetched, None
            ind = compute_wilder_indicators(closes)
            if ind:
                price_gbp = ind["latestRaw"]
                ma4_gbp = ind["ma4"]
                ma30_gbp = ind["ma30"]
                ma200_gbp = ind["ma200"]
                if asset["is_pence"]:
                    price_gbp /= 100.0
                    ma4_gbp /= 100.0
                    if ma30_gbp is not None:
                        ma30_gbp /= 100.0
                    if ma200_gbp is not None:
                        ma200_gbp /= 100.0
                if asset["is_usd"]:
                    price_gbp /= gbp_usd
                    ma4_gbp /= gbp_usd
                    if ma30_gbp is not None:
                        ma30_gbp /= gbp_usd
                    if ma200_gbp is not None:
                        ma200_gbp /= gbp_usd

                entry = {
                    "priceGbp": round(price_gbp, 4),
                    "rsi2": ind["rsi2"],
                    "rsi14": ind["rsi14"],
                    "ma4": round(ma4_gbp, 4),
                    "ma30": round(ma30_gbp, 4) if ma30_gbp is not None else None,
                    "ma200": round(ma200_gbp, 4) if ma200_gbp is not None else None,
                    "dd20Pct": ind["dd20Pct"],
                }
                if last_bar_date is not None:
                    entry["lastBarDate"] = last_bar_date
                market_data[t] = entry
                ma200_str = f"£{ma200_gbp:.2f}" if ma200_gbp is not None else "N/A"
                dd20_str = f"{ind['dd20Pct']}%" if ind["dd20Pct"] is not None else "N/A"
                print(
                    f"✅ {asset['yahoo']}: £{price_gbp:.4f} | RSI(2)={ind['rsi2']} "
                    f"| MA200={ma200_str} | DD20={dd20_str} (bars={len(closes)})"
                )
        except Exception as e:
            print(f"❌ {asset['yahoo']} 抓取失敗（保留舊值）: {e}")

    output = {
        "updatedAt": now_utc,
        "ibkrSyncStatus": ibkr_sync_status,
        "ibkrError": ibkr_err,
        "ibkrPositionsUpdatedAt": ibkr_positions_updated_at,
        "costBasisUpdatedAt": cost_basis_updated_at,
        "costBasisFallback": cost_basis_fallback,
        "gbpUsdRate": gbp_usd,
        "freeCash": ibkr_cash,
        "ibkrPositions": ibkr_pos,
        "marketData": market_data,
    }

    with open(data_path, "w", encoding="utf-8") as f:
        json.dump(output, f, ensure_ascii=False, indent=2)
    print("🎉 data.json 更新完成！")

if __name__ == "__main__":
    main()
