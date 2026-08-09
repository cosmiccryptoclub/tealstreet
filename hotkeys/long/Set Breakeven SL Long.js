// ============================================================
//  SET BREAKEVEN SL LONG — cancels existing long SL orders then
//  places a full-size stop at the tick-rounded avg entry price.
//  (orders.setBreakeven submits an unrounded trigger price, which
//  some exchanges reject — so the SL is placed explicitly.)
//  Hedged-mode safe: targets only the long side explicitly.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Long);
      if (!position || !position.contracts) {
        toast.error('No long position on ' + activeSymbol);
        return;
      }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const bePrice   = utils.math.adjust(position.entryPrice, market.precision.price);
      const posNative = position.extra?.contractsNative || position.contracts;

      // a long SL must trigger below the current price — impossible if the position is in loss
      const ticker = utils.getTicker(activeSymbol, activeAccount);
      const mark   = ticker?.mark || ticker?.last;
      if (mark && mark <= bePrice) {
        toast.error('Price is at/below entry — cannot set breakeven SL on a losing long');
        return;
      }

      // Cancel existing long SLs (stop_market sell = SL on a long)
      const allOrders  = exchange.getOrders({ symbol: activeSymbol, account: activeAccount, status: 'open' });
      const existingSL = allOrders.filter(o =>
        (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === OrderSide.Sell
      );
      if (existingSL.length > 0) {
        await orders.cancelOrders(activeAccount, existingSL);
      }

      await orders.placeStopLossOrder(activeSymbol, activeAccount, OrderSide.Sell, {
        amount: posNative,
        price: bePrice,
        triggerType: OrderStopTriggerType.MarkPrice,
      });

      toast.success('Breakeven SL set at ' + utils.formatNumber(bePrice) + ' (long ' + activeSymbol + ')');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
