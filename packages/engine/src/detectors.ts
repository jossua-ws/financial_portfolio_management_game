/**
 * Reads a game (the player's, finished or still going, or the bot's) and reports what a debrief should
 * talk about: the typical beginner's mistakes of docs/plan-v1.md ("Débrief"), and the good habits worth praising.
 *
 * A finding carries codes and numbers only, never a sentence. It is deliberately quiet:
 * - at most one finding per code: several occurrences are counted in the evidence, and the finding
 *   points at the worst one;
 * - every threshold is in DETECTOR_THRESHOLDS, and nothing is reported below it;
 * - the list comes back ranked, so a caller can keep the top few (`topFindings`).
 *
 * Nothing after `state.day` is read, so the findings of an ongoing game never give the future away.
 *
 * The EUR amounts are estimates built from simple "what if" rules stated on each code. They overlap
 * (one unprotected position can be both "no stop-loss" and "let a loss run"): never add them up.
 */
import { runBuyAndHold } from "./benchmark.ts";
import { fxRate } from "./fx.ts";
import type { BarSeries } from "./indicators.ts";
import { atr, barSeriesUpTo, closesOf, rsi } from "./indicators.ts";
import { netSaleResultEur } from "./metrics.ts";
import type { PositionEpisode } from "./timeline.ts";
import { exposureStats, positionEpisodes, positionTimeline } from "./timeline.ts";
import type { Bar, Fill, Order, Scenario, SessionState } from "./types.ts";

/*
 * Two kinds of figures, never to be mixed up in a sentence:
 * - what a sale brought is always told with every fee counted (`netSaleResultEur`), the way the game
 *   shows gains and losses everywhere else;
 * - a percentage "under the buy price" compares two prices in the quote currency: it is the fall of
 *   the price, not the result of the position in EUR (which also holds the fees and the exchange rate).
 */

export type FindingCode =
  /* ---- negative ---- */
  /**
   * Most positions never had a stop-loss.
   * Instrument and day: the unprotected position that fell the furthest, and the day of its first buy.
   * Evidence: positions, unprotected, worstAdversePct (how far the price of that position fell under its
   * average buy price, at a close: the deepest fall of all the unprotected positions), referenceStopPct
   * (how far under its first buy price the reference stop of that position sits, in percent; 0 when it
   * has none, for want of an ATR).
   * Amount: what stops `referenceStopAtr` ATRs under the first buy prices would have left more in the
   * end, over every unprotected position such a stop would have closed. The positions on which the stop
   * would have cost (sold before a rebound) count against the others; no amount when the total is not a gain.
   */
  | "no_stop_loss"
  /**
   * A single instrument carried most of the portfolio for a good part of the game (only when the game
   * offers at least two). It need not be the same one throughout: all-in on X, then all-in on Y, counts.
   * The finding is triggered by the days on which any one instrument weighed `concentrationWeight` or more.
   * Instrument and day: the instrument with the most such days (on a tie the heavier one), and its first such day.
   * Evidence about that instrument alone: maxWeightPct (its highest weight on those days), daysConcentrated
   * (its own days), shareOfDaysPct (its own days as a share of the days played).
   * Evidence about the whole game: daysConcentratedAnyInstrument (the days that triggered the finding,
   * all instruments together; never less than daysConcentrated, and not to be attributed to the named one).
   * Severity: from the named instrument's own maxWeightPct. No amount.
   */
  | "concentration"
  /**
   * Sold at the market, at a loss, right after a sharp fall, and the price bounced back soon after.
   * Evidence: count, dropPct (fall from the recent high to the sale price), reboundPct (highest close
   * of the following bars above the sale price), lossEur (what the sale lost, every fee counted).
   * Amount: what selling cost. The units were bought back higher: the difference, on the quantity bought
   * back. They were never bought back: what they would be worth more on the last day reached.
   */
  | "panic_sell"
  /**
   * Bought while the RSI said overbought, and the price fell in the following bars.
   * Evidence: count, rsi, dropPct (lowest close of the following bars under the buy price),
   * riseBeforePct (how far the close before the purchase stood above the lowest close of the `rsiPeriod`
   * bars before it: the run the candles showed, for a player who is shown no RSI; 0 when there was none).
   * Amount: quantity bought times that fall. A fall on paper, at the lowest close: not money lost.
   * What the position really brought is in its sales, not here.
   */
  | "bought_overbought"
  /**
   * Fees ate a noticeable share of the stake.
   * Evidence: feesEur, feesPctOfStake, fills, turnover (EUR traded / stake), quickRoundTrips. Amount: the fees.
   */
  | "excessive_fees"
  /**
   * Several positions were opened and sold by hand within a couple of bars (a stop-loss or a take-profit
   * that fires at once is not counted). Not reported with excessive_fees.
   * Evidence: quickRoundTrips, feesEur, netPnlEur (of those round trips, fees deducted). Amount: their net loss, when they lost.
   */
  | "overtrading"
  /**
   * A position stayed deep under its average buy price for days and ended there.
   * Evidence: worstLossPct, closesUnderwater (closes at or beyond the threshold), finalLossPct.
   * Amount: what selling at the first such close would have saved.
   */
  | "let_losses_run"
  /* ---- positive ---- */
  /** Every position had a stop-loss. Evidence: positions, protected, stopsTriggered. No amount. */
  | "protected_positions"
  /**
   * Held several instruments, none dominating, most of the time invested (only when the game offers at least three).
   * Not reported with concentration: a stretch concentrated enough to be a mistake is not praised for the rest.
   * Evidence: averagePositions, shareOfDaysPct. No amount.
   */
  | "diversified"
  /**
   * Sold a position at a small loss, and the price went on falling.
   * Evidence: count, lossPct (what the sale lost, every fee counted, as a share of what the units sold
   * had cost, purchase fees included), fallAfterPct (lowest close of the following bars under the sale
   * price). Amount: what selling saved. The units were bought back lower:
   * the difference, on the quantity bought back. They were never bought back: what they would have lost
   * more by the last day reached. A sale that saved nothing in the end is not counted.
   */
  | "cut_loss_early"
  /**
   * Finished ahead of buy-and-hold (see benchmark.ts).
   * Evidence: returnPct, benchmarkReturnPct, excessPct. Amount: the difference in EUR.
   */
  | "beat_buy_and_hold"
  /**
   * Was in the market most of the time, in a market that rose (buy-and-hold ends with a gain), and
   * ended with a gain too: being invested in the one instrument that fell is not praised.
   * Evidence: daysInvestedPct, averageExposurePct, benchmarkReturnPct. No amount.
   */
  | "stayed_invested";

export type FindingPolarity = "negative" | "positive";

/** How much the finding matters: how costly a mistake, or how strong a good habit. */
export type FindingSeverity = "low" | "medium" | "high";

export interface Finding {
  code: FindingCode;
  polarity: FindingPolarity;
  severity: FindingSeverity;
  /** The instrument of the finding, or of its worst occurrence; null when it is about the whole portfolio. */
  instrumentId: string | null;
  /** Day index of the finding, or of its worst occurrence; null when it is about the whole game. */
  day: number | null;
  /** Numbers behind the finding. The keys of each code are listed on FindingCode and in FINDING_EVIDENCE_KEYS. */
  evidence: Record<string, number>;
  /**
   * EUR, always >= 0: an estimate of what the mistake cost (negative polarity) or of what the habit
   * saved or earned (positive polarity). Null when it cannot be measured, or when it comes to nothing.
   */
  amountEur: number | null;
  /** Ranking key, higher first: 100 per severity level plus the amount in percent of the stake (capped at 50). */
  score: number;
}

/** The evidence keys each code carries, always all of them. */
export const FINDING_EVIDENCE_KEYS = {
  no_stop_loss: ["positions", "unprotected", "worstAdversePct", "referenceStopPct"],
  concentration: ["maxWeightPct", "daysConcentrated", "shareOfDaysPct", "daysConcentratedAnyInstrument"],
  panic_sell: ["count", "dropPct", "reboundPct", "lossEur"],
  bought_overbought: ["count", "rsi", "dropPct", "riseBeforePct"],
  excessive_fees: ["feesEur", "feesPctOfStake", "fills", "turnover", "quickRoundTrips"],
  overtrading: ["quickRoundTrips", "feesEur", "netPnlEur"],
  let_losses_run: ["worstLossPct", "closesUnderwater", "finalLossPct"],
  protected_positions: ["positions", "protected", "stopsTriggered"],
  diversified: ["averagePositions", "shareOfDaysPct"],
  cut_loss_early: ["count", "lossPct", "fallAfterPct"],
  beat_buy_and_hold: ["returnPct", "benchmarkReturnPct", "excessPct"],
  stayed_invested: ["daysInvestedPct", "averageExposurePct", "benchmarkReturnPct"],
} as const satisfies Record<FindingCode, readonly string[]>;

export const FINDING_POLARITY: Readonly<Record<FindingCode, FindingPolarity>> = {
  no_stop_loss: "negative",
  concentration: "negative",
  panic_sell: "negative",
  bought_overbought: "negative",
  excessive_fees: "negative",
  overtrading: "negative",
  let_losses_run: "negative",
  protected_positions: "positive",
  diversified: "positive",
  cut_loss_early: "positive",
  beat_buy_and_hold: "positive",
  stayed_invested: "positive",
};

/**
 * Every threshold of the detectors. Percentages are in percent (8 means 8 %), shares are fractions,
 * "bars" are bars of the instrument, "days" are days of the scenario calendar.
 */
export const DETECTOR_THRESHOLDS = {
  /** Indicator look-backs, the same as the bot's. */
  rsiPeriod: 14,
  atrPeriod: 14,

  /** A finding's amount as a share of the stake, in percent, turns into a severity: medium from here... */
  amountMediumPct: 0.5,
  /** ...and high from here. Below `amountMediumPct` it is low. */
  amountHighPct: 2,

  /** A position is protected when a stop-loss is placed on it within this many days of its first buy (see `isProtected`). */
  stopGraceDays: 3,
  /** no_stop_loss: at least this share of the positions were unprotected. */
  unprotectedShare: 0.5,
  /** no_stop_loss: the stop the amount is measured against sits this many ATRs under the first buy price. */
  referenceStopAtr: 3,
  /** no_stop_loss: an unprotected position that fell this far under its buy price makes the finding medium, or high. */
  adverseMediumPct: 7,
  adverseHighPct: 15,

  /** concentration: a day is concentrated when one instrument is worth at least this share of the equity. */
  concentrationWeight: 0.6,
  /** concentration: high when the named instrument reached this weight (medium below). */
  concentrationHighWeight: 0.8,
  /** concentration: reported from this many concentrated days, and this share of the days played, all instruments together. */
  concentrationMinDays: 5,
  concentrationMinShare: 0.25,

  /** panic_sell: the sale price is at least this far under the highest close of the previous bars. */
  panicLookbackBars: 10,
  panicDropPct: 8,
  /** panic_sell: a close of the following bars is at least this far above the sale price. */
  panicReboundBars: 20,
  panicReboundPct: 8,

  /** bought_overbought: RSI at the close before the purchase. */
  overboughtRsi: 70,
  /** bought_overbought: a close of the following bars is at least this far under the buy price. */
  overboughtFollowBars: 10,
  overboughtDropPct: 5,

  /**
   * excessive_fees: fees from this share of the stake, in percent. At 0.1 % a fill, 1.5 % is fifteen
   * times the stake traded; the aggressive bot itself stays under it over a whole year.
   */
  feesPctOfStake: 1.5,

  /** overtrading: a round trip is quick when the position is closed at most this many bars after it was opened. */
  quickRoundTripBars: 2,
  /** overtrading: reported from this many quick round trips. */
  quickRoundTrips: 3,

  /** let_losses_run: a close at least this far under the average buy price counts... */
  lossRunPct: 15,
  /** ...the finding needs this many of them, and the position must end at least `lossRunPct` down. */
  lossRunMinCloses: 5,
  /** let_losses_run: high when the position went this far down (medium below). */
  lossRunHighPct: 25,

  /** diversified: the game must offer at least this many instruments, and that many must be held. */
  diversifiedMinPositions: 3,
  /** diversified: no instrument above this share of the invested value. */
  diversifiedMaxShare: 0.5,
  /** diversified: on at least this share of the invested days, and at least this many of them. */
  diversifiedMinShare: 0.6,
  diversifiedMinDays: 10,
  /** diversified: high from this share of the invested days (medium below). */
  diversifiedHighShare: 0.9,

  /** cut_loss_early: the loss on the sale is at most this share of what the units cost. */
  cutLossMaxPct: 8,
  /** cut_loss_early: a close of the following bars is at least this far under the sale price. */
  cutLossFollowBars: 20,
  cutLossFallPct: 7,

  /** A fill is only judged on what followed once this many later bars exist. */
  minFollowBars: 3,

  /** beat_buy_and_hold: ahead by at least this many points of return, after at least this many days. */
  beatBenchmarkPoints: 1,
  benchmarkMinDays: 10,

  /** stayed_invested: a position on at least this share of the days, this average exposure, this many days played (and a gain, like buy-and-hold). */
  investedMinDaysPct: 80,
  investedMinExposurePct: 50,
  investedMinDays: 20,
  /** stayed_invested: high from this average exposure (medium below). */
  investedHighExposurePct: 75,
} as const;

const T = DETECTOR_THRESHOLDS;

const SEVERITY_RANK: Readonly<Record<FindingSeverity, number>> = { low: 1, medium: 2, high: 3 };

function higher(a: FindingSeverity, b: FindingSeverity): FindingSeverity {
  return SEVERITY_RANK[a] >= SEVERITY_RANK[b] ? a : b;
}

/* ------------------------------------------------------------------------------------------------ the game, re-read */

/** One instrument's bars up to the day reached, with what the detectors need from them. */
interface Market {
  series: BarSeries;
  /** Bar index of a day, for the days that have a bar. */
  indexOfDay: Map<number, number>;
  rsi: (number | null)[];
  atr: (number | null)[];
  lastIndex: number;
  lastClose: number;
}

/** A position from its first buy to the sale that closed it (or to the day reached). */
type Episode = PositionEpisode;

/** The position at the close of one of its bars. */
interface EpisodePoint {
  day: number;
  index: number;
  /** After the fills of that day. */
  qty: number;
  /** Quantity-weighted average buy price so far, in the quote currency. */
  avgPrice: number;
  close: number;
}

interface Game {
  scenario: Scenario;
  state: SessionState;
  stakeEur: number;
  markets: Map<string, Market>;
  episodes: Episode[];
}

function readMarkets(scenario: Scenario, state: SessionState): Map<string, Market> {
  const markets = new Map<string, Market>();
  for (const fill of state.account.fills) {
    if (markets.has(fill.instrumentId)) continue;
    const series = barSeriesUpTo(scenario, fill.instrumentId, state.day);
    const last = series.bars.at(-1);
    if (!last) continue;
    const indexOfDay = new Map<number, number>();
    series.days.forEach((day, index) => indexOfDay.set(day, index));
    markets.set(fill.instrumentId, {
      series,
      indexOfDay,
      rsi: rsi(closesOf(series.bars), T.rsiPeriod),
      atr: atr(series.bars, T.atrPeriod),
      lastIndex: series.bars.length - 1,
      lastClose: last.c,
    });
  }
  return markets;
}

/** What a sale brought with every fee counted, in EUR: the result the game shows for it. 0 for a buy. */
function netResultEur(game: Game, fill: Fill): number {
  return netSaleResultEur(fill, game.scenario.feeRate) ?? 0;
}

/** The position bar by bar, from its first buy to its last day (the closing day included, with qty 0). */
function tracePoints(episode: Episode, market: Market): EpisodePoint[] {
  const first = market.indexOfDay.get(episode.startDay);
  if (first === undefined) return [];
  const points: EpisodePoint[] = [];
  let next = 0;
  let qty = 0;
  let avgPrice = 0;
  for (let index = first; index <= market.lastIndex; index++) {
    const day = market.series.days[index] as number;
    if (episode.endDay !== null && day > episode.endDay) break;
    for (let fill = episode.fills[next]; fill !== undefined && fill.day <= day; fill = episode.fills[next]) {
      if (fill.side === "buy") {
        avgPrice = (qty * avgPrice + fill.qty * fill.price) / (qty + fill.qty);
        qty += fill.qty;
      } else {
        qty -= fill.qty;
      }
      next++;
    }
    points.push({ day, index, qty: Math.max(qty, 0), avgPrice, close: (market.series.bars[index] as Bar).c });
  }
  return points;
}

/**
 * What `qty` units of an episode really became from `fromDay` on, in EUR before fees: the sales of
 * the episode from that day, first come first served, then the last close for what is still held.
 */
function laterValueEur(game: Game, episode: Episode, market: Market, fromDay: number, qty: number): number {
  let remaining = qty;
  let valueEur = 0;
  for (const fill of episode.fills) {
    if (fill.side !== "sell" || fill.day < fromDay || !(remaining > 0)) continue;
    const sold = Math.min(remaining, fill.qty);
    valueEur += sold * fill.price * fill.fx;
    remaining -= sold;
  }
  if (remaining > 0) valueEur += remaining * market.lastClose * quoteFx(game, episode.instrumentId, game.state.day);
  return valueEur;
}

function quoteFx(game: Game, instrumentId: string, day: number): number {
  const instrument = game.scenario.instruments.find((candidate) => candidate.id === instrumentId);
  return fxRate(game.scenario, instrument?.quoteCcy ?? "EUR", day);
}

/**
 * How far `price` is under `reference`, in percent (negative when it is above). The difference is taken
 * first: a fall from 100 to 93 then reads 7 %, not 6.999999999999995 %.
 */
function pctBelow(reference: number, price: number): number {
  return ((reference - price) / reference) * 100;
}

function highestClose(market: Market, from: number, to: number): number | null {
  let highest: number | null = null;
  for (let index = Math.max(from, 0); index <= Math.min(to, market.lastIndex); index++) {
    const close = (market.series.bars[index] as Bar).c;
    if (highest === null || close > highest) highest = close;
  }
  return highest;
}

function lowestClose(market: Market, from: number, to: number): number | null {
  let lowest: number | null = null;
  for (let index = Math.max(from, 0); index <= Math.min(to, market.lastIndex); index++) {
    const close = (market.series.bars[index] as Bar).c;
    if (lowest === null || close < lowest) lowest = close;
  }
  return lowest;
}

/* --------------------------------------------------------------------------------------------------- building */

interface Draft {
  code: FindingCode;
  /** Severity from the detector's own measure; the amount can only raise it. Omitted: the amount alone decides. */
  severity?: FindingSeverity;
  instrumentId?: string;
  day?: number;
  evidence: Record<string, number>;
  amountEur?: number;
}

function build(game: Game, draft: Draft): Finding {
  const amountEur = draft.amountEur !== undefined && draft.amountEur > 0 ? draft.amountEur : null;
  const amountPct = amountEur !== null && game.stakeEur > 0 ? (amountEur / game.stakeEur) * 100 : 0;
  let severity: FindingSeverity = draft.severity ?? "low";
  if (amountPct >= T.amountHighPct) severity = "high";
  else if (amountPct >= T.amountMediumPct) severity = higher(severity, "medium");
  return {
    code: draft.code,
    polarity: FINDING_POLARITY[draft.code],
    severity,
    instrumentId: draft.instrumentId ?? null,
    day: draft.day ?? null,
    evidence: draft.evidence,
    amountEur,
    score: SEVERITY_RANK[severity] * 100 + Math.min(amountPct, 50),
  };
}

/** Keeps the better of two occurrences: the larger amount, then the larger tie-breaker. */
function worse<O extends { amountEur: number; weight: number }>(best: O | null, candidate: O): O {
  if (best === null) return candidate;
  if (candidate.amountEur !== best.amountEur) return candidate.amountEur > best.amountEur ? candidate : best;
  return candidate.weight > best.weight ? candidate : best;
}

/* ------------------------------------------------------------------------------------------- stops and losses */

/**
 * The stop-loss orders of a position, in creation order. A stop belongs to a position by its order,
 * not by its date: two positions on one instrument can meet on a day (sold and bought again at the
 * same open), and the stop of the second says nothing about the first.
 * - A bracket stop belongs to the position its parent buy went into.
 * - A stop placed by hand after the close of a day belongs to the position held at that close.
 */
function stopsOf(state: SessionState, episode: Episode): Order[] {
  const buyOrderIds = new Set<string>();
  for (const fill of episode.fills) if (fill.side === "buy") buyOrderIds.add(fill.orderId);
  return state.account.orders.filter((order) => {
    if (order.type !== "stop" || order.instrumentId !== episode.instrumentId) return false;
    if (order.parentId !== undefined) return buyOrderIds.has(order.parentId);
    // Held at the close of `createdDay`: bought on or before that day, and not sold out by its end.
    return order.createdDay >= episode.startDay && (episode.endDay === null || order.createdDay < episode.endDay);
  });
}

/**
 * Whether a position whose stops were all cancelled by hand went on without one.
 *
 * The books do not keep the day of a cancellation, so this is read from what they do keep, and only
 * says yes when it is certain:
 * - the position is still held: it has no stop now;
 * - a bar after its last stop was placed, and before the position was sold, traded at or under the
 *   level of that stop. Had the stop still been there it would have sold on that bar: it had been
 *   taken off before, and the position went through its own stop level unprotected.
 *
 * Otherwise the stop was cancelled when the closing sale was decided, or its absence changed nothing
 * (it would never have fired): it is not counted as removed.
 */
function wentOnWithoutStop(episode: Episode, market: Market, lastStop: Order): boolean {
  if (episode.endDay === null) return true;
  const level = lastStop.stopPrice;
  if (level === undefined) return false;
  // Within a day, stops are evaluated after the market sales and before the limit sales. A market sale
  // closed the position before a stop could act that day; a limit sale closed it after.
  const lastDay = episode.fills.at(-1)?.trigger === "market" ? episode.endDay - 1 : episode.endDay;
  for (let index = 0; index <= market.lastIndex; index++) {
    const day = market.series.days[index] as number;
    if (day <= lastStop.createdDay) continue;
    if (day > lastDay) break;
    if ((market.series.bars[index] as Bar).l <= level) return true;
  }
  return false;
}

/** Whether a stop-loss was put on the position soon enough, and not simply taken off again. */
function isProtected(state: SessionState, episode: Episode, market: Market): boolean {
  const stops = stopsOf(state, episode);
  const lastStop = stops.at(-1);
  if (!lastStop || !stops.some((order) => order.createdDay <= episode.startDay + T.stopGraceDays)) return false;
  // A stop that filled, that is still open, or that the engine cancelled itself (its position was sold,
  // its take-profit filled, the game ended) was there to the end.
  if (!stops.every((order) => order.status === "cancelled" && order.cancelReason === "user")) return true;
  return !wentOnWithoutStop(episode, market, lastStop);
}

/**
 * Where the reference stop of an unprotected position sits, in the quote currency: `referenceStopAtr`
 * ATRs under its first buy price. Null when there is no sensible place for it.
 */
function referenceStopLevel(episode: Episode, market: Market, points: readonly EpisodePoint[]): number | null {
  const entry = points[0];
  const firstFill = episode.fills[0];
  if (!entry || !firstFill) return null;
  // The ATR the player could see when buying. Without one (short history, or a price that never
  // moved) there is no sensible place for the reference stop: nothing is estimated.
  const atrBefore = market.atr[entry.index - 1];
  if (atrBefore === null || atrBefore === undefined || !(atrBefore > 0)) return null;
  const stop = firstFill.price - T.referenceStopAtr * atrBefore;
  return stop > 0 ? stop : null;
}

/**
 * What a reference stop would have left more on an unprotected position, in EUR: negative when the
 * stop would have sold before a rebound, 0 when it would not have fired at all.
 */
function referenceStopSaving(game: Game, episode: Episode, market: Market, points: readonly EpisodePoint[]): number {
  const stop = referenceStopLevel(episode, market, points);
  if (stop === null) return 0;
  for (let i = 1; i < points.length; i++) {
    const point = points[i] as EpisodePoint;
    const held = (points[i - 1] as EpisodePoint).qty;
    if (!(held > 0)) break;
    const bar = market.series.bars[point.index];
    if (!bar || bar.l > stop) continue;
    const exitEur = held * Math.min(bar.o, stop) * quoteFx(game, episode.instrumentId, point.day);
    return exitEur - laterValueEur(game, episode, market, point.day, held);
  }
  return 0;
}

function detectStops(game: Game, findings: Finding[]): void {
  const { state } = game;
  let positions = 0;
  let unprotected = 0;
  // Signed: a stop that would have sold before a rebound is set against the ones that would have helped.
  let savingEur = 0;
  // The unprotected position that fell the furthest: the one the finding names, with its own figures.
  let worst: { adversePct: number; savingEur: number; referenceStopPct: number; episode: Episode } | null = null;

  for (const episode of game.episodes) {
    const market = game.markets.get(episode.instrumentId);
    if (!market) continue;
    const guarded = isProtected(state, episode, market);
    // Just bought, no stop yet: the player still has time to place one.
    if (!guarded && episode.endDay === null && state.day - episode.startDay <= T.stopGraceDays) continue;
    positions += 1;
    if (guarded) continue;
    unprotected += 1;
    const points = tracePoints(episode, market);
    let adversePct = 0;
    for (const point of points) {
      if (point.qty > 0 && point.avgPrice > 0) adversePct = Math.max(adversePct, pctBelow(point.avgPrice, point.close));
    }
    const saving = referenceStopSaving(game, episode, market, points);
    savingEur += saving;
    // On equal falls, the one a stop would have helped the most; then the first.
    if (worst === null || adversePct > worst.adversePct || (adversePct === worst.adversePct && saving > worst.savingEur)) {
      // Where its own reference stop sits, so that the estimate can say what it is measured against.
      const stop = referenceStopLevel(episode, market, points);
      const firstPrice = episode.fills[0]?.price ?? 0;
      worst = { adversePct, savingEur: saving, referenceStopPct: stop !== null && firstPrice > 0 ? pctBelow(firstPrice, stop) : 0, episode };
    }
  }

  if (positions === 0) return;
  if (unprotected === 0) {
    const stopsTriggered = state.account.fills.filter((fill) => fill.side === "sell" && fill.trigger === "stop").length;
    findings.push(
      build(game, {
        code: "protected_positions",
        severity: stopsTriggered > 0 ? "high" : "medium",
        evidence: { positions, protected: positions, stopsTriggered },
      }),
    );
    return;
  }
  if (unprotected / positions < T.unprotectedShare || !worst) return;
  let severity: FindingSeverity = "low";
  if (worst.adversePct >= T.adverseHighPct) severity = "high";
  else if (worst.adversePct >= T.adverseMediumPct) severity = "medium";
  findings.push(
    build(game, {
      code: "no_stop_loss",
      severity,
      instrumentId: worst.episode.instrumentId,
      day: worst.episode.startDay,
      evidence: { positions, unprotected, worstAdversePct: worst.adversePct, referenceStopPct: worst.referenceStopPct },
      // `build` keeps an amount only when it is a gain: stops that would have cost overall are not sold as a saving.
      amountEur: savingEur,
    }),
  );
}

function detectLossesRun(game: Game, findings: Finding[]): void {
  let worst: { amountEur: number; weight: number; episode: Episode; day: number; closes: number; finalLossPct: number } | null = null;
  for (const episode of game.episodes) {
    const market = game.markets.get(episode.instrumentId);
    if (!market) continue;
    const points = tracePoints(episode, market);
    let closes = 0;
    let worstLossPct = 0;
    let breach: EpisodePoint | null = null;
    let lastHeld: EpisodePoint | null = null;
    for (const point of points) {
      if (!(point.qty > 0) || !(point.avgPrice > 0)) continue;
      lastHeld = point;
      const lossPct = pctBelow(point.avgPrice, point.close);
      worstLossPct = Math.max(worstLossPct, lossPct);
      if (lossPct >= T.lossRunPct) {
        closes += 1;
        breach ??= point;
      }
    }
    if (!breach || !lastHeld || closes < T.lossRunMinCloses) continue;
    // Where it ended: the price of the sale that closed it, or the last close while it is still held.
    const closingSale = episode.endDay === null ? undefined : episode.fills.at(-1);
    const finalPrice = closingSale ? closingSale.price : market.lastClose;
    const finalLossPct = pctBelow(lastHeld.avgPrice, finalPrice);
    if (finalLossPct < T.lossRunPct) continue;
    const exitEur = breach.qty * breach.close * quoteFx(game, episode.instrumentId, breach.day);
    const saving = Math.max(0, exitEur - laterValueEur(game, episode, market, breach.day + 1, breach.qty));
    worst = worse(worst, { amountEur: saving, weight: worstLossPct, episode, day: breach.day, closes, finalLossPct });
  }
  if (!worst) return;
  findings.push(
    build(game, {
      code: "let_losses_run",
      severity: worst.weight >= T.lossRunHighPct ? "high" : "medium",
      instrumentId: worst.episode.instrumentId,
      day: worst.day,
      evidence: { worstLossPct: worst.weight, closesUnderwater: worst.closes, finalLossPct: worst.finalLossPct },
      amountEur: worst.amountEur,
    }),
  );
}

/* ------------------------------------------------------------------------------------------------ single fills */

/**
 * What keeping the units of a sale would have brought more than selling them, in EUR (negative when
 * selling was the better move).
 *
 * When the instrument was bought again later, the sale is judged on that purchase, for the quantity
 * bought back: sold at 88 and bought back at 95, it cost 7 a unit. Otherwise it is judged on the last
 * close reached. Without this, someone who sells and buys back the next day would be charged the
 * whole rise of the rest of the game.
 */
function keepingRatherThanSelling(game: Game, market: Market, fillIndex: number): number {
  const fills = game.state.account.fills;
  const sale = fills[fillIndex];
  if (!sale) return 0;
  const soldEur = sale.price * sale.fx;
  for (let i = fillIndex + 1; i < fills.length; i++) {
    const later = fills[i] as Fill;
    if (later.side !== "buy" || later.instrumentId !== sale.instrumentId) continue;
    return Math.min(sale.qty, later.qty) * (later.price * later.fx - soldEur);
  }
  return sale.qty * (market.lastClose * quoteFx(game, sale.instrumentId, game.state.day) - soldEur);
}

/** Whether a sale was made at a loss into a fall that then bounced; the figures when it was. */
function panicFigures(game: Game, market: Market, fill: Fill): { dropPct: number; reboundPct: number } | null {
  if (fill.side !== "sell" || fill.trigger !== "market" || !(netResultEur(game, fill) < 0)) return null;
  const index = market.indexOfDay.get(fill.day);
  if (index === undefined) return null;
  const recentHigh = highestClose(market, index - T.panicLookbackBars, index - 1);
  const laterHigh = highestClose(market, index, index + T.panicReboundBars);
  if (recentHigh === null || laterHigh === null) return null;
  const dropPct = pctBelow(recentHigh, fill.price);
  const reboundPct = -pctBelow(fill.price, laterHigh);
  return dropPct >= T.panicDropPct && reboundPct >= T.panicReboundPct ? { dropPct, reboundPct } : null;
}

function detectPanicSells(game: Game, findings: Finding[]): void {
  let count = 0;
  let worst: { amountEur: number; weight: number; fill: Fill; dropPct: number } | null = null;
  for (const [fillIndex, fill] of game.state.account.fills.entries()) {
    const market = game.markets.get(fill.instrumentId);
    const figures = market && panicFigures(game, market, fill);
    if (!market || !figures) continue;
    count += 1;
    const missedEur = keepingRatherThanSelling(game, market, fillIndex);
    worst = worse(worst, { amountEur: Math.max(0, missedEur), weight: figures.reboundPct, fill, dropPct: figures.dropPct });
  }
  if (!worst) return;
  findings.push(
    build(game, {
      code: "panic_sell",
      instrumentId: worst.fill.instrumentId,
      day: worst.fill.day,
      evidence: { count, dropPct: worst.dropPct, reboundPct: worst.weight, lossEur: -netResultEur(game, worst.fill) },
      amountEur: worst.amountEur,
    }),
  );
}

function detectOverboughtBuys(game: Game, findings: Finding[]): void {
  let count = 0;
  let worst: { amountEur: number; weight: number; fill: Fill; rsi: number; riseBeforePct: number } | null = null;
  for (const fill of game.state.account.fills) {
    if (fill.side !== "buy") continue;
    const market = game.markets.get(fill.instrumentId);
    const index = market?.indexOfDay.get(fill.day);
    if (!market || index === undefined || market.lastIndex - index < T.minFollowBars) continue;
    // What the player could see when deciding: the close before the purchase.
    const rsiBefore = market.rsi[index - 1];
    if (rsiBefore === null || rsiBefore === undefined || rsiBefore < T.overboughtRsi) continue;
    const low = lowestClose(market, index, index + T.overboughtFollowBars);
    if (low === null) continue;
    const dropPct = pctBelow(fill.price, low);
    if (dropPct < T.overboughtDropPct) continue;
    count += 1;
    // The same stretch as the RSI looks back on, as the candles show it: how far the last close stood
    // above the lowest one of the bars before it. (The change from the first of those bars to the
    // last would miss a dip followed by a run, which is just what a high RSI often is.)
    const closeBefore = market.series.bars[index - 1]?.c;
    const lowBefore = lowestClose(market, index - 1 - T.rsiPeriod, index - 2);
    const riseBeforePct = closeBefore !== undefined && lowBefore !== null && lowBefore > 0 ? Math.max(0, -pctBelow(lowBefore, closeBefore)) : 0;
    worst = worse(worst, { amountEur: fill.qty * (fill.price - low) * fill.fx, weight: dropPct, fill, rsi: rsiBefore, riseBeforePct });
  }
  if (!worst) return;
  findings.push(
    build(game, {
      code: "bought_overbought",
      instrumentId: worst.fill.instrumentId,
      day: worst.fill.day,
      evidence: { count, rsi: worst.rsi, dropPct: worst.weight, riseBeforePct: worst.riseBeforePct },
      amountEur: worst.amountEur,
    }),
  );
}

function detectEarlyCuts(game: Game, findings: Finding[]): void {
  let count = 0;
  let worst: { amountEur: number; weight: number; fill: Fill; lossPct: number } | null = null;
  for (const [fillIndex, fill] of game.state.account.fills.entries()) {
    // The loss the game shows for the sale: with its fee, and the purchase fees of the units sold.
    const result = netResultEur(game, fill);
    if (fill.side !== "sell" || !(result < 0)) continue;
    const market = game.markets.get(fill.instrumentId);
    const index = market?.indexOfDay.get(fill.day);
    if (!market || index === undefined || market.lastIndex - index < T.minFollowBars) continue;
    // A sale into a fall that bounced is a panic sale, whatever came later.
    if (panicFigures(game, market, fill)) continue;
    // What the units sold had cost, purchase fees included: what was received minus the result.
    const paidEur = fill.cashDeltaEur - result;
    const lossPct = paidEur > 0 ? (-result / paidEur) * 100 : 0;
    if (lossPct > T.cutLossMaxPct) continue;
    const low = lowestClose(market, index + 1, index + T.cutLossFollowBars);
    if (low === null) continue;
    const fallAfterPct = pctBelow(fill.price, low);
    if (fallAfterPct < T.cutLossFallPct) continue;
    // Something must have been saved in the end: bought back lower, or still lower on the day reached.
    const savedEur = -keepingRatherThanSelling(game, market, fillIndex);
    if (!(savedEur > 0)) continue;
    count += 1;
    worst = worse(worst, { amountEur: savedEur, weight: fallAfterPct, fill, lossPct });
  }
  if (!worst) return;
  findings.push(
    build(game, {
      code: "cut_loss_early",
      instrumentId: worst.fill.instrumentId,
      day: worst.fill.day,
      evidence: { count, lossPct: worst.lossPct, fallAfterPct: worst.weight },
      amountEur: worst.amountEur,
    }),
  );
}

/* -------------------------------------------------------------------------------------------- fees and activity */

function detectFeesAndChurn(game: Game, findings: Finding[]): void {
  const { state, stakeEur } = game;
  if (!(stakeEur > 0)) return;

  let quick = 0;
  let quickFeesEur = 0;
  let quickPnlEur = 0;
  for (const episode of game.episodes) {
    const market = game.markets.get(episode.instrumentId);
    if (!market || episode.endDay === null) continue;
    const from = market.indexOfDay.get(episode.startDay);
    const to = market.indexOfDay.get(episode.endDay);
    if (from === undefined || to === undefined || to - from > T.quickRoundTripBars) continue;
    // A stop-loss or a take-profit that fires right away did its job: only a sale decided by hand is churn.
    if (episode.fills.at(-1)?.trigger !== "market") continue;
    quick += 1;
    for (const fill of episode.fills) {
      quickFeesEur += fill.feeEur;
      quickPnlEur += fill.realizedPnlEur ?? 0;
    }
  }

  const feesEur = state.account.feesPaidEur;
  const feesPctOfStake = (feesEur / stakeEur) * 100;
  if (feesPctOfStake >= T.feesPctOfStake) {
    let tradedEur = 0;
    for (const fill of state.account.fills) tradedEur += fill.qty * fill.price * fill.fx;
    findings.push(
      build(game, {
        code: "excessive_fees",
        evidence: { feesEur, feesPctOfStake, fills: state.account.fills.length, turnover: tradedEur / stakeEur, quickRoundTrips: quick },
        amountEur: feesEur,
      }),
    );
    return;
  }
  if (quick >= T.quickRoundTrips) {
    const netPnlEur = quickPnlEur - quickFeesEur;
    findings.push(
      build(game, {
        code: "overtrading",
        evidence: { quickRoundTrips: quick, feesEur: quickFeesEur, netPnlEur },
        amountEur: -netPnlEur,
      }),
    );
  }
}

/* ------------------------------------------------------------------------------------------- the whole portfolio */

function detectPortfolioShape(game: Game, findings: Finding[]): void {
  const { scenario, state } = game;
  const timeline = positionTimeline(scenario, state);
  const exposure = exposureStats(timeline);
  const played = timeline.slice(1);
  if (played.length === 0) return;

  // One tally per instrument: the finding names one instrument, and what it says of it is that instrument's own.
  const concentrationOf = new Map<string, { instrumentId: string; days: number; maxWeight: number; firstDay: number }>();
  let investedDays = 0;
  let diversifiedDays = 0;
  let positionCount = 0;

  for (const point of played) {
    if (point.positions.length === 0) continue;
    investedDays += 1;
    positionCount += point.positions.length;
    let top = point.positions[0] as (typeof point.positions)[number];
    for (const position of point.positions) if (position.valueEur > top.valueEur) top = position;
    const weight = point.equityEur > 0 ? top.valueEur / point.equityEur : 0;
    if (weight >= T.concentrationWeight) {
      const tally = concentrationOf.get(top.instrumentId);
      if (tally) {
        tally.days += 1;
        tally.maxWeight = Math.max(tally.maxWeight, weight);
      } else {
        concentrationOf.set(top.instrumentId, { instrumentId: top.instrumentId, days: 1, maxWeight: weight, firstDay: point.day });
      }
    }
    const share = point.investedEur > 0 ? top.valueEur / point.investedEur : 1;
    if (point.positions.length >= T.diversifiedMinPositions && share <= T.diversifiedMaxShare) diversifiedDays += 1;
  }

  // The habit is judged on the whole game: every day on which one instrument, whichever, carried the
  // portfolio. Going all-in on X and then all-in on Y is as concentrated as staying on one of them.
  let concentratedDays = 0;
  // The instrument that dominated for the most days; on a tie the heavier one, then the first to dominate.
  let dominant: { instrumentId: string; days: number; maxWeight: number; firstDay: number } | null = null;
  for (const tally of concentrationOf.values()) {
    concentratedDays += tally.days;
    if (dominant === null || tally.days > dominant.days || (tally.days === dominant.days && tally.maxWeight > dominant.maxWeight)) dominant = tally;
  }
  const concentrated =
    scenario.instruments.length >= 2 &&
    dominant !== null &&
    concentratedDays >= T.concentrationMinDays &&
    concentratedDays / played.length >= T.concentrationMinShare;
  if (concentrated && dominant) {
    findings.push(
      build(game, {
        code: "concentration",
        // From the named instrument's own weight, like every figure given about it: the severity never
        // rests on a weight the finding does not show.
        severity: dominant.maxWeight >= T.concentrationHighWeight ? "high" : "medium",
        instrumentId: dominant.instrumentId,
        day: dominant.firstDay,
        evidence: {
          maxWeightPct: dominant.maxWeight * 100,
          daysConcentrated: dominant.days,
          shareOfDaysPct: (dominant.days / played.length) * 100,
          daysConcentratedAnyInstrument: concentratedDays,
        },
      }),
    );
  }

  // Never beside concentration: the same game is not told it was too concentrated and well spread.
  const shareDiversified = investedDays > 0 ? diversifiedDays / investedDays : 0;
  if (
    !concentrated &&
    scenario.instruments.length >= T.diversifiedMinPositions &&
    investedDays >= T.diversifiedMinDays &&
    shareDiversified >= T.diversifiedMinShare
  ) {
    findings.push(
      build(game, {
        code: "diversified",
        severity: shareDiversified >= T.diversifiedHighShare ? "high" : "medium",
        evidence: { averagePositions: positionCount / investedDays, shareOfDaysPct: shareDiversified * 100 },
      }),
    );
  }

  // Against buy-and-hold: only for someone who actually traded, and after enough days to mean something.
  if (state.account.fills.length === 0 || !(game.stakeEur > 0)) return;
  const equityEur = state.equityByDay.at(-1) ?? game.stakeEur;
  const benchmarkEur = runBuyAndHold(scenario, state.day).equityByDay.at(-1) ?? game.stakeEur;
  const returnPct = (equityEur / game.stakeEur - 1) * 100;
  const benchmarkReturnPct = (benchmarkEur / game.stakeEur - 1) * 100;

  if (played.length >= T.benchmarkMinDays && returnPct - benchmarkReturnPct >= T.beatBenchmarkPoints) {
    findings.push(
      build(game, {
        code: "beat_buy_and_hold",
        evidence: { returnPct, benchmarkReturnPct, excessPct: returnPct - benchmarkReturnPct },
        amountEur: equityEur - benchmarkEur,
      }),
    );
  }
  // Being invested is only praised when it paid: the market rose, and so did this portfolio.
  if (
    played.length >= T.investedMinDays &&
    exposure.daysInvestedPct >= T.investedMinDaysPct &&
    exposure.averageExposurePct >= T.investedMinExposurePct &&
    benchmarkReturnPct > 0 &&
    returnPct > 0
  ) {
    findings.push(
      build(game, {
        code: "stayed_invested",
        severity: exposure.averageExposurePct >= T.investedHighExposurePct ? "high" : "medium",
        evidence: { daysInvestedPct: exposure.daysInvestedPct, averageExposurePct: exposure.averageExposurePct, benchmarkReturnPct },
      }),
    );
  }
}

/* ------------------------------------------------------------------------------------------------------- public */

/**
 * The findings of a game up to `state.day`, most important first (higher `score`; on a tie, the
 * order of FindingCode). Works on a finished or an ongoing game, on the player's state or the bot's.
 * A game without a single fill has no finding.
 */
export function detectFindings(scenario: Scenario, state: SessionState): Finding[] {
  if (state.account.fills.length === 0) return [];
  const game: Game = {
    scenario,
    state,
    stakeEur: scenario.startingCashEur,
    markets: readMarkets(scenario, state),
    episodes: positionEpisodes(state.account.fills),
  };
  const findings: Finding[] = [];
  detectStops(game, findings);
  detectPortfolioShape(game, findings);
  detectPanicSells(game, findings);
  detectOverboughtBuys(game, findings);
  detectFeesAndChurn(game, findings);
  detectLossesRun(game, findings);
  detectEarlyCuts(game, findings);

  const order = Object.keys(FINDING_POLARITY);
  return findings.sort((a, b) => b.score - a.score || order.indexOf(a.code) - order.indexOf(b.code));
}

/**
 * The few findings a debrief should lead with: the first `negative` mistakes and the first `positive`
 * habits of a ranked list, in their ranking order.
 */
export function topFindings(findings: readonly Finding[], limits: { negative: number; positive: number } = { negative: 3, positive: 2 }): Finding[] {
  let negative = 0;
  let positive = 0;
  return findings.filter((finding) => {
    if (finding.polarity === "negative") return negative++ < limits.negative;
    return positive++ < limits.positive;
  });
}
