/**
 * The three characters of the trading bot. They run the very same rules (see strategy.ts) and differ
 * only by the numbers below, tuned with `npm run bot:calibrate -w @portfolio-game/server`.
 *
 * What the calibration showed, and why the numbers are what they are:
 * - The character comes from the size of the positions (risk per trade, maximum weight, cash reserve):
 *   that is what separates the drawdowns and the volatilities of the three profiles.
 * - The periods of the averages, the RSI ceiling and the cooldown change the results little; they are
 *   kept at textbook values, the aggressive profile simply reacting faster.
 * - A stop that trails the price gives back less in a fall and catches less of a long rally:
 *   the two careful profiles trail, the aggressive one lets its positions breathe.
 * - A take-profit costs return on average (winners are cut short). The prudent profile keeps one at
 *   twice its stop distance, because locking gains in is its character.
 */

export type BotProfileId = "prudent" | "balanced" | "aggressive";

export interface BotProfile {
  id: BotProfileId;
  /** Trend: simple moving averages of the closes, in bars. The trend is up while the fast one is above the slow one. */
  fastPeriod: number;
  slowPeriod: number;
  /** RSI look-back, in bars. */
  rsiPeriod: number;
  /** No new purchase while the RSI is at or above this level (overbought). */
  rsiMax: number;
  /** ATR look-back, in bars. */
  atrPeriod: number;
  /** The stop-loss sits this many ATRs under the close, at entry and when it trails the price up. */
  stopAtrMultiple: number;
  /** Whether the stop follows the price up (it never moves down). Without it the stop stays where the entry put it. */
  trailingStop: boolean;
  /** The take-profit sits this many ATRs above the close at entry; null lets the profits run. */
  takeProfitAtrMultiple: number | null;
  /** Share of the equity lost when a new position falls to its stop: 0.01 risks 1 % per trade. */
  riskPerTrade: number;
  /**
   * Largest share of the equity one position may take at entry. Only the purchase is capped: a
   * position that rises faster than the rest then weighs more, and is not trimmed.
   */
  maxPositionWeight: number;
  /**
   * Share of the equity a purchase leaves in cash: a new position may only use the cash that stands
   * above it. It is a rule of entry, not a floor held at all times: nothing is ever sold to restore
   * it. When the positions gain value, the same cash becomes a smaller share of a larger equity, and
   * can sit under this number for a while.
   */
  cashReserve: number;
  /** Bars of an instrument to wait after selling it before buying it again. */
  cooldownBars: number;
}

/** From the most careful to the boldest. */
export const BOT_PROFILE_IDS: readonly BotProfileId[] = ["prudent", "balanced", "aggressive"];

export const BOT_PROFILES: Readonly<Record<BotProfileId, BotProfile>> = {
  /** Small positions, about a third of the money left in cash by every purchase, gains taken at twice the risk. */
  prudent: {
    id: "prudent",
    fastPeriod: 20,
    slowPeriod: 50,
    rsiPeriod: 14,
    rsiMax: 65,
    atrPeriod: 14,
    stopAtrMultiple: 2.5,
    trailingStop: true,
    takeProfitAtrMultiple: 5,
    riskPerTrade: 0.01,
    maxPositionWeight: 0.2,
    cashReserve: 0.3,
    cooldownBars: 10,
  },
  /** Up to three positions of 30 %, a trailing stop, no target: the trend decides when to leave. */
  balanced: {
    id: "balanced",
    fastPeriod: 20,
    slowPeriod: 50,
    rsiPeriod: 14,
    rsiMax: 70,
    atrPeriod: 14,
    stopAtrMultiple: 3,
    trailingStop: true,
    takeProfitAtrMultiple: null,
    riskPerTrade: 0.02,
    maxPositionWeight: 0.3,
    cashReserve: 0.1,
    cooldownBars: 5,
  },
  /** Faster averages, big concentrated positions, a wide stop that stays put: more gain, more pain. */
  aggressive: {
    id: "aggressive",
    fastPeriod: 10,
    slowPeriod: 30,
    rsiPeriod: 14,
    rsiMax: 80,
    atrPeriod: 14,
    stopAtrMultiple: 3.5,
    trailingStop: false,
    takeProfitAtrMultiple: null,
    riskPerTrade: 0.03,
    maxPositionWeight: 0.5,
    cashReserve: 0.02,
    cooldownBars: 3,
  },
};
