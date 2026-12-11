import type { Fill, Scenario, SessionState } from "./types.ts";

export interface Metrics {
  /** Final equity against the starting cash, in percent: 12.5 means +12.5 %. */
  totalReturnPct: number;
  /** Largest peak-to-trough fall of the daily equity, in percent, as a positive number: 20 means -20 %. */
  maxDrawdownPct: number;
  feesPaidEur: number;
  /** Number of fills, buys and sells together. */
  fillCount: number;
  sellCount: number;
  /** Share of sell fills closed with a gain before fees, in percent; null when nothing was sold. */
  winRatePct: number | null;
  /** Sell fill with the highest realized gain; null when nothing was sold. */
  bestTrade: Fill | null;
  /** Sell fill with the lowest realized gain (the biggest loss); null when nothing was sold. */
  worstTrade: Fill | null;
}

/**
 * What a sale brought once every fee is counted, in EUR: the cash received (the sale's own fee is
 * already out of it) minus what the units sold had cost, purchase fees included. Null for a buy, and
 * for a sale whose cost is not known.
 *
 * This is the one figure a sale is told by, wherever a gain or a loss is shown: `Fill.realizedPnlEur`
 * is the same result before fees, and is not what the player ends up with.
 *
 * Exact, not an estimate: the books release the cost of the units sold pro rata, and every purchase
 * paid `feeRate` on its notional, so the purchase fees of the units sold are `feeRate` times their
 * cost. Over the sales that close a position, the results add up to the cash that came back minus
 * the cash that went in.
 *
 * `feeRate` is the scenario's (`Scenario.feeRate`).
 */
export function netSaleResultEur(fill: Fill, feeRate: number): number | null {
  if (fill.side !== "sell" || fill.realizedPnlEur === undefined) return null;
  const costSoldEur = fill.qty * fill.price * fill.fx - fill.realizedPnlEur;
  return fill.cashDeltaEur - costSoldEur * (1 + feeRate);
}

/** Largest relative fall from a running peak, in percent (>= 0). */
export function maxDrawdownPct(equity: readonly number[]): number {
  let peak = Number.NEGATIVE_INFINITY;
  let worst = 0;
  for (const value of equity) {
    if (value > peak) peak = value;
    if (peak > 0) worst = Math.max(worst, (peak - value) / peak);
  }
  return worst * 100;
}

/**
 * Volatility of a daily equity curve: the standard deviation (sample, n - 1) of its day-to-day
 * returns, in percent per day. 0 with fewer than two returns. Not annualised: a calendar with
 * weekends (crypto) has more days in a year than one without, so the caller scales it if it needs to.
 */
export function dailyVolatilityPct(equity: readonly number[]): number {
  const returns: number[] = [];
  for (let i = 1; i < equity.length; i++) {
    const previous = equity[i - 1] as number;
    if (previous > 0) returns.push((equity[i] as number) / previous - 1);
  }
  if (returns.length < 2) return 0;
  const mean = returns.reduce((sum, value) => sum + value, 0) / returns.length;
  const variance = returns.reduce((sum, value) => sum + (value - mean) ** 2, 0) / (returns.length - 1);
  return Math.sqrt(variance) * 100;
}

/**
 * Summary figures of a game, computed from its daily equity and its fills.
 * A trade is a sell fill; it is a win when its realized gain (before fees) is strictly positive.
 */
export function computeMetrics(scenario: Scenario, state: SessionState): Metrics {
  const start = scenario.startingCashEur;
  const finalEquity = state.equityByDay.at(-1) ?? start;

  let sellCount = 0;
  let wins = 0;
  let bestTrade: Fill | null = null;
  let worstTrade: Fill | null = null;
  for (const fill of state.account.fills) {
    if (fill.side !== "sell") continue;
    const pnl = fill.realizedPnlEur ?? 0;
    sellCount += 1;
    if (pnl > 0) wins += 1;
    if (bestTrade === null || pnl > (bestTrade.realizedPnlEur ?? 0)) bestTrade = fill;
    if (worstTrade === null || pnl < (worstTrade.realizedPnlEur ?? 0)) worstTrade = fill;
  }

  return {
    totalReturnPct: start > 0 ? (finalEquity / start - 1) * 100 : 0,
    maxDrawdownPct: maxDrawdownPct(state.equityByDay),
    feesPaidEur: state.account.feesPaidEur,
    fillCount: state.account.fills.length,
    sellCount,
    winRatePct: sellCount > 0 ? (wins / sellCount) * 100 : null,
    bestTrade,
    worstTrade,
  };
}
