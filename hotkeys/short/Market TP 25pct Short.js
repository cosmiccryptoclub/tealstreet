// ============================================================
//  MARKET TP 25% SHORT — market buys 25% of the short position.
//  Hedged-mode safe: targets only the short side explicitly.
//  Reduce-only so it cannot flip into a long.
//  Module API 7.0.6: sized in native contracts (nativeSizeOf).
// ============================================================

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

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide, PositionSide } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Short);
      if (!position || !position.contracts) {
        toast.error('No short position on ' + activeSymbol);
        return;
      }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep = market.precision.amount;
      const minAmt  = market.limits?.amount?.min || 0;

      const posNative = nativeSizeOf(position, market);
      if (!(posNative >= amtStep)) {
        toast.error('Position size unknown on ' + activeSymbol + ' — nothing sent');
        return;
      }
      const tpNative  = utils.math.adjust(posNative * 0.25, amtStep);

      if (!(tpNative > 0) || (minAmt && tpNative < minAmt)) {
        toast.error('TP size too small: ' + tpNative);
        return;
      }

      await orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Buy, {
        amount: tpNative,
        reduceOnly: true,
      });

      const coin = Math.abs(position.contracts) * tpNative / posNative;
      toast.success('Market TP 25% short: bought ' + utils.formatNumber(coin) + ' ' + (market.base || activeSymbol));
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
