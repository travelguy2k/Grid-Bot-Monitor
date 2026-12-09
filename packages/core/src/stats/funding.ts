export interface FundingEntry {
  ts: number;
  /** Signed: + received, − paid. */
  amount: number;
}

export interface FundingTotals {
  net: number;
  paid: number;
  received: number;
}

export function fundingTotals(entries: FundingEntry[], from = -Infinity, to = Infinity): FundingTotals {
  let paid = 0;
  let received = 0;
  for (const e of entries) {
    if (e.ts < from || e.ts >= to) continue;
    if (e.amount < 0) paid += -e.amount;
    else received += e.amount;
  }
  return { net: received - paid, paid, received };
}

/** "Funding has eaten 12% of grid profit." Positive when funding was a net cost. */
export function fundingShareOfGridProfit(netFunding: number, gridProfit: number): number | null {
  if (!(gridProfit > 0)) return null;
  return (-netFunding / gridProfit) * 100;
}

/**
 * Estimated next funding payment for the position. With a positive rate, longs pay shorts.
 * `position` is signed (+ long, − short); notional = |position| × mark price.
 */
export function estimateNextFunding(position: number, markPrice: number, rate: number): number {
  return -position * markPrice * rate;
}

/**
 * Funding per bot when two bots share a symbol: Pionex's per-bot totalFundingFee is preferred.
 * Without it, symbol-level funding can't be split and is shown per symbol.
 */
export function fundingAttribution(
  perBotTotal: number | null,
  botsOnSymbol: number,
): 'per_bot' | 'per_symbol' {
  if (perBotTotal !== null) return 'per_bot';
  return botsOnSymbol > 1 ? 'per_symbol' : 'per_bot';
}

/** Net = grid profit + unrealized − trading fees ± funding. */
export function netProfit(
  gridProfit: number,
  unrealized: number,
  fees: number | null,
  funding: number,
): number {
  return gridProfit + unrealized - (fees ?? 0) + funding;
}
