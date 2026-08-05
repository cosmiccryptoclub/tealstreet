// ============================================================
//  SHORT ENTRY (SWARM)
//  Sets max leverage for the symbol before entry.
//  5 randomised market sell slices summing to 1% of account balance.
//  No auto SL or TPs — place manually after entry.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  const SWARM_SLICES    = 5;
  const SWARM_IRREGULAR = true;

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide } = constants;

    const balance = api.exchange.getBalance(activeAccount);
    const NOTIONAL_USD = (balance?.total || 0) * 0.01;
    if (NOTIONAL_USD <= 0) { toast.error('Balance unavailable — cannot size position'); return; }

    try {
      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep = market.precision.amount;
      const minAmt  = market.limits?.amount?.min || 0;
      const maxLev  = market.limits?.leverage?.max;

      if (maxLev) {
        try {
          await exchange.setLeverage(activeAccount, activeSymbol, maxLev);
        } catch (e) {
          api.log.warn('setLeverage skipped: ' + (e?.message || e));
        }
      }

      const totalNative = utils.convertNotionalToNative(NOTIONAL_USD, activeSymbol, activeAccount);

      let weights = [];
      for (let i = 0; i < SWARM_SLICES; i++) {
        weights.push(SWARM_IRREGULAR ? (0.5 + Math.random()) : 1);
      }
      const weightSum = weights.reduce((a, b) => a + b, 0);

      let slices = weights.map((w) => utils.math.adjust(totalNative * (w / weightSum), amtStep));
      slices = slices.filter((s) => s > 0 && (minAmt ? s >= minAmt : true));
      if (slices.length === 0) {
        toast.error('Swarm slices too small — balance too low or min order size too large');
        return;
      }

      await Promise.all(
        slices.map((amount) =>
          orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
            amount,
            reduceOnly: false,
          })
        )
      );

      toast.success('Short $' + NOTIONAL_USD.toFixed(0) + ' @ ' + maxLev + 'x');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
