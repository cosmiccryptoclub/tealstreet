// ============================================================
//  SHORT LIMIT SCATTER — places up to MAX_N limit sell orders staggered
//  from START_PCT% to END_PCT% above the current mark price.
//  Total size = SIZE_PCT of balance, split evenly across orders.
//  Purpose: create individually draggable entry limits above price.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const SIZE_PCT         = 0.01;  // fraction of balance per trade (0.01 = 1%, 0.02 = 2%, …)
const MIN_NOTIONAL_USD = 10;    // floor — never risk less than this regardless of balance
const MAX_N            = 5;     // max number of limit orders (reduced automatically if exchange minimum prevents it)
const START_PCT        = 0.1;   // first order distance above mark (%)
const END_PCT          = 0.5;   // last order distance above mark (%)
// ─────────────────────────────────────────────────────────────

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, toast, constants } = api;
    const { OrderSide } = constants;

    const balance = api.exchange.getBalance(activeAccount);
    const NOTIONAL_USD = Math.max((balance?.total || 0) * SIZE_PCT, MIN_NOTIONAL_USD);
    if ((balance?.total || 0) <= 0) { toast.error('Balance unavailable — cannot size position'); return; }

    try {
      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const ticker = utils.getTicker(activeSymbol, activeAccount);
      if (!ticker) { toast.error('No ticker for ' + activeSymbol); return; }

      const refPrice = ticker.mark || ticker.last || ticker.ask;
      const tickSize = market.precision.price;
      const amtStep  = market.precision.amount;
      const minAmt   = market.limits?.amount?.min || 0;

      const totalNative = utils.convertNotionalToNative(NOTIONAL_USD, activeSymbol, activeAccount, refPrice);
      const maxFit      = minAmt > 0 ? Math.floor(totalNative / minAmt) : MAX_N;
      const N           = Math.min(MAX_N, maxFit);
      if (N < 1) {
        toast.error('Below exchange minimum — $' + NOTIONAL_USD.toFixed(0) + ' is too small for even 1 order');
        return;
      }

      const sliceNotional = NOTIONAL_USD / N;
      const sliceNative   = utils.math.adjust(
        utils.convertNotionalToNative(sliceNotional, activeSymbol, activeAccount, refPrice),
        amtStep
      );

      const pctStep = N > 1 ? (END_PCT - START_PCT) / (N - 1) : 0;
      for (let i = 0; i < N; i++) {
        const pct   = START_PCT + i * pctStep;
        const price = utils.math.adjust(refPrice * (1 + pct / 100), tickSize);
        await orders.placeLimitOrder(activeSymbol, activeAccount, OrderSide.Sell, {
          amount: sliceNative,
          price,
          reduceOnly: false,
          timeInForce: constants.OrderTimeInForce.GoodTillCancel,
        });
      }

      toast.success(
        'Short limit scatter: ' + N + ' × $' + sliceNotional.toFixed(0) +
        ' from +' + START_PCT + '% to +' + END_PCT + '%'
      );
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
