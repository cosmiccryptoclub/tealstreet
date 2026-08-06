// ============================================================
//  SCATTER TPs SHORT — reduce-only limit buys totalling TOTAL_FRAC
//  of the short position, spread START_PCT% to END_PCT% below the
//  position's AVERAGE ENTRY price (not the current mark).
//  Hedged-mode safe: targets only the short side explicitly.
//  Drag individual orders to your desired levels after placement.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const TOTAL_FRAC = 0.30;  // fraction of the position covered by TPs (0.30 = 30%)
const N          = 5;     // number of TP limit orders
const START_PCT  = 0.4;   // first TP distance below avg entry (%)
const END_PCT    = 0.6;   // last TP distance below avg entry (%)
// ─────────────────────────────────────────────────────────────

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

      const refPrice = position.entryPrice;
      if (!refPrice) { toast.error('No entry price on ' + activeSymbol + ' position'); return; }

      const tickSize  = market.precision.price;
      const amtStep   = market.precision.amount;
      const minAmt    = market.limits?.amount?.min || 0;

      const posNative   = position.extra?.contractsNative || position.contracts;
      const sliceNative = utils.math.adjust(posNative * (TOTAL_FRAC / N), amtStep);

      if (sliceNative <= 0 || (minAmt && sliceNative < minAmt)) {
        toast.error('TP slice too small — short position may be too small');
        return;
      }

      const pctStep = (END_PCT - START_PCT) / (N - 1);
      for (let i = 0; i < N; i++) {
        const pct   = START_PCT + i * pctStep;
        const price = utils.math.adjust(refPrice * (1 - pct / 100), tickSize);
        await orders.placeLimitOrder(activeSymbol, activeAccount, OrderSide.Buy, {
          amount: sliceNative,
          price,
          reduceOnly: true,
          timeInForce: constants.OrderTimeInForce.GoodTillCancel,
        });
      }

      toast.success(
        'Scatter TPs short: ' + N + ' × ' + sliceNative +
        ' (' + (TOTAL_FRAC * 100) + '% total) −' + START_PCT + '% to −' + END_PCT + '% from entry'
      );
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
