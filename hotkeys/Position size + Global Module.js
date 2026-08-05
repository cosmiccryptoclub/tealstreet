//  Global Module

// ============================================================
//  GLOBAL MODULE  —  shared trade config
//  Exports the ATOM itself (plus defaults). Hotkeys read/write it
//  by calling api.jotai.useAtom / useAtomValue / useSetAtom on it
//  directly — we do NOT wrap hooks here (that pattern is fragile
//  across the global boundary).
// ============================================================

export const tradeConfigAtom = api.jotai.createStorageAtom('trade-config', {
  posSize:  1000,            // USD notional — your global "$pos_size"
  leverage: 5,              // leverage applied before entry
  slPct:    0.5,            // stop-loss distance (%)
  tpPcts:   [0.5, 1, 1.5],  // TP ladder distances (%)
  tpTotalFrac: 0.5,         // total fraction of position taken by TPs
});