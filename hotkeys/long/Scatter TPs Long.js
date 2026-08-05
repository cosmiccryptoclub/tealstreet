// ============================================================
//  SCATTER TPs LONG — 5 reduce-only limit sells totalling 30%
//  of the long position, spread +0.1% to +0.5% above mark price.
//  Hedged-mode safe: targets only the long side explicitly.
//  Each order = 6% of long position. Drag to your desired levels.
// ============================================================

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  const TOTAL_FRAC = 0.30;
  const N          = 5;
  const START_PCT  = 0.1;
  const END_PCT    = 0.5;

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

      const ticker = utils.getTicker(activeSymbol, activeAccount);
      if (!ticker) { toast.error('No ticker for ' + activeSymbol); return; }

      const refPrice  = ticker.mark || ticker.last;
      const tickSize  = market.precision.price;
      const amtStep   = market.precision.amount;
      const minAmt    = market.limits?.amount?.min || 0;

      const posNative   = position.extra?.contractsNative || position.contracts;
      const sliceNative = utils.math.adjust(posNative * (TOTAL_FRAC / N), amtStep);

      if (sliceNative <= 0 || (minAmt && sliceNative < minAmt)) {
        toast.error('TP slice too small — long position may be too small');
        return;
      }

      const pctStep = (END_PCT - START_PCT) / (N - 1);
      for (let i = 0; i < N; i++) {
        const pct   = START_PCT + i * pctStep;
        const price = utils.math.adjust(refPrice * (1 + pct / 100), tickSize);
        await orders.placeLimitOrder(activeSymbol, activeAccount, OrderSide.Sell, {
          amount: sliceNative,
          price,
          reduceOnly: true,
          timeInForce: constants.OrderTimeInForce.GoodTillCancel,
        });
      }

      toast.success(
        'Scatter TPs long: ' + N + ' × ' + sliceNative +
        ' (' + (TOTAL_FRAC * 100) + '% total) +' + START_PCT + '% to +' + END_PCT + '%'
      );
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
