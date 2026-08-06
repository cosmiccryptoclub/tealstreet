// ============================================================
//  SHORT ENTRY (SWARM)
//  Sets max leverage for the symbol before entry.
//  Randomised market sell slices summing to SIZE_PCT of account balance.
//  No auto SL or TPs — place manually after entry.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const SIZE_PCT         = 0.01;  // fraction of balance per trade (0.01 = 1%, 0.02 = 2%, …)
const MIN_NOTIONAL_USD = 10;    // floor — never risk less than this regardless of balance
const MAX_LEVERAGE     = 50;    // hard cap — uses the symbol's max leverage up to this ceiling
const SWARM_SLICES     = 5;     // max number of concurrent order slices (reduced automatically if exchange minimum prevents it)
const SWARM_IRREGULAR  = true;  // randomise slice weights so prints don't look uniform
// ─────────────────────────────────────────────────────────────

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide } = constants;

    const balance = api.exchange.getBalance(activeAccount);
    const NOTIONAL_USD = Math.max((balance?.total || 0) * SIZE_PCT, MIN_NOTIONAL_USD);
    if ((balance?.total || 0) <= 0) { toast.error('Balance unavailable — cannot size position'); return; }

    try {
      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep = market.precision.amount;
      const minAmt  = market.limits?.amount?.min || 0;
      const maxLev  = market.limits?.leverage?.max;
      const lev     = maxLev ? Math.min(maxLev, MAX_LEVERAGE) : MAX_LEVERAGE;

      try {
        await exchange.setLeverage(activeAccount, activeSymbol, lev);
      } catch (e) {
        api.log.warn('setLeverage skipped: ' + (e?.message || e));
      }

      const totalNative = utils.convertNotionalToNative(NOTIONAL_USD, activeSymbol, activeAccount);
      const maxFit      = minAmt > 0 ? Math.floor(totalNative / minAmt) : SWARM_SLICES;
      const actualSlices = Math.min(SWARM_SLICES, maxFit);
      if (actualSlices < 1) {
        toast.error('Below exchange minimum — $' + NOTIONAL_USD.toFixed(0) + ' is too small for even 1 order');
        return;
      }

      let weights = [];
      for (let i = 0; i < actualSlices; i++) {
        weights.push(SWARM_IRREGULAR ? (0.5 + Math.random()) : 1);
      }
      const weightSum = weights.reduce((a, b) => a + b, 0);

      let slices = weights.map((w) => utils.math.adjust(totalNative * (w / weightSum), amtStep));
      slices = slices.filter((s) => s > 0);

      await Promise.all(
        slices.map((amount) =>
          orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
            amount,
            reduceOnly: false,
          })
        )
      );

      toast.success('Short $' + NOTIONAL_USD.toFixed(0) + ' @ ' + lev + 'x');
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
