// ============================================================
//  SHORT ENTRY (SWARM)
//  Sets max leverage (capped) for the symbol before entry.
//  Randomised market sell slices summing to POSITION_USD notional.
//  No auto SL or TPs — place manually after entry.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const POSITION_USD    = 100;   // total position size in USD (notional, incl. leverage — margin used = this / leverage)
const MAX_LEVERAGE    = 50;    // hard cap — uses the symbol's max leverage up to this ceiling
const SWARM_SLICES    = 5;     // max number of concurrent order slices (reduced automatically if exchange minimum prevents it)
const SWARM_IRREGULAR = true;  // randomise slice weights so prints don't look uniform
// ─────────────────────────────────────────────────────────────

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, exchange, toast, constants } = api;
    const { OrderSide } = constants;

    const NOTIONAL_USD = POSITION_USD;

    try {
      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const amtStep = market.precision.amount;
      const minAmt  = market.limits?.amount?.min || 0;
      const maxLev  = market.limits?.leverage?.max;
      const lev     = maxLev ? Math.min(maxLev, MAX_LEVERAGE) : MAX_LEVERAGE;

      // setLeverage lives on api.exchange in newer builds, api.orders in this one;
      // both take (accountName, symbol, leverage)
      const levHome = typeof exchange.setLeverage === 'function' ? exchange
                    : typeof orders.setLeverage === 'function' ? orders : null;
      let levApplied = false;
      try {
        if (!levHome) throw new Error('setLeverage not available in this build');
        await levHome.setLeverage(activeAccount, activeSymbol, lev);
        levApplied = true;
      } catch (e) {
        toast.error('setLeverage failed: ' + (e?.message || e) + ' — entering at current leverage');
      }

      const totalNative = utils.convertNotionalToNative(NOTIONAL_USD, activeSymbol, activeAccount);
      const totalSteps  = Math.floor(totalNative / amtStep + 1e-9);
      const minSteps    = Math.max(1, Math.ceil(minAmt / amtStep - 1e-9));
      const nSlices     = Math.min(SWARM_SLICES, Math.floor(totalSteps / minSteps));
      if (nSlices < 1) {
        toast.error('Below exchange minimum — $' + NOTIONAL_USD.toFixed(0) + ' is too small for even 1 order');
        return;
      }

      // allocate whole lot-steps so the total never exceeds the target notional
      const counts = new Array(nSlices).fill(minSteps);
      let rem = totalSteps - minSteps * nSlices;
      for (let i = 0; rem > 0; rem--, i++) {
        const idx = SWARM_IRREGULAR ? Math.floor(Math.random() * nSlices) : i % nSlices;
        counts[idx] += 1;
      }
      const slices = counts.map((c) => utils.math.adjust(c * amtStep, amtStep));

      await Promise.all(
        slices.map((amount) =>
          orders.placeMarketOrder(activeSymbol, activeAccount, OrderSide.Sell, {
            amount,
            reduceOnly: false,
          })
        )
      );

      toast.success('Short $' + NOTIONAL_USD.toFixed(0) + (levApplied ? ' @ ' + lev + 'x' : ' (leverage unchanged)'));
    } catch (error) {
      api.toast.error('Failed: ' + (error instanceof Error ? error.message : 'unknown'));
    }
  };
}
