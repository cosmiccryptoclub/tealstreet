// ============================================================
//  SET BREAKEVEN SL LONG — cancels existing long SL (stop_market
//  sell orders) then sets a new SL at entry price via setBreakeven.
//  Pre-cancel avoids stacking a duplicate SL on the same position.
//  Hedged-mode safe: targets only the long side explicitly.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, exchange, toast, constants } = api;
    const { PositionSide, OrderSide } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Long);
      if (!position || !position.contracts) {
        toast.error('No long position on ' + activeSymbol);
        return;
      }

      // Cancel existing long SL (stop_market sell = SL on a long)
      const allOrders  = exchange.getOrders({ symbol: activeSymbol, account: activeAccount, status: 'open' });
      const existingSL = allOrders.filter(o =>
        o.type === constants.OrderType.StopLoss && o.side === OrderSide.Sell
      );
      if (existingSL.length > 0) {
        await orders.cancelOrders(activeAccount, existingSL);
      }

      await orders.setBreakeven(position);

      toast.success('Breakeven SL set at ' + position.entryPrice + ' (long ' + activeSymbol + ')');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
