# Tealstreet Hotkey Bindings — Stream Deck XL (8×4)

## Modifier Convention

All hotkeys use **Ctrl + Alt + Shift** as the base modifier.
No conflicts with Chrome/Edge or Windows 11 system shortcuts.

---

## Colour Key

| Colour | Type                        |
| ------ | --------------------------- |
| 🔵 Blue   | Market entry long           |
| 🔴 Red    | Market entry short / Cancel |
| 🟠 Orange | Limit entry (long & short)  |
| 🟢 Green  | Take profit (any type)      |
| 🟡 Yellow | Breakeven SL                |
| 🟣 Purple | Add to position             |
| ⚪ White  | Config / system             |

---

## Stream Deck XL Layout (final)

```
Col:      1           2           3           4           5           6           7           8
       ┌───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┬───────────┐
Row 1  │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │  [nav]    │
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 2  │🔴 L Cancel│🟡 L B/E   │  [free]   │⚪ Focus TS│  [free]   │  [free]   │🟡 S B/E   │🔴 S Cancel│
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 3  │🟢 L TP25% │🟢 L TPSct │  [free]   │🟠 ScaleTP │🟠 Auto BE │  [free]   │🟢 S TPSct │🟢 S TP25% │
       ├───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┼───────────┤
Row 4  │🔵 L Entry │🟣 L Add10%│🟠 L Limits│  [free]   │  [free]   │🟠 S Limits│🟣 S Add10%│🔴 S Entry │
       └───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┴───────────┘
```

---

## Hotkey Reference

### Long (left side)

| Position     | Colour | Label     | Hotkey               | Script                        |
| ------------ | ------ | --------- | -------------------- | ----------------------------- |
| Row 4, Col 1 | Blue   | L Entry   | Ctrl+Alt+Shift+**Q** | Market Long                   |
| Row 4, Col 3 | Orange | L Limits  | Ctrl+Alt+Shift+**W** | Long Limit Scatter            |
| Row 4, Col 2 | Purple | L Add 10% | Ctrl+Alt+Shift+**E** | Add 10pct Long                |
| Row 3, Col 1 | Green  | L TP 25%  | Ctrl+Alt+Shift+**R** | Market TP 25pct Long          |
| Row 3, Col 2 | Green  | L TP Sct  | Ctrl+Alt+Shift+**T** | Scatter TPs Long              |
| Row 2, Col 2 | Yellow | L B/E     | Ctrl+Alt+Shift+**Z** | Set Breakeven SL Long         |
| Row 2, Col 1 | Red    | L Cancel  | Ctrl+Alt+Shift+**C** | Cancel Long Limits Keep SL    |

### Short (right side)

| Position     | Colour | Label     | Hotkey               | Script                          |
| ------------ | ------ | --------- | -------------------- | ------------------------------- |
| Row 4, Col 8 | Red    | S Entry   | Ctrl+Alt+Shift+**A** | Market Short                    |
| Row 4, Col 6 | Orange | S Limits  | Ctrl+Alt+Shift+**S** | Short Limit Scatter             |
| Row 4, Col 7 | Purple | S Add 10% | Ctrl+Alt+Shift+**D** | Add 10pct Short                 |
| Row 3, Col 8 | Green  | S TP 25%  | Ctrl+Alt+Shift+**F** | Market TP 25pct Short           |
| Row 3, Col 7 | Green  | S TP Sct  | Ctrl+Alt+Shift+**G** | Scatter TPs Short               |
| Row 2, Col 7 | Yellow | S B/E     | Ctrl+Alt+Shift+**X** | Set Breakeven SL Short          |
| Row 2, Col 8 | Red    | S Cancel  | Ctrl+Alt+Shift+**V** | Cancel Short Limits Keep SL     |

---

### Generic (popup hotkeys)

| Position     | Colour | Label            | Hotkey                 | Script            |
| ------------ | ------ | ---------------- | ---------------------- | ----------------- |
| Row 3, Col 4 | Orange | Set Cust TP Lmts | Ctrl+Alt+Shift+**B**   | Scale TP Designer |
| Row 3, Col 5 | Orange | Auto BE          | Ctrl+Alt+Shift+**H**   | Auto Breakeven    |
| *unassigned* | —      | Trail SL         | *(bind a spare key)*   | Trailing SL       |

---

## Free Slots

| Position     | Hotkey               | Notes          |
| ------------ | -------------------- | -------------- |
| Row 2, Col 4 | Ctrl+Alt+Shift+**Y** | future         |
| Row 3, Col 3 | Ctrl+Alt+Shift+**2** | future         |
| Row 3, Col 6 | Ctrl+Alt+Shift+**5** | future         |
| Row 4, Col 5 | Ctrl+Alt+Shift+**M** | future         |
| Row 4, Col 6 | Ctrl+Alt+Shift+**N** | future         |
