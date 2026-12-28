// ============================================================
//  ADD 10% SHORT — market sell of 10% of the current short position.
//  If an SL exists, re-places it at the same price sized to the
//  new full position once the add shows in the position.
//  Hedged-mode safe: targets only the short side explicitly.
//  Module API 7.0.6: sized in native contracts; the new stop is
//  sized BEFORE the old one is cancelled.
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
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide, OrderType, PositionSide } = constants;
    const findShort = () => (exchange.getPositions({ symbol: activeSymbol, account: activeAccount }) || [])
      .find(p => p.side === PositionSide.Short);

    try {
      const position = findShort();
      if (!position || !position.contracts) {
        toast.error('No short position on ' + activeSymbol);
        return;
      }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep   = market.precision.amount;
      const minAmt    = market.limits?.amount?.min || 0;
      const posNative = nativeSizeOf(position, market);
      if (!(posNative >= amtStep)) {
        toast.error('Position size unknown on ' + activeSymbol + ' — nothing sent');
        return;
      }
      const addNative = utils.math.adjust(posNative * 0.1, amtStep);

      if (!(addNative > 0) || (minAmt && addNative < minAmt)) {
        toast.error('Add size too small: ' + addNative);
        return;
      }

      // the short's fixed stops (stop_market buy), captured before the add;
      // the tightest trigger (lowest on a short) is kept
      const oldStops = protectiveStopsOf(activeSymbol, activeAccount, OrderSide.Buy)
        .filter(o => o.type === OrderType.StopLoss);
      const slPrice = oldStops.reduce((best, o) =>
        (o.price > 0 && (best == null || o.price < best) ? o.price : best), null);

      // Place the add
      await orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
        amount: addNative,
        reduceOnly: false,
      });

      if (slPrice == null) {
        toast.success('Added 10% (' + utils.formatNumber(Math.abs(position.contracts) * 0.1) + ' ' +
          (market.base || '') + ') to short ' + activeSymbol);
        return;
      }

      // wait (up to ~4 s) for the add to show in the position
      let fresh = null;
      for (let i = 0; i < 40; i++) {
        const p = findShort();
        if (p && nativeSizeOf(p, market) > posNative + amtStep / 2) { fresh = p; break; }
        await utils.sleep(100);
      }
      if (!fresh) {
        toast.warning('Added 10% to short ' + activeSymbol + ', but the position has not updated yet — ' +
          'the SL still covers the old size. Resize it in Position Monitor.');
        return;
      }

      const prep = prepareStop(fresh, slPrice, market, activeAccount);
      await swapStop(activeSymbol, activeAccount, OrderSide.Buy, oldStops, prep.amount, prep.price);
      toast.success('Added 10% to short — SL re-placed at ' + utils.formatNumber(prep.price) + ' for the full position');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
