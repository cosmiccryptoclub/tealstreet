const { antd, hooks, utils, components, constants } = api;
const { useMemo } = React;
const h = React.createElement;
const { Table, Tag, Card, Row, Col, Statistic, Space, Button } = antd;
const { ColoredNumber } = components;
const { PositionSide, OrderSide, OrderType, OrderStopTriggerType } = constants;

const FUNDING_PAYMENTS_PER_DAY = 3;

// cancel all SLs on this position's side and re-place one at the same
// trigger price sized to the full current position
const resizeSL = async (r, sl) => {
  const { orders, exchange, toast } = api;
  try {
    const fresh = exchange.getPositions({ symbol: r.symbol, account: r.account });
    const pos = fresh && fresh.find((p) => p.side === r.side);
    if (!pos || !pos.contracts) { toast.error('Position no longer open on ' + r.symbol); return; }
    const posNative = pos.extra?.contractsNative || pos.contracts;

    const closeSide = r.side === PositionSide.Long ? OrderSide.Sell : OrderSide.Buy;
    const all = exchange.getOrders({ symbol: r.symbol, account: r.account, status: 'open' });
    const slOrders = all.filter((o) =>
      (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) && o.side === closeSide
    );
    if (slOrders.length > 0) await orders.cancelOrders(r.account, slOrders);

    await orders.placeStopLossOrder(r.symbol, r.account, closeSide, {
      amount: posNative,
      price: sl.price,
      triggerType: OrderStopTriggerType.MarkPrice,
    });
    toast.success('SL resized to full position @ ' + utils.formatNumber(sl.price));
  } catch (e) {
    api.toast.error('SL resize failed: ' + (e?.message || e));
  }
};

const Component = () => {
  const [activeAccount] = hooks.useActiveAccount();

  const positions = hooks.usePositions({ account: activeAccount });
  const balance   = hooks.useBalance(activeAccount);

  const privacy     = hooks.usePrivacyMode();
  const privacyMode = privacy('') === '****';
  const MASK        = '****';
  const fmtUsd = (v) => privacy(utils.formatCurrency(v));
  const fmtAmt = (v) => privacy(utils.formatNumber(v));

  const openOrders = hooks.useOrders({ account: activeAccount, status: 'open' });

  const slMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      const isStop = o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss;
      if (!isStop) return;
      if (o.reduceOnly === false && o.close !== true) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      if (!map[key]) {
        map[key] = o;
      } else {
        if (posSide === PositionSide.Long  && o.price > map[key].price) map[key] = o;
        if (posSide === PositionSide.Short && o.price < map[key].price) map[key] = o;
      }
    });
    return map;
  }, [openOrders]);

  // total SL coverage per symbol-side (all SL orders summed, for size-mismatch detection)
  const slTotalMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      const isStop = o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss;
      if (!isStop) return;
      if (o.reduceOnly === false && o.close !== true) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      map[key] = (map[key] || 0) + (o.amount || 0);
    });
    return map;
  }, [openOrders]);

  const closeOrdersMap = useMemo(() => {
    const map = {};
    openOrders.forEach((o) => {
      if (o.type === OrderType.StopLoss || o.type === OrderType.TrailingStopLoss) return;
      const posSide = o.side === OrderSide.Sell ? PositionSide.Long : PositionSide.Short;
      const key = `${o.symbol}-${posSide}`;
      const remaining = o.remaining ?? Math.max(0, (o.amount || 0) - (o.filled || 0));
      if (remaining <= 0) return;
      if (!map[key]) map[key] = { amount: 0, notional: 0, count: 0 };
      map[key].amount   += remaining;
      map[key].notional += remaining * (o.price || 0);
      map[key].count    += 1;
    });
    return map;
  }, [openOrders]);

  const accountBal    = balance?.total || 0;
  const marginUsed    = balance?.used  || 0;
  const marginFree    = balance?.free  || 0;
  const marginUtilPct = accountBal > 0 ? (marginUsed / accountBal) * 100 : 0;

  const slRiskUsd = (p, sl) => {
    if (!sl || !p.entryPrice || !p.contracts) return null;
    const signedDist = p.side === PositionSide.Long ? p.entryPrice - sl.price : sl.price - p.entryPrice;
    return signedDist * p.contracts;
  };

  const fundingInfo = (p) => {
    const rate = p.ticker?.fundingRate;
    if (rate == null) return null;
    const sideSign = p.side === PositionSide.Long ? 1 : -1;
    const dailyUsd  = (p.notional || 0) * rate * FUNDING_PAYMENTS_PER_DAY * sideSign;
    const apr       = rate * FUNDING_PAYMENTS_PER_DAY * 365 * 100;
    return { rate, apr, dailyUsd };
  };

  const accruedFunding = (p) => {
    const src = p.info || {};
    // field present but empty (e.g. Bitget totalFee before the first funding event) = nothing charged yet = 0
    for (const k of ['totalFee', 'fundingFee', 'cumFundingFee', 'totalFunding', 'funding']) {
      if (k in src) {
        const raw = src[k];
        if (raw == null || raw === '') return 0;
        const n = typeof raw === 'number' ? raw : parseFloat(raw);
        return Number.isFinite(n) ? n : 0;
      }
    }
    return null;
  };

  const stats = useMemo(() => {
    let totalPnl = 0, totalNotional = 0, totalRisk = 0, lockedProfit = 0;
    let noSlCount = 0, fundingDaily = 0, fundingAccrued = 0, fundingAccruedKnown = false;
    positions.forEach((p) => {
      totalPnl      += p.unrealizedPnl || 0;
      totalNotional += p.notional || 0;
      const risk = slRiskUsd(p, slMap[`${p.symbol}-${p.side}`]);
      if (risk == null) noSlCount += 1;
      else if (risk > 0) totalRisk += risk;
      else lockedProfit += -risk;
      const f = fundingInfo(p);
      if (f) fundingDaily += f.dailyUsd;
      const acc = accruedFunding(p);
      if (acc != null) { fundingAccrued += acc; fundingAccruedKnown = true; }
    });
    return {
      totalPnl, totalNotional, totalRisk, lockedProfit,
      noSlCount, fundingDaily, fundingAccrued, fundingAccruedKnown,
      totalPnlPct:      accountBal > 0 ? (totalPnl / accountBal) * 100 : 0,
      totalNotionalPct: accountBal > 0 ? (totalNotional / accountBal) * 100 : 0,
      totalRiskPct:     accountBal > 0 ? (totalRisk / accountBal) * 100 : 0,
      fundingDailyPct:  accountBal > 0 ? (fundingDaily / accountBal) * 100 : 0,
    };
  }, [positions, slMap, accountBal]);

  const columns = [
    {
      title: 'Position',
      key: 'position',
      render: (_, r) => {
        const f = fundingInfo(r);
        const paying = f && f.dailyUsd > 0;
        const dailyTiny = f && Math.abs(f.dailyUsd) < 0.005;
        const fundColor = paying ? '#fa8c16' : '#3f8600';
        return h(Space, { direction: 'vertical', size: 2 },
          h(Tag, { color: r.side === PositionSide.Long ? 'green' : 'red', style: { margin: 0 } },
            r.side === PositionSide.Long ? 'LONG' : 'SHORT'),
          h('strong', { style: { fontSize: 12 } }, r.symbol),
          f && h('div', { style: { fontSize: 11, color: fundColor } }, (f.rate * 100).toFixed(4) + '%'),
          f && h('div', { style: { fontSize: 11, color: fundColor } },
            dailyTiny
              ? privacy('<$0.01') + '/day'
              : (paying ? '-' : '+') + fmtUsd(Math.abs(f.dailyUsd)) + '/day'
          )
        );
      },
    },
    {
      title: 'Size / % Acct',
      key: 'size',
      render: (_, r) => {
        const pct  = accountBal > 0 ? (r.notional / accountBal) * 100 : 0;
        const base = utils.getMarket(r.symbol, r.account)?.base || '';
        return h('div', null,
          h('div', null, fmtAmt(r.contracts) + (base ? ' ' + base : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7 } }, fmtUsd(r.notional)),
          h('div', { style: { fontSize: 11, color: '#faad14' } }, pct.toFixed(1) + '% of acct')
        );
      },
    },
    {
      title: 'PnL / ROE / R',
      key: 'pnl',
      render: (_, r) => {
        const initialMargin  = (r.contracts * r.entryPrice) / (r.leverage || 1);
        const roe            = initialMargin > 0 ? (r.unrealizedPnl / initialMargin) * 100 : 0;
        const pnlAcctPct     = accountBal > 0 ? ((r.unrealizedPnl || 0) / accountBal) * 100 : 0;
        const risk           = slRiskUsd(r, slMap[`${r.symbol}-${r.side}`]);
        const riskIsMeaningful = risk != null && risk > 0.01;
        const rMultiple      = riskIsMeaningful ? (r.unrealizedPnl || 0) / risk : null;
        const rLabel         = rMultiple != null
          ? (Math.abs(rMultiple) > 99 ? (rMultiple > 0 ? '>99' : '<-99') : rMultiple.toFixed(2)) + 'R'
          : null;
        return h(ColoredNumber, { value: r.unrealizedPnl },
          h('div', null, fmtUsd(r.unrealizedPnl)),
          h('div', { style: { fontSize: 11, opacity: 0.8 } }, roe.toFixed(2) + '% ROE'),
          h('div', { style: { fontSize: 11, opacity: 0.8 } }, pnlAcctPct.toFixed(2) + '% of acct'),
          rLabel && h('div', {
            style: { fontSize: 11, fontWeight: 600, color: rMultiple >= 1 ? '#3f8600' : rMultiple >= 0 ? '#faad14' : '#cf1322' }
          }, rLabel),
          risk != null && !riskIsMeaningful && h('div', { style: { fontSize: 11, fontWeight: 600, color: '#3f8600' } }, 'risk-free')
        );
      },
    },
    {
      title: 'Stop Loss',
      key: 'sl',
      render: (_, r) => {
        const sl = slMap[`${r.symbol}-${r.side}`];
        if (!sl) return h('span', { style: { color: '#ff4d4f', fontSize: 12 } }, '⚠ No SL');
        const curPrice = r.ticker?.mark || r.ticker?.last || r.entryPrice;
        const distPct  = curPrice > 0 ? (Math.abs(curPrice - sl.price) / curPrice) * 100 : 0;
        const risk     = slRiskUsd(r, sl) || 0;
        const riskPct  = accountBal > 0 ? (Math.abs(risk) / accountBal) * 100 : 0;

        // SL size vs position size — flag when the SL no longer covers the position
        const posNative = r.extra?.contractsNative || r.contracts;
        const slTotal   = slTotalMap[`${r.symbol}-${r.side}`] || 0;
        const market    = utils.getMarket(r.symbol, r.account);
        const step      = market?.precision?.amount || 0;
        const tol       = Math.max(step * 0.5, posNative * 0.001);
        const mismatch  = posNative > 0 && slTotal > 0 && Math.abs(slTotal - posNative) > tol;
        const coverPct  = posNative > 0 ? (slTotal / posNative) * 100 : 0;

        return h('div', null,
          h('div', { style: { color: '#ff4d4f' } }, utils.formatNumber(sl.price)),
          h('div', { style: { fontSize: 11, opacity: 0.7 } }, distPct.toFixed(2) + '% from price'),
          risk > 0
            ? h('div', { style: { fontSize: 11, color: '#fa8c16' } }, '-' + fmtUsd(risk) + ' (' + riskPct.toFixed(2) + '% acct)')
            : h('div', { style: { fontSize: 11, color: '#3f8600' } }, 'locks +' + fmtUsd(-risk) + ' (' + riskPct.toFixed(2) + '% acct)'),
          mismatch && h(Button, {
            size: 'small',
            danger: true,
            style: { marginTop: 4, fontSize: 11, animation: 'slPulse 1.2s infinite' },
            onClick: () => resizeSL(r, sl),
          }, '⚡ Resize SL (' + coverPct.toFixed(0) + '%)')
        );
      },
    },
    {
      title: 'Close Orders',
      key: 'closeOrders',
      render: (_, r) => {
        const co = closeOrdersMap[`${r.symbol}-${r.side}`];
        if (!co || co.amount <= 0) return h('span', { style: { color: '#ff4d4f', fontSize: 12 } }, '⚠ No TP');
        const coverage      = r.contracts > 0 ? (co.amount / r.contracts) * 100 : 0;
        const coverageColor = coverage >= 99.5 ? '#3f8600' : coverage > 0 ? '#fa8c16' : '#ff4d4f';
        const base          = utils.getMarket(r.symbol, r.account)?.base || '';
        return h('div', null,
          h('div', null, fmtAmt(co.amount) + (base ? ' ' + base : '')),
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            fmtUsd(co.notional) + ' · ' + co.count + ' order' + (co.count > 1 ? 's' : '')
          ),
          h('div', { style: { fontSize: 11, color: coverageColor } }, coverage.toFixed(1) + '% of position')
        );
      },
    },
    {
      title: 'Realised / B/E',
      key: 'realised',
      render: (_, r) => {
        const realised  = r.realizedPnl || 0;
        const funding   = accruedFunding(r);
        const totalPnl  = realised + (r.unrealizedPnl || 0) + (funding || 0);
        const histPos   = utils.getHistoricalPosition(r.account, r.symbol, r.side);
        const breakeven = histPos ? utils.getBreakevenPrice(histPos) : null;
        return h('div', null,
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            'Realised: ',
            h('span', { style: { color: realised >= 0 ? '#3f8600' : '#cf1322' } }, fmtUsd(realised))
          ),
          h('div', { style: { fontSize: 11, opacity: 0.7 } },
            'Funding: ',
            funding != null
              ? h('span', { style: { color: funding >= 0 ? '#3f8600' : '#cf1322' } },
                  (funding < 0 ? '-' : '+') + fmtUsd(Math.abs(funding)))
              : h('span', { style: { opacity: 0.6 } }, '—')
          ),
          h(ColoredNumber, { value: totalPnl }, h('div', null, 'Total: ' + fmtUsd(totalPnl))),
          breakeven != null && breakeven > 0 && h('div', { style: { fontSize: 11, color: '#faad14' } }, 'B/E ' + utils.formatNumber(breakeven))
        );
      },
    },
  ];

  const fundingPaying = stats.fundingDaily > 0;

  const gridStyle = { display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 8, marginBottom: 12 };

  return h('div', { style: { padding: 12 } },
    h('style', null,
      '@keyframes slPulse {' +
      '0% { box-shadow: 0 0 0 0 rgba(255,77,79,0.7); }' +
      '70% { box-shadow: 0 0 0 8px rgba(255,77,79,0); }' +
      '100% { box-shadow: 0 0 0 0 rgba(255,77,79,0); }' +
      '}'
    ),
    h('div', { style: gridStyle },
      h(Card, { size: 'small' },
        h(Statistic, { title: 'Balance', value: privacyMode ? MASK : accountBal, precision: 2, prefix: privacyMode ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, fmtUsd(marginFree) + ' free')
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: 'Unrealised PnL',
          value: privacyMode ? MASK : stats.totalPnl,
          precision: 2,
          prefix: privacyMode ? undefined : '$',
          valueStyle: { color: stats.totalPnl >= 0 ? '#3f8600' : '#cf1322' },
        }),
        h('div', { style: { fontSize: 11, marginTop: 2, color: stats.totalPnl >= 0 ? '#3f8600' : '#cf1322' } },
          stats.totalPnlPct.toFixed(2) + '% of acct'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, { title: 'Total Exposure', value: privacyMode ? MASK : stats.totalNotional, precision: 2, prefix: privacyMode ? undefined : '$' }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } }, stats.totalNotionalPct.toFixed(1) + '% of acct')
      ),
      h(Card, { size: 'small', style: { borderColor: stats.noSlCount > 0 || stats.totalRiskPct > 5 ? '#ff4d4f' : undefined } },
        h(Statistic, {
          title: 'Total Risk',
          value: stats.totalRiskPct,
          precision: 2,
          suffix: '% acct',
          valueStyle: { color: stats.totalRiskPct > 5 ? '#cf1322' : stats.totalRiskPct > 2 ? '#fa8c16' : undefined },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          fmtUsd(stats.totalRisk),
          stats.lockedProfit > 0 && h('span', { style: { color: '#3f8600' } }, ' · +' + fmtUsd(stats.lockedProfit) + ' locked')
        ),
        stats.noSlCount > 0 && h('div', { style: { fontSize: 11, color: '#ff4d4f', marginTop: 2 } },
          '⚠ ' + stats.noSlCount + ' position' + (stats.noSlCount > 1 ? 's' : '') + ' without SL'
        )
      ),
      h(Card, { size: 'small', style: { borderColor: marginUtilPct > 80 ? '#ff4d4f' : undefined } },
        h(Statistic, {
          title: 'Margin Used',
          value: marginUtilPct,
          precision: 1,
          suffix: '%',
          valueStyle: { color: marginUtilPct > 80 ? '#cf1322' : marginUtilPct > 50 ? '#fa8c16' : undefined },
        }),
        h('div', { style: { fontSize: 11, opacity: 0.7, marginTop: 2 } },
          fmtUsd(marginUsed) + ' used · ' + fmtUsd(marginFree) + ' free'
        )
      ),
      h(Card, { size: 'small' },
        h(Statistic, {
          title: 'Funding / Day',
          value: privacyMode ? MASK : (fundingPaying ? '-' : '+') + utils.formatCurrency(Math.abs(stats.fundingDaily)),
          valueStyle: { color: fundingPaying ? '#fa8c16' : '#3f8600' },
        }),
        h('div', { style: { fontSize: 11, marginTop: 2, color: fundingPaying ? '#fa8c16' : '#3f8600' } },
          (fundingPaying ? '-' : '+') + Math.abs(stats.fundingDailyPct).toFixed(3) + '% of acct/day'
        ),
        stats.fundingAccruedKnown && h('div', {
          style: { fontSize: 11, marginTop: 2, color: stats.fundingAccrued < 0 ? '#fa8c16' : '#3f8600' }
        }, 'Σ ' + (stats.fundingAccrued < 0 ? '-' : '+') + fmtUsd(Math.abs(stats.fundingAccrued)) + ' paid on open positions')
      )
    ),
    h(Table, {
      dataSource: positions,
      columns: columns,
      rowKey: (r) => `${r.account}-${r.symbol}-${r.side}`,
      pagination: false,
      size: 'small',
      scroll: { x: 'max-content' },
      locale: { emptyText: 'No open positions' },
    })
  );
};

return Component;
