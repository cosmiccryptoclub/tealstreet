// ============================================================
//  SET BREAKEVEN SL SHORT — cancels existing short SL orders then
//  places a full-size stop at the tick-rounded avg entry price.
//  (orders.setBreakeven submits an unrounded trigger price, which
//  some exchanges reject — so the SL is placed explicitly.)
//  Hedged-mode safe: targets only the short side explicitly.
//  Module API 7.0.6: the new stop is sized and rounded BEFORE the
//  old one is cancelled, so a refusal leaves the old stop in place.
// ============================================================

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

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { utils, exchange, toast, constants } = api;
    const { PositionSide, OrderSide } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Short);
      if (!position || !position.contracts) {
        toast.error('No short position on ' + activeSymbol);
        return;
      }
      if (!(position.entryPrice > 0)) { toast.error('No entry price on ' + activeSymbol); return; }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      // sized and rounded first — throws (old stop untouched) if the size is unknown
      const prep = prepareStop(position, position.entryPrice, market, activeAccount);

      // a short SL must trigger above the current price — impossible if the position is in loss
      const ticker = utils.getTicker(activeSymbol, activeAccount);
      const mark   = ticker?.mark || ticker?.last;
      if (mark && mark >= prep.price) {
        toast.error('Price is at/above entry — cannot set breakeven SL on a losing short');
        return;
      }

      // replace the short's stops (stop_market buy = SL on a short)
      const oldStops = protectiveStopsOf(activeSymbol, activeAccount, OrderSide.Buy);
      await swapStop(activeSymbol, activeAccount, OrderSide.Buy, oldStops, prep.amount, prep.price);

      toast.success('Breakeven SL set at ' + utils.formatNumber(prep.price) + ' (short ' + activeSymbol + ')');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
