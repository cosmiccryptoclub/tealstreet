// ============================================================
//  CANCEL LONG LIMITS (KEEP SL) — cancels only the limit orders
//  associated with the long side on the active symbol:
//    - Long entry limits:  type='limit', side='buy',  reduceOnly=false
//    - Long TP limits:     type='limit', side='sell', reduceOnly=true
//  Preserves: long SL (stop_market sell), short-side limits.
//  Hedged-mode safe: does not touch short limits or any SL orders.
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
          (o.side === OrderSide.Buy  && !o.reduceOnly) ||   // long entry limits
          (o.side === OrderSide.Sell &&  o.reduceOnly)      // long TP limits
        )
      );

      if (toCancel.length === 0) {
        toast.info('No long limit orders to cancel on ' + activeSymbol);
        return;
      }

      await orders.cancelOrders(activeAccount, toCancel);

      toast.success('Cancelled ' + toCancel.length + ' long order(s) on ' + activeSymbol + ' — SL preserved');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
