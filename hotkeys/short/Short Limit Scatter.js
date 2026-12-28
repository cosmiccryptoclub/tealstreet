// ============================================================
//  SHORT LIMIT SCATTER — places up to MAX_N limit sell orders staggered
//  from START_PCT% to END_PCT% above the current mark price.
//  Total size = POSITION_USD notional, split evenly across orders.
//  Module API 7.0.6: leverage via api.orders; an unknown size
//  sends nothing (and leaves leverage alone).
//  Purpose: create individually draggable entry limits above price.
// ============================================================

// ── CONFIG ───────────────────────────────────────────────────
const POSITION_USD = 100;   // total position size in USD (notional, incl. leverage — margin used = this / leverage)
const MAX_LEVERAGE = 50;    // hard cap — uses the symbol's max leverage up to this ceiling
const MAX_N        = 5;     // max number of limit orders (reduced automatically if exchange minimum prevents it)
const START_PCT    = 0.1;   // first order distance above mark (%)
const END_PCT      = 0.5;   // last order distance above mark (%)
// ─────────────────────────────────────────────────────────────

function useHotkeyHandler() {
  const { useActiveSymbol, useActiveAccount } = api.hooks;
  const [activeSymbol] = useActiveSymbol();
  const [activeAccount] = useActiveAccount();

  return async () => {
    const { orders, utils, toast, constants } = api;
    const { OrderSide } = constants;

    const NOTIONAL_USD = POSITION_USD;

    try {
      const market = utils.getMarket(activeSymbol, activeAccount);
      if (!market) { toast.error('No market for ' + activeSymbol); return; }

      const ticker = utils.getTicker(activeSymbol, activeAccount);
      if (!ticker) { toast.error('No ticker for ' + activeSymbol); return; }

      const refPrice = ticker.mark || ticker.last || ticker.ask;
      if (!(refPrice > 0)) { toast.error('No price for ' + activeSymbol + ' yet — nothing sent'); return; }
      const tickSize = market.precision.price;
      const amtStep  = market.precision.amount;
      const minAmt   = market.limits?.amount?.min || 0;
      const maxLev   = market.limits?.leverage?.max;
      const lev      = maxLev ? Math.min(maxLev, MAX_LEVERAGE) : MAX_LEVERAGE;

      const totalNative = utils.convertNotionalToNative(NOTIONAL_USD, activeSymbol, activeAccount, refPrice);

      // NaN = unknown since Module API 5.0.0 — refuse before anything is sent
      if (!Number.isFinite(totalNative) || !(amtStep > 0)) {
        toast.error('Size unknown on ' + activeSymbol + ' (no price or market data yet) — nothing sent');
        return;
      }
      const totalSteps  = Math.floor(totalNative / amtStep + 1e-9);
      const minSteps    = Math.max(1, Math.ceil(minAmt / amtStep - 1e-9));
      const N           = Math.min(MAX_N, Math.floor(totalSteps / minSteps));
      if (N < 1) {
        toast.error('Below exchange minimum — $' + NOTIONAL_USD.toFixed(0) + ' is too small for even 1 order');
        return;
      }

      // whole lot-steps per slice so the total never exceeds the target notional
      const sliceNotional = NOTIONAL_USD / N;
      const sliceNative   = utils.math.adjust(Math.floor(totalSteps / N) * amtStep, amtStep);

      // every write goes through api.orders since Module API 4.0.0 (the old
      // api.exchange.setLeverage fallback is gone); set only once the size is known
      try {
        if (typeof orders.setLeverage !== 'function') throw new Error('api.orders.setLeverage not available in this build');
        await orders.setLeverage(activeAccount, activeSymbol, lev);
      } catch (e) {
        toast.error('setLeverage failed: ' + (e?.message || e) + ' — limits will fill at current leverage');
      }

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
