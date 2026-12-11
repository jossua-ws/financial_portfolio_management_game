/**
 * The bot's rules: a pure function of the scenario, a profile and the bot's own books on a day.
 *
 * Fairness (docs/plan-v1.md, "Équité joueur/bot"): on day J the function reads bars and FX fixings of
 * index <= J only, exactly what a player sees after the close of J. Its orders go through the same
 * reducer as the player's, so a market order fills at the instrument's next open.
 *
 * The rules, the same for the three profiles (only the numbers change):
 *
 * 1. Trend. The trend of an instrument is up while its fast moving average is above its slow one.
 *    The bot acts on the state it finds, not on the day of the crossover: a game is too short to wait for one.
 * 2. Entry. No position, trend up, close above the fast average, RSI under the profile's ceiling,
 *    and the instrument was not sold in the last `cooldownBars` bars: buy at the market.
 * 3. Protection. Every purchase carries a stop-loss `stopAtrMultiple` ATRs under the close, and a
 *    take-profit when the profile has one.
 * 4. Size. The position is sized so that falling to the stop loses `riskPerTrade` of the equity,
 *    capped by `maxPositionWeight` and by the cash left above `cashReserve`. A volatile instrument
 *    has a distant stop, hence a small position.
 * 5. Trailing stop, for the profiles that have one. When the price rises, the stop follows it up at
 *    the same distance, one ATR at a time; it never moves down. "Rises" means a close above every
 *    close the position has seen so far (starting with the close it was bought on): a market that
 *    merely calms down, with a smaller ATR, never moves the stop.
 * 6. Exit. Position held and the fast average at or below the slow one: sell everything at the market.
 *
 * One position per instrument, bought and sold whole: no averaging down, no partial sale.
 *
 * An instrument is examined on the days its market closed with a new bar, and all of them on the
 * first decision of the game (its latest bar is then the news).
 */
import { positionOf } from "../account.ts";
import { barAt, findInstrument } from "../calendar.ts";
import { MIN_BUY_NOTIONAL_EUR } from "../fills.ts";
import { fxRate } from "../fx.ts";
import { atr, barSeriesUpTo, closesOf, lastValue, rsi, sma } from "../indicators.ts";
import { valuation } from "../portfolio.ts";
import type { Account, Command, Instrument, Order, OrderRequest, Position, Scenario, SessionState } from "../types.ts";
import type { CardDraft, Invalidation, ReasonFact, SizeLimit } from "./card.ts";
import { reasonFact } from "./card.ts";
import type { BotProfile } from "./profiles.ts";

/** The stop is only moved when it can be raised by at least this many ATRs: fewer, smaller orders. */
export const TRAIL_STEP_ATR = 1;

/** A purchase smaller than this share of the equity is not worth its fees: the bot passes. */
export const MIN_ENTRY_WEIGHT = 0.05;

/** A gap between the averages of this many ATRs or more counts as a fully established trend in the confidence. */
export const STRONG_TREND_ATR = 2;

export type Trend = "up" | "down" | "unknown";

/** What the bot knows about one instrument after the close of a day. */
export interface MarketRead {
  instrumentId: string;
  /** Day index of the instrument's latest bar at or before the day of the read. */
  barDay: number;
  /** Number of bars of the instrument known on that day, warm-up included. */
  barCount: number;
  /** Close of that latest bar, in the quote currency. */
  close: number;
  /** Null while the history is shorter than the indicator's look-back. */
  fastMa: number | null;
  slowMa: number | null;
  rsi: number | null;
  atr: number | null;
  /** up: fast average above the slow one. down: at or below. unknown: not enough history. */
  trend: Trend;
  /** Bars of the instrument since the bot last sold it; null when it never did. */
  barsSinceLastSale: number | null;
  /**
   * The highest close the position held on the instrument had seen before its latest bar, counted from
   * the close its (last) purchase was decided on, the bar before the one it filled on. The latest close
   * is a new high for the position when it is above this. Null when `account` holds nothing of the
   * instrument, or when there is no earlier close to compare with.
   */
  priorHighClose: number | null;
}

/** The commands the bot may send: it never advances or finishes its own game, the run does. */
export type BotCommand = Extract<Command, { type: "place" } | { type: "cancel" }>;

/** One move of the bot: the card that explains it and the commands that carry it out, in order. */
export interface BotDecision {
  card: CardDraft;
  commands: BotCommand[];
}

/** The latest value of a simple moving average. Its last window is all it depends on, so that is all it is given. */
function latestSma(closes: readonly number[], period: number): number | null {
  return lastValue(sma(closes.slice(-period), period));
}

/**
 * Reads an instrument's indicators after the close of `day`, from its bars of index <= `day` only.
 * Null when the instrument is unknown or has no bar yet. `account` only feeds `barsSinceLastSale`
 * and `priorHighClose`.
 */
export function readMarket(
  scenario: Scenario,
  profile: BotProfile,
  instrumentId: string,
  day: number,
  account?: Account,
): MarketRead | null {
  const series = barSeriesUpTo(scenario, instrumentId, day);
  const lastBar = series.bars.at(-1);
  const barDay = series.days.at(-1);
  if (!lastBar || barDay === undefined) return null;

  const closes = closesOf(series.bars);
  const fastMa = latestSma(closes, profile.fastPeriod);
  const slowMa = latestSma(closes, profile.slowPeriod);
  let trend: Trend = "unknown";
  if (fastMa !== null && slowMa !== null) trend = fastMa > slowMa ? "up" : "down";

  let barsSinceLastSale: number | null = null;
  const lastSale = account?.fills.findLast((fill) => fill.side === "sell" && fill.instrumentId === instrumentId);
  if (lastSale) barsSinceLastSale = series.days.filter((d) => d > lastSale.day).length;

  let priorHighClose: number | null = null;
  const entry =
    account && positionOf(account, instrumentId)
      ? account.fills.findLast((fill) => fill.side === "buy" && fill.instrumentId === instrumentId)
      : undefined;
  const entryIndex = entry ? series.days.indexOf(entry.day) : -1;
  if (entryIndex >= 0) {
    // From the bar the purchase was decided on to the bar before the latest: only closes already seen.
    for (let index = Math.max(entryIndex - 1, 0); index < closes.length - 1; index++) {
      const close = closes[index] as number;
      if (priorHighClose === null || close > priorHighClose) priorHighClose = close;
    }
  }

  return {
    instrumentId,
    barDay,
    barCount: series.bars.length,
    close: lastBar.c,
    fastMa,
    slowMa,
    rsi: lastValue(rsi(closes, profile.rsiPeriod)),
    atr: lastValue(atr(series.bars, profile.atrPeriod)),
    trend,
    barsSinceLastSale,
    priorHighClose,
  };
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/**
 * Confidence of a purchase, between 0 and 1, rounded to two decimals:
 *
 *   0.4                                                         the entry rules all hold
 * + 0.3 * min(1, (fast - slow) / ATR / STRONG_TREND_ATR)        how established the trend is
 * + 0.3 * min(1, (rsiMax - RSI) / (rsiMax - 50))                how far the RSI is from overbought
 *
 * It describes the signal and changes nothing to the order: the size comes from the risk budget alone.
 */
export function entryConfidence(profile: BotProfile, fastMa: number, slowMa: number, atrValue: number, rsiValue: number): number {
  const trendPart = clamp01((fastMa - slowMa) / atrValue / STRONG_TREND_ATR);
  const rsiRoom = profile.rsiMax > 50 ? clamp01((profile.rsiMax - rsiValue) / (profile.rsiMax - 50)) : 0;
  return Math.round((0.4 + 0.3 * trendPart + 0.3 * rsiRoom) * 100) / 100;
}

function openOrdersOf(account: Account, instrumentId: string): Order[] {
  return account.orders.filter((order) => order.status === "open" && order.instrumentId === instrumentId);
}

function trendFact(profile: BotProfile, fastMa: number, slowMa: number): ReasonFact {
  return reasonFact("trend", "sma_fast", fastMa, fastMa > slowMa ? "favorable" : "unfavorable", {
    period: profile.fastPeriod,
    threshold: slowMa,
    against: "sma_slow",
    againstPeriod: profile.slowPeriod,
  });
}

interface Context {
  scenario: Scenario;
  profile: BotProfile;
  account: Account;
  day: number;
  equityEur: number;
}

/**
 * The position is held and the trend turned: sell everything at the next open. Its stop-loss and its
 * take-profit are left in place and stay in force until the sale fills: the card reports both.
 */
function exitDecision(
  ctx: Context,
  instrument: Instrument,
  read: MarketRead,
  position: Position,
  currentStop: number | null,
  takeProfit: number | null,
): BotDecision {
  const { scenario, profile, day, equityEur } = ctx;
  const fx = fxRate(scenario, instrument.quoteCcy, day);
  const valueEur = position.qty * read.close * fx;
  const order: OrderRequest = { instrumentId: instrument.id, side: "sell", type: "market", qty: position.qty };
  return {
    card: {
      kind: "decision",
      importance: "major",
      day,
      instrumentId: instrument.id,
      action: "sell",
      size: { amountEur: valueEur, qty: position.qty, weightPct: (valueEur / equityEur) * 100, riskEur: null, limitedBy: null },
      referencePrice: read.close,
      stopLoss: currentStop,
      takeProfit,
      invalidation: [],
      confidence: null,
      reasons: [
        trendFact(profile, read.fastMa as number, read.slowMa as number),
        reasonFact("position_result", "close", read.close, read.close >= position.avgPriceNative ? "favorable" : "unfavorable", {
          threshold: position.avgPriceNative,
          against: "entry_price",
        }),
      ],
      outcome: null,
    },
    commands: [{ type: "place", order }],
  };
}

/** The position is held and the price moved up: raise the stop (or put back a missing one). */
function trailDecision(
  ctx: Context,
  instrument: Instrument,
  read: MarketRead,
  position: Position,
  stops: readonly Order[],
  currentStop: number | null,
  takeProfit: number | null,
): BotDecision | null {
  const { scenario, profile, day, equityEur } = ctx;
  if (read.atr === null || !(read.atr > 0)) return null;
  const target = read.close - profile.stopAtrMultiple * read.atr;
  if (!(target > 0)) return null;
  // A missing stop is always put back; an existing one only moves when the profile trails it.
  if (currentStop !== null) {
    if (!profile.trailingStop || target < currentStop + TRAIL_STEP_ATR * read.atr) return null;
    // The stop follows the price, not the ATR: `target` also rises when the market merely calms down,
    // on a day the price fell. It is only raised on a close above every close the position has seen.
    if (read.priorHighClose === null || !(read.close > read.priorHighClose)) return null;
  }

  const fx = fxRate(scenario, instrument.quoteCcy, day);
  const valueEur = position.qty * read.close * fx;
  const order: OrderRequest = { instrumentId: instrument.id, side: "sell", type: "stop", qty: position.qty, stopPrice: target };
  const reasons: ReasonFact[] = [];
  if (currentStop !== null) {
    reasons.push(reasonFact("trailing_stop", "stop", target, "favorable", { threshold: currentStop, against: "stop" }));
  }
  reasons.push(
    reasonFact("position_result", "close", read.close, read.close >= position.avgPriceNative ? "favorable" : "unfavorable", {
      threshold: position.avgPriceNative,
      against: "entry_price",
    }),
    reasonFact("volatility", "atr", read.atr, "neutral", { period: profile.atrPeriod }),
  );
  return {
    card: {
      kind: "decision",
      importance: "minor",
      day,
      instrumentId: instrument.id,
      action: "move_stop",
      size: {
        amountEur: valueEur,
        qty: position.qty,
        weightPct: (valueEur / equityEur) * 100,
        riskEur: position.qty * (read.close - target) * fx,
        limitedBy: null,
      },
      referencePrice: read.close,
      stopLoss: target,
      takeProfit,
      invalidation: [{ code: "price_below_stop", level: target }],
      confidence: null,
      reasons,
      outcome: null,
    },
    // The new stop first: were it refused, the old one would still stand.
    commands: [{ type: "place", order }, ...stops.map((stop): BotCommand => ({ type: "cancel", orderId: stop.id }))],
  };
}

interface EntryCandidate {
  instrument: Instrument;
  read: MarketRead;
  fastMa: number;
  slowMa: number;
  rsi: number;
  atr: number;
  /** (fast - slow) / ATR: the strongest trend is served first when cash is short. */
  strength: number;
}

/** No position: does the instrument pass the entry rules? */
function entryCandidate(profile: BotProfile, instrument: Instrument, read: MarketRead): EntryCandidate | null {
  const { fastMa, slowMa, rsi: rsiValue, atr: atrValue } = read;
  if (fastMa === null || slowMa === null || rsiValue === null || atrValue === null) return null;
  if (!(atrValue > 0)) return null;
  if (!(fastMa > slowMa)) return null;
  if (!(read.close > fastMa)) return null;
  if (!(rsiValue < profile.rsiMax)) return null;
  if (read.barsSinceLastSale !== null && read.barsSinceLastSale < profile.cooldownBars) return null;
  // A stop at or under zero means the instrument moves too much for this profile's stop distance.
  if (!(read.close - profile.stopAtrMultiple * atrValue > 0)) return null;
  return { instrument, read, fastMa, slowMa, rsi: rsiValue, atr: atrValue, strength: (fastMa - slowMa) / atrValue };
}

/** Sizes and writes a purchase; null when the cash left makes it too small to be worth it. */
function entryDecision(ctx: Context, candidate: EntryCandidate, availableCashEur: number): BotDecision | null {
  const { scenario, profile, day, equityEur } = ctx;
  const { instrument, read, fastMa, slowMa, atr: atrValue } = candidate;
  const stopDistance = profile.stopAtrMultiple * atrValue;
  const stopLoss = read.close - stopDistance;
  const takeProfit = profile.takeProfitAtrMultiple === null ? null : read.close + profile.takeProfitAtrMultiple * atrValue;

  // Losing `stopDistance` per unit on the whole position must cost `riskPerTrade` of the equity.
  const byRisk = (profile.riskPerTrade * equityEur * read.close) / stopDistance;
  const byWeight = profile.maxPositionWeight * equityEur;
  let amountEur = byRisk;
  let limitedBy: SizeLimit = "risk";
  if (byWeight < amountEur) {
    amountEur = byWeight;
    limitedBy = "weight";
  }
  if (availableCashEur < amountEur) {
    amountEur = availableCashEur;
    limitedBy = "cash";
  }
  // Whole cents, rounded down: the card shows the amount that is really ordered. The tiny margin only
  // absorbs binary rounding, so that 3 057.15 is not turned into 3 057.14.
  amountEur = Math.floor(amountEur * 100 + 1e-6) / 100;
  if (!(amountEur >= Math.max(MIN_ENTRY_WEIGHT * equityEur, 2 * MIN_BUY_NOTIONAL_EUR))) return null;

  const fx = fxRate(scenario, instrument.quoteCcy, day);
  const qty = amountEur / (1 + scenario.feeRate) / (read.close * fx);
  const order: OrderRequest = { instrumentId: instrument.id, side: "buy", type: "market", amountEur, stopLoss };
  if (takeProfit !== null) order.takeProfit = takeProfit;
  const invalidation: Invalidation[] = [
    { code: "price_below_stop", level: stopLoss },
    { code: "trend_reversal", level: slowMa },
  ];
  return {
    card: {
      kind: "decision",
      importance: "major",
      day,
      instrumentId: instrument.id,
      action: "buy",
      size: { amountEur, qty, weightPct: (amountEur / equityEur) * 100, riskEur: qty * stopDistance * fx, limitedBy },
      referencePrice: read.close,
      stopLoss,
      takeProfit,
      invalidation,
      confidence: entryConfidence(profile, fastMa, slowMa, atrValue, candidate.rsi),
      reasons: [
        trendFact(profile, fastMa, slowMa),
        reasonFact("momentum", "close", read.close, "favorable", { threshold: fastMa, against: "sma_fast", againstPeriod: profile.fastPeriod }),
        reasonFact("rsi_filter", "rsi", candidate.rsi, "favorable", { period: profile.rsiPeriod, threshold: profile.rsiMax, against: "parameter" }),
        reasonFact("trend_strength", "ma_gap_atr", candidate.strength, "neutral"),
        reasonFact("volatility", "atr", atrValue, "neutral", { period: profile.atrPeriod }),
      ],
      outcome: null,
    },
    commands: [{ type: "place", order }],
  };
}

/**
 * The bot's decisions after the close of `state.day`, in the order they must be applied:
 * exits, then stop moves, then purchases (strongest trend first, scenario order on a tie).
 *
 * Pure and deterministic. Reads nothing after `state.day`. Returns nothing for a finished game or
 * before the first bar of the calendar.
 */
export function decideDay(scenario: Scenario, profile: BotProfile, state: SessionState): BotDecision[] {
  const day = state.day;
  if (state.status !== "active" || day < 0) return [];
  const account = state.account;
  const equityEur = valuation(scenario, account, day).equityEur;
  if (!(equityEur > 0)) return [];
  const ctx: Context = { scenario, profile, account, day, equityEur };
  const isFirstDecision = day === scenario.startIndex - 1;

  const exits: BotDecision[] = [];
  const stopMoves: BotDecision[] = [];
  const candidates: EntryCandidate[] = [];

  for (const listed of scenario.instruments) {
    const instrument = findInstrument(scenario, listed.id);
    if (!instrument) continue;
    // Without a new bar there is no news: the instrument was already examined on its last bar.
    if (!isFirstDecision && barAt(scenario, instrument.id, day) === null) continue;
    const read = readMarket(scenario, profile, instrument.id, day, account);
    if (!read) continue;

    const open = openOrdersOf(account, instrument.id);
    const position = positionOf(account, instrument.id);
    if (position) {
      // A sale already on its way: nothing more to decide.
      if (open.some((order) => order.side === "sell" && order.type === "market")) continue;
      const stops = open.filter((order) => order.side === "sell" && order.type === "stop");
      const currentStop = stops.reduce<number | null>(
        (highest, order) => (order.stopPrice !== undefined && (highest === null || order.stopPrice > highest) ? order.stopPrice : highest),
        null,
      );
      const takeProfit = open.find((order) => order.side === "sell" && order.type === "limit")?.limitPrice ?? null;
      if (read.trend === "down") {
        exits.push(exitDecision(ctx, instrument, read, position, currentStop, takeProfit));
        continue;
      }
      const move = trailDecision(ctx, instrument, read, position, stops, currentStop, takeProfit);
      if (move) stopMoves.push(move);
      continue;
    }

    // A purchase already on its way: wait for it to fill.
    if (open.some((order) => order.side === "buy")) continue;
    const candidate = entryCandidate(profile, instrument, read);
    if (candidate) candidates.push(candidate);
  }

  // Array.prototype.sort is stable: equal strengths keep the scenario order.
  candidates.sort((a, b) => b.strength - a.strength);
  // Open orders reserve no cash in the engine, so the bot keeps its own count of what is already promised.
  let committedEur = 0;
  for (const order of account.orders) {
    if (order.status === "open" && order.side === "buy") committedEur += order.amountEur ?? 0;
  }
  const entries: BotDecision[] = [];
  for (const candidate of candidates) {
    const availableCashEur = account.cashEur - committedEur - profile.cashReserve * equityEur;
    const entry = entryDecision(ctx, candidate, availableCashEur);
    if (!entry) continue;
    committedEur += entry.card.size.amountEur;
    entries.push(entry);
  }

  return [...exits, ...stopMoves, ...entries];
}
