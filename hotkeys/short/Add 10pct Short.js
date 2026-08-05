// ============================================================
//  ADD 10% SHORT — market sell of 10% of the current short position.
//  If an SL exists, cancels it and re-places at the same price
//  sized to the new full position after the add.
//  Hedged-mode safe: targets only the short side explicitly.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide, PositionSide, OrderStopTriggerType } = constants;

    try {
      const positions = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
      const position  = positions && positions.find(p => p.side === PositionSide.Short);
      if (!position || !position.contracts) {
        toast.error('No short position on ' + activeSymbol);
        return;
      }

      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep   = market.precision.amount;
      const minAmt    = market.limits?.amount?.min || 0;
      const posNative = position.extra?.contractsNative || position.contracts;
      const addNative = utils.math.adjust(posNative * 0.1, amtStep);

      if (addNative <= 0 || (minAmt && addNative < minAmt)) {
        toast.error('Add size too small: ' + addNative);
        return;
      }

      // Capture existing short SL (stop_market buy) before the add
      const openOrders = exchange.getOrders({ symbol: activeSymbol, account: activeAccount, status: 'open' });
      const existingSL = openOrders.find(o =>
        o.type === constants.OrderType.StopLoss && o.side === OrderSide.Buy
      );
      const slPrice = existingSL?.price || null;

      // Place the add
      await orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
        amount: addNative,
        reduceOnly: false,
      });

      // Refresh SL at same price with new full position size
      if (existingSL && slPrice) {
        // Poll until position updates
        let newPosNative = posNative;
        for (let i = 0; i < 20; i++) {
          const fresh    = exchange.getPositions({ symbol: activeSymbol, account: activeAccount });
          const freshPos = fresh && fresh.find(p => p.side === PositionSide.Short);
          const freshNative = freshPos?.extra?.contractsNative || freshPos?.contracts || 0;
          if (freshNative > posNative) { newPosNative = freshNative; break; }
          await utils.sleep(150);
        }

        await orders.cancelOrder(activeAccount, existingSL);
        await orders.placeStopLossOrder(activeSymbol, activeAccount, OrderSide.Buy, {
          amount: newPosNative,
          price: slPrice,
          triggerType: OrderStopTriggerType.MarkPrice,
        });
        toast.success('Added 10% to short — SL refreshed at ' + slPrice + ' for ' + newPosNative);
      } else {
        toast.success('Added 10% (' + addNative + ') to short ' + activeSymbol);
      }
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
