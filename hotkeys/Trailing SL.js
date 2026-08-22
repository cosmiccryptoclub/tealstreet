// ============================================================
//  TRAILING SL (bind to any spare key)
//  Press to arm/disarm a trailing stop for the active symbol's
//  position. Choose when trailing starts — at +X% from entry, at
//  +X% from the price when you arm (lets you trail an underwater
//  position on a bounce), or immediately — then set the trail %
//  behind price, the check interval, and what % of the position
//  the stop covers (the rest runs free).
//
//  Behaviour: once activated, every check the stop is pulled up
//  to price − trail% (long) / price + trail% (short). It NEVER
//  moves backwards, so it ratchets in profit as price runs and
//  stays put on pullbacks. Activation is one-way: once trailing
//  starts it keeps trailing even if price dips back.
//
//  Client-side: only trails while Tealstreet is open. The stop
//  itself is a real exchange order, so it still protects you
//  when the app is closed — it just stops being moved.
//  Hedged-safe: a side toggle appears when both sides are open.
// ============================================================

// ── CONFIG (popup defaults) ──────────────────────────────────
const DEF_ACTIVATION_PCT = 10;   // price move in your favour before trailing starts
const DEF_TRAIL_PCT      = 1;    // distance the stop sits behind price
const DEF_CHECK_SECS     = 60;   // how often to re-evaluate (seconds)
const DEF_COVER_PCT      = 95;   // % of the position the stop covers
const DEF_BASIS          = 'entry'; // measure activation from 'entry' or 'armed' (price when armed)
const PRESET_TRAIL       = [0.5, 1, 2];
const PRESET_CHECK       = [15, 60, 300];
// ─────────────────────────────────────────────────────────────

const trailArmedAtom = api.jotai.createStorageAtom('trail-sl-armed-v1', {});

// price the stop should sit at right now, given the live price
function trailStopPrice(price, side, trailPct, tick) {
  const { utils, constants } = api;
  const raw = side === constants.PositionSide.Long
    ? price * (1 - trailPct / 100)
    : price * (1 + trailPct / 100);
  return utils.math.adjust(raw, tick);
}

// cancel this side's stops and place a fresh one at `stopPrice`
// covering coverPct of the position
async function moveStop(p, stopPrice, coverPct) {
  const { orders, exchange, utils, constants } = api;
  const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;

  const market  = utils.getMarket(p.symbol, p.account);
  const amtStep = market?.precision?.amount || 0;
  const minAmt  = market?.limits?.amount?.min || 0;

  const posNative = p.extra?.contractsNative || p.contracts;
  let amount = amtStep > 0
    ? utils.math.adjust(Math.floor((posNative * coverPct / 100) / amtStep + 1e-9) * amtStep, amtStep)
    : posNative * coverPct / 100;
  if (amount <= 0 || (minAmt && amount < minAmt)) {
    throw new Error('cover size below exchange minimum');
  }

  const closeSide = p.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;
  const all = exchange.getOrders({ symbol: p.symbol, account: p.account, status: 'open' }) || [];
  const slOrders = all.filter((o) =>
    (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === closeSide
  );
  if (slOrders.length > 0) await orders.cancelOrders(p.account, slOrders);

  await orders.placeStopLossOrder(p.symbol, p.account, closeSide, {
    amount,
    price: stopPrice,
    triggerType: OrderStopTriggerType.MarkPrice,
  });
  return amount;
}

function TrailForm(props) {
  const h = React.createElement;
  const { utils, constants, antd } = api;
  const { Button } = antd;
  const { PositionSide } = constants;
  const { positions, account, symbol, armed, onArm, onDisarm, onClose } = props;

  // antd static modals ignore the app theme, and this build uses a custom
  // class prefix so selectors can't find the shell — climb from our content
  // to the first ancestor with an opaque background and paint it dark inline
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
  const pos      = positions.find((p) => p.side === side) || positions[0];
  const isLong   = pos.side === PositionSide.Long;
  const key      = account + '|' + symbol + '|' + pos.side;
  const existing = armed && armed[key];

  const [actPct, setActPct]     = React.useState(existing ? existing.activationPct : DEF_ACTIVATION_PCT);
  const [trailPct, setTrailPct] = React.useState(existing ? existing.trailPct : DEF_TRAIL_PCT);
  const [checkS, setCheckS]     = React.useState(existing ? existing.checkSecs : DEF_CHECK_SECS);
  const [coverPct, setCoverPct] = React.useState(existing ? existing.coverPct : DEF_COVER_PCT);
  const [basis, setBasis]       = React.useState(existing ? (existing.basis || 'entry') : DEF_BASIS);

  const market  = utils.getMarket(symbol, account);
  const tick    = market?.precision?.price || 0;
  const amtStep = market?.precision?.amount || 0;
  const base    = market?.base || '';
  const ticker  = utils.getTicker(symbol, account);
  const entry   = pos.entryPrice || 0;
  const mark    = ticker?.mark || ticker?.last || entry;
  const posNative = pos.extra?.contractsNative || pos.contracts;

  const actN   = Math.max(0, Math.min(500, Number(actPct)   || 0));
  const trailN = Math.max(0.05, Math.min(90, Number(trailPct) || 0));
  const checkN = Math.max(5, Math.min(3600, Math.round(Number(checkS) || 0)));
  const coverN = Math.max(1, Math.min(100, Number(coverPct) || 0));

  // activation is measured from entry, or from the price at the moment you arm
  // (the latter lets you arm a trail on an underwater position); 'now' skips
  // waiting entirely and starts trailing on this press
  const instant   = basis === 'now';
  const basePrice = basis === 'armed'
    ? (existing && existing.basis === 'armed' ? existing.basePrice : mark)
    : entry;
  const movePct   = basePrice > 0 ? ((isLong ? mark - basePrice : basePrice - mark) / basePrice) * 100 : 0;
  const entryPct  = entry > 0 ? ((isLong ? mark - entry : entry - mark) / entry) * 100 : 0;
  const activateP = utils.math.adjust(basePrice * (isLong ? 1 + actN / 100 : 1 - actN / 100), tick);
  const already   = instant || movePct >= actN;
  // where the stop would sit the moment trailing starts
  const firstStop = trailStopPrice(already ? mark : activateP, pos.side, trailN, tick);
  const lockPct   = entry > 0 ? ((isLong ? firstStop - entry : entry - firstStop) / entry) * 100 : 0;
  const coverAmt  = amtStep > 0
    ? Math.floor((posNative * coverN / 100) / amtStep + 1e-9) * amtStep
    : posNative * coverN / 100;
  const runnerAmt = Math.max(0, posNative - coverAmt);

  const fieldStyle = {
    width: 70, padding: '2px 6px', background: '#141414', color: '#eee',
    border: '1px solid #444', borderRadius: 4,
  };
  const rowStyle = { display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 8 };
  const statLine = (label, value, color, tip) =>
    h('div', { style: { display: 'flex', justifyContent: 'space-between', fontSize: 11, marginBottom: 2 }, title: tip },
      h('span', { style: { opacity: 0.6 } }, label),
      h('span', { style: color ? { color } : undefined }, value)
    );
  const presetRow = (label, presets, val, setVal, suffix, tip) =>
    h('div', { style: rowStyle, title: tip },
      h('span', { style: { fontSize: 12 } }, label),
      h('div', null,
        presets.map((v) => h(Button, {
          key: 'p' + v,
          size: 'small',
          type: Number(val) === v ? 'primary' : 'default',
          style: { marginLeft: 6, fontSize: 11 },
          onClick: () => setVal(v),
        }, v + suffix)),
        h('input', { type: 'number', value: val, style: Object.assign({}, fieldStyle, { marginLeft: 6 }),
          onChange: (e) => setVal(e.target.value) })
      )
    );

  return h('div', { ref: rootRef, style: { color: '#eee' } },
    h('div', { style: { fontWeight: 600, marginBottom: 4 } },
      'Trailing SL — ' + symbol + ' ' + (isLong ? 'long' : 'short')),
    h('div', { style: { fontSize: 11, opacity: 0.7, marginBottom: 12 } },
      instant
        ? 'The stop is placed ' + trailN + '% behind price now and follows it up, never moving back. Trails only while Tealstreet is open.'
        : 'Once trailing starts the stop follows ' + trailN +
          '% behind price and never moves back. Trails only while Tealstreet is open.'),

    positions.length > 1 && h('div', { style: { marginBottom: 10 } },
      h(Button, {
        size: 'small', type: side === PositionSide.Long ? 'primary' : 'default',
        style: { marginRight: 6 }, onClick: () => setSide(PositionSide.Long),
      }, 'LONG'),
      h(Button, {
        size: 'small', type: side === PositionSide.Short ? 'primary' : 'default',
        onClick: () => setSide(PositionSide.Short),
      }, 'SHORT')
    ),

    existing && h('div', { style: { fontSize: 11, color: '#faad14', marginBottom: 10 } },
      existing.activated
        ? '● ACTIVE — trailing ' + existing.trailPct + '% behind, checking every ' + existing.checkSecs + 's'
        : '○ ARMED — waiting for +' + existing.activationPct + '% from ' +
          (existing.basis === 'armed'
            ? utils.formatNumber(existing.basePrice) + ' (armed price)'
            : 'entry') +
          ' (set ' + new Date(existing.armedAt).toLocaleTimeString() + ')'
    ),

    h('div', { style: rowStyle, title: 'Entry +% waits for profit measured from your average entry · Now +% measures from the price when you arm (use on an underwater position) · Immediately starts trailing on this press' },
      h('span', { style: { fontSize: 12 } }, 'Start trailing'),
      h('div', null,
        h(Button, {
          size: 'small', type: basis === 'entry' ? 'primary' : 'default',
          style: { marginLeft: 6, fontSize: 11 }, onClick: () => setBasis('entry'),
        }, 'Entry +%'),
        h(Button, {
          size: 'small', type: basis === 'armed' ? 'primary' : 'default',
          style: { marginLeft: 6, fontSize: 11 }, onClick: () => setBasis('armed'),
        }, 'Now +%'),
        h(Button, {
          size: 'small', type: basis === 'now' ? 'primary' : 'default',
          style: { marginLeft: 6, fontSize: 11 }, onClick: () => setBasis('now'),
        }, 'Immediately')
      )),
    basis !== 'now' && h('div', { style: rowStyle, title: 'How far price must move in your favour from the chosen basis before trailing begins' },
      h('span', { style: { fontSize: 12 } }, 'Activate at +%'),
      h('input', { type: 'number', min: 0, max: 500, step: 0.5, value: actPct, style: fieldStyle,
        onChange: (e) => setActPct(e.target.value) })),
    presetRow('Trail behind %', PRESET_TRAIL, trailPct, setTrailPct, '%',
      'How far behind the current price the stop sits once trailing'),
    presetRow('Check every', PRESET_CHECK, checkS, setCheckS, 's',
      'How often the stop is re-evaluated and moved up. Shorter = tighter tracking, more order updates'),
    h('div', { style: rowStyle, title: 'Share of the position the stop covers — the remainder keeps running with no stop' },
      h('span', { style: { fontSize: 12 } }, 'Cover % of pos'),
      h('input', { type: 'number', min: 1, max: 100, step: 1, value: coverPct, style: fieldStyle,
        onChange: (e) => setCoverPct(e.target.value) })),

    h('div', { style: { background: '#141414', borderRadius: 6, padding: 10, marginBottom: 12, marginTop: 10 } },
      statLine('Entry', utils.formatNumber(entry) +
        ' (' + (entryPct >= 0 ? '+' : '') + entryPct.toFixed(2) + '%)',
        entryPct >= 0 ? '#3f8600' : '#cf1322',
        'Average entry price and your current PnL move against it'),
      statLine('Current price', utils.formatNumber(mark)),
      basis === 'armed' && statLine('Basis', utils.formatNumber(basePrice) + ' (price now)', '#0ba7da',
        'Activation is measured from this price, frozen when you arm'),
      !instant && statLine('Move from basis', (movePct >= 0 ? '+' : '') + movePct.toFixed(2) + '%',
        movePct >= 0 ? '#3f8600' : '#cf1322'),
      instant
        ? statLine('Activates', 'immediately on arm', '#0ba7da')
        : statLine('Activates at', utils.formatNumber(activateP) + ' (' + (isLong ? '+' : '−') + actN +
            '% from ' + (basis === 'armed' ? 'now' : 'entry') + ')'),
      statLine(already ? 'Stop starts at' : 'First stop ≈', utils.formatNumber(firstStop) +
        ' (' + (lockPct >= 0 ? 'locks +' : 'risks ') + lockPct.toFixed(2) + '% vs entry)',
        lockPct >= 0 ? '#3f8600' : '#fa8c16',
        'Where the stop lands when trailing starts — negative means the first stop is still below entry'),
      statLine('Stop covers', utils.formatNumber(coverAmt) + (base ? ' ' + base : '') + ' (' + coverN + '%)'),
      runnerAmt > 0 && statLine('Runs free', utils.formatNumber(runnerAmt) + (base ? ' ' + base : ''), '#faad14',
        'This part of the position has no stop and keeps running'),
      !instant && already && statLine('⚠ Note', 'already past activation — starts trailing immediately', '#faad14')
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
          activationPct: instant ? 0 : actN,
          trailPct: trailN, checkSecs: checkN, coverPct: coverN,
          basis, basePrice: basis === 'entry' ? null : mark,
          activated: instant,          // 'Immediately' skips the wait
          armedAt: Date.now(),
        }),
      }, instant ? 'Start trailing now' : existing ? 'Re-arm' : 'Arm trail')
    )
  );
}

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount, usePositions } = api.hooks;
  const { PositionSide, OrderSide, OrderType } = api.constants;
  const [activeSymbol]  = useActiveSymbol();
  const [activeAccount] = useActiveAccount();
  const [armed, setArmed] = api.jotai.useAtom(trailArmedAtom);
  const positions = usePositions({ includeMultipleAccounts: true });
  const lastCheck = React.useRef({});
  const busy      = React.useRef(false);

  // watcher — throttled per record by its own check interval
  React.useEffect(() => {
    const keys = Object.keys(armed || {});
    if (keys.length === 0 || busy.current) return;
    const now = Date.now();
    const next = { ...armed };
    let changed = false;
    const work = [];

    keys.forEach((key) => {
      const a = next[key];
      if (!a) return;
      const p = positions.find((x) =>
        x.symbol === a.symbol && x.side === a.side && (x.account == null || x.account === a.account)
      );
      if (!p || !p.contracts) {
        // only disarm when this account's data is actually visible
        const visible = a.account === activeAccount || positions.some((x) => x.account === a.account);
        if (visible) { delete next[key]; changed = true; }
        return;
      }
      if (lastCheck.current[key] && now - lastCheck.current[key] < a.checkSecs * 1000) return;
      lastCheck.current[key] = now;

      const mark = p.ticker?.mark || p.ticker?.last;
      if (!mark || !p.entryPrice) return;
      const isLong = p.side === PositionSide.Long;
      // activation basis: average entry, or the price frozen when armed
      const base = a.basis === 'armed' && a.basePrice > 0 ? a.basePrice : p.entryPrice;
      const movePct = ((isLong ? mark - base : base - mark) / base) * 100;

      if (!a.activated) {
        if (movePct < a.activationPct) return;
        next[key] = Object.assign({}, a, { activated: true });
        changed = true;
      }

      const tick = api.utils.getMarket(p.symbol, p.account)?.precision?.price || 0;
      const want = trailStopPrice(mark, p.side, a.trailPct, tick);

      // the resting stop IS the high-water record — only ever improve on it
      const closeSide = isLong ? OrderSide.Sell : OrderSide.Buy;
      const open = api.exchange.getOrders({ symbol: p.symbol, account: p.account, status: 'open' }) || [];
      const stops = open.filter((o) =>
        (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === closeSide
      );
      let best = null;
      stops.forEach((o) => {
        if (best == null) best = o.price;
        else best = isLong ? Math.max(best, o.price) : Math.min(best, o.price);
      });
      const improves = best == null || (isLong ? want > best + tick / 2 : want < best - tick / 2);
      if (!improves) return;
      if (isLong ? want >= mark : want <= mark) return;   // never place through price

      work.push({ p, key, want, coverPct: a.coverPct, prev: best });
    });

    if (changed) setArmed(next);
    if (work.length === 0) return;

    busy.current = true;
    (async () => {
      for (const w of work) {
        try {
          await moveStop(w.p, w.want, w.coverPct);
          api.toast.success(
            'Trail SL: ' + w.p.symbol + ' stop → ' + api.utils.formatNumber(w.want) +
            (w.prev == null ? ' (trailing started)' : '')
          );
        } catch (e) {
          api.toast.error('Trail SL failed on ' + w.p.symbol + ': ' + (e?.message || e));
        }
      }
      busy.current = false;
    })();
  });

  return async () => {
    const h = React.createElement;
    const { exchange, toast, antd } = api;

    const symPositions = (exchange.getPositions({ symbol: activeSymbol, account: activeAccount }) || [])
      .filter((p) => p.contracts > 0);
    if (symPositions.length === 0) { toast.error('No open position on ' + activeSymbol); return; }

    const modal = antd.Modal.info({
      icon: null,
      width: 400,
      maskClosable: true,
      okButtonProps: { style: { display: 'none' } },
      content: h(TrailForm, {
        positions: symPositions,
        account: activeAccount,
        symbol: activeSymbol,
        armed,
        onArm: (key, cfg) => { setArmed(Object.assign({}, armed, { [key]: cfg })); modal.destroy(); },
        onDisarm: (key) => {
          const next = Object.assign({}, armed);
          delete next[key];
          setArmed(next);
          modal.destroy();
        },
        onClose: () => modal.destroy(),
      }),
    });
  };
}
