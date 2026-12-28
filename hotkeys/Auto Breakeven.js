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
//  Module API 7.0.6: watches arms on every account (each read
//  directly), and sizes the new stop BEFORE cancelling the old.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const DEF_TRIGGER_PCT = 5;          // default trigger (price move %)
const PRESET_PCTS     = [3, 5, 10]; // preset buttons in the popup
const WATCH_SECS      = 3;          // re-check armed positions this often
// ─────────────────────────────────────────────────────────────

const autoBeArmedAtom = api.jotai.createStorageAtom('auto-be-armed-v1', {});

// ── 7.0.6 STOP HELPERS (same block in every stop-moving hotkey) ──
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

// this side's stops — an opening stop for the other side (hedged mode,
// not reduce-only) is not protection and is left alone
function protectiveStopsOf(symbol, account, closeSide) {
  const { OrderType } = api.constants;
  const open = api.exchange.getOrders({ symbol, account, status: 'open' }) || [];
  return open.filter((o) =>
    (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) &&
    o.side === closeSide && !(o.reduceOnly === false && o.close !== true));
}

// size + round a full-position stop (Module API 4.1.0). Throws on an unknown
// or off-lot size — call it before cancelling anything.
function prepareStop(pos, price, market, account) {
  const { utils } = api;
  if (!market) throw new Error('market data not loaded for ' + pos.symbol + ' — stop left unchanged');
  if (typeof utils.preparePositionStopLoss === 'function') {
    const exName = pos.exchangeName ||
      (typeof utils.getExchangeNameFromAccountName === 'function'
        ? utils.getExchangeNameFromAccountName(account) : undefined);
    return utils.preparePositionStopLoss(pos, price, market, exName);
  }
  const step   = market.precision?.amount || 0;
  const amount = nativeSizeOf(pos, market);
  if (!(amount > 0) || amount < step) throw new Error('position size unknown — stop left unchanged');
  const tick = market.precision?.price || 0;
  return {
    amount: step ? utils.math.adjust(amount, step) : amount,
    price:  tick ? utils.math.adjust(price, tick) : price,
  };
}

// cancel the old stops, then place the prepared one
async function swapStop(symbol, account, closeSide, oldStops, amount, price) {
  const { orders, constants } = api;
  if (oldStops.length > 0) await orders.cancelOrders(account, oldStops);
  try {
    await orders.placeStopLossOrder(symbol, account, closeSide, {
      type: constants.OrderType.StopLoss,
      amount,
      price,
      triggerType: constants.OrderStopTriggerType.MarkPrice,
    });
  } catch (e) {
    if (oldStops.length === 0) throw e;
    throw new Error((e?.message || e) + ' — the old stop was already cancelled, so ' + symbol + ' has NO stop now');
  }
}
// ─────────────────────────────────────────────────────────────

// The armed position, read from its OWN account: the positions hook may
// cover only the active account, so an arm on another one would never fire.
function armedPosition(a, hookPositions, activeAccount) {
  const { exchange, utils } = api;
  let list = [];
  try { list = exchange.getPositions({ symbol: a.symbol, account: a.account }) || []; } catch (e) { list = []; }
  let p = list.find((x) => x.side === a.side && Math.abs(x.contracts) > 0);
  if (!p) {
    p = (hookPositions || []).find((x) =>
      x.symbol === a.symbol && x.side === a.side && Math.abs(x.contracts) > 0 &&
      (x.account == null ? a.account === activeAccount : x.account === a.account));
  }
  if (!p) return null;
  return Object.assign({}, p, { account: a.account, ticker: p.ticker || utils.getTicker(a.symbol, a.account) });
}

// an account counts as loaded while it shows any position — a disconnected
// account reads empty and must not lose its arms
function accountLoaded(account, hookPositions, activeAccount) {
  if (account === activeAccount) return true;
  if ((hookPositions || []).some((x) => x.account === account)) return true;
  try { return (api.exchange.getPositions({ account }) || []).some((x) => Math.abs(x.contracts) > 0); }
  catch (e) { return false; }
}

async function moveToBE(p) {
  const { utils, toast, constants } = api;
  const { PositionSide, OrderSide } = constants;
  const market    = utils.getMarket(p.symbol, p.account);
  const closeSide = p.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;
  // sized and rounded first — a refusal throws with the old stop untouched
  const prep     = prepareStop(p, p.entryPrice, market, p.account);
  const oldStops = protectiveStopsOf(p.symbol, p.account, closeSide);
  await swapStop(p.symbol, p.account, closeSide, oldStops, prep.amount, prep.price);
  toast.success('Auto-BE: ' + p.symbol + ' on ' + p.account + ' SL moved to entry (' + utils.formatNumber(prep.price) + ')');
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
  const positions = usePositions({ includeMultipleAccounts: true }) || [];
  const firedRef  = React.useRef({});

  // other accounts' prices don't re-render this hotkey, so tick on a timer too
  const [, setTick] = React.useState(0);
  React.useEffect(() => {
    const id = setInterval(() => setTick((n) => (n + 1) % 1000000), WATCH_SECS * 1000);
    return () => clearInterval(id);
  }, []);

  // watcher — re-runs on every refresh and tick; each arm is read from its
  // own account, so switching symbol or account never pauses it
  React.useEffect(() => {
    const keys = Object.keys(armed || {});
    if (keys.length === 0) return;
    let changed = false;
    const next = { ...armed };
    keys.forEach((key) => {
      const a = next[key];
      if (!a) return;
      const p = armedPosition(a, positions, activeAccount);
      if (!p) {
        // disarm only when we can actually see this account's data —
        // otherwise a disconnected account would wrongly lose its arm
        if (accountLoaded(a.account, positions, activeAccount)) {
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
        api.toast.error('Auto-BE failed on ' + p.symbol + ' on ' + p.account + ': ' + (e?.message || e))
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
