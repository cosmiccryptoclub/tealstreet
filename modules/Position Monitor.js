// Position Monitor — Tealstreet custom module, written for Module API 7.0.6.
// Reads every connected account at once. The account strip at the top shows
// each account's health and switches the cards and table between all
// accounts and one.
const { antd, hooks, utils, components, constants } = api;
const { useMemo, useState, useEffect, useRef } = React;
const h = React.createElement;
const { Table, Tag, Card, Row, Col, Statistic, Space, Button } = antd;
const { ColoredNumber } = components;
const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;
const HEDGED = (constants.PositionMode && constants.PositionMode.Hedged) || 'hedged';

const FUNDING_PAYMENTS_PER_DAY = 3;
const REFRESH_SECS   = 2;    // other accounts are read synchronously, so re-render this often
const TWAP_SLICES    = 10;   // limit orders a TWAP trim is split into
const ACCOUNT_COLORS = ['#0ba7da', '#b37feb', '#13c2c2', '#fadb14', '#eb2f96', '#a0d911'];

// Exchange logos come from Tealstreet's own components.ExchangeIcon. A logo
// that fails to render must not take the dashboard down, so each one sits in
// this small error boundary (none if the runtime has no class components).
const IconGuard = typeof React.Component === 'function' ? class extends React.Component {
  constructor(props) { super(props); this.state = { bad: false }; }
  static getDerivedStateFromError() { return { bad: true }; }
  componentDidCatch() {}
  render() { return this.state.bad ? null : this.props.children; }
} : null;

// ── ALERTS & FLAGS ───────────────────────────────────────────
const ALERT_LIQ_WARN_PCT   = 15;  // liq closer than this % of price → orange
const ALERT_LIQ_DANGER_PCT = 8;   // liq closer than this → red + toast
const ALERT_NO_SL_MIN      = 15;  // minutes a position may sit without an SL before a toast
const ALERT_TOTAL_RISK_PCT = 15;  // one account's total risk above this % of it → toast
const ALERT_COOLDOWN_MIN   = 10;  // minimum minutes between repeats of the same alert
const STALE_POS_MIN        = 60;  // age with no SL and no TP → stale flag
const FLAG_RISK_PCT        = 5;   // one position risking more than this % of its account → flag
const FLAG_PROFIT_PCT      = 10;  // one position up more than this % of its account → flag (trim?)
const TRACK_PRUNE_MIN      = 10;  // minutes a tracked position may be missing before its record is dropped
const TRACK_EXPIRY_DAYS    = 30;  // records of accounts with nothing open are kept this long, then garbage-collected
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

// NOTE ON MISSING DATA (probed 22/08/2026 on API 2.1.0; the 7.0.6 Position
// type still carries only `lastUpdate`)
// The position object carries no `info` (it is absent, not empty) and
// getHistoricalPosition returns null, so two things are not obtainable and
// are not displayed:
//   • accrued funding per position — no field exists anywhere
//   • the real entry time — the only timestamp is `lastUpdate`, which is
//     "a moment ago" on every refresh; orders only carry lastUpdate too
// Projected funding still works (it comes from ticker.fundingRate), and
// position age is tracked by this module from when it first sees a
// position — accurate for anything opened while the module is running.

// ── SIZING (Module API 7.0.6) ────────────────────────────────
// position.contracts is always BASE coin; order amounts are the venue's
// NATIVE contracts. The old `extra.contractsNative || contracts` fallback
// could send base as native on a market whose contract size isn't 1, so
// native size follows the API reference recipe, and an unknown size refuses
// the action instead of guessing.
const finite = (v) => (typeof v === 'number' && Number.isFinite(v) ? v : null);

const nativeSizeOf = (pos, market) => {
  if (!pos || !market) return NaN;
  const source = market.isInverse ? pos.notional : pos.contracts;
  const sizes = [
    Math.abs(source) / (market.contractSize || 1),
    Math.abs(pos.extra?.contractsNative ?? NaN),
  ].filter(Number.isFinite);
  // the venue's own figure can be stale, so take the larger
  return sizes.length ? Math.max.apply(null, sizes) : NaN;
};

// native order amount → base coin (an inverse contract is worth USD, not coin)
const nativeToBase = (amt, price, market) => {
  if (!market || !Number.isFinite(amt)) return NaN;
  const cs = market.contractSize || 1;
  if (market.isInverse) return price > 0 ? (amt * cs) / price : NaN;
  return amt * cs;
};

// what is still resting on an order, in native contracts
const orderLeft = (o) => {
  const n = finite(o.extra?.remainingNative);
  if (n != null) return n;
  const r = finite(o.remaining);
  if (r != null) return r;
  return Math.max(0, (o.amount || 0) - (o.filled || 0));
};

const isStopOrder = (o) => o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss;
// a stop that can only close — an opening stop for the other side isn't protection
const isProtectiveStop = (o) => isStopOrder(o) && !(o.reduceOnly === false && o.close !== true);
// In hedged mode a close-side order that is NOT reduce-only opens the other
// side, so it isn't a take-profit. One-way accounts keep every close-side order.
const isCloseOrder = (o, hedged) =>
  !isStopOrder(o) && !(hedged && o.reduceOnly === false && o.close !== true);

const closeSideOf = (side) => (side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy);
const where = (r) => r.symbol + ' on ' + r.account;

// the position as the exchange reports it right now (a table row can be a tick old)
const freshPosition = (r) => {
  let list = [];
  try { list = api.exchange.getPositions({ symbol: r.symbol, account: r.account }) || []; }
  catch (e) { list = []; }
  const pos = list.find((p) => p.side === r.side);
  return pos && pos.contracts ? pos : null;
};

const openOrdersOf = (r) => {
  try { return api.exchange.getOrders({ symbol: r.symbol, account: r.account, status: 'open' }) || []; }
  catch (e) { return []; }
};

// Size and price a full-position stop BEFORE any old stop is cancelled
// (Module API 4.1.0). It throws on an unknown or off-lot size, so a refusal
// leaves the existing stop in place.
const prepareStop = (pos, price, market, account) => {
  if (!market) throw new Error('market data not loaded for ' + pos.symbol + ' — stop left unchanged');
  if (typeof utils.preparePositionStopLoss === 'function') {
    const exName = pos.exchangeName ||
      (typeof utils.getExchangeNameFromAccountName === 'function'
        ? utils.getExchangeNameFromAccountName(account) : undefined);
    return utils.preparePositionStopLoss(pos, price, market, exName);
  }
  const step   = market.precision?.amount || 0;
  const amount = nativeSizeOf(pos, market);
  if (!Number.isFinite(amount) || amount <= 0 || amount < step) {
    throw new Error('position size unknown — stop left unchanged');
  }
  const tick = market.precision?.price || 0;
  return {
    amount: step ? utils.math.adjust(amount, step) : amount,
    price:  tick ? utils.math.adjust(price, tick) : price,
  };
};

// cancel this side's stops and place one full-position stop at `price`
const replaceStop = async (r, pos, price) => {
  const market    = utils.getMarket(r.symbol, r.account);
  const prep      = prepareStop(pos, price, market, r.account);
  const closeSide = closeSideOf(r.side);
  const oldStops  = openOrdersOf(r).filter((o) => isProtectiveStop(o) && o.side === closeSide);
  if (oldStops.length > 0) await api.orders.cancelOrders(r.account, oldStops);
  try {
    await api.orders.placeStopLossOrder(r.symbol, r.account, closeSide, {
      type: OrderType.StopLoss,
      amount: prep.amount,
      price: prep.price,
      triggerType: OrderStopTriggerType.MarkPrice,
    });
  } catch (e) {
    if (oldStops.length > 0) {
      throw new Error((e?.message || e) + ' — the old stop was already cancelled, so ' +
        where(r) + ' has NO stop now');
    }
    throw e;
  }
  return prep;
};

// re-place this side's stop at the same trigger price, sized to the full position
const resizeSL = async (r, sl) => {
  try {
    const pos = freshPosition(r);
    if (!pos) { api.toast.error('Position no longer open: ' + where(r)); return; }
    const prep = await replaceStop(r, pos, sl.price);
    api.toast.success(where(r) + ': SL resized to the full position @ ' + utils.formatNumber(prep.price));
  } catch (e) {
    api.toast.error('SL resize failed: ' + (e?.message || e));
  }
};

// close a percentage of the position, reduce-only. Market pays taker on the
// whole clip; chase and TWAP work the book with limit orders instead, which
// is cheaper but not instant.
const trimPosition = async (r, pct, method, twapMins) => {
  const { orders, toast } = api;
  const pos = freshPosition(r);
  if (!pos) { toast.error('Position no longer open: ' + where(r)); return; }

  const market    = utils.getMarket(r.symbol, r.account);
  const posNative = nativeSizeOf(pos, market);
  if (!(posNative > 0)) { toast.error('Position size unknown on ' + where(r) + ' — nothing sent'); return; }
  const amtStep = market.precision?.amount || 0;
  const minAmt  = market.limits?.amount?.min || 0;

  let amount = amtStep > 0
    ? utils.math.adjust(Math.floor((posNative * pct / 100) / amtStep + 1e-9) * amtStep, amtStep)
    : posNative * pct / 100;
  if (amount <= 0 || (minAmt && amount < minAmt)) {
    toast.error('Trim size is below the exchange minimum');
    return;
  }
  if (amount > posNative) amount = posNative;

  const closeSide = closeSideOf(r.side);
  const label = pct + '% of ' + where(r) + ' (' + utils.formatNumber(amount) + ')';

  if (method === 'chase') {
    await orders.chaseOrder(r.account,
      { symbol: r.symbol, side: closeSide, size: amount },
      { size: amount, reduce: true });
    toast.success('Chasing close on ' + label);
    return;
  }
  if (method === 'twap') {
    const mins = Math.max(1, Math.min(240, Math.round(twapMins) || 10));
    await orders.placeTWAPOrder(r.symbol, r.account, closeSide, {
      size: amount,
      duration: mins,   // MINUTES in Module API 7.0.6 — older builds took seconds
      ordersCount: TWAP_SLICES,
      reduceOnly: true,
      useLimitOrders: true,
      randomnessPercentage: 10,
    });
    toast.success('TWAP closing ' + label + ' over ' + mins + 'm');
    return;
  }
  await orders.placeMarketOrder(r.symbol, r.account, closeSide, { amount, reduceOnly: true });
  toast.success('Trimmed ' + label);
};

// place (or move) the stop a given % away from the AVERAGE ENTRY price.
// offPct is signed and side-aware: 0 = breakeven, negative = that far against
// you (a real stop), positive = beyond entry in your favour (locks profit).
const setStopFromEntry = async (r, offPct) => {
  const { toast } = api;
  const pos = freshPosition(r);
  if (!pos) { toast.error('Position no longer open: ' + where(r)); return; }
  if (!pos.entryPrice) { toast.error('No entry price on ' + where(r)); return; }

  const market = utils.getMarket(r.symbol, r.account);
  const tick   = market?.precision?.price || 0;
  const isLong = r.side === PositionSide.Long;
  const raw    = pos.entryPrice * (1 + (offPct / 100) * (isLong ? 1 : -1));
  const price  = tick ? utils.math.adjust(raw, tick) : raw;

  const ticker = utils.getTicker(r.symbol, r.account);
  const mark   = ticker?.mark || ticker?.last;
  if (mark && (isLong ? price >= mark : price <= mark)) {
    toast.error('Price is already past that level — the stop would trigger instantly');
    return;
  }

  const prep = await replaceStop(r, pos, price);
  toast.success(where(r) + ': SL at ' + utils.formatNumber(prep.price) + ' — ' +
    // negative = against the position: below entry on a long, above it on a short
    (offPct === 0 ? 'breakeven' : Math.abs(offPct) + '% ' + ((offPct < 0) === isLong ? 'below' : 'above') + ' entry'));
};

// scale all TP orders down proportionally so their total covers
// (100 - runnerPct)% of the position, leaving a runner to ride
const applyRunner = async (r, runnerPct) => {
  const { orders, toast } = api;
  try {
    const pos = freshPosition(r);
    if (!pos) { toast.error('Position no longer open: ' + where(r)); return; }
    const market    = utils.getMarket(r.symbol, r.account);
    const posNative = nativeSizeOf(pos, market);
    if (!(posNative > 0)) { toast.error('Position size unknown on ' + where(r) + ' — TPs left unchanged'); return; }

    const step   = market.precision?.amount || 0;
    const minAmt = market.limits?.amount?.min || 0;

    const closeSide = closeSideOf(r.side);
    const hedged    = pos.positionMode === HEDGED;
    const tps = openOrdersOf(r).filter((o) => o.side === closeSide && isCloseOrder(o, hedged));
    const current = tps.reduce((s, o) => s + orderLeft(o), 0);
    if (current <= 0) { toast.error('No TP orders found on ' + where(r)); return; }

    const target = posNative * (1 - runnerPct / 100);
    if (target <= 0) { toast.error('Runner % too large'); return; }
    if (current <= target + (step || 0) / 2) { toast.error('TPs already at or below target coverage'); return; }
    const scale = target / current;

    let kept = 0;
    for (const o of tps) {
      const cur = orderLeft(o);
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
      where(r) + ': TPs now cover ' + coverPct.toFixed(1) + '% — runner ' +
      utils.formatNumber(runnerAmt) + ' left to ride'
    );
  } catch (e) {
    api.toast.error('Runner update failed: ' + (e?.message || e));
  }
};

const Component = () => {
  const [activeAccount] = hooks.useActiveAccount();
  const [activeSymbol]  = hooks.useActiveSymbol();
  // a hook's presence never changes between renders, so this conditional call is safe
  const hookAccounts = typeof hooks.useActiveAccounts === 'function' ? hooks.useActiveAccounts() : null;

  // Accounts other than the active one are read with the synchronous exchange
  // getters, which don't trigger renders, so re-render on a timer as well
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => (n + 1) % 1000000), REFRESH_SECS * 1000);
    return () => clearInterval(id);
  }, []);

  // what the cards and the table cover: 'all' or one account name
  const [scope, setScope] = useState('all');

  // runner popup state
  const [runnerFor, setRunnerFor]   = useState(null);   // position row the popup targets
  const [runnerPct, setRunnerPct]   = useState(5);
  const [runnerBusy, setRunnerBusy] = useState(false);

  // position-actions popup — holds the row KEY so the numbers stay live
  const [actionKey, setActionKey]     = useState(null);
  const [trimPct, setTrimPct]         = useState(25);
  const [trimMethod, setTrimMethod]   = useState('chase');   // market | chase | twap
  const [twapMins, setTwapMins]       = useState(10);
  const [stopOff, setStopOff]         = useState(-1);        // % from entry, signed
  const [actionBusy, setActionBusy]   = useState(false);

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

  // ── ACCOUNTS, POSITIONS, ORDERS, BALANCES ────────────────────
  // Depending on the build the hooks may cover only the active account, so
  // every connected account is also read directly and duplicates dropped.
  const hookPositions = hooks.usePositions({ includeMultipleAccounts: true }) || [];
  const hookOrders    = hooks.useOrders({ status: 'open' }) || [];
  const activeBalance = hooks.useBalance(activeAccount);

  const accounts = [];
  const addAccount = (a) => { if (a && typeof a === 'string' && accounts.indexOf(a) === -1) accounts.push(a); };
  (Array.isArray(hookAccounts) ? hookAccounts : []).forEach(addAccount);
  addAccount(activeAccount);
  hookPositions.forEach((p) => addAccount(p && p.account));
  const multi     = accounts.length > 1;
  const acctColor = (acc) => ACCOUNT_COLORS[Math.max(0, accounts.indexOf(acc)) % ACCOUNT_COLORS.length];
  const keyOf     = (p) => p.account + '|' + p.symbol + '|' + p.side;

  // exchange behind an account name ("blofin-perps" → "blofin"); a position's
  // exchangeName is the fallback. Called only at render time, after allPositions.
  const exchangeByAcct = {};
  const exchangeOf = (acc) => {
    if (acc in exchangeByAcct) return exchangeByAcct[acc];
    let ex = null;
    try {
      if (typeof utils.getExchangeNameFromAccountName === 'function') ex = utils.getExchangeNameFromAccountName(acc);
    } catch (e) { ex = null; }
    if (!ex || typeof ex !== 'string') {
      const p = allPositions.find((x) => x.account === acc && typeof x.exchangeName === 'string' && x.exchangeName);
      ex = p ? p.exchangeName : null;
    }
    exchangeByAcct[acc] = ex || null;
    return exchangeByAcct[acc];
  };
  // small: 12 px (row tags), otherwise 14 px; the size is forced by the pm-exicon CSS below
  const exIcon = (acc, small) => {
    const ex = exchangeOf(acc);
    if (!ex || !components || !components.ExchangeIcon) return null;
    const icon = h(components.ExchangeIcon, { exchange: ex });
    return h('span', {
      key: 'exi-' + acc,
      className: small ? 'pm-exicon pm-exicon-s' : 'pm-exicon',
      title: ex,
      style: { display: 'inline-flex', alignItems: 'center', lineHeight: 0, flex: '0 0 auto', verticalAlign: 'middle' },
    }, IconGuard ? h(IconGuard, null, icon) : icon);
  };

  const allPositions = [];
  (() => {
    const seen = {};
    const add = (p, fallbackAcct) => {
      if (!p || !p.symbol || !(Math.abs(p.contracts) > 0)) return;
      const account = p.account || fallbackAcct;
      const k = account + '|' + p.symbol + '|' + p.side;
      if (seen[k]) return;
      seen[k] = true;
      allPositions.push(p.account === account && p.ticker ? p
        : Object.assign({}, p, { account, ticker: p.ticker || utils.getTicker(p.symbol, account) }));
    };
    hookPositions.forEach((p) => add(p, activeAccount));
    accounts.forEach((acc) => {
      let list = [];
      try { list = api.exchange.getPositions({ account: acc }) || []; } catch (e) { list = []; }
      list.forEach((p) => add(p, acc));
    });
  })();

  const openOrders = [];
  (() => {
    const seen = {};
    const add = (o, fallbackAcct) => {
      if (!o || !o.symbol) return;
      const account = o.account || fallbackAcct;
      const k = account + '|' + (o.id != null ? o.id : [o.symbol, o.side, o.type, o.price, o.amount].join('/'));
      if (seen[k]) return;
      seen[k] = true;
      openOrders.push(o.account === account ? o : Object.assign({}, o, { account }));
    };
    hookOrders.forEach((o) => add(o, activeAccount));
    accounts.forEach((acc) => {
      let list = [];
      try { list = api.exchange.getOrders({ account: acc, status: 'open' }) || []; } catch (e) { list = []; }
      list.forEach((o) => add(o, acc));
    });
  })();

  // symbols an account holds in hedged mode (decides what counts as a TP)
  const hedgedSym = {};
  allPositions.forEach((p) => { if (p.positionMode === HEDGED) hedgedSym[p.account + '|' + p.symbol] = true; });

  // stops and take-profits per account|symbol|side
  const slMap          = {};   // the tightest protective stop
  const slTotalMap     = {};   // every protective stop summed, native — for the size-mismatch check
  const closeOrdersMap = {};   // resting take-profits: native + base amount, notional, count
  openOrders.forEach((o) => {
    const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
    const key = o.account + '|' + o.symbol + '|' + posSide;
    if (isStopOrder(o)) {
      if (!isProtectiveStop(o)) return;
      const cur = slMap[key];
      if (!cur || (posSide === PositionSide.Long ? o.price > cur.price : o.price < cur.price)) slMap[key] = o;
      slTotalMap[key] = (slTotalMap[key] || 0) + (o.amount || 0);
      return;
    }
    if (!isCloseOrder(o, !!hedgedSym[o.account + '|' + o.symbol])) return;
    const left = orderLeft(o);
    if (!(left > 0)) return;
    const base = nativeToBase(left, o.price, utils.getMarket(o.symbol, o.account));
    const co = closeOrdersMap[key] || (closeOrdersMap[key] = { native: 0, amount: 0, notional: 0, count: 0 });
    co.native += left;
    co.count  += 1;
    if (Number.isFinite(base) && o.price > 0) { co.amount += base; co.notional += base * o.price; }
  });

  const privacy     = hooks.usePrivacyMode();
  const privacyMode = privacy('') === '****';
  const MASK        = '****';
  const fmtUsd = (v) => privacy(utils.formatCurrency(v));
  const fmtAmt = (v) => privacy(utils.formatNumber(v));
  // account-relative percentages on rows are masked too: combined with a
  // position size visible elsewhere they would give away the account balance
  const fmtAcctPct = (v, dp) => (v == null || !Number.isFinite(v) ? '—' : privacy(v.toFixed(dp == null ? 1 : dp) + '%'));
  // card-level percentages (unmasked, as before); — when unknown
  const pctTxt = (v, dp) => (v == null || !Number.isFinite(v) ? '—' : v.toFixed(dp == null ? 1 : dp) + '%');

  // armed state written by the automation hotkeys (their storage atoms) — read
  // fresh each render so the indicators stay live. Storage became
  // owner-scoped in Module API 6.1.3, so more than one key can match: the
  // newest arm per position wins.
  const readArmed = (needle) => {
    const out = {};
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (!k || k.indexOf(needle) === -1) continue;
        const v = JSON.parse(localStorage.getItem(k));
        if (!v || typeof v !== 'object') continue;
        Object.keys(v).forEach((pk) => {
          const e = v[pk];
          if (!e || typeof e !== 'object') return;
          if (!out[pk] || (e.armedAt || 0) > (out[pk].armedAt || 0)) out[pk] = e;
        });
      }
    } catch (e) { /* storage unavailable — no indicator */ }
    return out;
  };
  const autoBeArmed = readArmed('auto-be-armed-v1');   // Auto Breakeven hotkey
  const trailArmed  = readArmed('trail-sl-armed-v1');  // Trailing SL hotkey

  // Balances: since Module API 5.0.0 an unknown field is NaN. It is held as
  // null here and shown as —, never as zero.
  const balances = {};
  accounts.forEach((acc) => {
    let b = null;
    try { b = acc === activeAccount && activeBalance ? activeBalance : api.exchange.getBalance(acc); }
    catch (e) { b = null; }
    balances[acc] = { total: finite(b?.total), free: finite(b?.free), used: finite(b?.used), upnl: finite(b?.upnl) };
  });
  const balOf = (acc) => { const b = balances[acc]; return b && b.total > 0 ? b.total : null; };
  const pctOf = (v, base) => (base > 0 && Number.isFinite(v) ? (v / base) * 100 : null);

  // scope: an account that disappears falls back to all
  const scopeAll   = scope === 'all' || accounts.indexOf(scope) === -1;
  const inScope    = (acc) => scopeAll || acc === scope;
  const scopeAccts = accounts.filter(inScope);
  const positions  = allPositions.filter((p) => inScope(p.account));
  const sumKnown   = (field) => {
    let s = 0, n = 0;
    scopeAccts.forEach((a) => { const v = balances[a] && balances[a][field]; if (v != null) { s += v; n += 1; } });
    return n ? s : null;
  };
  // totals cover the accounts that report a balance; the Balance card names any left out
  const missingBal    = scopeAccts.filter((a) => balOf(a) == null);
  const accountBal    = scopeAccts.reduce((s, a) => s + (balOf(a) || 0), 0) || null;
  const marginUsed    = sumKnown('used');
  const marginFree    = sumKnown('free');
  const marginUtilPct = pctOf(marginUsed, accountBal);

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
  const posNativeOf = (p) => nativeSizeOf(p, utils.getMarket(p.symbol, p.account));
  // TP coverage, % of the position (native vs native); null = size unknown
  const covOf   = (p) => {
    const co = closeOrdersMap[keyOf(p)];
    if (!co) return 0;
    const n = posNativeOf(p);
    return n > 0 ? (co.native / n) * 100 : null;
  };
  const riskOf  = (p) => { const r = slRiskUsd(p, slMap[keyOf(p)]); return r == null ? Number.MAX_VALUE : r; };
  const totalOf = (p) => (p.realizedPnl || 0) + (p.unrealizedPnl || 0);

  // PnL banked if every TP fills (vs entry) — derivable from the aggregates
  const tpPnlOf = (p) => {
    const co = closeOrdersMap[keyOf(p)];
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
    allPositions.forEach((p) => {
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
    // An account counts as loaded only while it shows at least one position;
    // its missing records go once they have been gone for TRACK_PRUNE_MIN.
    // Records of any other account (renamed, removed, or with nothing open)
    // are kept only while they carry history and are under TRACK_EXPIRY_DAYS old.
    const loadedAcct = {};
    allPositions.forEach((p) => { loadedAcct[p.account] = true; });
    Object.keys(t).forEach((k) => {
      if (live[k]) return;
      const rec = t[k];
      if (!rec || typeof rec !== 'object') { delete t[k]; changed = true; return; }

      const acc = k.split('|').slice(0, -2).join('|');
      if (loadedAcct[acc]) {
        if (!rec.last) { rec.last = now; changed = true; return; }
        if (now - rec.last < TRACK_PRUNE_MIN * 60000) return;
        delete t[k];
        changed = true;
        return;
      }

      const stamp = rec.last || rec.seen || 0;
      if (rec.peak == null || now - stamp > TRACK_EXPIRY_DAYS * 86400000) {
        delete t[k];
        changed = true;
      }
    });
    if (changed) persistTrack();
  });

  const trackOf = (p) => track.current[`${p.account}|${p.symbol}|${p.side}`] || null;

  // an arm older than the position's first sighting was left behind by an
  // earlier position on the same key — don't show it as protecting this one
  const armedFor = (map, p) => {
    const a = map[keyOf(p)];
    if (!a) return null;
    const rec = trackOf(p);
    return a.armedAt && rec && rec.seen && a.armedAt < rec.seen - 60000 ? null : a;
  };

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
    const sl = slMap[keyOf(p)];
    const co = closeOrdersMap[keyOf(p)];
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
    const market    = utils.getMarket(p.symbol, p.account);
    const posNative = nativeSizeOf(p, market);
    const slTotal   = slTotalMap[keyOf(p)] || 0;
    if (!(posNative > 0) || !(slTotal > 0)) return null;
    const step = market?.precision?.amount || 0;
    const tol  = Math.max(step * 0.5, posNative * 0.001);
    if (Math.abs(slTotal - posNative) <= tol) return null;
    return { coverPct: (slTotal / posNative) * 100 };
  };

  // worst case (SL fills) still leaves the trade net-positive:
  // realised profit already covers the loss between entry and SL
  const isRiskFree = (p) => {
    const risk = slRiskUsd(p, slMap[keyOf(p)]);
    if (risk == null) return false;
    return (p.realizedPnl || 0) >= risk;
  };

  // everything on a position that warrants a look, weighted by urgency.
  // Drives the ⚠ badge, the Needs-action filter and the Action sort.
  const actionFlags = (p) => {
    const out = [];
    const sl  = slMap[keyOf(p)];
    const co  = closeOrdersMap[keyOf(p)];
    const li  = liqInfo(p);
    const risk    = slRiskUsd(p, sl);
    // percentages are of the position's OWN account
    const bal     = balOf(p.account);
    const riskPct = risk != null && risk > 0 ? pctOf(risk, bal) : null;
    const pnlPct  = pctOf(p.unrealizedPnl || 0, bal);
    const covPct  = covOf(p);

    if (!sl)                     out.push({ w: 3, text: 'No stop loss' });
    if (li && li.danger)         out.push({ w: 3, text: 'Liquidation only ' + li.distPct.toFixed(1) + '% away' });
    const mm = slMismatch(p);
    if (mm)                      out.push({ w: 2, text: 'SL covers ' + mm.coverPct.toFixed(0) + '% of the position' });
    if (riskPct != null && riskPct > FLAG_RISK_PCT) out.push({ w: 2, text: 'Risking ' + riskPct.toFixed(1) + '% of the account (limit ' + FLAG_RISK_PCT + '%)' });
    if (covPct != null && covPct > 100.5)           out.push({ w: 2, text: 'Take-profits exceed the position size' });
    if (pnlPct != null && pnlPct > FLAG_PROFIT_PCT) out.push({ w: 1, text: 'Up ' + pnlPct.toFixed(1) + '% of the account — consider trimming to bank some' });
    if (!co || co.native <= 0)   out.push({ w: 1, text: 'No take-profit orders' });
    const op = openInfo(p);
    if (op && Date.now() - op.ms > STALE_POS_MIN * 60000 && !sl && (!co || co.native <= 0)) {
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
      test: (p) => !slMap[keyOf(p)] },
    { key: 'noTP',      label: 'No TP',       tip: 'Positions without any take-profit orders',
      test: (p) => { const co = closeOrdersMap[keyOf(p)]; return !co || co.native <= 0; } },
    { key: 'lowTP',     label: 'TP < 30%',    tip: 'TP coverage below 30% of the position size',
      test: (p) => (covOf(p) || 0) < 30 },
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
        const co = closeOrdersMap[keyOf(p)];
        return !slMap[keyOf(p)] && (!co || co.native <= 0);
      } },
  ];
  const activeFilters  = filterDefs.filter((f) => filters[f.key]);
  const shownPositions = activeFilters.length
    ? positions.filter((p) => activeFilters.every((f) => f.test(p)))
    : positions;

  // "Action needed" and "Account" have no column of their own, so they are
  // sorted here; antd leaves the row order alone when no column carries a sortOrder
  const tablePositions = sort.key === 'action'
    ? shownPositions.slice().sort((a, b) => (sort.dir === 'desc'
        ? actionScore(b) - actionScore(a)
        : actionScore(a) - actionScore(b)))
    : sort.key === 'account'
      ? shownPositions.slice().sort((a, b) => {
          const d = accounts.indexOf(a.account) - accounts.indexOf(b.account);
          return sort.dir === 'desc' ? d : -d;
        })
      : shownPositions;

  // book stats for a set of positions against a balance (null = unknown)
  const statsFor = (list, bal) => {
    let totalPnl = 0, totalNotional = 0, totalRisk = 0, lockedProfit = 0;
    let noSlCount = 0, noTpCount = 0, fundingDaily = 0, longCount = 0;
    let bestTotal = 0, longNot = 0, shortNot = 0, topNot = 0, topSym = '', topAcct = '';
    list.forEach((p) => {
      totalPnl      += p.unrealizedPnl || 0;
      totalNotional += p.notional || 0;
      if (p.side === PositionSide.Long) { longNot += p.notional || 0; longCount += 1; }
      else shortNot += p.notional || 0;
      if ((p.notional || 0) > topNot) { topNot = p.notional || 0; topSym = p.symbol; topAcct = p.account; }
      const risk = slRiskUsd(p, slMap[keyOf(p)]);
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
      count: list.length, longCount,
      totalPnl, totalNotional, totalRisk, lockedProfit, worstNet, bestTotal,
      noSlCount, noTpCount, fundingDaily,
      longNot, shortNot, topNot, topSym, topAcct,
      longPct:          totalNotional > 0 ? (longNot / totalNotional) * 100 : 0,
      topPct:           totalNotional > 0 ? (topNot / totalNotional) * 100 : 0,
      bookRR:           totalRisk - lockedProfit > 0 && bestTotal > 0 ? bestTotal / (totalRisk - lockedProfit) : null,
      totalPnlPct:      pctOf(totalPnl, bal),
      totalNotionalPct: pctOf(totalNotional, bal),
      totalRiskPct:     pctOf(totalRisk, bal),
      bestTotalPct:     pctOf(bestTotal, bal),
      fundingDailyPct:  pctOf(fundingDaily, bal),
    };
  };
  const acctStats = {};
  accounts.forEach((acc) => {
    acctStats[acc] = statsFor(allPositions.filter((p) => p.account === acc), balOf(acc));
  });
  // an account holding positions in scope but reporting no balance would
  // inflate every percentage, so they show — until it loads
  const pctBlocked = missingBal.some((a) => positions.some((p) => p.account === a));
  const stats = statsFor(positions, pctBlocked ? null : accountBal);

  // Day / week PnL — each account's equity is snapshotted on the first render
  // of each local day and each week (Monday start). Kept per account: the old
  // single snapshot mixed balances whenever the active account changed.
  const eqRef = useRef(null);
  if (eqRef.current == null) {
    try { eqRef.current = JSON.parse(localStorage.getItem('pm-equity-v2') || 'null') || {}; }
    catch (e) { eqRef.current = {}; }
  }
  const periods = {};
  (() => {
    const now   = new Date();
    const today = now.toLocaleDateString('en-CA');
    const mon   = new Date(now);
    mon.setDate(now.getDate() - ((now.getDay() + 6) % 7));
    const weekOf = mon.toLocaleDateString('en-CA');
    let changed = false;
    accounts.forEach((acc) => {
      const bal = balOf(acc);
      const rec = eqRef.current[acc] || {};
      if (bal != null) {
        if (rec.date !== today)  { rec.date = today;  rec.day = bal;    changed = true; }
        if (rec.week !== weekOf) { rec.week = weekOf; rec.weekEq = bal; changed = true; }
        eqRef.current[acc] = rec;
      }
      const dayStart  = rec.date === today  && rec.day > 0    ? rec.day    : null;
      const weekStart = rec.week === weekOf && rec.weekEq > 0 ? rec.weekEq : null;
      periods[acc] = {
        dayStart, weekStart,
        dayPnl:  dayStart  != null && bal != null ? bal - dayStart  : null,
        weekPnl: weekStart != null && bal != null ? bal - weekStart : null,
      };
    });
    if (changed) {
      try { localStorage.setItem('pm-equity-v2', JSON.stringify(eqRef.current)); } catch (e) { /* storage unavailable */ }
    }
  })();
  const sumPeriod = (pnlField, startField) => {
    let pnl = 0, start = 0, n = 0;
    scopeAccts.forEach((a) => {
      const p = periods[a];
      if (p && p[pnlField] != null) { pnl += p[pnlField]; start += p[startField]; n += 1; }
    });
    return n ? { pnl, start } : { pnl: null, start: null };
  };
  const dayAgg    = sumPeriod('dayPnl', 'dayStart');
  const weekAgg   = sumPeriod('weekPnl', 'weekStart');
  const dayPnl    = dayAgg.pnl,  dayStart  = dayAgg.start;
  const weekPnl   = weekAgg.pnl, weekStart = weekAgg.start;

  // alert toasts with per-alert cooldowns — every account, whatever the scope
  const alertLast = useRef({});
  useEffect(() => {
    const now = Date.now();
    const fire = (key, msg) => {
      if (alertLast.current[key] && now - alertLast.current[key] < ALERT_COOLDOWN_MIN * 60000) return;
      alertLast.current[key] = now;
      api.toast.warning(msg);
    };
    const tagOf = (acc) => (multi ? '[' + acc + '] ' : '');
    allPositions.forEach((p) => {
      const key = keyOf(p);
      const li = liqInfo(p);
      if (li && li.danger) fire('liq-' + key, '⚠ ' + tagOf(p.account) + p.symbol + ' liquidation only ' + li.distPct.toFixed(1) + '% away');
      if (!slMap[key]) {
        const o = openInfo(p);
        if (o && now - o.ms > ALERT_NO_SL_MIN * 60000) {
          fire('nosl-' + key, '⚠ ' + tagOf(p.account) + p.symbol + ' has no stop loss (' + fmtAge(now - o.ms) + ' old)');
        }
      }
    });
    accounts.forEach((acc) => {
      const pct = acctStats[acc] && acctStats[acc].totalRiskPct;
      if (pct != null && pct > ALERT_TOTAL_RISK_PCT) {
        fire('totalrisk-' + acc, '⚠ ' + tagOf(acc) + 'Total risk is ' + pct.toFixed(1) + '% of the account');
      }
    });
  });

  const columns = [
    {
      title: h('span', { title: 'Side, account (when more than one is connected), ticker (click to switch the chart — and the active account, if the row is on another one), funding rate and daily cost, and position age. A red ⚠ badge counts the things needing attention — hover it for the list. The API exposes no entry time, so "seen" = when this module first saw the position; it is accurate for anything opened while the module runs. Sorts by that time. Caret compacts the row. The row matching the charted symbol on the active account is highlighted.' }, 'Position ▸ seen'),
      key: 'position',
      sorter: (a, b) => openedOf(a) - openedOf(b),
      sortOrder: sortOrderFor('position'),
      render: (_, r) => {
        const caret = h('span', {
          style: { cursor: 'pointer', opacity: 0.6, fontSize: 10, marginRight: 5, userSelect: 'none' },
          title: isCompact(r) ? 'Expand' : 'Compact',
          onClick: () => toggleCompact(r),
        }, isCompact(r) ? '▸' : '▾');
        const otherAcct = r.account !== activeAccount;
        const symEl = h('strong', {
          style: { fontSize: 12, cursor: 'pointer', textDecoration: 'underline dotted' },
          title: 'Switch chart to ' + r.symbol +
                 (otherAcct ? ' and make ' + r.account + ' the active account (the order form and hotkeys then act on it)' : ''),
          onClick: () => {
            try {
              // hotkeys and the order form act on the active account, so a
              // row on another account switches that too
              if (otherAcct && typeof utils.setActiveAccount === 'function') {
                utils.setActiveAccount(r.account);
                api.toast.info('Active account → ' + r.account);
              }
              utils.setActiveSymbol(r.symbol, r.account);
            } catch (e) { api.toast.error('Could not switch symbol: ' + (e?.message || e)); }
          },
        }, r.symbol);
        const sideTag = h(Tag, { color: r.side === PositionSide.Long ? 'green' : 'red', style: { margin: 0 } },
          r.side === PositionSide.Long ? 'LONG' : 'SHORT');
        const rowIcon = multi ? exIcon(r.account, true) : null;
        // see-through tag, white text; the border keeps the account's colour (same as its card)
        const acctTag = multi ? h(Tag, {
          style: {
            margin: '0 0 0 4px', fontSize: 10, lineHeight: '16px', padding: '0 4px',
            background: 'transparent', color: '#fff', borderColor: acctColor(r.account),
          },
          title: r.account + (otherAcct ? '' : ' — the active trading account'),
        }, rowIcon, rowIcon ? ' ' : null, r.account) : null;

        const flags = actionFlags(r);
        const flagBadge = flags.length > 0 ? h('span', {
          style: {
            color: '#ff4d4f', fontWeight: 600, fontSize: 11, marginLeft: 6,
            cursor: 'pointer', userSelect: 'none',
            border: '1px solid #ff4d4f', borderRadius: 4, padding: '0 4px',
          },
          title: 'Needs attention:\n• ' + flags.map((f) => f.text).join('\n• ') +
                 '\n\nClick to open position actions.',
          onClick: () => {
            setTrimPct(25);
            // a green position with no stop wants breakeven; otherwise 1% back
            setStopOff(!slMap[keyOf(r)] && (r.unrealizedPnl || 0) > 0 ? 0 : -1);
            setActionKey(rowKeyOf(r));
          },
        }, '⚠ ' + flags.length) : null;

        if (isCompact(r)) return h('div', { style: { whiteSpace: 'nowrap' } },
          caret, sideTag, acctTag, ' ', symEl, flagBadge);

        const f = fundingInfo(r);
        const paying = f && f.dailyUsd > 0;
        const dailyTiny = f && Math.abs(f.dailyUsd) < 0.005;
        const fundColor = paying ? '#fa8c16' : '#3f8600';
        const op  = openInfo(r);
        const age = op ? Date.now() - op.ms : null;
        const co = closeOrdersMap[keyOf(r)];
        const stale = age != null && age > STALE_POS_MIN * 60000 &&
          !slMap[keyOf(r)] && (!co || co.native <= 0);
        return h(Space, { direction: 'vertical', size: 2 },
          h('div', null, caret, sideTag, acctTag, flagBadge),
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
      title: h('span', { title: 'Position size in coin, notional in USD, and exposure as % of its own account\'s equity. Once a position has been trimmed, a line shows how much of its peak size is left — the peak is tracked by this module since the API exposes no position history.' }, 'Size / % Acct'),
      key: 'size',
      sorter: (a, b) => (a.notional || 0) - (b.notional || 0),
      sortOrder: sortOrderFor('size'),
      render: (_, r) => {
        const pct  = pctOf(r.notional, balOf(r.account));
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
        const pnlAcctPct     = pctOf(r.unrealizedPnl || 0, balOf(r.account));
        const risk           = slRiskUsd(r, slMap[keyOf(r)]);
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
          const co = closeOrdersMap[keyOf(r)];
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
            style: { fontSize: 11, fontWeight: 600, color: '#faad14', whiteSpace: 'nowrap' },
            title: 'This position alone is up more than ' + FLAG_PROFIT_PCT + '% of your account. ' +
                   'Trimming some now banks profit and reduces how much of the gain a reversal can take back. ' +
                   'Click the ⚠ badge on this row to trim.',
          }, '⚠ +' + fmtAcctPct(pnlAcctPct) + ' acct'),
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
        const sl     = slMap[keyOf(r)];
        const market = utils.getMarket(r.symbol, r.account);
        const tick   = market?.precision?.price || 0;

        // armed auto-BE indicator (state shared with the Auto Breakeven hotkey)
        const beArm = armedFor(autoBeArmed, r);
        const beArmLine = beArm ? h('div', { style: { fontSize: 10, color: '#faad14' } },
          '⏳ auto-BE @ ' + utils.formatNumber(utils.math.adjust(
            (r.entryPrice || 0) * (r.side === PositionSide.Long ? 1 + beArm.triggerPct / 100 : 1 - beArm.triggerPct / 100),
            tick
          )) + ' (' + beArm.triggerPct + '%)'
        ) : null;

        // armed trailing-stop indicator (state shared with the Trailing SL hotkey)
        const tr = armedFor(trailArmed, r);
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
        const riskPct  = pctOf(Math.abs(risk), balOf(r.account));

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
            style: { fontSize: 11, fontWeight: 600, color: '#ff4d4f', whiteSpace: 'nowrap' },
            title: 'A single stop-out here costs more than ' + FLAG_RISK_PCT + '% of the account. ' +
                   'Either tighten the stop or cut the position size — click the ⚠ badge on this row.',
          }, '⚠ risk ' + fmtAcctPct(riskPct)),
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
      sorter: (a, b) => (covOf(a) || 0) - (covOf(b) || 0),
      sortOrder: sortOrderFor('closeOrders'),
      render: (_, r) => {
        const co = closeOrdersMap[keyOf(r)];
        // coverage is native vs native; null when the position's native size is unknown
        const cov      = covOf(r);
        const covColor = cov == null ? '#fa8c16'
          : cov > 100.5 ? '#ff4d4f' : cov >= 99.5 ? '#3f8600' : cov > 0 ? '#fa8c16' : '#ff4d4f';
        if (isCompact(r)) {
          if (!co || co.native <= 0) return h('span', { style: { color: '#ff4d4f', fontSize: 12, whiteSpace: 'nowrap' } }, '⚠ No TP');
          return h('div', { style: { fontSize: 12, whiteSpace: 'nowrap', color: covColor } },
            (cov == null ? '?' : cov.toFixed(0)) + '% TP · ' + co.count + ' ord');
        }
        if (!co || co.native <= 0) return h('span', { style: { color: '#ff4d4f', fontSize: 12 } }, '⚠ No TP');
        const overCovered   = cov != null && cov > 100.5;
        const fullCovered   = cov != null && cov >= 99.5;
        const base          = utils.getMarket(r.symbol, r.account)?.base || '';
        return h('div', null,
          h('div', null, fmtAmt(co.amount) + (base ? ' ' + base : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            fmtUsd(co.notional) + ' · ' + co.count + ' order' + (co.count > 1 ? 's' : '')
          ),
          h('div', { style: { fontSize: 11, color: covColor } },
            cov == null ? 'coverage unknown (size not reported)' : cov.toFixed(1) + '% of position'),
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
  const ofAcct  = multi && scopeAll ? 'of all accts' : 'of acct';
  const pctAcct = multi && scopeAll ? '% all accts' : '% acct';
  const pnlColor  = (v) => (v == null ? undefined : v >= 0 ? '#3f8600' : '#cf1322');
  const signedUsd = (v) => (v == null ? '—' : (v >= 0 ? '+' : '-') + fmtUsd(Math.abs(v)));

  const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 8, marginBottom: 12 };

  // ── ACCOUNT STRIP ────────────────────────────────────────────
  // one card per connected account with its own numbers; click to show only
  // that account in the cards and the table, click again (or All) for all
  const stripLine = { fontSize: 11, marginTop: 2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' };
  const stripBox  = (selected, color) => ({
    cursor: 'pointer', borderRadius: 6, padding: '8px 10px',
    border: '1px solid ' + (selected ? color : '#303030'),
    borderLeft: '4px solid ' + color,
    background: selected ? 'rgba(255,255,255,0.05)' : undefined,
  });
  const accountCard = (acc) => {
    const s   = acctStats[acc];
    const b   = balances[acc] || {};
    const bal = balOf(acc);
    const per = periods[acc] || {};
    const selected = !scopeAll && scope === acc;
    const isActive = acc === activeAccount;
    const riskColor = s.totalRiskPct > 5 ? '#cf1322' : s.totalRiskPct > 2 ? '#fa8c16' : undefined;
    return h('div', {
      key: 'acct-' + acc,
      style: stripBox(selected, acctColor(acc)),
      onClick: () => setScope(selected ? 'all' : acc),
      title: (selected ? 'Showing only ' + acc + ' — click to show every account'
                       : 'Show only ' + acc + ' in the cards and the table') +
             (isActive ? '. This is the active trading account: the order form and the hotkeys act on it.'
                       : '. Click a ticker in the table to make this the active trading account.'),
    },
      h('div', { style: { display: 'flex', alignItems: 'center', gap: 6, marginBottom: 2 } },
        exIcon(acc),
        h('strong', { style: { fontSize: 12, color: acctColor(acc) } }, acc),
        isActive && h(Tag, { color: 'blue', style: { margin: 0, fontSize: 10, lineHeight: '16px', padding: '0 4px' } }, 'active'),
        s.noSlCount > 0 && h('span', {
          style: { marginLeft: 'auto', color: '#ff4d4f', fontSize: 11, fontWeight: 600 },
          title: s.noSlCount + ' position' + (s.noSlCount > 1 ? 's' : '') + ' without a stop loss',
        }, '⚠ ' + s.noSlCount + ' no SL')
      ),
      h('div', { style: { fontSize: 15 } }, bal == null ? '— no balance yet' : fmtUsd(bal)),
      h('div', { style: Object.assign({}, stripLine, { opacity: 0.7 }) },
        (b.free == null ? '—' : fmtUsd(b.free)) + ' free · margin ' + pctTxt(pctOf(b.used, bal), 1)),
      h('div', { style: Object.assign({}, stripLine, { color: s.count ? pnlColor(s.totalPnl) : undefined }) },
        'uPnL ' + (s.count ? signedUsd(s.totalPnl) + ' (' + pctTxt(s.totalPnlPct, 2) + ')' : '—')),
      h('div', { style: stripLine, title: 'Equity change since the first sighting today / this week (Monday start). Deposits and withdrawals count as PnL here.' },
        h('span', { style: { color: pnlColor(per.dayPnl) } }, 'today ' + signedUsd(per.dayPnl)),
        h('span', { style: { opacity: 0.5 } }, ' · '),
        h('span', { style: { color: pnlColor(per.weekPnl) } }, 'week ' + signedUsd(per.weekPnl))),
      h('div', { style: stripLine },
        s.count + ' pos' + (s.count ? ' (' + s.longCount + 'L / ' + (s.count - s.longCount) + 'S)' : '') +
        ' · exposure ' + pctTxt(s.totalNotionalPct, 0)),
      h('div', { style: Object.assign({}, stripLine, { color: riskColor }) },
        'risk ' + pctTxt(s.totalRiskPct, 2) + (s.lockedProfit > 0 ? ' · +' + fmtUsd(s.lockedProfit) + ' locked' : ''))
    );
  };
  const accountStrip = multi && h('div', {
    style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 8, marginBottom: 12 },
  },
    h('div', {
      key: 'acct-all',
      style: stripBox(scopeAll, '#888'),
      onClick: () => setScope('all'),
      title: 'Show every account in the cards and the table',
    },
      h('strong', { style: { fontSize: 12 } }, 'All accounts'),
      h('div', { style: { fontSize: 15, marginTop: 2, display: 'flex', alignItems: 'center', gap: 6 } },
        accounts.length + ' accounts',
        accounts.map((acc) => exIcon(acc))),
      h('div', { style: Object.assign({}, stripLine, { opacity: 0.7 }) }, allPositions.length + ' open positions'),
      h('div', { style: Object.assign({}, stripLine, { opacity: 0.7 }) },
        scopeAll ? 'showing all — click an account to focus it' : 'click to show all')
    ),
    accounts.map(accountCard)
  );

  return h('div', { style: { padding: 12 } },
    h('style', null,
      '@keyframes slPulse {' +
      '0% { box-shadow: 0 0 0 0 rgba(255,77,79,0.7); }' +
      '70% { box-shadow: 0 0 0 8px rgba(255,77,79,0); }' +
      '100% { box-shadow: 0 0 0 0 rgba(255,77,79,0); }' +
      '}' +
      // whatever size ExchangeIcon draws at, keep it to a text-sized logo
      '.pm-exicon img, .pm-exicon svg { width: 14px !important; height: 14px !important; display: block; }' +
      '.pm-exicon-s img, .pm-exicon-s svg { width: 12px !important; height: 12px !important; }'
    ),
    accountStrip,
    h('div', { style: gridStyle },
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Account equity including unrealised PnL' + (multi && scopeAll ? ', summed across the accounts that report a balance' : '') + '. Line below = free margin available for new positions.' },
            multi ? (scopeAll ? 'Balance · all' : 'Balance · ' + scope) : 'Balance'),
          value: privacyMode ? MASK : accountBal == null ? '—' : accountBal,
          precision: 2, prefix: privacyMode || accountBal == null ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, (marginFree == null ? '—' : fmtUsd(marginFree)) + ' free'),
        missingBal.length > 0 && h('div', {
          style: { fontSize: 11, color: '#fa8c16', marginTop: 2 },
          title: 'These accounts report no balance yet, so the totals and percentages here leave them out',
        }, '⚠ no balance: ' + missingBal.join(', '))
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
          pctTxt(stats.totalPnlPct, 2) + ' ' + ofAcct
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Sum of position notionals — the leveraged size of the book, not the margin used. Can exceed 100% of account with leverage.' }, 'Total Exposure'),
          value: privacyMode ? MASK : stats.totalNotional, precision: 2, prefix: privacyMode ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, pctTxt(stats.totalNotionalPct, 1) + ' ' + ofAcct)
      ),
      h(Card, { size: 'small', style: { borderColor: stats.noSlCount > 0 || stats.totalRiskPct > 5 ? '#ff4d4f' : undefined } },
        h(Statistic, {
          title: h('span', { title: 'Loss vs entry if every stop loss fills. Locked = stops already beyond entry, guaranteeing profit. Positions without an SL are excluded (uncapped risk).' }, 'Total Risk'),
          value: stats.totalRiskPct == null ? '—' : stats.totalRiskPct,
          precision: 2,
          suffix: stats.totalRiskPct == null ? undefined : pctAcct,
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
          'top: ' + stats.topSym + (multi && scopeAll ? ' (' + stats.topAcct + ')' : '') + ' ' + stats.topPct.toFixed(0) + '% of exposure'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Equity change since the module first saw today / this week (Monday start), tracked per account. Deposits and withdrawals count as PnL here.' }, 'Today / Week'),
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
          value: marginUtilPct == null ? '—' : marginUtilPct,
          precision: 1,
          suffix: marginUtilPct == null ? undefined : '%',
          valueStyle: { color: marginUtilPct > 80 ? '#cf1322' : marginUtilPct > 50 ? '#fa8c16' : undefined },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          (marginUsed == null ? '—' : fmtUsd(marginUsed)) + ' used · ' + (marginFree == null ? '—' : fmtUsd(marginFree)) + ' free'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: h('span', { title: 'Projected funding paid (−) or received (+) per day at current rates across all positions. Funding already accrued is not exposed by the API.' }, 'Funding / Day'),
          value: privacyMode ? MASK : (fundingPaying ? '-' : '+') + utils.formatCurrency(Math.abs(stats.fundingDaily)),
          valueStyle: { color: fundingPaying ? '#fa8c16' : '#3f8600' },
        }),
        h('div', { style: { fontSize: 11, marginTop: 2, color: fundingPaying ? '#fa8c16' : '#3f8600' } },
          stats.fundingDailyPct == null ? '—'
            : (fundingPaying ? '-' : '+') + Math.abs(stats.fundingDailyPct).toFixed(3) + '% ' + ofAcct + '/day'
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
        multi && ['account', 'Account', 'Group the rows by account, in the order of the account strip'],
      ].filter(Boolean).map(([key, label, tip]) => h(Button, {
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
      // highlight the position charted on the active account; with several
      // accounts every row also carries its account's colour on the left edge
      onRow: (r) => {
        const charted = r.symbol === activeSymbol && r.account === activeAccount;
        if (!charted && !multi) return {};
        return {
          style: {
            background: charted ? 'rgba(11,167,218,0.10)' : undefined,
            boxShadow: 'inset 3px 0 0 0 ' + (multi ? acctColor(r.account) : '#0ba7da'),
          },
        };
      },
    }),
    actionKey && (() => {
      // resolved from live positions each render so the numbers keep ticking
      const r = allPositions.find((p) => rowKeyOf(p) === actionKey);
      if (!r) return null;

      const isLong    = r.side === PositionSide.Long;
      const market    = utils.getMarket(r.symbol, r.account);
      const tick      = market?.precision?.price || 0;
      const amtStep   = market?.precision?.amount || 0;
      const minAmt    = market?.limits?.amount?.min || 0;
      const base      = market?.base || '';
      const mark      = r.ticker?.mark || r.ticker?.last || r.entryPrice;
      const posNative = nativeSizeOf(r, market);
      const sizeKnown = posNative > 0;
      const bal       = balOf(r.account);
      const flags     = actionFlags(r);
      const sl        = slMap[keyOf(r)];
      const co        = closeOrdersMap[keyOf(r)];
      const mm        = slMismatch(r);
      const covPct    = covOf(r) || 0;

      // trim preview (native amounts — what the order will carry)
      const tPct  = Math.max(1, Math.min(100, Number(trimPct) || 0));
      let   tAmt  = !sizeKnown ? NaN : amtStep > 0
        ? Math.floor((posNative * tPct / 100) / amtStep + 1e-9) * amtStep
        : posNative * tPct / 100;
      if (tAmt > posNative) tAmt = posNative;
      const tooSmall = !(tAmt > 0) || (minAmt && tAmt < minAmt);
      const tFrac    = sizeKnown ? tAmt / posNative : 0;
      const tUsd     = (r.notional || 0) * tFrac;
      const tRealise = (mark - r.entryPrice) * (r.contracts * tFrac) * (isLong ? 1 : -1);
      const leftAmt  = sizeKnown ? Math.max(0, posNative - tAmt) : NaN;
      const leftUsd  = (r.notional || 0) - tUsd;
      const leftAcct = pctOf(leftUsd, bal);

      // stop-loss preview — offset is signed and measured from average entry
      const offN    = Math.max(-90, Math.min(90, Number(stopOff) || 0));
      const slPrice = utils.math.adjust(
        r.entryPrice * (1 + (offN / 100) * (isLong ? 1 : -1)), tick);
      const slBad   = !(slPrice > 0) || (isLong ? slPrice >= mark : slPrice <= mark);
      const slDist  = mark > 0 ? (Math.abs(mark - slPrice) / mark) * 100 : 0;
      // positive = money at risk, negative = profit locked in
      const slRisk  = (isLong ? r.entryPrice - slPrice : slPrice - r.entryPrice) * r.contracts;
      const slAcct  = pctOf(Math.abs(slRisk), bal);

      const run = (fn) => {
        setActionBusy(true);
        Promise.resolve()
          .then(fn)
          .catch((e) => api.toast.error('Failed: ' + (e?.message || e)))
          .then(() => setActionBusy(false));
      };

      const sectionStyle = { background: '#141414', borderRadius: 6, padding: 10, marginBottom: 10 };
      const headStyle    = { fontSize: 11, opacity: 0.6, marginBottom: 6, textTransform: 'uppercase', letterSpacing: 0.5 };
      const lineStyle    = { display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 };
      const inputStyle   = {
        width: 64, padding: '2px 6px', background: '#0d0d0d', color: '#eee',
        border: '1px solid #444', borderRadius: 4,
      };
      const stat = (label, value, color) => h('div', { style: lineStyle },
        h('span', { style: { opacity: 0.6 } }, label),
        h('span', color ? { style: { color } } : null, value));

      return h('div', {
        style: {
          position: 'fixed', inset: 0, zIndex: 1000, background: 'rgba(0,0,0,0.6)',
          display: 'flex', alignItems: 'center', justifyContent: 'center',
        },
        onClick: () => { if (!actionBusy) setActionKey(null); },
      },
        h('div', {
          style: {
            background: '#1f1f1f', border: '1px solid #444', borderRadius: 8, color: '#eee',
            padding: 20, width: 380, maxHeight: '86vh', overflowY: 'auto',
            boxShadow: '0 8px 24px rgba(0,0,0,0.6)',
          },
          onClick: (e) => e.stopPropagation(),
        },
          h('div', { style: { fontWeight: 600, marginBottom: 2 } },
            'Position actions — ' + r.symbol + ' ' + (isLong ? 'long' : 'short') +
            (multi ? ' · ' + r.account : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
            fmtAmt(r.contracts) + (base ? ' ' + base : '') + ' · ' + fmtUsd(r.notional) +
            ' · entry ' + utils.formatNumber(r.entryPrice) + ' · now ' + utils.formatNumber(mark)),

          // what is wrong
          flags.length > 0 && h('div', { style: sectionStyle },
            h('div', { style: headStyle }, 'Needs attention'),
            flags.map((f, i) => h('div', {
              key: 'f' + i,
              style: { fontSize: 11, marginBottom: 2, color: f.w >= 3 ? '#ff4d4f' : f.w >= 2 ? '#fa8c16' : '#faad14' },
            }, '• ' + f.text))
          ),

          // trim
          h('div', { style: sectionStyle },
            h('div', { style: headStyle }, 'Trim position'),
            h('div', { style: { marginBottom: 8 } },
              [10, 25, 50].map((v) => h(Button, {
                key: 'tp' + v, size: 'small',
                type: Number(trimPct) === v ? 'primary' : 'default',
                style: { marginRight: 6, fontSize: 11 },
                onClick: () => setTrimPct(v),
              }, v + '%')),
              h('input', { type: 'number', min: 1, max: 100, step: 1, value: trimPct, style: inputStyle,
                onChange: (e) => setTrimPct(e.target.value) }),
              h('span', { style: { fontSize: 12, marginLeft: 4, opacity: 0.7 } }, '%')
            ),
            tooSmall
              ? h('div', { style: { fontSize: 11, color: '#ff4d4f' } },
                  sizeKnown ? 'Below the exchange minimum order size'
                            : 'Position size not reported yet — nothing can be sent')
              : h(React.Fragment, null,
                  // amounts shown in coin; the order itself carries native contracts
                  stat('Closes', fmtAmt(r.contracts * tFrac) + (base ? ' ' + base : '') + ' (' + fmtUsd(tUsd) + ')'),
                  stat('Locks in', (tRealise >= 0 ? '+' : '-') + fmtUsd(Math.abs(tRealise)),
                    tRealise >= 0 ? '#3f8600' : '#cf1322'),
                  stat('Leaves', fmtAmt(r.contracts * (1 - tFrac)) + (base ? ' ' + base : '') + ' · ' + fmtUsd(leftUsd)),
                  stat('New exposure', fmtAcctPct(leftAcct) + ' of account', '#faad14')
                ),

            h('div', { style: { marginTop: 8, marginBottom: 6 } },
              h('span', { style: { fontSize: 12, marginRight: 6, opacity: 0.7 } }, 'Via'),
              [['chase', 'Chase', 'Posts at the book and follows it until filled — maker pricing, usually seconds'],
               ['twap', 'TWAP', 'Splits the clip into 10 limit orders spread over the chosen window — cheapest, slowest, and it keeps working after you close this popup'],
               ['market', 'Market', 'Fills instantly at whatever the book offers, paying taker fees on the whole clip'],
              ].map(([v, label, tip]) => h(Button, {
                key: 'tm' + v, size: 'small',
                type: trimMethod === v ? 'primary' : 'default',
                style: { marginRight: 6, fontSize: 11 },
                title: tip,
                onClick: () => setTrimMethod(v),
              }, label)),
              trimMethod === 'twap' && h('span', null,
                h('input', { type: 'number', min: 1, max: 240, step: 1, value: twapMins,
                  style: Object.assign({}, inputStyle, { width: 52 }),
                  onChange: (e) => setTwapMins(e.target.value) }),
                h('span', { style: { fontSize: 12, marginLeft: 4, opacity: 0.7 } }, 'min')
              )
            ),

            h(Button, {
              size: 'small', danger: trimMethod === 'market', block: true,
              loading: actionBusy, disabled: tooSmall,
              style: { fontSize: 11 },
              title: 'Always reduce-only — it can only close, never flip the position',
              onClick: () => run(() => trimPosition(r, tPct, trimMethod, Number(twapMins))),
            }, (trimMethod === 'market' ? 'Market close '
              : trimMethod === 'chase' ? 'Chase close '
              : 'TWAP close ') + tPct + '%' +
              (trimMethod === 'twap' ? ' over ' + (Math.round(Number(twapMins)) || 10) + 'm' : ''))
          ),

          // stop loss
          h('div', { style: sectionStyle },
            h('div', { style: headStyle }, sl ? 'Move stop loss' : 'Place stop loss'),
            h('div', { style: { fontSize: 11, opacity: 0.6, marginBottom: 6 } },
              'Measured from average entry ' + utils.formatNumber(r.entryPrice)),
            h('div', { style: { marginBottom: 8 } },
              [[0, 'At entry'], [-0.5, '−0.5%'], [-1, '−1%'], [-2, '−2%']].map(([v, label]) => h(Button, {
                key: 'so' + v, size: 'small',
                type: Number(stopOff) === v ? 'primary' : 'default',
                style: { marginRight: 6, fontSize: 11 },
                title: v === 0 ? 'Breakeven — stop sits exactly at your average entry'
                               : Math.abs(v) + '% ' + (isLong ? 'below' : 'above') + ' entry',
                onClick: () => setStopOff(v),
              }, label)),
              h('input', { type: 'number', min: -90, max: 90, step: 0.25, value: stopOff, style: inputStyle,
                onChange: (e) => setStopOff(e.target.value) }),
              h('span', { style: { fontSize: 12, marginLeft: 4, opacity: 0.7 } }, '%')
            ),
            sl && stat('Current stop', utils.formatNumber(sl.price)),
            slBad
              ? h('div', { style: { fontSize: 11, color: '#ff4d4f' } },
                  'Price is already past that level — the stop would trigger instantly')
              : h(React.Fragment, null,
                  stat('New stop', utils.formatNumber(slPrice) + ' (' + slDist.toFixed(2) + '% from price)'),
                  slRisk > 0
                    ? stat('Risks', fmtUsd(slRisk) + ' (' + fmtAcctPct(slAcct) + ' acct)', '#fa8c16')
                    : stat('Locks in', '+' + fmtUsd(-slRisk) + ' (' + fmtAcctPct(slAcct) + ' acct)', '#3f8600')
                ),
            h(Button, {
              size: 'small', block: true, loading: actionBusy, disabled: slBad,
              style: { marginTop: 8, fontSize: 11 },
              onClick: () => run(() => setStopFromEntry(r, offN)),
            }, (sl ? 'Move SL to ' : 'Place SL at ') +
               (offN === 0 ? 'entry (breakeven)'
                           : Math.abs(offN) + '% ' + ((offN < 0) === isLong ? 'below' : 'above') + ' entry'))
          ),

          // one-click fixes that only apply sometimes
          (mm || covPct > 100.5) && h('div', { style: sectionStyle },
            h('div', { style: headStyle }, 'Quick fixes'),
            mm && h(Button, {
              size: 'small', block: true, loading: actionBusy, style: { marginBottom: 6, fontSize: 11 },
              title: 'Re-place the stop at its current trigger price, sized to the whole position',
              onClick: () => run(() => resizeSL(r, sl)),
            }, 'Resize SL to full position (now ' + mm.coverPct.toFixed(0) + '%)'),
            covPct > 100.5 && h(Button, {
              size: 'small', block: true, loading: actionBusy, style: { fontSize: 11 },
              title: 'Scale the TP ladder back so it exactly covers the position',
              onClick: () => run(() => applyRunner(r, 0)),
            }, 'Trim TPs back to 100% (now ' + covPct.toFixed(0) + '%)')
          ),

          h('div', { style: { textAlign: 'right' } },
            h(Button, { size: 'small', disabled: actionBusy, onClick: () => setActionKey(null) }, 'Close'))
        )
      );
    })(),
    runnerFor && (() => {
      const r          = runnerFor;
      const runnerAmt  = (r.contracts || 0) * (runnerPct / 100);   // coin, for display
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
          h('div', { style: { fontWeight: 600, marginBottom: 4 } },
            'Leave a runner — ' + r.symbol + (multi ? ' · ' + r.account : '')),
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
