// ============================================================
//  AUTO BREAKEVEN (bind to any spare key)
//  Press to arm/disarm an automatic SL-to-entry move for the
//  active symbol's position. Pick a trigger % (price move in
//  your favour — NOT ROE); while armed, this hotkey watches
//  price and once the trigger is crossed it cancels the side's
//  SLs and places a full-size stop at tick-rounded entry.
//  One-shot per arm; unarms itself if the position closes.
//  Armed state persists across restarts, but the watcher only
//  runs while Tealstreet is open (client-side, not exchange-side).
//  Hedged-safe: a side toggle appears when both sides are open.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const DEF_TRIGGER_PCT = 5;          // default trigger (price move %)
const PRESET_PCTS     = [3, 5, 10]; // preset buttons in the popup
// ─────────────────────────────────────────────────────────────

const autoBeArmedAtom = api.jotai.createStorageAtom('auto-be-armed-v1', {});

async function moveToBE(p) {
  const { orders, exchange, utils, toast, constants } = api;
  const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;
  const market = utils.getMarket(p.symbol, p.account);
  const tick   = market?.precision?.price || 0;
  const be     = utils.math.adjust(p.entryPrice, tick);
  const posNative = p.extra?.contractsNative || p.contracts;
  const closeSide = p.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;

  const all = exchange.getOrders({ symbol: p.symbol, account: p.account, status: 'open' });
  const slOrders = all.filter((o) =>
    (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === closeSide
  );
  if (slOrders.length > 0) await orders.cancelOrders(p.account, slOrders);

  await orders.placeStopLossOrder(p.symbol, p.account, closeSide, {
    amount: posNative,
    price: be,
    triggerType: OrderStopTriggerType.MarkPrice,
  });
  toast.success('Auto-BE: ' + p.symbol + ' SL moved to entry (' + utils.formatNumber(be) + ')');
}

function ArmForm(props) {
  const h = React.createElement;
  const { utils, constants, antd } = api;
  const { Button } = antd;
  const { PositionSide } = constants;
  const { positions, account, symbol, armed, onArm, onDisarm, onClose } = props;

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

  const [side, setSide] = React.useState(positions[0].side);
  const pos    = positions.find((p) => p.side === side) || positions[0];
  const isLong = pos.side === PositionSide.Long;
  const key    = account + '|' + symbol + '|' + pos.side;
  const existing = armed && armed[key];

  const [pct, setPct] = React.useState(existing ? existing.triggerPct : DEF_TRIGGER_PCT);

  const market = utils.getMarket(symbol, account);
  const tick   = market?.precision?.price || 0;
  const ticker = utils.getTicker(symbol, account);
  const entry  = pos.entryPrice || 0;
  const mark   = ticker?.mark || ticker?.last || entry;

  const pctN      = Math.max(0.1, Math.min(90, Number(pct) || 0));
  const movePct   = entry > 0 ? ((isLong ? mark - entry : entry - mark) / entry) * 100 : 0;
  const triggerPx = utils.math.adjust(entry * (isLong ? 1 + pctN / 100 : 1 - pctN / 100), tick);
  const already   = movePct >= pctN;

  const fieldStyle = {
    width: 70, padding: '2px 6px', background: '#141414', color: '#eee',
    border: '1px solid #444', borderRadius: 4, marginLeft: 4,
  };
  const statLine = (label, value, color) =>
    h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 } },
      h('span', { style: { opacity: 0.6 } }, label),
      h('span', { style: color ? { color } : undefined }, value)
    );

  return h('div', { ref: rootRef, style: { color: '#eee' } },
    h('div', { style: { fontWeight: 600, marginBottom: 4 } },
      'Auto breakeven — ' + symbol + ' ' + (isLong ? 'long' : 'short')),
    h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
      'When price moves the chosen % in your favour, the SL is moved to entry automatically. Watches only while Tealstreet is open.'),

    positions.length > 1 && h('div', { style: { marginBottom: 10 } },
      h(Button, {
        size: 'small', type: side === PositionSide.Long ? 'primary' : 'default',
        style: { marginRight: 6 },
        onClick: () => setSide(PositionSide.Long),
      }, 'LONG'),
      h(Button, {
        size: 'small', type: side === PositionSide.Short ? 'primary' : 'default',
        onClick: () => setSide(PositionSide.Short),
      }, 'SHORT')
    ),

    existing && h('div', { style: { fontSize: 11, color: '#faad14', marginBottom: 10 } },
      'Currently ARMED @ ' + existing.triggerPct + '% (set ' + new Date(existing.armedAt).toLocaleTimeString() + ')'),

    h('div', { style: { marginBottom: 10 } },
      PRESET_PCTS.map((v) => h(Button, {
        key: 'p' + v,
        size: 'small',
        type: Number(pct) === v ? 'primary' : 'default',
        style: { marginRight: 6 },
        onClick: () => setPct(v),
      }, v + '%')),
      h('input', { type: 'number', min: 0.1, max: 90, step: 0.5, value: pct, style: fieldStyle,
        onChange: (e) => setPct(e.target.value) }),
      h('span', { style: { fontSize: 12, marginLeft: 4, opacity: 0.7 } }, '%')
    ),

    h('div', { style: { background: '#141414', borderRadius: 6, padding: 10, marginBottom: 12 } },
      statLine('Entry', utils.formatNumber(entry)),
      statLine('Current price', utils.formatNumber(mark)),
      statLine('Current move', (movePct >= 0 ? '+' : '') + movePct.toFixed(2) + '%',
        movePct >= 0 ? '#3f8600' : '#cf1322'),
      statLine('Trigger price', utils.formatNumber(triggerPx) + ' (' + (isLong ? '+' : '−') + pctN + '% from entry)'),
      statLine('SL will move to', utils.formatNumber(utils.math.adjust(entry, tick)) + ' (entry)'),
      already && statLine('⚠ Note', 'already past trigger — fires immediately on arm', '#faad14')
    ),

    h('div', { style: { textAlign: 'right' } },
      h(Button, { size: 'small', style: { marginRight: 8 }, onClick: onClose }, 'Cancel'),
      existing && h(Button, {
        size: 'small', danger: true, style: { marginRight: 8 },
        onClick: () => onDisarm(key),
      }, 'Disarm'),
      h(Button, {
        size: 'small', type: 'primary',
        onClick: () => onArm(key, {
          account, symbol, side: pos.side,
          triggerPct: pctN,
          entryAtArm: entry,
          armedAt: Date.now(),
        }),
      }, existing ? 'Re-arm @ ' + pctN + '%' : 'Arm @ ' + pctN + '%')
    )
  );
}

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount, usePositions } = api.hooks;
  const { PositionSide } = api.constants;
  const [activeSymbol]  = useActiveSymbol();
  const [activeAccount] = useActiveAccount();
  const [armed, setArmed] = api.jotai.useAtom(autoBeArmedAtom);
  const positions = usePositions({ includeMultipleAccounts: true });
  const firedRef  = React.useRef({});

  // watcher — re-runs whenever positions/prices refresh; covers every
  // connected account, so switching symbol or account never pauses it
  React.useEffect(() => {
    const keys = Object.keys(armed || {});
    if (keys.length === 0) return;
    let changed = false;
    const next = { ...armed };
    keys.forEach((key) => {
      const a = next[key];
      if (!a) return;
      const p = positions.find((x) =>
        x.symbol === a.symbol && x.side === a.side && (x.account == null || x.account === a.account)
      );
      if (!p || !p.contracts) {
        // disarm only when we can actually see this account's data —
        // otherwise a disconnected account would wrongly lose its arm
        const accountVisible = a.account === activeAccount || positions.some((x) => x.account === a.account);
        if (accountVisible) {
          delete next[key];                            // position closed — disarm
          changed = true;
        }
        return;
      }
      const mark = p.ticker?.mark || p.ticker?.last;
      if (!mark || !p.entryPrice) return;
      const isLong  = p.side === PositionSide.Long;
      const movePct = ((isLong ? mark - p.entryPrice : p.entryPrice - mark) / p.entryPrice) * 100;
      if (movePct < a.triggerPct) return;
      if (firedRef.current[key] && Date.now() - firedRef.current[key] < 30000) return;
      firedRef.current[key] = Date.now();
      delete next[key];                                // one-shot
      changed = true;
      moveToBE(p).catch((e) =>
        api.toast.error('Auto-BE failed on ' + p.symbol + ': ' + (e?.message || e))
      );
    });
    if (changed) setArmed(next);
  });

  return async () => {
    const h = React.createElement;
    const { exchange, toast, antd } = api;

    const symPositions = (exchange.getPositions({ symbol: activeSymbol, account: activeAccount }) || [])
      .filter((p) => p.contracts > 0);
    if (symPositions.length === 0) { toast.error('No open position on ' + activeSymbol); return; }

    const modal = antd.Modal.info({
      icon: null,
      width: 380,
      maskClosable: true,
      className: 'ts-dark-modal',
      okButtonProps: { style: { display: 'none' } },
      content: h(ArmForm, {
        positions: symPositions,
        account: activeAccount,
        symbol: activeSymbol,
        armed,
        onArm: (key, cfg) => { setArmed({ ...armed, [key]: cfg }); modal.destroy(); },
        onDisarm: (key) => {
          const next = { ...armed };
          delete next[key];
          setArmed(next);
          modal.destroy();
        },
        onClose: () => modal.destroy(),
      }),
    });
  };
}
