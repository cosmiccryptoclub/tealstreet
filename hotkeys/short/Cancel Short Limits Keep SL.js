// ============================================================
//  CANCEL SHORT LIMITS (KEEP SL) — cancels only the limit orders
//  associated with the short side on the active symbol:
//    - Short entry limits: type='limit', side='sell', reduceOnly=false
//    - Short TP limits:    type='limit', side='buy',  reduceOnly=true
//  Preserves: short SL (stop_market buy), long-side limits.
//  Hedged-mode safe: does not touch long limits or any SL orders.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, exchange, toast, constants } = api;
    const { OrderSide } = constants;

    try {
      const allOrders = exchange.getOrders({
        symbol: activeSymbol,
        account: activeAccount,
        status: 'open',
      });

      const toCancel = allOrders.filter(o =>
        o.type === 'limit' && (
          (o.side === OrderSide.Sell && !o.reduceOnly) ||   // short entry limits
          (o.side === OrderSide.Buy  &&  o.reduceOnly)      // short TP limits
        )
      );

      if (toCancel.length === 0) {
        toast.info('No short limit orders to cancel on ' + activeSymbol);
        return;
      }

      await orders.cancelOrders(activeAccount, toCancel);

      toast.success('Cancelled ' + toCancel.length + ' short order(s) on ' + activeSymbol + ' — SL preserved');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
