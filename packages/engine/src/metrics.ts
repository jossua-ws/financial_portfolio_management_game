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
