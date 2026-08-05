// ============================================================
//  MARKET TP 25% LONG — market sells 25% of the long position.
//  Hedged-mode safe: targets only the long side explicitly.
//  Reduce-only so it cannot flip into a short.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide, PositionSide } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Long);
      if (!position || !position.contracts) {
        toast.error('No long position on ' + activeSymbol);
        return;
      }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep = market.precision.amount;
      const minAmt  = market.limits?.amount?.min || 0;

      const posNative = position.extra?.contractsNative || position.contracts;
      const tpNative  = utils.math.adjust(posNative * 0.25, amtStep);

      if (tpNative <= 0 || (minAmt && tpNative < minAmt)) {
        toast.error('TP size too small: ' + tpNative);
        return;
      }

      await orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
        amount: tpNative,
        reduceOnly: true,
      });

      toast.success('Market TP 25% long: sold ' + tpNative + ' ' + activeSymbol);
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
