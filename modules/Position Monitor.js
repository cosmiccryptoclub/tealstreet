const { antd, hooks, utils, components, constants } = api;
const { useMemo, useState, useEffect, useRef } = React;
const h = React.createElement;
const { Table, Tag, Card, Row, Col, Statistic, Space, Button } = antd;
const { ColoredNumber } = components;
const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;

const FUNDING_PAYMENTS_PER_DAY = 3;

// ── ALERTS & FLAGS ───────────────────────────────────────────
const ALERT_LIQ_WARN_PCT   = 15;  // liq closer than this % of price → orange
const ALERT_LIQ_DANGER_PCT = 8;   // liq closer than this → red + toast
const ALERT_NO_SL_MIN      = 15;  // minutes a position may sit without an SL before a toast
const ALERT_TOTAL_RISK_PCT = 15;  // total risk above this % of account → toast
const ALERT_COOLDOWN_MIN   = 10;  // minimum minutes between repeats of the same alert
const STALE_POS_MIN        = 60;  // age with no SL and no TP → stale flag
const FLAG_RISK_PCT        = 5;   // one position risking more than this % of account → flag
const FLAG_PROFIT_PCT      = 10;  // one position up more than this % of account → flag (trim?)
const TRACK_PRUNE_MIN      = 10;  // minutes a tracked position may be missing before its record is dropped
const TRACK_EXPIRY_DAYS    = 30;  // other accounts' records are kept this long, then garbage-collected
const TRACK_FILE_PATH      = 'C:\\tealstreet\\position_tracker.json';  // mirrored here when the host allows file access
const TRACK_FILE_MIN_SECS  = 15;  // minimum seconds between file writes
// ─────────────────────────────────────────────────────────────

// ── LOCAL FILE BACKUP ────────────────────────────────────────
// localStorage is the only storage the module API offers and a logout or
// data reset can clear it, so the tracker mirrors itself to a real file.
// Two routes, tried in order:
//   1. Node fs — silent, fixed path. Probed 15/09/2026 on the desktop app:
//      NOT available (no require reaches the module), kept for future builds.
//   2. File System Access API — you pick the file once, the handle is kept
//      in IndexedDB and reused. Chromium re-prompts for write permission
//      after a restart, so one click reconnects it.
// Failing both, the Export/Import buttons do the same job by hand.
const nodeFs = (() => {
  try {
    const req = (typeof require === 'function' && require) ||
                (typeof window !== 'undefined' && window.require) || null;
    if (!req) return null;
    const fs = req('fs');
    const path = req('path');
    return fs && typeof fs.writeFileSync === 'function' && path ? { fs, path } : null;
  } catch (e) { return null; }
})();

const hasFSA = typeof window !== 'undefined' && typeof window.showSaveFilePicker === 'function';

// a file handle can't live in localStorage, so keep it in IndexedDB
const handleStore = (() => {
  const DB = 'pm-tracker', STORE = 'kv', KEY = 'trackFile';
  const open = () => new Promise((res, rej) => {
    try {
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => rq.result.createObjectStore(STORE);
      rq.onsuccess = () => res(rq.result);
      rq.onerror   = () => rej(rq.error);
    } catch (e) { rej(e); }
  });
  return {
    get: () => open().then((db) => new Promise((res, rej) => {
      const rq = db.transaction(STORE, 'readonly').objectStore(STORE).get(KEY);
      rq.onsuccess = () => res(rq.result || null);
      rq.onerror   = () => rej(rq.error);
    })),
    set: (v) => open().then((db) => new Promise((res, rej) => {
      const rq = db.transaction(STORE, 'readwrite').objectStore(STORE).put(v, KEY);
      rq.onsuccess = () => res();
      rq.onerror   = () => rej(rq.error);
    })),
  };
})();

const trackJson = (data) => JSON.stringify({
  _note: 'Tealstreet Position Monitor tracking. Key = account|symbol|side. ' +
         'seen = first sighting (ms), first = size at that moment, ' +
         'peak = largest size seen, last = liveness stamp.',
  updated: new Date().toISOString(),
  positions: data,
}, null, 2);

// pull the positions map out of either an exported file or a raw store
const trackFromJson = (parsed) =>
  parsed && typeof parsed === 'object'
    ? (parsed.positions && typeof parsed.positions === 'object' ? parsed.positions : parsed)
    : null;

const trackFileRead = () => {
  if (!nodeFs) return null;
  try {
    if (!nodeFs.fs.existsSync(TRACK_FILE_PATH)) return null;
    const parsed = JSON.parse(nodeFs.fs.readFileSync(TRACK_FILE_PATH, 'utf8'));
    if (!parsed || typeof parsed !== 'object') return null;
    return parsed.positions && typeof parsed.positions === 'object' ? parsed.positions : parsed;
  } catch (e) { return null; }
};

const trackFileWrite = (data) => {
  if (!nodeFs) return false;
  try {
    const dir = nodeFs.path.dirname(TRACK_FILE_PATH);
    if (!nodeFs.fs.existsSync(dir)) nodeFs.fs.mkdirSync(dir, { recursive: true });
    nodeFs.fs.writeFileSync(TRACK_FILE_PATH, trackJson(data), 'utf8');
    return true;
  } catch (e) { return false; }
};

// union of two tracking stores: earliest sighting, largest peak
const mergeTrack = (a, b) => {
  const out = Object.assign({}, a || {});
  Object.keys(b || {}).forEach((k) => {
    const x = out[k];
    const y = b[k];
    if (!y || typeof y !== 'object') return;
    if (!x) { out[k] = y; return; }
    const seens = [x.seen, y.seen].filter((v) => typeof v === 'number');
    const lasts = [x.last, y.last].filter((v) => typeof v === 'number');
    out[k] = {
      seen:  seens.length ? Math.min.apply(null, seens) : undefined,
      first: x.first != null ? x.first : y.first,
      peak:  Math.max(x.peak || 0, y.peak || 0),
      last:  lasts.length ? Math.max.apply(null, lasts) : undefined,
    };
  });
  return out;
};

// NOTE ON MISSING DATA (probed 22/08/2026, API 2.1.0)
// The position object this build hands us carries no `info` (it is absent,
// not empty) and getHistoricalPosition returns null, so two things are
// simply not obtainable and are no longer displayed:
//   • accrued funding per position — no field exists anywhere
//   • the real entry time — the only timestamp is `lastUpdate`, which is
//     "a moment ago" on every refresh; orders only carry lastUpdate too
// Projected funding still works (it comes from ticker.fundingRate), and
// position age is tracked by this module from when it first sees a
// position — accurate for anything opened while the module is running.

// cancel all SLs on this position's side and re-place one at the same
// trigger price sized to the full current position
const resizeSL = async (r, sl) => {
  const { orders, exchange, toast } = api;
  try {
    const fresh = exchange.getPositions({ symbol: r.symbol, account: r.account });
    const pos = fresh && fresh.find((p) => p.side === r.side);
    if (!pos || !pos.contracts) { toast.error('Position no longer open on ' + r.symbol); return; }
    const posNative = pos.extra?.contractsNative || pos.contracts;

    const closeSide = r.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;
    const all = exchange.getOrders({ symbol: r.symbol, account: r.account, status: 'open' });
    const slOrders = all.filter((o) =>
      (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === closeSide
    );
    if (slOrders.length > 0) await orders.cancelOrders(r.account, slOrders);

    await orders.placeStopLossOrder(r.symbol, r.account, closeSide, {
      amount: posNative,
      price: sl.price,
      triggerType: OrderStopTriggerType.MarkPrice,
    });
    toast.success('SL resized to full position @ ' + utils.formatNumber(sl.price));
  } catch (e) {
    api.toast.error('SL resize failed: ' + (e?.message || e));
  }
};

// scale all TP orders down proportionally so their total covers
// (100 - runnerPct)% of the position, leaving a runner to ride
const applyRunner = async (r, runnerPct) => {
  const { orders, exchange, toast } = api;
  try {
    const fresh = exchange.getPositions({ symbol: r.symbol, account: r.account });
    const pos = fresh && fresh.find((p) => p.side === r.side);
    if (!pos || !pos.contracts) { toast.error('Position no longer open on ' + r.symbol); return; }
    const posNative = pos.extra?.contractsNative || pos.contracts;

    const market = utils.getMarket(r.symbol, r.account);
    const step   = market?.precision?.amount || 0;
    const minAmt = market?.limits?.amount?.min || 0;

    const closeSide = r.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;
    const all = exchange.getOrders({ symbol: r.symbol, account: r.account, status: 'open' });
    const tps = all.filter((o) =>
      o.type !== OrderType.StopLoss && o.type !== OrderType.TrailingStopLoss && o.side === closeSide
    );
    const current = tps.reduce((s, o) => s + (o.remaining ?? o.amount ?? 0), 0);
    if (current <= 0) { toast.error('No TP orders found on ' + r.symbol); return; }

    const target = posNative * (1 - runnerPct / 100);
    if (target <= 0) { toast.error('Runner % too large'); return; }
    if (current <= target + (step || 0) / 2) { toast.error('TPs already at or below target coverage'); return; }
    const scale = target / current;

    let kept = 0;
    for (const o of tps) {
      const cur = o.remaining ?? o.amount ?? 0;
      if (cur <= 0) continue;
      let next = step > 0 ? Math.floor((cur * scale) / step + 1e-9) * step : cur * scale;
      if (step > 0) next = utils.math.adjust(next, step);
      if (next <= 0 || (minAmt && next < minAmt)) {
        await orders.cancelOrder(r.account, o);
      } else if (next < cur) {
        try {
          // trigger TPs (Take Profit [Mark]) reject amends without the trigger price — always resend it
          await orders.updateOrder(r.account, o, { amount: next, price: o.price });
        } catch (eUpd) {
          // amend not supported — cancel and re-place preserving the order type
          await orders.cancelOrder(r.account, o);
          if (o.type === OrderType.TakeProfit) {
            await orders.placeStopLossOrder(r.symbol, r.account, closeSide, {
              type: OrderType.TakeProfit,
              amount: next,
              price: o.price,
              triggerType: OrderStopTriggerType.MarkPrice,
            });
          } else {
            await orders.placeLimitOrder(r.symbol, r.account, closeSide, {
              amount: next,
              price: o.price,
              reduceOnly: o.reduceOnly !== false,
              timeInForce: constants.OrderTimeInForce.GoodTillCancel,
            });
          }
        }
        kept += next;
      } else {
        kept += cur;
      }
    }

    const coverPct  = posNative > 0 ? (kept / posNative) * 100 : 0;
    const runnerAmt = Math.max(0, posNative - kept);
    toast.success(
      'TPs now cover ' + coverPct.toFixed(1) + '% — runner ' +
      utils.formatNumber(runnerAmt) + ' left to ride'
    );
  } catch (e) {
    api.toast.error('Runner update failed: ' + (e?.message || e));
  }
};

const Component = () => {
  const [activeAccount] = hooks.useActiveAccount();
  const [activeSymbol]  = hooks.useActiveSymbol();

  // runner popup state
  const [runnerFor, setRunnerFor]   = useState(null);   // position row the popup targets
  const [runnerPct, setRunnerPct]   = useState(5);
  const [runnerBusy, setRunnerBusy] = useState(false);

  // table filters (toggle chips — active ones AND together)
  const [filters, setFilters] = useState({});

  // sorting is controlled so the buttons and the column headers stay in sync
  const [sort, setSort] = useState({ key: null, dir: 'desc' });
  const sortOrderFor = (key) =>
    sort.key === key ? (sort.dir === 'asc' ? 'ascend' : 'descend') : null;
  const toggleSort = (key) => setSort((s) =>
    s.key === key
      ? (s.dir === 'desc' ? { key, dir: 'asc' } : { key: null, dir: 'desc' })
      : { key, dir: 'desc' });

  // compact mode — per-row overrides on top of a global default
  const [defaultCompact, setDefaultCompact] = useState(false);
  const [compactOv, setCompactOv]           = useState({});
  const rowKeyOf     = (r) => `${r.account}-${r.symbol}-${r.side}`;
  const isCompact    = (r) => { const k = rowKeyOf(r); return compactOv[k] != null ? compactOv[k] : defaultCompact; };
  const toggleCompact = (r) => { const k = rowKeyOf(r); setCompactOv({ ...compactOv, [k]: !isCompact(r) }); };

  const positions = hooks.usePositions({ account: activeAccount });
  const balance   = hooks.useBalance(activeAccount);

  const privacy     = hooks.usePrivacyMode();
  const privacyMode = privacy('') === '****';
  const MASK        = '****';
  const fmtUsd = (v) => privacy(utils.formatCurrency(v));
  const fmtAmt = (v) => privacy(utils.formatNumber(v));
  // account-relative percentages are masked too: combined with a position size
  // visible elsewhere they would give away the account balance
  const fmtAcctPct = (v, dp) => privacy(v.toFixed(dp == null ? 1 : dp) + '%');

  const openOrders = hooks.useOrders({ account: activeAccount, status: 'open' });

  const slMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      const isStop = o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss;
      if (!isStop) return;
      if (o.reduceOnly === false && o.close !== true) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      if (!map[key]) {
        map[key] = o;
      } else {
        if (posSide === PositionSide.Long  && o.price > map[key].price) map[key] = o;
        if (posSide === PositionSide.Short && o.price < map[key].price) map[key] = o;
      }
    });
    return map;
  }, [openOrders]);

  // total SL coverage per symbol-side (all SL orders summed, for size-mismatch detection)
  const slTotalMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      const isStop = o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss;
      if (!isStop) return;
      if (o.reduceOnly === false && o.close !== true) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      map[key] = (map[key] || 0) + (o.amount || 0);
    });
    return map;
  }, [openOrders]);

  const closeOrdersMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      if (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      const remaining = o.remaining ?? Math.max(0, (o.amount || 0) - (o.filled || 0));
      if (remaining <= 0) return;
      if (!map[key]) map[key] = { amount: 0, notional: 0, count: 0 };
      map[key].amount   += remaining;
      map[key].notional += remaining * (o.price || 0);
      map[key].count    += 1;
    });
    return map;
  }, [openOrders]);

  // armed state written by the automation hotkeys (shared storage atoms) —
  // read fresh each render so the indicators stay live
  const readArmed = (needle) => {
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.indexOf(needle) !== -1) {
          const v = JSON.parse(localStorage.getItem(k));
          return v && typeof v === 'object' ? v : {};
        }
      }
    } catch (e) { /* storage unavailable — no indicator */ }
    return {};
  };
  const autoBeArmed = readArmed('auto-be-armed-v1');   // Auto Breakeven hotkey
  const trailArmed  = readArmed('trail-sl-armed-v1');  // Trailing SL hotkey

  const accountBal    = balance?.total || 0;
  const marginUsed    = balance?.used  || 0;
  const marginFree    = balance?.free  || 0;
  const marginUtilPct = accountBal > 0 ? (marginUsed / accountBal) * 100 : 0;

  const slRiskUsd = (p, sl) => {
    if (!sl || !p.entryPrice || !p.contracts) return null;
    const signedDist = p.side === PositionSide.Long ? p.entryPrice - sl.price : sl.price - p.entryPrice;
    return signedDist * p.contracts;
  };

  const fundingInfo = (p) => {
    const rate = p.ticker?.fundingRate;
    if (rate == null) return null;
    const sideSign = p.side === PositionSide.Long ? 1 : -1;
    const dailyUsd  = (p.notional || 0) * rate * FUNDING_PAYMENTS_PER_DAY * sideSign;
    const apr       = rate * FUNDING_PAYMENTS_PER_DAY * 365 * 100;
    return { rate, apr, dailyUsd };
  };

  // per-position helpers shared by sorters, filters and renders
  const covOf   = (p) => { const co = closeOrdersMap[`${p.symbol}-${p.side}`]; return p.contracts > 0 && co ? (co.amount / p.contracts) * 100 : 0; };
  const riskOf  = (p) => { const r = slRiskUsd(p, slMap[`${p.symbol}-${p.side}`]); return r == null ? Number.MAX_VALUE : r; };
  const totalOf = (p) => (p.realizedPnl || 0) + (p.unrealizedPnl || 0);

  // PnL banked if every TP fills (vs entry) — derivable from the aggregates
  const tpPnlOf = (p) => {
    const co = closeOrdersMap[`${p.symbol}-${p.side}`];
    if (!co || co.amount <= 0 || !p.entryPrice) return null;
    return p.side === PositionSide.Long
      ? co.notional - p.entryPrice * co.amount
      : p.entryPrice * co.amount - co.notional;
  };

  const liqInfo = (p) => {
    const lp = p.liquidationPrice;
    if (!lp || lp <= 0) return null;
    const mark = p.ticker?.mark || p.ticker?.last || p.entryPrice;
    if (!mark) return null;
    const distPct = (Math.abs(mark - lp) / mark) * 100;
    return { price: lp, distPct, danger: distPct < ALERT_LIQ_DANGER_PCT, warn: distPct < ALERT_LIQ_WARN_PCT };
  };

  // normalise anything that might be a timestamp (ms, µs, seconds or ISO)
  // into epoch ms, rejecting values that aren't a plausible open time
  const toMs = (v) => {
    if (v == null || v === '') return null;
    let n = typeof v === 'number' ? v : parseFloat(v);
    if (!Number.isFinite(n)) {
      const d = Date.parse(v);
      n = Number.isFinite(d) ? d : NaN;
    }
    if (!Number.isFinite(n)) return null;
    if (n > 1e15) n = Math.floor(n / 1000);      // microseconds
    else if (n > 1e9 && n < 1e10) n *= 1000;     // seconds
    return n > 1.5e12 && n < Date.now() + 864e5 ? n : null;
  };

  // exchanges disagree on where the open time lives (and this build often
  // ships an empty `info`), so probe known fields then scan for any
  // time-ish key — earliest plausible value wins, since create < update
  const posOpenTime = (p) => {
    for (const v of [p.openTime, p.createdAt, p.timestamp, p.datetime, p.cTime, p.ctime]) {
      const t = toMs(v);
      if (t) return t;
    }
    const src = p.info || {};
    for (const k of ['cTime', 'ctime', 'createTime', 'createdTime', 'openTime', 'positionTime']) {
      if (k in src) { const t = toMs(src[k]); if (t) return t; }
    }
    let best = null;
    Object.keys(src).forEach((k) => {
      if (!/time|date|ts$/i.test(k)) return;
      const t = toMs(src[k]);
      if (t && (best == null || t < best)) best = t;
    });
    return best;
  };

  // ── POSITION TRACKING ────────────────────────────────────────
  // The API exposes no entry time and no position history, so the module
  // keeps its own record per position: when it was first seen, the size it
  // was then, and the largest size it has reached. Peak size is what makes
  // "how much is left after TP1/TP2" answerable. Persisted across restarts,
  // pruned when a position closes.
  const track = useRef(null);
  const fileWroteAt = useRef(0);
  const importRef = useRef(null);
  if (track.current == null) {
    let loaded = {};
    try { loaded = JSON.parse(localStorage.getItem('pm-pos-track-v1') || 'null') || {}; }
    catch (e) { loaded = {}; }
    // carry over timestamps from the older first-seen-only store
    try {
      const old = JSON.parse(localStorage.getItem('pm-first-seen-v1') || 'null');
      if (old && typeof old === 'object') {
        Object.keys(old).forEach((k) => { if (!loaded[k]) loaded[k] = { seen: old[k] }; });
      }
    } catch (e) { /* ignore */ }
    // the file wins nothing outright — the two stores are merged, so a
    // cleared localStorage is rebuilt from disk and vice versa
    track.current = mergeTrack(loaded, trackFileRead());
    console.log('[Position Monitor] tracking store: localStorage' +
      (nodeFs ? ' + file ' + TRACK_FILE_PATH + ' (node fs)'
              : hasFSA ? ' + File System Access available — use "Link file" to mirror to disk'
                       : ' only (this host offers modules no file access)'));
  }

  // file-handle state: unsupported | none | needs-permission | ready
  const [fileState, setFileState] = useState(
    nodeFs ? 'ready' : hasFSA ? 'none' : 'unsupported');
  const fileStateRef = useRef(fileState);
  const setFile = (s) => { fileStateRef.current = s; setFileState(s); };
  const handleRef = useRef(null);
  const writing   = useRef(false);

  const writeHandle = (force) => {
    const hdl = handleRef.current;
    if (!hdl || fileStateRef.current !== 'ready' || writing.current) return;
    const now = Date.now();
    if (!force && now - fileWroteAt.current < TRACK_FILE_MIN_SECS * 1000) return;
    fileWroteAt.current = now;
    writing.current = true;
    const payload = trackJson(track.current);
    Promise.resolve()
      .then(() => hdl.createWritable())
      .then((w) => Promise.resolve(w.write(payload)).then(() => w.close()))
      .catch(() => setFile('needs-permission'))   // permission revoked or file gone
      .then(() => { writing.current = false; });
  };

  const persistTrack = (force) => {
    const t = track.current;
    try { localStorage.setItem('pm-pos-track-v1', JSON.stringify(t)); } catch (e) { /* ignore */ }
    if (nodeFs) {
      const now = Date.now();
      if (!force && now - fileWroteAt.current < TRACK_FILE_MIN_SECS * 1000) return;
      fileWroteAt.current = now;
      trackFileWrite(t);
      return;
    }
    writeHandle(force);
  };

  // merge whatever the linked file already holds, then adopt it
  const adoptHandle = (hdl) =>
    Promise.resolve()
      .then(() => hdl.getFile())
      .then((f) => f.text())
      .then((txt) => {
        if (txt && txt.trim()) {
          const incoming = trackFromJson(JSON.parse(txt));
          if (incoming) track.current = mergeTrack(track.current, incoming);
        }
      })
      .catch(() => { /* empty or unreadable file is fine */ })
      .then(() => {
        handleRef.current = hdl;
        setFile('ready');
        persistTrack(true);
      });

  // restore a previously linked file on load
  useEffect(() => {
    if (!hasFSA || nodeFs) return;
    let dead = false;
    handleStore.get()
      .then((hdl) => {
        if (dead || !hdl) return;
        handleRef.current = hdl;
        return Promise.resolve(hdl.queryPermission({ mode: 'readwrite' })).then((perm) => {
          if (dead) return;
          if (perm === 'granted') return adoptHandle(hdl);
          setFile('needs-permission');
        });
      })
      .catch(() => { /* no handle stored */ });
    return () => { dead = true; };
  }, []);
  useEffect(() => {
    const t = track.current;
    const now = Date.now();
    const live = {};
    let changed = false;
    positions.forEach((p) => {
      const k = `${p.account}|${p.symbol}|${p.side}`;
      live[k] = true;
      const size = p.contracts || 0;
      const rec = t[k];
      if (!rec) {
        t[k] = { seen: now, first: size, peak: size, last: now };
        changed = true;
      } else {
        if (rec.seen == null)  { rec.seen = now; changed = true; }
        if (rec.first == null && size > 0) { rec.first = size; changed = true; }
        // scaling in raises the peak; trimming never lowers it
        if (size > (rec.peak || 0) * 1.0001) { rec.peak = size; changed = true; }
        // liveness stamp, refreshed at most once a minute so a ticking
        // price doesn't rewrite storage on every render
        if (!rec.last || now - rec.last > 60000) { rec.last = now; changed = true; }
      }
    });
    // Pruning is deliberately slow: a websocket reconnect briefly reports an
    // empty book, and wiping peak history on a blip would be unrecoverable.
    // Only prune once positions have loaded, and only after a record has been
    // missing for TRACK_PRUNE_MIN.
    if (positions.length > 0) {
      const activePrefix = activeAccount + '|';
      Object.keys(t).forEach((k) => {
        if (live[k]) return;
        const rec = t[k];
        if (!rec || typeof rec !== 'object') { delete t[k]; changed = true; return; }

        if (k.indexOf(activePrefix) === 0) {
          // this account's own closed positions — short grace window
          if (!rec.last) { rec.last = now; changed = true; return; }
          if (now - rec.last < TRACK_PRUNE_MIN * 60000) return;
          delete t[k];
          changed = true;
          return;
        }

        // Another account, which usually means an account that was renamed or
        // removed — those keys would otherwise accumulate forever. Keep only
        // records that actually carry history, and only while they are recent.
        const stamp = rec.last || rec.seen || 0;
        if (rec.peak == null || now - stamp > TRACK_EXPIRY_DAYS * 86400000) {
          delete t[k];
          changed = true;
        }
      });
    }
    if (changed) persistTrack();
  });

  const trackOf = (p) => track.current[`${p.account}|${p.symbol}|${p.side}`] || null;

  const openInfo = (p) => {
    const t = posOpenTime(p);
    if (t) return { ms: t, exact: true };
    const rec = trackOf(p);
    return rec && rec.seen ? { ms: rec.seen, exact: false } : null;
  };
  const fmtAge = (ms) => {
    const m = Math.floor(ms / 60000);
    if (m < 60) return m + 'm';
    const hh = Math.floor(m / 60);
    if (hh < 24) return hh + 'h ' + (m % 60) + 'm';
    return Math.floor(hh / 24) + 'd ' + (hh % 24) + 'h';
  };
  const fmtOpened = (ms) => {
    const d = new Date(ms);
    return d.toLocaleDateString(undefined, { day: '2-digit', month: 'short' }) + ' ' +
           d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  };
  // unknown open times sort last whichever direction
  const openedOf = (p) => { const o = openInfo(p); return o ? o.ms : Number.MAX_VALUE; };

  // small SL → price → TP bar (expanded rows): red end = stop, green end = avg TP
  const rangeBar = (p) => {
    const sl = slMap[`${p.symbol}-${p.side}`];
    const co = closeOrdersMap[`${p.symbol}-${p.side}`];
    if (!sl || !co || co.amount <= 0) return null;
    const avgTp = co.notional / co.amount;
    const mark  = p.ticker?.mark || p.ticker?.last || p.entryPrice;
    const lo = Math.min(sl.price, avgTp);
    const hi = Math.max(sl.price, avgTp);
    if (!(hi > lo) || !mark) return null;
    const pct = (v) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
    const slLeft = sl.price === lo;
    return h('div', {
      style: { position: 'relative', height: 6, background: '#333', borderRadius: 3, marginTop: 6, maxWidth: 130 },
      title: 'SL (red) ↔ avg TP (green) · grey notch = entry · blue dot = current price',
    },
      h('div', { style: Object.assign({ position: 'absolute', width: 4, top: 0, bottom: 0, background: '#ff4d4f', borderRadius: 3 }, slLeft ? { left: 0 } : { right: 0 }) }),
      h('div', { style: Object.assign({ position: 'absolute', width: 4, top: 0, bottom: 0, background: '#3f8600', borderRadius: 3 }, slLeft ? { right: 0 } : { left: 0 }) }),
      h('div', { style: { position: 'absolute', left: 'calc(' + pct(p.entryPrice) + '% - 1px)', top: -2, bottom: -2, width: 2, background: '#888' } }),
      h('div', { style: { position: 'absolute', left: 'calc(' + pct(mark) + '% - 4px)', top: -1, width: 8, height: 8, borderRadius: 4, background: '#0ba7da' } })
    );
  };

  // SL orders no longer summing to the position size (used by the Resize
  // button and the action flags, so the two can never disagree)
  const slMismatch = (p) => {
    const posNative = p.extra?.contractsNative || p.contracts;
    const slTotal   = slTotalMap[`${p.symbol}-${p.side}`] || 0;
    if (!(posNative > 0) || !(slTotal > 0)) return null;
    const step = utils.getMarket(p.symbol, p.account)?.precision?.amount || 0;
    const tol  = Math.max(step * 0.5, posNative * 0.001);
    if (Math.abs(slTotal - posNative) <= tol) return null;
    return { coverPct: (slTotal / posNative) * 100 };
  };

  // worst case (SL fills) still leaves the trade net-positive:
  // realised profit already covers the loss between entry and SL
  const isRiskFree = (p) => {
    const risk = slRiskUsd(p, slMap[`${p.symbol}-${p.side}`]);
    if (risk == null) return false;
    return (p.realizedPnl || 0) >= risk;
  };

  // everything on a position that warrants a look, weighted by urgency.
  // Drives the ⚠ badge, the Needs-action filter and the Action sort.
  const actionFlags = (p) => {
    const out = [];
    const sl  = slMap[`${p.symbol}-${p.side}`];
    const co  = closeOrdersMap[`${p.symbol}-${p.side}`];
    const li  = liqInfo(p);
    const risk    = slRiskUsd(p, sl);
    const riskPct = accountBal > 0 && risk != null && risk > 0 ? (risk / accountBal) * 100 : 0;
    const pnlPct  = accountBal > 0 ? ((p.unrealizedPnl || 0) / accountBal) * 100 : 0;
    const covPct  = p.contracts > 0 && co ? (co.amount / p.contracts) * 100 : 0;

    if (!sl)                     out.push({ w: 3, text: 'No stop loss' });
    if (li && li.danger)         out.push({ w: 3, text: 'Liquidation only ' + li.distPct.toFixed(1) + '% away' });
    const mm = slMismatch(p);
    if (mm)                      out.push({ w: 2, text: 'SL covers ' + mm.coverPct.toFixed(0) + '% of the position' });
    if (riskPct > FLAG_RISK_PCT) out.push({ w: 2, text: 'Risking ' + riskPct.toFixed(1) + '% of the account (limit ' + FLAG_RISK_PCT + '%)' });
    if (covPct > 100.5)          out.push({ w: 2, text: 'Take-profits exceed the position size' });
    if (pnlPct > FLAG_PROFIT_PCT) out.push({ w: 1, text: 'Up ' + pnlPct.toFixed(1) + '% of the account — consider trimming to bank some' });
    if (!co || co.amount <= 0)   out.push({ w: 1, text: 'No take-profit orders' });
    const op = openInfo(p);
    if (op && Date.now() - op.ms > STALE_POS_MIN * 60000 && !sl && (!co || co.amount <= 0)) {
      out.push({ w: 1, text: 'Open ' + fmtAge(Date.now() - op.ms) + ' with no SL and no TP' });
    }
    return out;
  };
  const actionScore = (p) => actionFlags(p).reduce((s, f) => s + f.w, 0);

  const filterDefs = [
    { key: 'needsAction', label: '⚠ Needs action',
      tip: 'Anything flagged: no stop loss, liquidation close, SL size mismatch, risk over ' + FLAG_RISK_PCT +
           '% of account, TPs exceeding the position, unrealised profit over ' + FLAG_PROFIT_PCT + '%, no TPs, or stale',
      test: (p) => actionFlags(p).length > 0 },
    { key: 'noSL',      label: 'No SL',       tip: 'Positions without any stop loss',
      test: (p) => !slMap[`${p.symbol}-${p.side}`] },
    { key: 'noTP',      label: 'No TP',       tip: 'Positions without any take-profit orders',
      test: (p) => { const co = closeOrdersMap[`${p.symbol}-${p.side}`]; return !co || co.amount <= 0; } },
    { key: 'lowTP',     label: 'TP < 30%',    tip: 'TP coverage below 30% of the position size',
      test: (p) => covOf(p) < 30 },
    { key: 'riskFree',  label: 'Risk-free',   tip: 'Realised PnL already covers the loss if the SL fills — the trade can no longer end net-negative',
      test: isRiskFree },
    { key: 'notFree',   label: 'Not risk-free', tip: 'Still exposed to a net loss — includes every position without a stop loss',
      test: (p) => !isRiskFree(p) },
    { key: 'inProfit',  label: 'In profit',   tip: 'Unrealised PnL above zero',
      test: (p) => (p.unrealizedPnl || 0) > 0 },
    { key: 'inLoss',    label: 'In loss',     tip: 'Unrealised PnL below zero',
      test: (p) => (p.unrealizedPnl || 0) < 0 },
    { key: 'longs',     label: 'Longs',       tip: 'Long positions only',
      test: (p) => p.side === PositionSide.Long },
    { key: 'shorts',    label: 'Shorts',      tip: 'Short positions only',
      test: (p) => p.side === PositionSide.Short },
    { key: 'liqRisk',   label: 'Liq risk',    tip: 'Liquidation price within ' + ALERT_LIQ_WARN_PCT + '% of the current price',
      test: (p) => { const li = liqInfo(p); return !!(li && li.warn); } },
    { key: 'stale',     label: 'Stale',       tip: 'Open longer than ' + STALE_POS_MIN + ' minutes with neither a stop loss nor any take-profit orders',
      test: (p) => {
        const o = openInfo(p);
        if (o == null || Date.now() - o.ms <= STALE_POS_MIN * 60000) return false;
        const co = closeOrdersMap[`${p.symbol}-${p.side}`];
        return !slMap[`${p.symbol}-${p.side}`] && (!co || co.amount <= 0);
      } },
  ];
  const activeFilters  = filterDefs.filter((f) => filters[f.key]);
  const shownPositions = activeFilters.length
    ? positions.filter((p) => activeFilters.every((f) => f.test(p)))
    : positions;

  // "Action needed" has no column of its own, so it is sorted here; antd
  // leaves the row order alone when no column carries a sortOrder
  const tablePositions = sort.key === 'action'
    ? shownPositions.slice().sort((a, b) => (sort.dir === 'desc'
        ? actionScore(b) - actionScore(a)
        : actionScore(a) - actionScore(b)))
    : shownPositions;

  const stats = useMemo(() => {
    let totalPnl = 0, totalNotional = 0, totalRisk = 0, lockedProfit = 0;
    let noSlCount = 0, noTpCount = 0, fundingDaily = 0;
    let bestTotal = 0, longNot = 0, shortNot = 0, topNot = 0, topSym = '';
    positions.forEach((p) => {
      totalPnl      += p.unrealizedPnl || 0;
      totalNotional += p.notional || 0;
      if (p.side === PositionSide.Long) longNot += p.notional || 0; else shortNot += p.notional || 0;
      if ((p.notional || 0) > topNot) { topNot = p.notional || 0; topSym = p.symbol; }
      const risk = slRiskUsd(p, slMap[`${p.symbol}-${p.side}`]);
      if (risk == null) noSlCount += 1;
      else if (risk > 0) totalRisk += risk;
      else lockedProfit += -risk;
      const tpPnl = tpPnlOf(p);
      if (tpPnl == null) noTpCount += 1; else bestTotal += tpPnl;
      const f = fundingInfo(p);
      if (f) fundingDaily += f.dailyUsd;
    });
    const worstNet = lockedProfit - totalRisk;   // book outcome if every SL fills (vs entry)
    return {
      totalPnl, totalNotional, totalRisk, lockedProfit, worstNet, bestTotal,
      noSlCount, noTpCount, fundingDaily,
      longNot, shortNot, topNot, topSym,
      longPct:          totalNotional > 0 ? (longNot / totalNotional) * 100 : 0,
      topPct:           totalNotional > 0 ? (topNot / totalNotional) * 100 : 0,
      bookRR:           totalRisk - lockedProfit > 0 && bestTotal > 0 ? bestTotal / (totalRisk - lockedProfit) : null,
      totalPnlPct:      accountBal > 0 ? (totalPnl / accountBal) * 100 : 0,
      totalNotionalPct: accountBal > 0 ? (totalNotional / accountBal) * 100 : 0,
      totalRiskPct:     accountBal > 0 ? (totalRisk / accountBal) * 100 : 0,
      bestTotalPct:     accountBal > 0 ? (bestTotal / accountBal) * 100 : 0,
      fundingDailyPct:  accountBal > 0 ? (fundingDaily / accountBal) * 100 : 0,
    };
  }, [positions, slMap, closeOrdersMap, accountBal]);

  // day / week PnL — snapshot equity on the first render of each local day
  // and each week (Monday start)
  let dayStart = null, weekStart = null;
  try {
    const now   = new Date();
    const today = now.toLocaleDateString('en-CA');
    const mon   = new Date(now);
    mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const weekOf = mon.toLocaleDateString('en-CA');

    const savedD = JSON.parse(localStorage.getItem('pm-day-equity-v1') || 'null');
    if (!savedD || savedD.date !== today) {
      if (accountBal > 0) {
        localStorage.setItem('pm-day-equity-v1', JSON.stringify({ date: today, equity: accountBal }));
        dayStart = accountBal;
      }
    } else {
      dayStart = savedD.equity;
    }

    const savedW = JSON.parse(localStorage.getItem('pm-week-equity-v1') || 'null');
    if (!savedW || savedW.week !== weekOf) {
      if (accountBal > 0) {
        localStorage.setItem('pm-week-equity-v1', JSON.stringify({ week: weekOf, equity: accountBal }));
        weekStart = accountBal;
      }
    } else {
      weekStart = savedW.equity;
    }
  } catch (e) { /* storage unavailable */ }
  const dayPnl  = dayStart  && accountBal > 0 ? accountBal - dayStart  : null;
  const weekPnl = weekStart && accountBal > 0 ? accountBal - weekStart : null;

  // alert toasts with per-alert cooldowns
  const alertLast = useRef({});
  useEffect(() => {
    const now = Date.now();
    const fire = (key, msg) => {
      if (alertLast.current[key] && now - alertLast.current[key] < ALERT_COOLDOWN_MIN * 60000) return;
      alertLast.current[key] = now;
      api.toast.warning(msg);
    };
    positions.forEach((p) => {
      const key = `${p.account}-${p.symbol}-${p.side}`;
      const li = liqInfo(p);
      if (li && li.danger) fire('liq-' + key, '⚠ ' + p.symbol + ' liquidation only ' + li.distPct.toFixed(1) + '% away');
      if (!slMap[`${p.symbol}-${p.side}`]) {
        const o = openInfo(p);
        if (o && now - o.ms > ALERT_NO_SL_MIN * 60000) {
          fire('nosl-' + key, '⚠ ' + p.symbol + ' has no stop loss (' + fmtAge(now - o.ms) + ' old)');
        }
      }
    });
    if (stats.totalRiskPct > ALERT_TOTAL_RISK_PCT) {
      fire('totalrisk', '⚠ Total risk is ' + stats.totalRiskPct.toFixed(1) + '% of account');
    }
  });

  const columns = [
    {
      title: h('span', { title: 'Side, ticker (click to switch chart), funding rate and daily cost, and position age. A red ⚠ badge counts the things needing attention — hover it for the list. This API build exposes no entry time, so "seen" = when this module first saw the position; it is accurate for anything opened while the module runs. Sorts by that time. Caret compacts the row. The row matching the charted symbol is highlighted.' }, 'Position ▸ seen'),
      key: 'position',
      sorter: (a, b) => openedOf(a) - openedOf(b),
      sortOrder: sortOrderFor('position'),
      render: (_, r) => {
        const caret = h('span', {
          style: { cursor: 'pointer', opacity: 0.6, fontSize: 10, marginRight: 5, userSelect: 'none' },
          title: isCompact(r) ? 'Expand' : 'Compact',
          onClick: () => toggleCompact(r),
        }, isCompact(r) ? '▸' : '▾');
        const symEl = h('strong', {
          style: { fontSize: 12, cursor: 'pointer', textDecoration: 'underline dotted' },
          title: 'Switch chart to ' + r.symbol,
          onClick: () => {
            try { utils.setActiveSymbol(r.symbol, r.account); }
            catch (e) { api.toast.error('Could not switch symbol: ' + (e?.message || e)); }
          },
        }, r.symbol);
        const sideTag = h(Tag, { color: r.side === PositionSide.Long ? 'green' : 'red', style: { margin: 0 } },
          r.side === PositionSide.Long ? 'LONG' : 'SHORT');

        const flags = actionFlags(r);
        const flagBadge = flags.length > 0 ? h('span', {
          style: { color: '#ff4d4f', fontWeight: 600, fontSize: 11, marginLeft: 6, cursor: 'help' },
          title: 'Needs attention:\n• ' + flags.map((f) => f.text).join('\n• '),
        }, '⚠ ' + flags.length) : null;

        if (isCompact(r)) return h('div', { style: { whiteSpace: 'nowrap' } },
          caret, sideTag, ' ', symEl, flagBadge);

        const f = fundingInfo(r);
        const paying = f && f.dailyUsd > 0;
        const dailyTiny = f && Math.abs(f.dailyUsd) < 0.005;
        const fundColor = paying ? '#fa8c16' : '#3f8600';
        const op  = openInfo(r);
        const age = op ? Date.now() - op.ms : null;
        const co = closeOrdersMap[`${r.symbol}-${r.side}`];
        const stale = age != null && age > STALE_POS_MIN * 60000 &&
          !slMap[`${r.symbol}-${r.side}`] && (!co || co.amount <= 0);
        return h(Space, { direction: 'vertical', size: 2 },
          h('div', null, caret, sideTag, flagBadge),
          symEl,
          f && h('div', { style: { fontSize: 11, color: fundColor } }, (f.rate * 100).toFixed(4) + '%'),
          f && h('div', { style: { fontSize: 11, color: fundColor } },
            dailyTiny
              ? privacy('<$0.01') + '/day'
              : (paying ? '-' : '+') + fmtUsd(Math.abs(f.dailyUsd)) + '/day'
          ),
          op && h('div', {
            style: { fontSize: 10, opacity: 0.55 },
            title: (op.exact
              ? 'Opened ' + new Date(op.ms).toLocaleString()
              : 'This API build exposes no entry time for positions, so the module records when it first sees each one — ' +
                new Date(op.ms).toLocaleString() + '. Accurate for positions opened while the module is running; ' +
                'anything already open when you loaded it is timed from that moment') +
              '. Stale = older than ' + STALE_POS_MIN + 'min with no SL and no TP.',
          },
            (op.exact ? '' : 'seen ') + fmtOpened(op.ms),
            h('span', { style: { opacity: 0.8 } }, ' · ' + fmtAge(age)),
            stale && h('span', { style: { color: '#ff4d4f', fontWeight: 600 } }, ' · stale')
          )
        );
      },
    },
    {
      title: h('span', { title: 'Position size in coin, notional in USD, and exposure as % of account equity. Once a position has been trimmed, a line shows how much of its peak size is left — the peak is tracked by this module since the API exposes no position history.' }, 'Size / % Acct'),
      key: 'size',
      sorter: (a, b) => (a.notional || 0) - (b.notional || 0),
      sortOrder: sortOrderFor('size'),
      render: (_, r) => {
        const pct  = accountBal > 0 ? (r.notional / accountBal) * 100 : 0;
        const rec  = trackOf(r);
        const peak = rec && rec.peak > 0 ? rec.peak : null;
        const leftPct = peak && r.contracts > 0 ? (r.contracts / peak) * 100 : null;
        const trimmed = leftPct != null && leftPct < 99;

        if (isCompact(r)) return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap' } },
          fmtUsd(r.notional),
          h('span', { style: { fontSize: 11, color: '#faad14' } }, ' · ' + fmtAcctPct(pct)),
          trimmed && h('span', { style: { fontSize: 11, color: '#0ba7da' } }, ' · ' + leftPct.toFixed(0) + '% left')
        );
        const base = utils.getMarket(r.symbol, r.account)?.base || '';
        return h('div', null,
          h('div', null, fmtAmt(r.contracts) + (base ? ' ' + base : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7 } }, fmtUsd(r.notional)),
          h('div', { style: { fontSize: 11, color: '#faad14' } }, fmtAcctPct(pct) + ' of acct'),
          trimmed && h('div', {
            style: { fontSize: 11, color: '#0ba7da' },
            title: 'Largest size this module has seen on the position: ' + utils.formatNumber(peak) +
                   (base ? ' ' + base : '') + '. Tracked locally since the API exposes no position history, ' +
                   'so it counts from when the module first saw the position.',
          }, leftPct.toFixed(0) + '% of peak ' + fmtAmt(peak) + (base ? ' ' + base : ''))
        );
      },
    },
    {
      title: h('span', { title: 'Unrealised PnL · return on initial margin · % of account · R = current PnL vs SL risk · R:R = planned TP profit vs SL risk.' }, 'PnL / ROE / R'),
      key: 'pnl',
      sorter: (a, b) => (a.unrealizedPnl || 0) - (b.unrealizedPnl || 0),
      sortOrder: sortOrderFor('pnl'),
      render: (_, r) => {
        const initialMargin  = (r.contracts * r.entryPrice) / (r.leverage || 1);
        const roe            = initialMargin > 0 ? (r.unrealizedPnl / initialMargin) * 100 : 0;
        if (isCompact(r)) {
          const up = (r.unrealizedPnl || 0) >= 0;
          return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap', color: up ? '#3f8600' : '#cf1322' } },
            fmtUsd(r.unrealizedPnl) + ' (' + roe.toFixed(0) + '%)'
          );
        }
        const pnlAcctPct     = accountBal > 0 ? ((r.unrealizedPnl || 0) / accountBal) * 100 : 0;
        const risk           = slRiskUsd(r, slMap[`${r.symbol}-${r.side}`]);
        const riskIsMeaningful = risk != null && risk > 0.01;
        const rMultiple      = riskIsMeaningful ? (r.unrealizedPnl || 0) / risk : null;
        const rLabel         = rMultiple != null
          ? (Math.abs(rMultiple) > 99 ? (rMultiple > 0 ? '>99' : '<-99') : rMultiple.toFixed(2)) + 'R'
          : null;

        // planned reward:risk — TP ladder PnL vs loss at SL
        const tpPnl = tpPnlOf(r);
        const rr    = riskIsMeaningful && tpPnl != null && tpPnl > 0 ? tpPnl / risk : null;

        // TP sanity — average TP worse than historical breakeven
        let tpBelowBE = false;
        try {
          const co = closeOrdersMap[`${r.symbol}-${r.side}`];
          if (co && co.amount > 0) {
            const histPos = utils.getHistoricalPosition(r.account, r.symbol, r.side);
            const be = histPos ? utils.getBreakevenPrice(histPos) : null;
            if (be != null && be > 0) {
              const avgTp = co.notional / co.amount;
              tpBelowBE = r.side === PositionSide.Long ? avgTp < be : avgTp > be;
            }
          }
        } catch (e) { /* breakeven unavailable */ }

        return h(ColoredNumber, { value: r.unrealizedPnl },
          h('div', null, fmtUsd(r.unrealizedPnl)),
          h('div', { style: { fontSize: 11, opacity: 0.8 } }, roe.toFixed(2) + '% ROE'),
          h('div', { style: { fontSize: 11, opacity: 0.8 } }, fmtAcctPct(pnlAcctPct, 2) + ' of acct'),
          rLabel && h('div', {
            style: { fontSize: 11, fontWeight: 600, color: rMultiple >= 1 ? '#3f8600' : rMultiple >= 0 ? '#faad14' : '#cf1322' }
          }, rLabel),
          risk != null && !riskIsMeaningful && h('div', { style: { fontSize: 11, fontWeight: 600, color: '#3f8600' } }, 'risk-free'),
          rr != null && h('div', {
            style: { fontSize: 11, color: rr >= 2 ? '#3f8600' : rr >= 1 ? '#faad14' : '#cf1322' },
            title: 'Planned reward : risk — profit if the whole TP ladder fills vs loss if the SL fills',
          }, 'R:R ' + rr.toFixed(1)),
          pnlAcctPct > FLAG_PROFIT_PCT && h('div', {
            style: { fontSize: 11, fontWeight: 600, color: '#faad14' },
            title: 'This position alone is up more than ' + FLAG_PROFIT_PCT + '% of your account. ' +
                   'Trimming some now banks profit and reduces how much of the gain a reversal can take back.',
          }, '⚠ up ' + fmtAcctPct(pnlAcctPct) + ' acct — consider trimming'),
          tpBelowBE && h('div', { style: { fontSize: 11, fontWeight: 600, color: '#ff4d4f' } }, '⚠ avg TP below B/E')
        );
      },
    },
    {
      title: h('span', { title: 'Stop price, distance from mark, dollar risk (or locked profit), liquidation distance, and the SL → price → TP bar. Sorts by dollar risk; no-SL rows sort last.' }, 'Stop Loss'),
      key: 'sl',
      sorter: (a, b) => riskOf(a) - riskOf(b),
      sortOrder: sortOrderFor('sl'),
      render: (_, r) => {
        const sl     = slMap[`${r.symbol}-${r.side}`];
        const market = utils.getMarket(r.symbol, r.account);
        const tick   = market?.precision?.price || 0;

        // armed auto-BE indicator (state shared with the Auto Breakeven hotkey)
        const beArm = autoBeArmed[`${r.account}|${r.symbol}|${r.side}`];
        const beArmLine = beArm ? h('div', { style: { fontSize: 10, color: '#faad14' } },
          '⏳ auto-BE @ ' + utils.formatNumber(utils.math.adjust(
            (r.entryPrice || 0) * (r.side === PositionSide.Long ? 1 + beArm.triggerPct / 100 : 1 - beArm.triggerPct / 100),
            tick
          )) + ' (' + beArm.triggerPct + '%)'
        ) : null;

        // armed trailing-stop indicator (state shared with the Trailing SL hotkey)
        const tr = trailArmed[`${r.account}|${r.symbol}|${r.side}`];
        const trailLine = tr ? h('div', {
          style: { fontSize: 10, color: tr.activated ? '#3f8600' : '#faad14' },
          title: tr.activated
            ? 'Trailing active — stop follows ' + tr.trailPct + '% behind price, re-checked every ' + tr.checkSecs + 's, covering ' + tr.coverPct + '% of the position'
            : 'Trailing armed — starts once price is ' + tr.activationPct + '% above ' +
              (tr.basis === 'armed' ? 'the armed price (' + utils.formatNumber(tr.basePrice) + ')' : 'entry') +
              ', then follows ' + tr.trailPct + '% behind',
        }, tr.activated
          ? '📈 trailing ' + tr.trailPct + '% (' + tr.coverPct + '%)'
          : '📈 trail armed @ +' + tr.activationPct + '% ' + (tr.basis === 'armed' ? 'from arm' : 'from entry')
        ) : null;

        const li = liqInfo(r);
        const liqLine = li ? h('div', {
          style: { fontSize: 10, color: li.danger ? '#ff4d4f' : li.warn ? '#fa8c16' : undefined,
                   opacity: li.warn ? 1 : 0.55, fontWeight: li.danger ? 600 : undefined },
          title: 'Liquidation price and its distance from the current mark price',
        }, 'liq ' + utils.formatNumber(li.price) + ' · ' + li.distPct.toFixed(1) + '% away') : null;

        const risk     = sl ? (slRiskUsd(r, sl) || 0) : 0;
        const riskPct  = accountBal > 0 ? (Math.abs(risk) / accountBal) * 100 : 0;

        if (isCompact(r)) {
          if (!sl) return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap' } },
            h('span', { style: { color: '#ff4d4f' } }, '⚠ No SL'),
            li && li.danger && h('span', { style: { color: '#ff4d4f', fontWeight: 600 } }, ' · liq!')
          );
          return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap' } },
            h('span', { style: { color: '#ff4d4f' } }, utils.formatNumber(sl.price)),
            h('span', {
              style: { fontSize: 11, fontWeight: risk > 0 && riskPct > FLAG_RISK_PCT ? 600 : undefined,
                       color: risk > 0 ? (riskPct > FLAG_RISK_PCT ? '#ff4d4f' : '#fa8c16') : '#3f8600' },
            }, risk > 0 ? ' · -' + fmtAcctPct(riskPct) : ' · locked'),
            beArm && h('span', { style: { fontSize: 11, color: '#faad14' } }, ' ⏳'),
            tr && h('span', { style: { fontSize: 11, color: tr.activated ? '#3f8600' : '#faad14' } }, ' 📈'),
            li && li.danger && h('span', { style: { color: '#ff4d4f', fontWeight: 600 } }, ' · liq!')
          );
        }

        if (!sl) return h('div', null,
          h('span', { style: { color: '#ff4d4f', fontSize: 12 } }, '⚠ No SL'),
          beArmLine,
          trailLine,
          liqLine
        );

        const curPrice = r.ticker?.mark || r.ticker?.last || r.entryPrice;
        const distPct  = curPrice > 0 ? (Math.abs(curPrice - sl.price) / curPrice) * 100 : 0;

        // SL size vs position size — flag when the SL no longer covers the position
        const mismatch = slMismatch(r);

        return h('div', null,
          h('div', { style: { color: '#ff4d4f' } }, utils.formatNumber(sl.price)),
          h('div', { style: { fontSize: 11, opacity: 0.7 } }, distPct.toFixed(2) + '% from price'),
          risk > 0
            ? h('div', { style: { fontSize: 11, color: '#fa8c16' } }, '-' + fmtUsd(risk) + ' (' + fmtAcctPct(riskPct, 2) + ' acct)')
            : h('div', { style: { fontSize: 11, color: '#3f8600' } }, 'locks +' + fmtUsd(-risk) + ' (' + fmtAcctPct(riskPct, 2) + ' acct)'),
          risk > 0 && riskPct > FLAG_RISK_PCT && h('div', {
            style: { fontSize: 11, fontWeight: 600, color: '#ff4d4f' },
            title: 'A single stop-out here costs more than ' + FLAG_RISK_PCT + '% of the account. ' +
                   'Either tighten the stop or cut the position size.',
          }, '⚠ risk ' + fmtAcctPct(riskPct) + ' of account'),
          beArmLine,
          trailLine,
          liqLine,
          rangeBar(r),
          mismatch && h(Button, {
            size: 'small',
            danger: true,
            style: { marginTop: 4, fontSize: 11, animation: 'slPulse 1.2s infinite' },
            onClick: () => resizeSL(r, sl),
          }, '⚡ Resize SL (' + mismatch.coverPct.toFixed(0) + '%)')
        );
      },
    },
    {
      title: h('span', { title: 'Take-profit orders resting: total in coin and USD, order count, and coverage as % of position size.' }, 'Close Orders'),
      key: 'closeOrders',
      sorter: (a, b) => covOf(a) - covOf(b),
      sortOrder: sortOrderFor('closeOrders'),
      render: (_, r) => {
        const co = closeOrdersMap[`${r.symbol}-${r.side}`];
        if (isCompact(r)) {
          if (!co || co.amount <= 0) return h('span', { style: { color: '#ff4d4f', fontSize: 12, whiteSpace: 'nowrap' } }, '⚠ No TP');
          const cov = r.contracts > 0 ? (co.amount / r.contracts) * 100 : 0;
          const covColor = cov > 100.5 ? '#ff4d4f' : cov >= 99.5 ? '#3f8600' : cov > 0 ? '#fa8c16' : '#ff4d4f';
          return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap', color: covColor } },
            cov.toFixed(0) + '% TP · ' + co.count + ' ord');
        }
        if (!co || co.amount <= 0) return h('span', { style: { color: '#ff4d4f', fontSize: 12 } }, '⚠ No TP');
        const coverage      = r.contracts > 0 ? (co.amount / r.contracts) * 100 : 0;
        const overCovered   = coverage > 100.5;
        const fullCovered   = coverage >= 99.5;
        const coverageColor = overCovered ? '#ff4d4f' : coverage >= 99.5 ? '#3f8600' : coverage > 0 ? '#fa8c16' : '#ff4d4f';
        const base          = utils.getMarket(r.symbol, r.account)?.base || '';
        return h('div', null,
          h('div', null, fmtAmt(co.amount) + (base ? ' ' + base : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            fmtUsd(co.notional) + ' · ' + co.count + ' order' + (co.count > 1 ? 's' : '')
          ),
          h('div', { style: { fontSize: 11, color: coverageColor } }, coverage.toFixed(1) + '% of position'),
          overCovered && h('div', { style: { fontSize: 11, fontWeight: 600, color: '#ff4d4f' } }, '⚠ TPs exceed position'),
          fullCovered && h(Button, {
            size: 'small',
            style: { marginTop: 4, fontSize: 11, borderColor: '#faad14', color: '#faad14' },
            onClick: () => { setRunnerPct(5); setRunnerFor(r); },
          }, 'Runner?')
        );
      },
    },
    {
      title: h('span', { title: 'Realised PnL on this position, combined total (realised + unrealised), and the historical breakeven price where available. Per-position accrued funding is not exposed by this API build.' }, 'Realised / B/E'),
      key: 'realised',
      sorter: (a, b) => totalOf(a) - totalOf(b),
      sortOrder: sortOrderFor('realised'),
      render: (_, r) => {
        if (isCompact(r)) {
          const tot = totalOf(r);
          return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap', color: tot >= 0 ? '#3f8600' : '#cf1322' } },
            'Σ ' + fmtUsd(tot));
        }
        const realised  = r.realizedPnl || 0;
        const totalPnl  = realised + (r.unrealizedPnl || 0);
        let breakeven = null;
        try {
          const histPos = utils.getHistoricalPosition(r.account, r.symbol, r.side);
          breakeven = histPos ? utils.getBreakevenPrice(histPos) : null;
        } catch (e) { /* historical data unavailable on this build */ }
        return h('div', null,
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            'Realised: ',
            h('span', { style: { color: realised >= 0 ? '#3f8600' : '#cf1322' } }, fmtUsd(realised))
          ),
          h(ColoredNumber, { value: totalPnl }, h('div', null, 'Total: ' + fmtUsd(totalPnl))),
          breakeven != null && breakeven > 0 && h('div', { style: { fontSize: 11, color: '#faad14' } }, 'B/E ' + utils.formatNumber(breakeven))
        );
      },
    },
  ];

  const fundingPaying = stats.fundingDaily > 0;

  const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, marginBottom: 12 };

  return h('div', { style: { padding: 12 } },
    h('style', null,
      '@keyframes slPulse {' +
      '0% { box-shadow: 0 0 0 0 rgba(255,77,79,0.7); }' +
      '70% { box-shadow: 0 0 0 8px rgba(255,77,79,0); }' +
      '100% { box-shadow: 0 0 0 0 rgba(255,77,79,0); }' +
      '}'
    ),
    h('div', { style: gridStyle },
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Account equity including unrealised PnL. Line below = free margin available for new positions.' }, 'Balance'),
          value: privacyMode ? MASK : accountBal, precision: 2, prefix: privacyMode ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, fmtUsd(marginFree) + ' free')
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Combined open-position PnL at current mark prices.' }, 'Unrealised PnL'),
          value: privacyMode ? MASK : stats.totalPnl,
          precision: 2,
          prefix: privacyMode ? undefined : '$',
          valueStyle: { color: stats.totalPnl >= 0 ? '#3f8600' : '#cf1322' },
        }),
        h('div', { style: { fontSize: 11, marginTop: 2, color: stats.totalPnl >= 0 ? '#3f8600' : '#cf1322' } },
          stats.totalPnlPct.toFixed(2) + '% of acct'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Sum of position notionals — the leveraged size of the book, not the margin used. Can exceed 100% of account with leverage.' }, 'Total Exposure'),
          value: privacyMode ? MASK : stats.totalNotional, precision: 2, prefix: privacyMode ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, stats.totalNotionalPct.toFixed(1) + '% of acct')
      ),
      h(Card, { size: 'small', style: { borderColor: stats.noSlCount > 0 || stats.totalRiskPct > 5 ? '#ff4d4f' : undefined } },
        h(Statistic, {
          title: h('span', { title: 'Loss vs entry if every stop loss fills. Locked = stops already beyond entry, guaranteeing profit. Positions without an SL are excluded (uncapped risk).' }, 'Total Risk'),
          value: stats.totalRiskPct,
          precision: 2,
          suffix: '% acct',
          valueStyle: { color: stats.totalRiskPct > 5 ? '#cf1322' : stats.totalRiskPct > 2 ? '#fa8c16' : undefined },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          fmtUsd(stats.totalRisk),
          stats.lockedProfit > 0 && h('span', { style: { color: '#3f8600' } }, ' · +' + fmtUsd(stats.lockedProfit) + ' locked')
        ),
        h('div', {
          style: { fontSize: 11, marginTop: 2, color: stats.worstNet >= 0 ? '#3f8600' : '#fa8c16' },
          title: 'Net book outcome if every stop loss fills — locked profits offset the losses.',
        },
          'all SLs hit: ' + (stats.worstNet >= 0 ? '+' : '-') + fmtUsd(Math.abs(stats.worstNet))
        ),
        stats.noSlCount > 0 && h('div', { style: { fontSize: 11, color: '#ff4d4f', marginTop: 2 } },
          '⚠ ' + stats.noSlCount + ' position' + (stats.noSlCount > 1 ? 's' : '') + ' without SL'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Share of total exposure that is long vs short, in dollars below. Top = biggest single position as a share of all exposure.' }, 'Bias'),
          value: stats.totalNotional > 0
            ? (stats.longPct >= 50 ? stats.longPct.toFixed(0) + '% long' : (100 - stats.longPct).toFixed(0) + '% short')
            : '—',
          valueStyle: { color: stats.longPct >= 50 ? '#0ba7da' : '#fa6b67' },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          fmtUsd(stats.longNot) + ' long · ' + fmtUsd(stats.shortNot) + ' short'
        ),
        stats.topSym && h('div', { style: { fontSize: 11, marginTop: 2, color: stats.topPct > 50 ? '#fa8c16' : undefined, opacity: stats.topPct > 50 ? 1 : 0.7 } },
          'top: ' + stats.topSym + ' ' + stats.topPct.toFixed(0) + '% of exposure'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Equity change since the module first saw today / this week (Monday start). Deposits and withdrawals count as PnL here.' }, 'Today / Week'),
          value: privacyMode ? MASK : dayPnl == null ? '—'
            : (dayPnl >= 0 ? '+' : '-') + utils.formatCurrency(Math.abs(dayPnl)),
          valueStyle: { color: dayPnl == null ? undefined : dayPnl >= 0 ? '#3f8600' : '#cf1322' },
        }),
        dayPnl != null && dayStart > 0 && h('div', {
          style: { fontSize: 11, marginTop: 2, color: dayPnl >= 0 ? '#3f8600' : '#cf1322' }
        }, ((dayPnl / dayStart) * 100).toFixed(2) + '% since day start'),
        weekPnl != null && weekStart > 0 && h('div', {
          style: { fontSize: 11, marginTop: 2, color: weekPnl >= 0 ? '#3f8600' : '#cf1322' }
        }, 'week: ' + (weekPnl >= 0 ? '+' : '-') + fmtUsd(Math.abs(weekPnl)) +
           ' (' + ((weekPnl / weekStart) * 100).toFixed(2) + '%)')
      ),
      h(Card, { size: 'small', style: { borderColor: marginUtilPct > 80 ? '#ff4d4f' : undefined } },
        h(Statistic, {
          title: h('span', { title: 'Margin locked by open positions as a share of account equity.' }, 'Margin Used'),
          value: marginUtilPct,
          precision: 1,
          suffix: '%',
          valueStyle: { color: marginUtilPct > 80 ? '#cf1322' : marginUtilPct > 50 ? '#fa8c16' : undefined },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          fmtUsd(marginUsed) + ' used · ' + fmtUsd(marginFree) + ' free'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Projected funding paid (−) or received (+) per day at current rates across all positions. Funding already accrued is not exposed by this API build.' }, 'Funding / Day'),
          value: privacyMode ? MASK : (fundingPaying ? '-' : '+') + utils.formatCurrency(Math.abs(stats.fundingDaily)),
          valueStyle: { color: fundingPaying ? '#fa8c16' : '#3f8600' },
        }),
        h('div', { style: { fontSize: 11, marginTop: 2, color: fundingPaying ? '#fa8c16' : '#3f8600' } },
          (fundingPaying ? '-' : '+') + Math.abs(stats.fundingDailyPct).toFixed(3) + '% of acct/day'
        )
      )
    ),
    h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' } },
      h('span', { style: { fontSize: 11, opacity: 0.6 } }, 'Filter:'),
      filterDefs.map((f) => h(Button, {
        key: f.key,
        size: 'small',
        type: filters[f.key] ? 'primary' : 'default',
        style: { fontSize: 11 },
        title: f.tip,
        onClick: () => setFilters({ ...filters, [f.key]: !filters[f.key] }),
      }, f.label)),
      activeFilters.length > 0 && h(Button, {
        size: 'small',
        style: { fontSize: 11 },
        onClick: () => setFilters({}),
      }, 'Clear · showing ' + shownPositions.length + '/' + positions.length),
      h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 6 } },
        h(Button, {
          size: 'small', style: { fontSize: 11 },
          title: 'Collapse every row to a single summary line (carets still override per row)',
          onClick: () => { setDefaultCompact(true); setCompactOv({}); },
        }, 'Compact all'),
        h(Button, {
          size: 'small', style: { fontSize: 11 },
          title: 'Show full detail on every row',
          onClick: () => { setDefaultCompact(false); setCompactOv({}); },
        }, 'Expand all')
      )
    ),
    h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 8, flexWrap: 'wrap' } },
      h('span', { style: { fontSize: 11, opacity: 0.6 } }, 'Sort:'),
      [
        ['action',      '⚠ Action', 'Most-flagged positions first — no SL, liquidation close, SL mismatch, over-risk, TPs exceeding the position, big unrealised profit, no TPs or stale. Weighted by urgency'],
        ['position',    'Opened',  'Entry time — newest first, click again for oldest first'],
        ['size',        'Size',    'Position notional'],
        ['pnl',         'PnL',     'Unrealised PnL — most in profit first, click again for most in loss'],
        ['sl',          'Risk',    'Dollar risk at the stop loss; positions without an SL sort last'],
        ['closeOrders', 'TP %',    'Take-profit coverage as a share of the position'],
        ['realised',    'Total',   'Realised + unrealised combined'],
      ].map(([key, label, tip]) => h(Button, {
        key: 'sort' + key,
        size: 'small',
        type: sort.key === key ? 'primary' : 'default',
        style: { fontSize: 11 },
        title: tip + '. Click a third time to clear.',
        onClick: () => toggleSort(key),
      }, label + (sort.key === key ? (sort.dir === 'asc' ? ' ↑' : ' ↓') : ''))),
      sort.key && h(Button, {
        size: 'small', style: { fontSize: 11 },
        title: 'Return to the exchange default order',
        onClick: () => setSort({ key: null, dir: 'desc' }),
      }, 'Clear sort'),
      h('span', { style: { marginLeft: 'auto', display: 'flex', gap: 6, alignItems: 'center' } },
        h('span', {
          style: { fontSize: 11, opacity: 0.55,
                   color: fileState === 'needs-permission' ? '#faad14'
                        : fileState === 'ready' ? '#3f8600' : undefined },
          title: fileState === 'ready'
              ? (nodeFs ? 'Mirrored to ' + TRACK_FILE_PATH
                        : 'Mirrored to the linked file and merged back on load, so tracking survives a logout or cleared browser storage.')
            : fileState === 'needs-permission'
              ? 'A file is linked but the app needs permission again after the restart — click Reconnect.'
            : fileState === 'none'
              ? 'Tracking lives in browser storage only. Link a file to make it survive a logout or cleared storage.'
              : 'This host offers modules no file access, so tracking lives in browser storage only. Use Export to keep a copy.',
        }, fileState === 'ready' ? '💾 file linked'
         : fileState === 'needs-permission' ? '💾 needs permission'
         : '💾 local only'),
        fileState === 'none' && h(Button, {
          size: 'small', style: { fontSize: 11 },
          title: 'Choose a file to mirror the tracking into — pick or create ' + TRACK_FILE_PATH +
                 ' if you want a fixed location. Existing contents are merged, not overwritten.',
          onClick: () => {
            Promise.resolve()
              .then(() => window.showSaveFilePicker({
                suggestedName: 'position_tracker.json',
                types: [{ description: 'JSON', accept: { 'application/json': ['.json'] } }],
              }))
              .then((hdl) => handleStore.set(hdl).catch(() => {}).then(() => adoptHandle(hdl))
                .then(() => api.toast.success('Tracking linked to ' + hdl.name)))
              .catch((e) => {
                if (e && e.name !== 'AbortError') api.toast.error('Could not link file: ' + (e.message || e));
              });
          },
        }, 'Link file'),
        fileState === 'needs-permission' && h(Button, {
          size: 'small', type: 'primary', style: { fontSize: 11 },
          title: 'Grant write permission again for the linked file',
          onClick: () => {
            const hdl = handleRef.current;
            if (!hdl) { setFile('none'); return; }
            Promise.resolve(hdl.requestPermission({ mode: 'readwrite' }))
              .then((perm) => {
                if (perm !== 'granted') { api.toast.error('Permission denied'); return; }
                return adoptHandle(hdl).then(() => api.toast.success('File reconnected'));
              })
              .catch((e) => api.toast.error('Could not reconnect: ' + (e?.message || e)));
          },
        }, 'Reconnect'),
        h(Button, {
          size: 'small', style: { fontSize: 11 },
          title: 'Download a JSON copy of the position tracking (peak sizes, first-seen times)',
          onClick: () => {
            try {
              const blob = new Blob([JSON.stringify({
                _note: 'Tealstreet Position Monitor tracking backup',
                updated: new Date().toISOString(),
                positions: track.current,
              }, null, 2)], { type: 'application/json' });
              const url = URL.createObjectURL(blob);
              const a = document.createElement('a');
              a.href = url;
              a.download = 'position_tracker.json';
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              setTimeout(() => URL.revokeObjectURL(url), 1000);
            } catch (e) { api.toast.error('Export failed: ' + (e?.message || e)); }
          },
        }, 'Export'),
        h(Button, {
          size: 'small', style: { fontSize: 11 },
          title: 'Restore from a previously exported file — records are merged, keeping the earliest sighting and largest peak',
          onClick: () => importRef.current && importRef.current.click(),
        }, 'Import'),
        h('input', {
          ref: importRef,
          type: 'file',
          accept: 'application/json,.json',
          style: { display: 'none' },
          onChange: (e) => {
            const f = e.target.files && e.target.files[0];
            if (!f) return;
            const reader = new FileReader();
            reader.onload = () => {
              try {
                const parsed = JSON.parse(String(reader.result));
                const incoming = parsed && parsed.positions ? parsed.positions : parsed;
                const before = Object.keys(track.current).length;
                track.current = mergeTrack(track.current, incoming);
                persistTrack(true);
                api.toast.success('Imported tracking — ' + before + ' → ' +
                  Object.keys(track.current).length + ' positions');
                setFilters(Object.assign({}, filters));   // nudge a re-render
              } catch (err) {
                api.toast.error('Import failed: ' + (err?.message || err));
              }
            };
            reader.readAsText(f);
            e.target.value = '';
          },
        })
      )
    ),
    h(Table, {
      dataSource: tablePositions,
      columns: columns,
      rowKey: (r) => `${r.account}-${r.symbol}-${r.side}`,
      pagination: false,
      size: 'small',
      scroll: { x: 'max-content' },
      locale: { emptyText: activeFilters.length ? 'No positions match the filters' : 'No open positions' },
      // header clicks feed the same sort state as the buttons above
      onChange: (pg, flt, sorter) => {
        const s = Array.isArray(sorter) ? sorter[0] : sorter;
        if (!s || !s.order) setSort({ key: null, dir: 'desc' });
        else setSort({ key: s.columnKey, dir: s.order === 'ascend' ? 'asc' : 'desc' });
      },
      // highlight whichever position matches the charted symbol
      onRow: (r) => (r.symbol === activeSymbol ? {
        style: {
          background: 'rgba(11,167,218,0.10)',
          boxShadow: 'inset 3px 0 0 0 #0ba7da',
        },
      } : {}),
    }),
    runnerFor && (() => {
      const r          = runnerFor;
      const posNative  = r.extra?.contractsNative || r.contracts;
      const runnerAmt  = posNative * (runnerPct / 100);
      const runnerUsd  = (r.notional || 0) * (runnerPct / 100);
      const base       = utils.getMarket(r.symbol, r.account)?.base || '';
      const presetBtn = (v) => h(Button, {
        key: 'preset' + v,
        size: 'small',
        type: runnerPct === v ? 'primary' : 'default',
        style: { marginRight: 6 },
        onClick: () => setRunnerPct(v),
      }, v + '%');
      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 1000,
          background: 'rgba(0,0,0,0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        },
        onClick: () => { if (!runnerBusy) setRunnerFor(null); },
      },
        h('div', {
          style: {
            background: '#1f1f1f', border: '1px solid #444', borderRadius: 8,
            padding: 20, width: 320, boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
          },
          onClick: (e) => e.stopPropagation(),
        },
          h('div', { style: { fontWeight: 600, marginBottom: 4 } }, 'Leave a runner — ' + r.symbol),
          h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
            'Scales all TP orders down so ' + runnerPct + '% of the position stays uncovered after every TP fills.'
          ),
          h('div', { style: { marginBottom: 10 } },
            presetBtn(0), presetBtn(5), presetBtn(10),
            h('input', {
              type: 'number', min: 0, max: 90, step: 1,
              value: runnerPct,
              onChange: (e) => {
                const v = parseFloat(e.target.value);
                setRunnerPct(Number.isFinite(v) ? Math.max(0, Math.min(90, v)) : 0);
              },
              style: {
                width: 64, marginLeft: 4, padding: '2px 6px',
                background: '#141414', color: '#eee',
                border: '1px solid #444', borderRadius: 4,
              },
            }),
            h('span', { style: { fontSize: 12, marginLeft: 4, opacity: 0.7 } }, '%')
          ),
          h('div', { style: { fontSize: 11, color: '#faad14', marginBottom: 14 } },
            'Runner: ' + fmtAmt(runnerAmt) + (base ? ' ' + base : '') + ' (~' + fmtUsd(runnerUsd) + ')' +
            ' · TPs will cover ' + (100 - runnerPct).toFixed(0) + '%'
          ),
          h('div', { style: { textAlign: 'right' } },
            h(Button, {
              size: 'small', style: { marginRight: 8 },
              disabled: runnerBusy,
              onClick: () => setRunnerFor(null),
            }, 'Cancel'),
            h(Button, {
              size: 'small', type: 'primary',
              loading: runnerBusy,
              onClick: async () => {
                setRunnerBusy(true);
                try { await applyRunner(r, runnerPct); } finally {
                  setRunnerBusy(false);
                  setRunnerFor(null);
                }
              },
            }, 'Update TPs')
          )
        )
      );
    })()
  );
};

return Component;
