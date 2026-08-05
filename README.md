# Tealstreet Custom Hotkeys & Position Monitor

Custom hotkey scripts and a Position Monitor module for the [Tealstreet](https://tealstreet.io) trading platform. Built for a Stream Deck XL (8×4) with `Ctrl+Alt+Shift` as the global modifier.

![Stream Deck XL — Trading - BTC profile](images/streamdeck.png)

[![Layout](layouts/layout-v1.png)](layouts/layout-v1.png)

---

## What's included

| Path | Description |
|------|-------------|
| `layouts/layout-v1.json` | Panel layout — import via Tealstreet → Layouts |
| `layouts/theme-v1.json` | Colour theme — import via Tealstreet → Themes |
| `layouts/layout-v1.png` | Screenshot of the layout |
| `hotkeys/long/` | Long-side entry and management scripts |
| `hotkeys/short/` | Short-side entry and management scripts (mirrored) |
| `modules/Position Monitor.js` | Custom module — live position table with funding, risk, close-order coverage |
| `scripts/` | Utility scripts to focus/launch Tealstreet from Stream Deck |
| `hotkey-bindings.md` | Full Stream Deck XL key layout and assignments |
| `ts_api_reference.md` | Tealstreet Custom Module API reference (v2.x) |

---

## Layout & Theme

A single-monitor layout built for active futures trading. Import `layout-v1.json` and `theme-v1.json` via Tealstreet's Layouts and Themes menus respectively.

### Panel arrangement

| Panel | Position | Tabs |
|-------|----------|------|
| **Favourite Markets** | Full-width top strip (collapsed tab bar) | Watchlist bar — quick symbol switching without taking up vertical space |
| **Place Order** | Left column, top | Limit / Market / Quick / TWAP / Scaled / TP/SL — full bracket order entry with size presets |
| **Margin** | Left column, below order | Adjusted Balance, Unrealised PnL, Wallet Balance, Available/Used Margin, Long/Short Exposure |
| **Chart** | Centre, large | Chart · Equity Curve · History — main price action with TradingView integration |
| **Position Monitor** | Top right | Custom Module showing live position stats (see below) — also has a Screener tab |
| **Fills / CLI / Exchange Log** | Right, below Position Monitor | Fills tab active by default; CLI and raw exchange log also accessible |
| **Ticker Trades** | Far right column | Live order-flow tape — recent prints with price and notional size, colour-coded by direction |
| **Open Positions / Closed Positions** | Bottom left | Position table with ROI/ROE toggle; Closed Positions tab for trade history |
| **Open Orders / TWAP / Chasers** | Bottom centre | Order management; TWAP and Chaser order controls on separate tabs |
| **Risk Profiler** | Full-width bottom strip | Scenario analysis — models PnL, margin, and balance at different price levels |

### Theme

Pure black base with a cyan/coral buy-sell palette, dark TradingView integration, and blue tab accents.

| Role | Colour |
|------|--------|
| Background | `#000000` — pure black throughout |
| Buy / Long | `#0ba7da` — cyan-blue (candle bodies, buy buttons, order-side labels) |
| Sell / Short | `#fa6b67` — coral-red (candle bodies, sell buttons, order-side labels) |
| Secondary accent | `#FBFF14` — yellow (alerts, highlights) |
| Tertiary accent | `#00D9FF` — bright cyan |
| Active tab | `#1c8eb7` — blue tab bar |
| Table background | `#23232e` — deep navy |
| Table zebra | `#2b2b36` |
| Input background | `#444456` |

TradingView candle styling matches the theme: cyan wicks/borders for bullish candles, coral for bearish. Chart background is pure black with a subtle dark gradient.

---

## Stream Deck Layout

```
Col:      1           2           3           4           5           6           7           8
       ┌───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┐
Row 1  │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 2  │🟢 L TP25% │🔴 L Cancel│🟡 L B/E   │  [free]   │  [free]   │🟡 S B/E   │🔴 S Cancel│🟢 S TP25% │
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 3  │🟠 L Limits│🟢 L TP Sct│  [free]   │  [free]   │  [free]   │  [free]   │🟢 S TP Sct│🟠 S Limits│
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 4  │🔵 L Entry │🟣 L Add10%│  [free]   │⚪ Focus TS│  [free]   │  [free]   │🟣 S Add10%│🔴 S Entry │
       └───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┘
```

**Design principle**: Long on the left, Short on the right — mirrored layout so muscle memory is symmetrical. Entries on the outer corners (Col 1 / Col 8, Row 4).

---

## Hotkey Reference

All bindings use **Ctrl + Alt + Shift** as the modifier. No conflicts with Chrome, Edge, or Windows 11 system shortcuts.

### Long (left side)

| Key | Label | Script | What it does |
|-----|-------|--------|--------------|
| `Q` | L Entry | `Market Buy + Set SL + Set TP1.js` | 5 randomised market buy slices (swarm), sets max leverage before entry |
| `W` | L Limits | `Long Limit Scatter.js` | 5 limit buys from −0.1% to −0.5% below mark — draggable entry ladder |
| `E` | L Add 10% | `Add 10pct Long.js` | Market buy 10% of current long position size |
| `R` | L TP 25% | `Market TP 25pct Long.js` | Market sell 25% of long position (reduce-only) |
| `T` | L TP Sct | `Scatter TPs Long.js` | 5 reduce-only limit sells = 30% of position, spread +0.1% → +0.5% |
| `Z` | L B/E | `Set Breakeven SL Long.js` | Cancel existing SL, set new SL at entry price |
| `C` | L Cancel | `Cancel Long Limits Keep SL.js` | Cancel all long entry limits and TP limits; preserve SL |

### Short (right side)

| Key | Label | Script | What it does |
|-----|-------|--------|--------------|
| `A` | S Entry | `Market Short + Set SL + Set TP1.js` | 5 randomised market sell slices (swarm), sets max leverage before entry |
| `S` | S Limits | `Short Limit Scatter.js` | 5 limit sells from +0.1% to +0.5% above mark — draggable entry ladder |
| `D` | S Add 10% | `Add 10pct Short.js` | Market sell 10% of current short position size |
| `F` | S TP 25% | `Market TP 25pct Short.js` | Market buy 25% of short position (reduce-only) |
| `G` | S TP Sct | `Scatter TPs Short.js` | 5 reduce-only limit buys = 30% of position, spread −0.1% → −0.5% |
| `X` | S B/E | `Set Breakeven SL Short.js` | Cancel existing SL, set new SL at entry price |
| `V` | S Cancel | `Cancel Short Limits Keep SL.js` | Cancel all short entry limits and TP limits; preserve SL |

---

## Position sizing

Entry scripts (**L Entry**, **S Entry**, **L Limits**, **S Limits**) automatically calculate **1% of your account balance** as position size at the time the key is pressed — no manual input required. Max leverage for the symbol is set before each market entry.

---

## Position Monitor module

A custom React module that runs inside Tealstreet (Custom Module API v2.x). Displays all open positions in a live table with:

- **Size / % Acct** — notional exposure as a percentage of balance
- **PnL / ROE / R** — unrealised PnL, return on equity, and R-multiple vs your stop distance
- **Stop Loss** — stop price, distance from mark, and dollar risk (or locked profit if SL > entry)
- **Funding** — current funding rate, APR, daily cost/income
- **Close Orders** — TP limit coverage as a % of position size
- **Realised / B/E** — realised PnL + any accrued funding, breakeven price from historical position

Summary cards at the top show total balance, unrealised PnL, total exposure, total risk across all positions, margin utilisation, and aggregate funding.

---

## Swarm entry pattern

The market entry scripts split the order into 5 randomised-weight concurrent market orders that sum to the full position size. They hit the book simultaneously — this doesn't reduce taker fees, but disguises the print size and avoids a single large market order moving price against you.

---

## API compatibility

Scripts are written for the **Tealstreet Custom Module API v2.x**. Key points:

- All modules use `React.createElement` (no JSX) to avoid the `react/jsx-runtime` sync-require issue in v2.x
- UI components are accessed via `api.antd` (not `api.ui`)
- Hotkey handlers end with `return Component;`
- Balance is read via `api.exchange.getBalance(accountName)` (sync, inside the async handler)

---

## Scripts (Windows utility)

`scripts/opentealstreet.bat` + `opentealstreet.ps1` — bind to a Stream Deck button to focus Tealstreet if it's already running, or launch it if not. Uses `$env:LOCALAPPDATA` so no path editing needed on a standard Tealstreet install.

---

## Setup

**Layout & Theme**
1. Tealstreet → Layouts → Import → select `layouts/layout-v1.json`
2. Tealstreet → Themes → Import → select `layouts/theme-v1.json`

**Position Monitor**
3. Open a Custom Module panel, paste the contents of `modules/Position Monitor.js`

**Hotkeys**
4. Tealstreet → Custom Hotkeys → create a new hotkey, paste the script, assign `Ctrl+Alt+Shift+<key>`
5. Bind the same shortcuts to Stream Deck buttons (one button per hotkey)

See `hotkey-bindings.md` for the full key assignment reference.
