# Tealstreet Custom Hotkeys & Position Monitor

Custom hotkey scripts and a Position Monitor module for the [Tealstreet](https://tealstreet.io) trading platform. Built for a Stream Deck XL (8×4) with `Ctrl+Alt+Shift` as the global modifier.

![Stream Deck XL — Trading - BTC profile](images/streamdeck.png)

[![Layout](images/layout-v1.png)](images/layout-v1.png)

---

## What's included

| Path | Description |
|------|-------------|
| `layouts/layout-v1.json` | Panel layout — import via Tealstreet → Layouts |
| `layouts/theme-v1.json` | Colour theme — import via Tealstreet → Themes |
| `images/` | Screenshots — layout, Position Monitor module, Stream Deck |
| `hotkeys/long/` | Long-side entry and management scripts |
| `hotkeys/short/` | Short-side entry and management scripts (mirrored) |
| `hotkeys/Scale TP Designer.js` | Popup hotkey — design a scaled TP ladder with live stats |
| `hotkeys/Auto Breakeven.js` | Popup hotkey — arm an automatic SL-to-entry move at a chosen % |
| `hotkeys/Trailing SL.js` | Popup hotkey — arm a trailing stop that ratchets behind price |
| `modules/Position Monitor.js` | Custom module — live position table across every connected account, with funding, risk, close-order coverage |
| `scripts/` | Utility scripts to focus/launch Tealstreet from Stream Deck |
| `hotkey-bindings.md` | Full Stream Deck XL key layout and assignments |
| `ts_api_reference.md` | Tealstreet Custom Module API reference (7.0.6, with migration notes from 3.0.0) |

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
Row 2  │🔴 L Cancel│🟡 L B/E   │  [free]   │⚪ Focus TS│  [free]   │  [free]   │🟡 S B/E   │🔴 S Cancel│
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 3  │🟢 L TP25% │🟢 L TP Sct│  [free]   │🟠 ScaleTP │🟠 Auto BE │  [free]   │🟢 S TP Sct│🟢 S TP25% │
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 4  │🔵 L Entry │🟣 L Add10%│🟠 L Limits│  [free]   │  [free]   │🟠 S Limits│🟣 S Add10%│🔴 S Entry │
       └───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┘
```

**Design principle**: Long on the left, Short on the right — mirrored layout so muscle memory is symmetrical. Entries on the outer corners (Col 1 / Col 8, Row 4).

---

## Hotkey Reference

All bindings use **Ctrl + Alt + Shift** as the modifier. No conflicts with Chrome, Edge, or Windows 11 system shortcuts.

### Long (left side)

| Key | Label | Script | What it does |
|-----|-------|--------|--------------|
| `Q` | L Entry | `Market Long.js` | **Swarm market long.** Enters a fixed $100 total position size (notional including leverage — at 50x that's only $2 margin). Sets the symbol to its max available leverage, hard-capped at 50x (a 150x coin gets 50x; a 10x coin gets 10x). The order is split into up to 5 concurrent market buys with randomised weights — fewer if the exchange per-order minimum requires it. No SL or TP is placed automatically — set those manually after entry. All values (`POSITION_USD`, `MAX_LEVERAGE`, slice count) are editable in the CONFIG block at the top of the script. |
| `W` | L Limits | `Long Limit Scatter.js` | **Limit entry ladder.** Same fixed $100 notional and 50x-capped max leverage as L Entry, split evenly across up to 5 GTC limit buy orders staggered from −0.1% to −0.5% below the current mark price. Each order is individually draggable in Tealstreet after placement — useful for positioning into a support level. |
| `E` | L Add 10% | `Add 10pct Long.js` | **Scale into long.** Market buys an additional 10% of your current long position size. Use to add to a winner without manually calculating a size. Once the position shows the add, the stop loss is re-placed for the full new size; if the add doesn't show within ~4 s, the old stop stays and a warning toast says so. |
| `R` | L TP 25% | `Market TP 25pct Long.js` | **Quick partial exit.** Market sells 25% of the long position at the current price (reduce-only — cannot open a new position if flat). Useful for taking quick profit without touching limit orders. |
| `T` | L TP Sct | `Scatter TPs Long.js` | **TP limit ladder.** Places 5 reduce-only limit sell orders covering 30% of the long position, spread from +0.4% to +0.6% above your average entry price (not the current mark — so the ladder stays anchored to your cost basis). Each order is draggable — set the ladder then slide individual limits to your target levels. |
| `Z` | L B/E | `Set Breakeven SL Long.js` | **Move SL to breakeven.** Sizes a full-position stop at your average entry price first, then replaces the existing long stop loss with it — if the size can't be worked out, the old stop is left untouched. In hedged mode a stop that would open a short is never cancelled. Use once a trade is in profit to remove downside risk. |
| `C` | L Cancel | `Cancel Long Limits Keep SL.js` | **Clear entries and TPs, keep SL.** Cancels all open long-side entry limit orders (non-reduce-only buys) and TP limit orders (reduce-only sells), while leaving the stop loss untouched. Use to abort a limit entry or wipe a TP ladder without removing your protection. |

### Short (right side)

| Key | Label | Script | What it does |
|-----|-------|--------|--------------|
| `A` | S Entry | `Market Short.js` | **Swarm market short.** Mirrors L Entry — fixed $100 notional, max leverage capped at 50x, split into up to 5 concurrent randomised market sell orders. No SL or TP placed automatically. Same CONFIG block at the top of the script. |
| `S` | S Limits | `Short Limit Scatter.js` | **Short limit entry ladder.** Fixed $100 notional and 50x-capped max leverage, split across up to 5 GTC limit sell orders from +0.1% to +0.5% above mark. Drag individual orders to your preferred resistance levels after placement. |
| `D` | S Add 10% | `Add 10pct Short.js` | **Scale into short.** Market sells an additional 10% of your current short position size, then re-places the stop for the full size like L Add 10%. |
| `F` | S TP 25% | `Market TP 25pct Short.js` | **Quick partial exit.** Market buys 25% of the short position (reduce-only) at current price. |
| `G` | S TP Sct | `Scatter TPs Short.js` | **Short TP limit ladder.** 5 reduce-only limit buy orders covering 30% of the short, spread from −0.4% to −0.6% below your average entry price. Draggable after placement. |
| `X` | S B/E | `Set Breakeven SL Short.js` | **Move SL to breakeven.** Mirrors L B/E: sizes the new stop at entry first, then replaces the short's stop loss. |
| `V` | S Cancel | `Cancel Short Limits Keep SL.js` | **Clear entries and TPs, keep SL.** Cancels short-side entry limits (non-reduce-only sells) and TP limits (reduce-only buys), preserving the stop loss. |

### Popup tools (generic — work on the active symbol's position, either side)

| Key | Label | Script | What it does |
|-----|-------|--------|--------------|
| `B` | Scale TP | `Scale TP Designer.js` | **Scaled TP ladder designer.** Opens a popup form: top price, bottom price, order count, and % of the position to leave open as a runner (prices prefilled from the current mark). A stats box recalculates live as you type — per-order size, total TP in coin and USD, coverage %, average exit with % from entry, estimated PnL if all orders fill (USD and % of account), amount left open, and a warning if the range would fill instantly. "Place TPs" drops evenly spaced reduce-only limits, lot-step floored. A LONG/SHORT toggle appears in hedged mode. Replaces the manual scaled-sell workflow. |
| `H` | Auto BE | `Auto Breakeven.js` | **Arm an automatic SL-to-entry move.** Popup with 3% / 5% / 10% presets plus a custom trigger (a *price* move in your favour, not ROE) and live stats: entry, current price and move, the exact trigger price. Once armed, the hotkey watches price in the background and when the trigger crosses it cancels that side's stop losses and places a full-size stop at tick-rounded entry. One-shot per arm, disarms if the position closes, persists across restarts, and pressing again shows the armed state with a Disarm button. Client-side — only watches while Tealstreet is open; your hard SL remains the offline safety net. |
| *(spare key)* | Trail SL | `Trailing SL.js` | **Arm a trailing stop.** Choose when trailing starts — at +X% from entry, at +X% from the price when you arm (so you can trail an underwater position on a bounce), or immediately — then set how far behind price the stop rides, how often it re-checks, and what % of the position it covers (the rest runs free). Once trailing, every check pulls the stop up to price − trail% and it never moves back, ratcheting profit as price runs and holding still on pullbacks. The resting stop itself is the high-water record, so restarts and manual stop moves are respected. Live preview shows the activation price, where the first stop lands and whether that locks profit or still risks a loss. Client-side, same caveat as Auto BE. |

---

## Position Monitor module

A custom React module that runs inside Tealstreet (Custom Module API 7.0.6). Displays all open positions from every connected account in a live, sortable, filterable table.

![Position Monitor module](images/module.png)

**Several accounts.** Every account switched on in Tealstreet gets a card at the top: balance, free margin and margin use, unrealised PnL, today / week, position count, exposure and risk, and a no-SL count. Click a card to focus the summary cards and the table on that account; the **All accounts** card goes back to everything. With more than one account each row carries an account tag, and percentages are taken against that row's own account balance. Clicking a ticker on another account's row also makes that account the active one, because the order form and the hotkeys act on the active account. Accounts other than the active one are read directly every couple of seconds, so it works even where the positions hook only covers the active account.

- **Position** — side, ticker (click to switch the chart to that symbol), live funding rate with daily cost/income, and how long the position has been open with a red **stale** flag on old positions carrying no SL and no TP. A caret collapses the row to a one-line summary; **Compact all / Expand all** sit on the filter bar
- **Size / % Acct** — position size in the coin (e.g. `0.29 ETH`), notional in USD, exposure as a percentage of balance, and once a position has been trimmed, **how much of its peak size is left** (`25% of peak 0.87 ETH`) — the answer to "what's still running after TP1 and TP2"
- **PnL / ROE / R** — unrealised PnL, return on margin, % of account, R-multiple vs your stop distance, planned **R:R** (TP ladder profit ÷ SL risk), a warning when the average TP sits below breakeven, and a **trim nudge** when one position is up more than 10% of the account
- **Stop Loss** — stop price, distance, dollar risk (or locked profit), a red flag when a single position risks more than **5% of the account**, **liquidation price and distance** (orange/red as it closes in), armed auto-BE and trailing-stop indicators, and an SL → price → TP mini bar. If the SL size no longer matches the position size, a pulsing **⚡ Resize SL** button re-places it full-size at the same trigger with one click
- **Close Orders** — TP total in coin and USD, order count, and coverage %. Over-coverage warns in red; at full coverage a **Runner?** button rescales the ladder to leave a chosen % running
- **Realised / B/E** — realised PnL, combined total, and breakeven price where available

Everything worth acting on is collected into a weighted **action score** — no stop loss and imminent liquidation weigh heaviest, then SL size mismatch, over-risk and over-covered TPs, then the softer nudges. It surfaces three ways: a red **⚠ n** badge in the Position column whose tooltip lists the reasons, a **⚠ Needs action** filter, and an **⚠ Action** sort that floats the most urgent to the top.

Sorting is available both from the column headers and from an explicit **Sort** row (Action · Opened · Size · PnL · Risk · TP % · Total) that shows the active key and direction. Twelve filter chips (**⚠ Needs action · No SL · No TP · TP < 30% · Risk-free · Not risk-free · In profit · In loss · Longs · Shorts · Liq risk · Stale**) combine to slice the book. The row matching the charted symbol is highlighted. Everything carries hover tooltips, and privacy mode masks account-relative percentages as well as dollar values.

Summary cards: balance, unrealised PnL, total exposure, total risk (with an "all SLs hit" net outcome line), long/short **bias** with top-position concentration, **Today / Week** equity PnL, margin utilisation, and projected funding per day. Background alert toasts (thresholds configurable at the top of the file) fire when liquidation gets close, a position sits too long without an SL, or total risk crosses a limit.

### Position tracking and backup

Because the API has no position history, the module keeps its own: when each position was first seen, its size then, and the **largest size it has reached**. That peak is what makes the "how much is left after TP1/TP2" figure possible. It lives in browser storage, and a **Link file** button in the toolbar mirrors it to a JSON file of your choosing via the File System Access API, reading it back and merging on load — so the history survives a logout or cleared storage. A linked file needs one **Reconnect** click after each app restart (Chromium drops write permission), and **Export / Import** buttons cover hosts where file access isn't offered at all. Imports always merge, keeping the earliest sighting and largest peak, so restoring an old backup can never shrink history.

> **API limitations worth knowing** (probed against API 2.1.0): the position object carries no `info` payload and `getHistoricalPosition` returns nothing, so **per-position accrued funding cannot be shown at all** — only projected funding from the ticker — and **there is no entry timestamp**; the only field is `lastUpdate`, which refreshes constantly, and orders expose nothing better. Modules also get **no Node access** (`require`/`fs` are unreachable despite running unsandboxed), which is why file backup goes through the browser's File System Access API instead.

---

## API compatibility

Scripts are written for the **Tealstreet Custom Module API 7.0.6**. Paste a module and save it once in the editor to clear an API-version banner. Key points:

- All modules use `React.createElement` (no JSX); UI components come from `api.antd`
- **Sizes:** `position.contracts` is in the base coin, order amounts are in native contracts. Every script converts with the market's `contractSize` (inverse markets use the notional) and refuses to send an unknown or below-one-lot size rather than guess
- **Stops:** a full-position stop is sized with `utils.preparePositionStopLoss` *before* the old stop is cancelled, so a failure leaves the old stop in place. Stop orders pass `type: OrderType.StopLoss` explicitly
- **Unknown values are `NaN`** (balances, sizes) — shown as `—`, never treated as 0
- **Writes go through `api.orders.*`**, including `api.orders.setLeverage(account, symbol, leverage)`; entry scripts set leverage only after the size check passes
- TWAP `duration` is in **minutes**
- Hedged mode: a close-side order that isn't reduce-only opens the other side, so the stop-moving hotkeys never cancel it and it never counts as a take-profit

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
