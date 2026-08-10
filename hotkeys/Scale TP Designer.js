// ============================================================
//  SCALE TP DESIGNER (bind to any spare key)
//  Press to open a form for the active symbol's position:
//  top price, bottom price, order count, % to leave open.
//  Live stats preview (per-order size, total, coverage, avg
//  exit, PnL if all fill, amount left open), then places evenly
//  spaced reduce-only TP limits. Hedged-safe: a side toggle
//  appears when both long and short are open.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const DEF_COUNT     = 5;     // default number of TP orders
const DEF_LEAVE_PCT = 5;     // default % of position left open (runner)
const DEF_NEAR_PCT  = 0.5;   // prefilled near edge, % from current price
const DEF_FAR_PCT   = 2.0;   // prefilled far edge, % from current price
// ─────────────────────────────────────────────────────────────

async function placeLadder(pos, account, cfg) {
  const { orders, exchange, utils, toast, constants } = api;
  const { PositionSide, OrderSide, OrderType } = constants;
  const symbol = pos.symbol;

  const fresh = exchange.getPositions({ symbol, account });
  const live  = fresh && fresh.find((p) => p.side === pos.side);
  if (!live || !live.contracts) { toast.error('Position no longer open on ' + symbol); return; }
  const posNative = live.extra?.contractsNative || live.contracts;

  const market  = utils.getMarket(symbol, account);
  const tick    = market?.precision?.price || 0;
  const amtStep = market?.precision?.amount || 0;
  const minAmt  = market?.limits?.amount?.min || 0;
  if (!amtStep) { toast.error('No market data for ' + symbol); return; }
  const closeSide = pos.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;

  if (cfg.replaceExisting) {
    const all = exchange.getOrders({ symbol, account, status: 'open' });
    const existing = all.filter((o) =>
      o.type !== OrderType.StopLoss && o.type !== OrderType.TrailingStopLoss && o.side === closeSide
    );
    if (existing.length > 0) await orders.cancelOrders(account, existing);
  }

  const totalSteps = Math.floor(posNative * (1 - cfg.leavePct / 100) / amtStep + 1e-9);
  const minSteps   = Math.max(1, Math.ceil(minAmt / amtStep - 1e-9));
  const n          = Math.min(cfg.count, Math.floor(totalSteps / minSteps));
  if (n < 1) { toast.error('TP size too small for even 1 order'); return; }

  const baseSteps = Math.floor(totalSteps / n);
  const remCount  = totalSteps - baseSteps * n;
  let placed = 0;
  for (let i = 0; i < n; i++) {
    const amount = utils.math.adjust((baseSteps + (i < remCount ? 1 : 0)) * amtStep, amtStep);
    if (amount <= 0) continue;
    const frac  = n > 1 ? i / (n - 1) : 0.5;
    const price = utils.math.adjust(cfg.bottom + (cfg.top - cfg.bottom) * frac, tick);
    await orders.placeLimitOrder(symbol, account, closeSide, {
      amount,
      price,
      reduceOnly: true,
      timeInForce: constants.OrderTimeInForce.GoodTillCancel,
    });
    placed += amount;
  }

  toast.success(
    'Scaled TPs: ' + n + ' orders ' + utils.formatNumber(cfg.bottom) + ' → ' + utils.formatNumber(cfg.top) +
    ' · leaving ' + utils.formatNumber(Math.max(0, posNative - placed)) + ' open'
  );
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

  const [side, setSide]       = React.useState(positions[0].side);
  const first = React.useMemo(() => prefill(positions[0].side), []);
  const [top, setTop]         = React.useState(first.top);
  const [bottom, setBottom]   = React.useState(first.bottom);
  const [count, setCount]     = React.useState(DEF_COUNT);
  const [leave, setLeave]     = React.useState(DEF_LEAVE_PCT);
  const [replace, setReplace] = React.useState(true);
  const [busy, setBusy]       = React.useState(false);

  const pos    = positions.find((p) => p.side === side) || positions[0];
  const isLong = pos.side === PositionSide.Long;
  const entry  = pos.entryPrice || 0;
  const mark   = ticker?.mark || ticker?.last || entry;
  const posNative = pos.extra?.contractsNative || pos.contracts;
  const acctBal   = exchange.getBalance(account)?.total || 0;

  const switchSide = (s) => {
    setSide(s);
    const pf = prefill(s);
    setTop(pf.top);
    setBottom(pf.bottom);
  };

  const topN   = parseFloat(top);
  const botN   = parseFloat(bottom);
  const countN = Math.max(1, Math.round(Number(count) || 0));
  const leaveN = Math.max(0, Math.min(95, Number(leave) || 0));
  const valid  = Number.isFinite(topN) && Number.isFinite(botN) && topN > botN && amtStep > 0;

  let stats = null;
  if (valid) {
    const totalSteps = Math.floor(posNative * (1 - leaveN / 100) / amtStep + 1e-9);
    const minSteps   = Math.max(1, Math.ceil(minAmt / amtStep - 1e-9));
    const n          = Math.min(countN, Math.floor(totalSteps / minSteps));
    if (n >= 1) {
      const baseSteps = Math.floor(totalSteps / n);
      const remCount  = totalSteps - baseSteps * n;
      let totNative = 0, totUsd = 0, pnl = 0;
      for (let i = 0; i < n; i++) {
        const amount = (baseSteps + (i < remCount ? 1 : 0)) * amtStep;
        const frac   = n > 1 ? i / (n - 1) : 0.5;
        const price  = botN + (topN - botN) * frac;
        totNative += amount;
        totUsd    += amount * price;
        pnl       += (price - entry) * amount * (isLong ? 1 : -1);
      }
      const avgExit     = totNative > 0 ? totUsd / totNative : 0;
      const leaveNative = Math.max(0, posNative - totNative);
      stats = {
        n, totNative, totUsd, pnl, avgExit, leaveNative,
        leaveUsd:   leaveNative * mark,
        coverPct:   posNative > 0 ? (totNative / posNative) * 100 : 0,
        avgMovePct: entry > 0 ? ((avgExit - entry) / entry) * 100 * (isLong ? 1 : -1) : 0,
      };
    }
  }
  const instantWarn = valid && (isLong ? botN <= mark : topN >= mark);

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

  return h('div', { ref: rootRef, style: { color: '#eee' } },
    h('div', { style: { fontWeight: 600, marginBottom: 4 } },
      'Scaled TPs — ' + symbol + ' ' + (isLong ? 'long' : 'short')),
    h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
      'Evenly spaced reduce-only limits between the two prices, covering the position minus what you leave open.'),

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
      'Position: ' + utils.formatNumber(posNative) + (base ? ' ' + base : '') +
      ' · entry ' + utils.formatNumber(entry) + ' · now ' + utils.formatNumber(mark)),

    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Top price'),
      h('input', { type: 'number', value: top, style: fieldStyle,
        onChange: (e) => setTop(e.target.value) })),
    h('div', { style: rowStyle },
      h('span', { style: { fontSize: 12 } }, 'Bottom price'),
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
    h('label', { style: { fontSize: 12, display: 'block', marginBottom: 12, cursor: 'pointer' } },
      h('input', { type: 'checkbox', checked: replace, style: { marginRight: 6 },
        onChange: (e) => setReplace(e.target.checked) }),
      'Cancel existing TPs first'),

    h('div', { style: { background: '#141414', borderRadius: 6, padding: 10, marginBottom: 12 } },
      !valid
        ? h('div', { style: { fontSize: 11, color: '#fa8c16' } }, 'Enter a valid range (top must be above bottom)')
        : !stats
          ? h('div', { style: { fontSize: 11, color: '#ff4d4f' } }, 'TP size too small for even 1 order')
          : h(React.Fragment, null,
              statLine('Orders', stats.n + ' × ~' + utils.formatNumber(stats.totNative / stats.n) + (base ? ' ' + base : '')),
              statLine('Total TP', utils.formatNumber(stats.totNative) + (base ? ' ' + base : '') + ' (' + utils.formatCurrency(stats.totUsd) + ')'),
              statLine('Covers', stats.coverPct.toFixed(1) + '% of position'),
              statLine('Avg exit', utils.formatNumber(stats.avgExit) + ' (' + (stats.avgMovePct >= 0 ? '+' : '') + stats.avgMovePct.toFixed(2) + '% from entry)'),
              statLine('PnL if all fill',
                (stats.pnl >= 0 ? '+' : '-') + utils.formatCurrency(Math.abs(stats.pnl)) +
                (acctBal > 0 ? ' (' + ((stats.pnl / acctBal) * 100).toFixed(2) + '% acct)' : ''),
                stats.pnl >= 0 ? '#3f8600' : '#cf1322'),
              statLine('Left open', utils.formatNumber(stats.leaveNative) + (base ? ' ' + base : '') + ' (' + utils.formatCurrency(stats.leaveUsd) + ')', '#faad14'),
              instantWarn && statLine('⚠ Warning', (isLong ? 'bottom is below' : 'top is above') + ' current price — fills immediately', '#ff4d4f')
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
              top: topN, bottom: botN, count: countN,
              leavePct: leaveN, replaceExisting: replace,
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
      className: 'ts-dark-modal',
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
