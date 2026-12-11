/**
 * What the bot says about each of its moves. A card carries codes and numbers only, never a sentence:
 * the interface writes the French text, and the debrief model receives the facts.
 *
 * Every field is always present (null when it does not apply), so a card survives a JSON round trip unchanged.
 */

/**
 * - decision: something the bot chose to do after the close of `day`, with the orders it placed.
 *   A decision is not yet a trade: its market order fills at the instrument's next bar, and never
 *   does when the game ends first (see `settledCards` in run.ts).
 * - outcome: something that happened to it on `day` and that the player must understand
 *   (a stop-loss or a take-profit was hit). Nothing was decided, an existing order simply filled.
 */
export type CardKind = "decision" | "outcome";

/** The commented demo pauses on major cards only; minor ones are housekeeping (a stop that follows the price up). */
export type CardImportance = "major" | "minor";

export type CardAction =
  /** Decision: open a position (market buy with its protective stop, and a take-profit when the profile has one). */
  | "buy"
  /** Decision: close the whole position at the market because the trend turned. */
  | "sell"
  /** Decision: raise the stop-loss under a position that gained ground (or put back a missing one). */
  | "move_stop"
  /** Outcome: the stop-loss order filled. */
  | "stop_loss_hit"
  /** Outcome: the take-profit order filled. */
  | "take_profit_hit";

/** What a fact measures, or what it is compared with. */
export type IndicatorCode =
  /** Simple moving averages of the closes; `period` tells which. */
  | "sma_fast"
  | "sma_slow"
  /** Last close of the instrument. */
  | "close"
  | "rsi"
  /** Average True Range, in the quote currency. */
  | "atr"
  /** (fast average - slow average) / ATR: how far apart the averages are, in typical daily moves. */
  | "ma_gap_atr"
  /** Open, high and low of the bar an order filled on. */
  | "open"
  | "high"
  | "low"
  /** Price levels of the position: its stop-loss, its take-profit, its average buy price. */
  | "stop"
  | "take_profit"
  | "entry_price";

/** The rule of the strategy a fact belongs to: the interface maps each one to a sentence. */
export type ReasonRule =
  /** Fast average against the slow one: above is an uptrend, at or below a downtrend. */
  | "trend"
  /** Close against the fast average: above, the price is still pushing up. */
  | "momentum"
  /** RSI against the profile's ceiling: at or above it the instrument is overbought, no purchase. */
  | "rsi_filter"
  /** Gap between the averages in ATRs. Informative: it ranks the candidates and feeds the confidence. */
  | "trend_strength"
  /** ATR. Informative: it sets the distance of the stop, hence the size of the position. */
  | "volatility"
  /** Close against the average buy price: what the position has gained or lost so far. Informative. */
  | "position_result"
  /** New stop level against the previous one. Only on a day the close is the highest the position has seen. */
  | "trailing_stop"
  /** Low of the day against the stop: the stop-loss was touched. */
  | "stop_hit"
  /** Open of the day against the stop: the price opened under it, the sale was made lower than planned. */
  | "gap"
  /** High of the day against the take-profit: the target was reached. */
  | "target_hit";

/**
 * Reading of a fact for someone who holds, or is about to hold, the instrument.
 *
 * On an outcome card, the fact that tells the fill (`stop_hit`, `target_hit`) is read by what the sale
 * brought with every fee counted (`CardOutcome.netPnlEur`, the figure the card shows): favorable for
 * a gain, unfavorable for a loss, neutral for neither. A stop that had followed the price up can sell
 * with a gain, and a take-profit sells at a loss when the purchase itself filled above it. A `gap` is
 * always unfavorable.
 */
export type FactVerdict = "favorable" | "unfavorable" | "neutral";

export interface ReasonFact {
  rule: ReasonRule;
  indicator: IndicatorCode;
  /** Look-back of the indicator in bars; null when it has none. */
  period: number | null;
  value: number;
  /** The level `value` is compared with; null for an informative fact. */
  threshold: number | null;
  /** What the threshold is: another indicator, or "parameter" for a fixed number of the profile. Null without threshold. */
  against: IndicatorCode | "parameter" | null;
  /** Look-back of the threshold when it is an indicator that has one; null otherwise. */
  againstPeriod: number | null;
  verdict: FactVerdict;
}

/** What limited the size of a purchase. */
export type SizeLimit =
  /** The risk budget: the loss at the stop equals the profile's risk per trade. */
  | "risk"
  /** The profile's maximum weight for one position. */
  | "weight"
  /** The cash left once the profile's reserve is set aside. */
  | "cash";

export interface CardSize {
  /**
   * EUR. Buy: the budget of the order, fees included. Sell and move_stop: value of the position at the
   * reference price. Outcome: cash received, fees deducted.
   */
  amountEur: number;
  /** Units. For a buy it is an estimate at the reference price: the order fills at the next open. */
  qty: number;
  /** `amountEur` as a percentage of the bot's equity at the close of `day`. */
  weightPct: number;
  /**
   * EUR lost if the position goes from the reference price to the stop-loss, at the day's FX rate,
   * fees excluded. Null when the card has no stop, and for outcomes.
   */
  riskEur: number | null;
  /** Buys only: which limit set the size. */
  limitedBy: SizeLimit | null;
}

/** A condition under which the bot will give the position up. */
export interface Invalidation {
  /**
   * - price_below_stop: the price touches `level` (the stop-loss order sells).
   * - trend_reversal: the fast average falls to or below the slow one, which stands at `level` today.
   */
  code: "price_below_stop" | "trend_reversal";
  /** In the quote currency. */
  level: number;
}

export interface CardOutcome {
  /** EUR gained or lost on the units sold, before fees (same as Fill.realizedPnlEur). Not a figure to show: see `netPnlEur`. */
  realizedPnlEur: number;
  /**
   * EUR gained or lost on the units sold once every fee is counted: after the fee of the sale and the
   * purchase fees of the units sold (same as `netSaleResultEur` of the fill). The result to tell.
   */
  netPnlEur: number;
  /** Fee of the sale, EUR. */
  feeEur: number;
  /** True when a stop-loss filled under its level because the day opened below it. */
  gapped: boolean;
}

export interface DecisionCard {
  /** "c1", "c2"... in the order the cards were produced by a run. */
  id: string;
  kind: CardKind;
  importance: CardImportance;
  /**
   * Day index in the scenario calendar. Decision: the day after whose close it was taken (its market
   * orders fill at the instrument's next open). Outcome: the day the order filled.
   */
  day: number;
  instrumentId: string;
  action: CardAction;
  size: CardSize;
  /** Quote currency. Decision: the last close the bot saw. Outcome: the fill price. */
  referencePrice: number;
  /** Stop-loss level in force once the card's orders are in place (for a sell: until the sale fills); null when there is none. */
  stopLoss: number | null;
  /** Take-profit level, same convention: a sell card reports the target that stays open until the sale fills. */
  takeProfit: number | null;
  /** Buy and move_stop: when the bot will give up. Empty otherwise. */
  invalidation: Invalidation[];
  /**
   * Buys only, between 0 and 1: how strongly the rules agree (see `entryConfidence` in strategy.ts).
   * Null for every other card: an exit or a stop move is dictated by a rule, it has no degree.
   */
  confidence: number | null;
  /** The indicator values behind the card, in the order the interface should tell them. */
  reasons: ReasonFact[];
  /** Ids, in the bot's own account, of the orders the card placed (decision) or of the order that filled (outcome). */
  orderIds: string[];
  /** Outcomes only. */
  outcome: CardOutcome | null;
}

/** A card before the run numbers it and attaches the ids of the orders it placed. */
export type CardDraft = Omit<DecisionCard, "id" | "orderIds">;

/** Builds a fact; the optional parts default to null. */
export function reasonFact(
  rule: ReasonRule,
  indicator: IndicatorCode,
  value: number,
  verdict: FactVerdict,
  options: { period?: number; threshold?: number; against?: IndicatorCode | "parameter"; againstPeriod?: number } = {},
): ReasonFact {
  return {
    rule,
    indicator,
    period: options.period ?? null,
    value,
    threshold: options.threshold ?? null,
    against: options.against ?? null,
    againstPeriod: options.againstPeriod ?? null,
    verdict,
  };
}
