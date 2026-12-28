// ============================================================
//  SCALE TP DESIGNER (bind to any spare key)
//  Press to open a form for the active symbol's position:
//  price range (either order — auto-corrected), order count,
//  % to leave open, plus price and size skew options like the
//  Scaled order form. Live stats preview (per-order size, total,
//  coverage, avg exit, PnL if all fill, amount left open), then
//  places reduce-only TP limits. Hedged-safe: a side toggle
//  appears when both long and short are open.
//  Module API 7.0.6: orders sized in native contracts (shown in
//  coin); the ladder is planned BEFORE old TPs are cancelled; in
//  hedged mode an opposite-side entry limit is never touched.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const DEF_COUNT     = 5;     // default number of TP orders
const DEF_LEAVE_PCT = 5;     // default % of position left open (runner)
const DEF_NEAR_PCT  = 0.5;   // prefilled near edge, % from current price
const DEF_FAR_PCT   = 2.0;   // prefilled far edge, % from current price
const SKEW_POW      = 1.8;   // price skew strength (1 = flat)
const SIZE_RATIO    = 2;     // size skew: biggest order ≈ this × smallest
// ─────────────────────────────────────────────────────────────

const HEDGED = (api.constants.PositionMode && api.constants.PositionMode.Hedged) || 'hedged';

// position.contracts is BASE coin; order amounts are the venue's NATIVE
// contracts. Never `extra.contractsNative || contracts`: when the venue
// reports no native size that sends base as native. NaN = unknown.
function nativeSizeOf(pos, market) {
  if (!pos || !market) return NaN;
  const source = market.isInverse ? pos.notional : pos.contracts;
  const sizes = [
    Math.abs(source) / (market.contractSize || 1),
    Math.abs(pos.extra?.contractsNative ?? NaN),
  ].filter(Number.isFinite);
  // the venue's own figure can be stale, so take the larger
  return sizes.length ? Math.max.apply(null, sizes) : NaN;
}

// what is still resting on an order, in native contracts
function orderLeft(o) {
  const n = o.extra?.remainingNative;
  if (typeof n === 'number' && Number.isFinite(n)) return n;
  if (typeof o.remaining === 'number' && Number.isFinite(o.remaining)) return o.remaining;
  return Math.max(0, (o.amount || 0) - (o.filled || 0));
}

// this side's take-profits. In hedged mode a close-side order that isn't
// reduce-only opens the other side, so it is not a TP and is left alone.
function tpOrdersOf(symbol, account, closeSide, hedged) {
  const { OrderType } = api.constants;
  const open = api.exchange.getOrders({ symbol, account, status: 'open' }) || [];
  return open.filter((o) =>
    o.side === closeSide && o.type !== OrderType.StopLoss && o.type !== OrderType.TrailingStopLoss &&
    !(hedged && o.reduceOnly === false && o.close !== true));
}

// shared ladder maths — used by both the live preview and placement so
// they can never disagree. nearIsLow: which end of the range is closest
// to current price (low end for longs, high end for shorts).
function computeLadder(opts) {
  const { posNative, amtStep, minAmt, count, leavePct, priceSkew, sizeSkew, nearIsLow } = opts;
  if (!amtStep || posNative <= 0) return null;

  const totalSteps = Math.floor(posNative * (1 - leavePct / 100) / amtStep + 1e-9);
  const minSteps   = Math.max(1, Math.ceil(minAmt / amtStep - 1e-9));
  const n          = Math.min(count, Math.floor(totalSteps / minSteps));
  if (n < 1) return null;

  // price fraction along the range (0 = low end, 1 = high end), skewed so
  // orders bunch toward the chosen end
  const frac = (i) => {
    const f = n > 1 ? i / (n - 1) : 0.5;
    let toLow = null; // true → bunch toward the low end
    if (priceSkew === 'near') toLow = nearIsLow;
    if (priceSkew === 'far')  toLow = !nearIsLow;
    if (toLow === null) return f;
    return toLow ? Math.pow(f, SKEW_POW) : 1 - Math.pow(1 - f, SKEW_POW);
  };

  // size weight per order — bigger orders toward the chosen end
  const weight = (i) => {
    const f = n > 1 ? i / (n - 1) : 0.5;
    let bigLow = null; // true → bigger sizes at the low end
    if (sizeSkew === 'near') bigLow = nearIsLow;
    if (sizeSkew === 'far')  bigLow = !nearIsLow;
    if (bigLow === null) return 1;
    return bigLow ? SIZE_RATIO - (SIZE_RATIO - 1) * f : 1 + (SIZE_RATIO - 1) * f;
  };

  const weights = [];
  let wsum = 0;
  for (let i = 0; i < n; i++) { const w = weight(i); weights.push(w); wsum += w; }

  const steps = new Array(n);
  let used = 0;
  for (let i = 0; i < n; i++) {
    steps[i] = Math.max(minSteps, Math.floor((totalSteps * weights[i]) / wsum));
    used += steps[i];
  }
  // min-clamping can overshoot the budget — shave the largest orders back
  while (used > totalSteps) {
    let bi = 0;
    for (let i = 1; i < n; i++) if (steps[i] > steps[bi]) bi = i;
    if (steps[bi] <= minSteps) break;
    steps[bi]--; used--;
  }
  // hand leftover steps to the heaviest-weighted orders
  let rem = totalSteps - used;
  const byWeight = Array.from({ length: n }, (_, i) => i).sort((a, b) => weights[b] - weights[a]);
  for (let k = 0; rem > 0; k++, rem--) steps[byWeight[k % n]]++;

  return { n, rows: steps.map((s, i) => ({ frac: frac(i), steps: s })) };
}

async function placeLadder(pos, account, cfg) {
  const { orders, exchange, utils, toast, constants } = api;
  const { PositionSide, OrderSide } = constants;
  const symbol = pos.symbol;

  const fresh = exchange.getPositions({ symbol, account });
  const live  = fresh && fresh.find((p) => p.side === pos.side);
  if (!live || !live.contracts) { toast.error('Position no longer open on ' + symbol); return; }

  const market  = utils.getMarket(symbol, account);
  const tick    = market?.precision?.price || 0;
  const amtStep = market?.precision?.amount || 0;
  const minAmt  = market?.limits?.amount?.min || 0;
  if (!amtStep) { toast.error('No market data for ' + symbol); return; }
  const posNative = nativeSizeOf(live, market);
  if (!(posNative >= amtStep)) { toast.error('Position size unknown on ' + symbol + ' — nothing sent'); return; }
  const isLong    = pos.side === PositionSide.Long;
  const closeSide = isLong ? OrderSide.Sell : OrderSide.Buy;
  const hedged    = live.positionMode === HEDGED;
  const coin      = (n) => (Math.abs(live.contracts) * n) / posNative;   // native → coin, for messages

  // plan first: if no ladder fits, the existing TPs stay where they are
  const ladder = computeLadder({
    posNative, amtStep, minAmt,
    count: cfg.count, leavePct: cfg.leavePct,
    priceSkew: cfg.priceSkew, sizeSkew: cfg.sizeSkew,
    nearIsLow: isLong,
  });
  if (!ladder) { toast.error('TP size too small for even 1 order'); return; }

  if (cfg.replaceExisting) {
    const existing = tpOrdersOf(symbol, account, closeSide, hedged);
    if (existing.length > 0) await orders.cancelOrders(account, existing);
  }

  const planned = [];
  for (const row of ladder.rows) {
    const amount = utils.math.adjust(row.steps * amtStep, amtStep);
    if (amount <= 0) continue;
    const price = utils.math.adjust(cfg.lo + (cfg.hi - cfg.lo) * row.frac, tick);
    await orders.placeLimitOrder(symbol, account, closeSide, {
      amount,
      price,
      reduceOnly: true,
      timeInForce: constants.OrderTimeInForce.GoodTillCancel,
    });
    planned.push({ price, amount });
  }

  // verify what actually rested — some builds trim successive reduce-only
  // amounts against already-pending orders (treating them as cumulative
  // targets), which shrinks every order after the first. Amend any
  // trimmed order back to its intended size, then report real coverage.
  const intendedTotal = planned.reduce((s, p) => s + p.amount, 0);
  const readActual = () => tpOrdersOf(symbol, account, closeSide, hedged);
  const findAt = (list, price) => list.find((o) => Math.abs((o.price || 0) - price) <= (tick || 0) / 2 + 1e-12);

  await utils.sleep(800);
  let resting = readActual();
  let repaired = false;
  for (const p of planned) {
    const o = findAt(resting, p.price);
    if (!o) continue;
    const actual = orderLeft(o);
    if (actual < p.amount - amtStep / 2) {
      try {
        await orders.updateOrder(account, o, { amount: p.amount, price: o.price });
        repaired = true;
      } catch (e) {
        api.log?.warn?.('TP amend failed @ ' + p.price + ': ' + (e?.message || e));
      }
    }
  }
  if (repaired) { await utils.sleep(800); resting = readActual(); }

  let actualTotal = 0;
  planned.forEach((p) => {
    const o = findAt(resting, p.price);
    if (o) actualTotal += orderLeft(o);
  });
  const actualPct   = posNative > 0 ? (actualTotal / posNative) * 100 : 0;
  const intendedPct = posNative > 0 ? (intendedTotal / posNative) * 100 : 0;
  const ok = actualTotal >= intendedTotal - amtStep * planned.length;

  if (ok) {
    toast.success(
      'Scaled TPs: ' + planned.length + ' orders ' + utils.formatNumber(cfg.lo) + ' → ' + utils.formatNumber(cfg.hi) +
      ' · resting ' + utils.formatNumber(coin(actualTotal)) + ' ' + (market.base || '') +
      ' (' + actualPct.toFixed(1) + '% of position)'
    );
  } else {
    toast.error(
      'Scaled TPs UNDERSIZED: resting ' + utils.formatNumber(coin(actualTotal)) + ' (' + actualPct.toFixed(1) +
      '%) vs intended ' + utils.formatNumber(coin(intendedTotal)) + ' (' + intendedPct.toFixed(1) +
      '%) — check Open Orders'
    );
  }
}

function ScaleForm(props) {
  const h = React.createElement;
  const { utils, constants, antd, exchange } = api;
  const { Button } = antd;
  const { PositionSide } = constants;
  const { positions, account, symbol, onClose } = props;

  const market  = utils.getMarket(symbol, account);
  const tick    = market?.precision?.price || 0;
  const amtStep = market?.precision?.amount || 0;
  const minAmt  = market?.limits?.amount?.min || 0;
  const base    = market?.base || '';
  const ticker  = utils.getTicker(symbol, account);

  const prefill = (s) => {
    const pos0 = positions.find((p) => p.side === s) || positions[0];
    const mk   = ticker?.mark || ticker?.last || pos0.entryPrice;
    const long = s === PositionSide.Long;
    return {
      top:    String(utils.math.adjust(mk * (long ? 1 + DEF_FAR_PCT / 100 : 1 - DEF_NEAR_PCT / 100), tick)),
      bottom: String(utils.math.adjust(mk * (long ? 1 + DEF_NEAR_PCT / 100 : 1 - DEF_FAR_PCT / 100), tick)),
    };
  };

  // antd static modals ignore the app theme, and this build uses a custom
  // class prefix so selectors can't find the shell — instead climb from our
  // content to the first ancestor with an opaque (white) background and
  // paint it dark inline, class names never involved
  const rootRef = React.useRef(null);
  React.useEffect(() => {
    let el = rootRef.current ? rootRef.current.parentElement : null;
    for (let hops = 0; el && el !== document.body && hops < 10; hops++) {
      const bg = window.getComputedStyle(el).backgroundColor;
      if (bg && bg !== 'transparent' && bg !== 'rgba(0, 0, 0, 0)') {
        el.style.background = '#1f1f1f';
        el.style.color = '#eee';
        const btns = el.querySelector('[class*="confirm-btns"]');
        if (btns) btns.style.display = 'none';
        break;
      }
      el = el.parentElement;
    }
  }, []);

  const [side, setSide]           = React.useState(positions[0].side);
  const first = React.useMemo(() => prefill(positions[0].side), []);
  const [top, setTop]             = React.useState(first.top);
  const [bottom, setBottom]       = React.useState(first.bottom);
  const [count, setCount]         = React.useState(DEF_COUNT);
  const [leave, setLeave]         = React.useState(DEF_LEAVE_PCT);
  const [replace, setReplace]     = React.useState(true);
  const [priceSkew, setPriceSkew] = React.useState('flat');
  const [sizeSkew, setSizeSkew]   = React.useState('flat');
  const [busy, setBusy]           = React.useState(false);

  const pos    = positions.find((p) => p.side === side) || positions[0];
  const isLong = pos.side === PositionSide.Long;
  const entry  = pos.entryPrice || 0;
  const mark   = ticker?.mark || ticker?.last || entry;
  const posNative = nativeSizeOf(pos, market);
  const sizeKnown = posNative > 0;
  // ladder maths run in native contracts; the preview shows coin
  const coinPer   = sizeKnown ? Math.abs(pos.contracts) / posNative : NaN;
  // NaN = unknown since Module API 5.0.0 — the % line is then left out
  const balTotal  = exchange.getBalance(account)?.total;
  const acctBal   = Number.isFinite(balTotal) && balTotal > 0 ? balTotal : null;

  const switchSide = (s) => {
    setSide(s);
    const pf = prefill(s);
    setTop(pf.top);
    setBottom(pf.bottom);
  };

  // the two price fields define a range in either order — auto-correct
  const aN = parseFloat(top);
  const bN = parseFloat(bottom);
  const lo = Math.min(aN, bN);
  const hi = Math.max(aN, bN);
  const countN = Math.max(1, Math.round(Number(count) || 0));
  const leaveN = Math.max(0, Math.min(95, Number(leave) || 0));
  const valid  = Number.isFinite(lo) && Number.isFinite(hi) && hi > lo && amtStep > 0;

  let stats = null;
  if (valid && sizeKnown) {
    const ladder = computeLadder({
      posNative, amtStep, minAmt,
      count: countN, leavePct: leaveN,
      priceSkew, sizeSkew,
      nearIsLow: isLong,
    });
    if (ladder) {
      let totNative = 0, totCoin = 0, totUsd = 0, pnl = 0, minOrd = Infinity, maxOrd = 0;
      ladder.rows.forEach((row) => {
        const amount = row.steps * amtStep;          // native — what the order carries
        const coin   = amount * coinPer;
        const price  = lo + (hi - lo) * row.frac;
        totNative += amount;
        totCoin   += coin;
        totUsd    += coin * price;
        pnl       += (price - entry) * coin * (isLong ? 1 : -1);
        if (coin < minOrd) minOrd = coin;
        if (coin > maxOrd) maxOrd = coin;
      });
      const avgExit   = totCoin > 0 ? totUsd / totCoin : 0;
      const leaveCoin = Math.max(0, Math.abs(pos.contracts) - totCoin);
      stats = {
        n: ladder.n, totCoin, totUsd, pnl, avgExit, leaveCoin, minOrd, maxOrd,
        leaveUsd:   leaveCoin * mark,
        coverPct:   posNative > 0 ? (totNative / posNative) * 100 : 0,
        avgMovePct: entry > 0 ? ((avgExit - entry) / entry) * 100 * (isLong ? 1 : -1) : 0,
      };
    }
  }
  const instantWarn = valid && (isLong ? lo <= mark : hi >= mark);

  const fieldStyle = {
    width: 120, padding: '2px 6px', background: '#141414', color: '#eee',
    border: '1px solid #444', borderRadius: 4,
  };
  const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 };
  const statLine = (label, value, color) =>
    h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 } },
      h('span', { style: { opacity: 0.6 } }, label),
      h('span', { style: color ? { color } : undefined }, value)
    );
  const skewRow = (label, val, setVal, options) =>
    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, label),
      h('div', null, options.map(([v, txt]) => h(Button, {
        key: v,
        size: 'small',
        type: val === v ? 'primary' : 'default',
        style: { marginLeft: 6, fontSize: 11 },
        onClick: () => setVal(v),
      }, txt)))
    );

  return h('div', { ref: rootRef, style: { color: '#eee' } },
    h('div', { style: { fontWeight: 600, marginBottom: 4 } },
      'Scaled TPs — ' + symbol + ' ' + (isLong ? 'long' : 'short')),
    h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
      'Reduce-only limits across the price range, covering the position minus what you leave open.'),

    positions.length > 1 && h('div', { style: { marginBottom: 10 } },
      h(Button, {
        size: 'small', type: side === PositionSide.Long ? 'primary' : 'default',
        style: { marginRight: 6 },
        onClick: () => switchSide(PositionSide.Long),
      }, 'LONG'),
      h(Button, {
        size: 'small', type: side === PositionSide.Short ? 'primary' : 'default',
        onClick: () => switchSide(PositionSide.Short),
      }, 'SHORT')
    ),

    h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 10 } },
      'Position: ' + utils.formatNumber(Math.abs(pos.contracts)) + (base ? ' ' + base : '') +
      ' · entry ' + utils.formatNumber(entry) + ' · now ' + utils.formatNumber(mark)),

    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Price 1'),
      h('input', { type: 'number', value: top, style: fieldStyle,
        onChange: (e) => setTop(e.target.value) })),
    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Price 2'),
      h('input', { type: 'number', value: bottom, style: fieldStyle,
        onChange: (e) => setBottom(e.target.value) })),
    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Orders'),
      h('input', { type: 'number', min: 1, max: 50, step: 1, value: count, style: fieldStyle,
        onChange: (e) => setCount(e.target.value) })),
    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Leave open %'),
      h('input', { type: 'number', min: 0, max: 95, step: 1, value: leave, style: fieldStyle,
        onChange: (e) => setLeave(e.target.value) })),

    skewRow('Price skew', priceSkew, setPriceSkew,
      [['flat', 'Flat'], ['near', 'Near'], ['far', 'Far']]),
    skewRow('Size skew', sizeSkew, setSizeSkew,
      [['flat', 'Flat'], ['near', 'Big near'], ['far', 'Big far']]),

    h('label', { style: { fontSize: 12, display: 'block', marginBottom: 12, cursor: 'pointer' } },
      h('input', { type: 'checkbox', checked: replace, style: { marginRight: 6 },
        onChange: (e) => setReplace(e.target.checked) }),
      'Cancel existing TPs first'),

    h('div', { style: { background: '#141414', borderRadius: 6, padding: 10, marginBottom: 12 } },
      !valid
        ? h('div', { style: { fontSize: 11, color: '#fa8c16' } }, 'Enter two different prices for the range')
        : !sizeKnown
          ? h('div', { style: { fontSize: 11, color: '#ff4d4f' } }, 'Position size not reported yet — nothing can be sent')
        : !stats
          ? h('div', { style: { fontSize: 11, color: '#ff4d4f' } }, 'TP size too small for even 1 order')
          : h(React.Fragment, null,
              statLine('Orders', stats.n + ' × ' + (stats.minOrd === stats.maxOrd
                ? '~' + utils.formatNumber(stats.totCoin / stats.n)
                : utils.formatNumber(stats.minOrd) + '–' + utils.formatNumber(stats.maxOrd)) + (base ? ' ' + base : '')),
              statLine('Total TP', utils.formatNumber(stats.totCoin) + (base ? ' ' + base : '') + ' (' + utils.formatCurrency(stats.totUsd) + ')'),
              statLine('Covers', stats.coverPct.toFixed(1) + '% of position'),
              statLine('Avg exit', utils.formatNumber(stats.avgExit) + ' (' + (stats.avgMovePct >= 0 ? '+' : '') + stats.avgMovePct.toFixed(2) + '% from entry)'),
              statLine('PnL if all fill',
                (stats.pnl >= 0 ? '+' : '-') + utils.formatCurrency(Math.abs(stats.pnl)) +
                (acctBal != null ? ' (' + ((stats.pnl / acctBal) * 100).toFixed(2) + '% acct)' : ''),
                stats.pnl >= 0 ? '#3f8600' : '#cf1322'),
              statLine('Left open', utils.formatNumber(stats.leaveCoin) + (base ? ' ' + base : '') + ' (' + utils.formatCurrency(stats.leaveUsd) + ')', '#faad14'),
              instantWarn && statLine('⚠ Warning', 'range crosses current price — nearest limits fill immediately', '#ff4d4f')
            )
    ),

    h('div', { style: { textAlign: 'right' } },
      h(Button, {
        size: 'small', style: { marginRight: 8 },
        disabled: busy,
        onClick: onClose,
      }, 'Cancel'),
      h(Button, {
        size: 'small', type: 'primary',
        loading: busy,
        disabled: !valid || !stats,
        onClick: async () => {
          setBusy(true);
          try {
            await placeLadder(pos, account, {
              lo, hi, count: countN,
              leavePct: leaveN, replaceExisting: replace,
              priceSkew, sizeSkew,
            });
          } finally {
            setBusy(false);
            onClose();
          }
        },
      }, 'Place TPs')
    )
  );
}

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol]  = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const h = React.createElement;
    const { exchange, toast, antd } = api;

    const positions = (exchange.getPositions({ symbol: activeSymbol, account: activeAccount }) || [])
      .filter((p) => p.contracts > 0);
    if (positions.length === 0) { toast.error('No open position on ' + activeSymbol); return; }

    const modal = antd.Modal.info({
      icon: null,
      width: 400,
      maskClosable: true,
      okButtonProps: { style: { display: 'none' } },
      content: h(ScaleForm, {
        positions,
        account: activeAccount,
        symbol: activeSymbol,
        onClose: () => modal.destroy(),
      }),
    });
  };
}
