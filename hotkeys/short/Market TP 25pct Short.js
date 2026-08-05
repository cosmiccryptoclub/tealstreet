// ============================================================
//  MARKET TP 25% SHORT — market buys 25% of the short position.
//  Hedged-mode safe: targets only the short side explicitly.
//  Reduce-only so it cannot flip into a long.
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
      const position  = positions && positions.find(p => p.side === PositionSide.Short);
      if (!position || !position.contracts) {
        toast.error('No short position on ' + activeSymbol);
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

      await orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Buy, {
        amount: tpNative,
        reduceOnly: true,
      });

      toast.success('Market TP 25% short: bought ' + tpNative + ' ' + activeSymbol);
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
