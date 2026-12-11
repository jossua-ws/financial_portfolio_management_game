/**
 * What a debrief talks about, read from the result of a finished game: the single source of both the
 * analysis written by rules (rules.ts) and the facts given to an AI (prompt.ts).
 *
 * The result stops on the day the game ended on, so nothing here can say what came after it.
 *
 * One figure per sale, everywhere: what it brought with every fee counted (the engine's
 * `netSaleResultEur`), which is what the interface shows in the list of orders, in the journal and
 * in the figures of the result. Nothing here is told before fees.
 */
import type { BotProfileId, Currency, DecisionCard, Fill, Finding, PositionEpisode } from "@portfolio-game/engine";
import { netSaleResultEur, positionEpisodes } from "@portfolio-game/engine";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { FEE_RATE } from "../sessions/presets.ts";
import { botName } from "./format.ts";

/** A sale and what it brought, every fee counted. */
export interface SaleFact {
  instrumentId: string;
  /** ISO date of the fill. */
  date: string;
  /** EUR, after the fee of the sale and the purchase fees of the units sold. */
  netEur: number;
}

/** A sale of the player a finding points at, as the interface shows it. */
export interface SaleResultFact {
  /** EUR it brought, every fee counted. */
  netEur: number;
  /** EUR the units sold had cost, purchase fees included. */
  paidEur: number;
}

/** What became of one of the player's positions, from its first purchase to the end of the game. */
export interface PositionFact {
  /** Its rank among the positions of the game: two findings with the same one are about the same position. */
  index: number;
  instrumentId: string;
  /** ISO date of the sale that closed it; null while any of it was still held at the end. */
  closedOn: string | null;
  /** How the sale that closed it was made (by hand, by its stop-loss, by its target); null while it is still held. */
  closedBy: Fill["trigger"] | null;
  /** How many sales were made out of it. */
  sales: number;
  /** EUR those sales brought in all, every fee counted: the whole result of a position that is closed. */
  salesNetEur: number;
}

/** A sale of the bot as it was executed. */
export interface BotSale {
  /** ISO date it was executed on; null when that day is not one of the result's. */
  date: string | null;
  /** The price it was executed at, in the quote currency. */
  price: number;
  /** EUR it brought, every fee counted: what the bot's card shows. */
  netEur: number;
}

/**
 * The opponent's play, sorted by what each card did.
 *
 * The cards are those of the result, which holds what took place and nothing else: a decision to buy
 * or to sell whose order the end of the game cancelled was left out when the result was made (see
 * `opponentResult` in sessions/views.ts). A card counted here as a purchase is a purchase that happened.
 */
export interface BotFacts {
  profile: BotProfileId;
  /** "Prudent", "Équilibré" or "Agressif". */
  name: string;
  returnPct: number;
  finalEquityEur: number;
  maxDrawdownPct: number;
  feesEur: number;
  fillCount: number;
  buys: DecisionCard[];
  /** Positions closed because the trend turned. */
  trendExits: DecisionCard[];
  stopHits: DecisionCard[];
  targetHits: DecisionCard[];
  /**
   * The stops the bot raised: its `move_stop` cards that say what the stop was raised from. Such a card
   * is only produced on a close above every close seen since the purchase was decided. A `move_stop`
   * card without that fact put back a stop that was missing: it is not a raise, and is not here.
   */
  stopRaises: DecisionCard[];
  fills: Fill[];
  /**
   * The sale a card led to, as it was executed: the fill of a stop-loss or of a take-profit that was
   * hit, or the market sale a decision to sell placed. Null for any other card, and for a sale that
   * cannot be found. A decision is taken on a close and its sale is made at the next open: this is
   * the sale, not the estimate of the decision.
   */
  saleOf(card: DecisionCard): BotSale | null;
}

export interface DebriefFacts {
  result: SessionResultResponse;
  voided: boolean;
  stakeEur: number;
  finalEquityEur: number;
  gainEur: number;
  returnPct: number;
  daysPlayed: number;
  totalDays: number;
  /** True when the game was ended before the last day of its period. */
  endedEarly: boolean;
  /** ISO date of the last day played; null when the game was ended before its first day. */
  lastDayPlayed: string | null;
  /** Names of the instruments, in the order of the game. */
  names: string[];
  buyCount: number;
  sellCount: number;
  /** Sales closed with a gain, every fee counted: the count the interface shows. */
  winCount: number;
  bestSale: SaleFact | null;
  worstSale: SaleFact | null;
  bot: BotFacts | null;
  /** The findings of the result, the most telling first. */
  mistakes: Finding[];
  strengths: Finding[];
  nameOf(instrumentId: string | null): string;
  currencyOf(instrumentId: string): Currency;
  /** ISO date of a day index of the result; null when the index is not one of its days. */
  dateOf(dayIndex: number | null): string | null;
  /** What a sale brought, every fee counted; 0 for a buy. */
  netOf(fill: Fill): number;
  /**
   * The position a finding is about: the one it names, or the one its purchase or its sale belongs
   * to. Null for a finding about the whole portfolio, and when the fills do not tell which it is.
   */
  positionOf(finding: Finding): PositionFact | null;
  /**
   * The sale a finding points at (a panic sale, a loss cut early), read from the fills so that it is
   * told as the interface shows it. Null for any other finding, and when the player sold that asset
   * more than once that day: which sale it is cannot then be told.
   */
  saleOf(finding: Finding): SaleResultFact | null;
}

/** True for a `move_stop` card that raised an existing stop (see `BotFacts.stopRaises`); false for one that put a missing stop back. */
export function isStopRaise(card: DecisionCard): boolean {
  return card.action === "move_stop" && card.reasons.some((reason) => reason.rule === "trailing_stop" && reason.threshold !== null);
}

/** What a sale brought with every fee counted, at the rate of every game; 0 for a buy. */
function netOf(fill: Fill): number {
  return netSaleResultEur(fill, FEE_RATE) ?? 0;
}

function saleFact(fill: Fill, dateOf: (dayIndex: number) => string | null): SaleFact | null {
  const date = dateOf(fill.day);
  return date === null ? null : { instrumentId: fill.instrumentId, date, netEur: netOf(fill) };
}

/** The position of the game a finding is about, as an index among `episodes`; -1 when there is none to tell. */
function episodeOf(episodes: readonly PositionEpisode[], finding: Finding): number {
  const { instrumentId, day } = finding;
  if (instrumentId === null || day === null) return -1;
  const holds = (side: Fill["side"]) => (episode: PositionEpisode) =>
    episode.instrumentId === instrumentId && episode.fills.some((fill) => fill.side === side && fill.day === day);
  switch (finding.code) {
    // Named by the day of its first purchase.
    case "no_stop_loss":
      return episodes.findIndex((episode) => episode.instrumentId === instrumentId && episode.startDay === day);
    // Named by a day at whose close it was held.
    case "let_losses_run":
      return episodes.findIndex((episode) => episode.instrumentId === instrumentId && episode.startDay <= day && (episode.endDay === null || day < episode.endDay));
    // Named by the day of one of its purchases.
    case "bought_overbought":
      return episodes.findIndex(holds("buy"));
    // Named by the day of one of its sales.
    case "panic_sell":
    case "cut_loss_early":
      return episodes.findIndex(holds("sell"));
    default:
      return -1;
  }
}

export function debriefFacts(result: SessionResultResponse): DebriefFacts {
  const { summary } = result;
  const instruments = new Map(result.instruments.map((instrument) => [instrument.id, instrument]));
  const dateOf = (dayIndex: number | null): string | null => (dayIndex === null ? null : (result.days[dayIndex] ?? null));

  let buyCount = 0;
  let sellCount = 0;
  let winCount = 0;
  let best: Fill | null = null;
  let worst: Fill | null = null;
  for (const fill of result.fills) {
    if (fill.side === "buy") {
      buyCount += 1;
      continue;
    }
    const net = netOf(fill);
    sellCount += 1;
    if (net > 0) winCount += 1;
    if (best === null || net > netOf(best)) best = fill;
    if (worst === null || net < netOf(worst)) worst = fill;
  }

  const episodes = positionEpisodes(result.fills);
  const positionFact = (index: number): PositionFact | null => {
    const episode = episodes[index];
    if (!episode) return null;
    const sales = episode.fills.filter((fill) => fill.side === "sell");
    const closing = episode.endDay === null ? undefined : sales.at(-1);
    return {
      index,
      instrumentId: episode.instrumentId,
      closedOn: closing ? dateOf(closing.day) : null,
      closedBy: closing ? closing.trigger : null,
      sales: sales.length,
      salesNetEur: sales.reduce((sum, fill) => sum + netOf(fill), 0),
    };
  };

  const opponent = result.opponent;
  const cardsOf = (action: DecisionCard["action"]): DecisionCard[] => (opponent ? opponent.cards.filter((card) => card.action === action) : []);
  const bot: BotFacts | null = opponent
    ? {
        profile: opponent.profile,
        name: botName(opponent.profile),
        returnPct: opponent.metrics.totalReturnPct,
        finalEquityEur: opponent.equityByDay.at(-1) ?? summary.stakeEur,
        maxDrawdownPct: opponent.metrics.maxDrawdownPct,
        feesEur: opponent.metrics.feesEur,
        fillCount: opponent.metrics.fillCount,
        buys: cardsOf("buy"),
        trendExits: cardsOf("sell"),
        stopHits: cardsOf("stop_loss_hit"),
        targetHits: cardsOf("take_profit_hit"),
        stopRaises: cardsOf("move_stop").filter(isStopRaise),
        fills: opponent.fills,
        saleOf(card) {
          // An outcome card is its own fill: its day, its price, and its result with every fee counted.
          if (card.outcome) return { date: dateOf(card.day), price: card.referencePrice, netEur: card.outcome.netPnlEur };
          if (card.action !== "sell") return null;
          const fill = opponent.fills.find((candidate) => candidate.side === "sell" && card.orderIds.includes(candidate.orderId));
          return fill ? { date: dateOf(fill.day), price: fill.price, netEur: netOf(fill) } : null;
        },
      }
    : null;

  return {
    result,
    voided: result.voided === true,
    stakeEur: summary.stakeEur,
    finalEquityEur: summary.equityEur,
    gainEur: summary.equityEur - summary.stakeEur,
    returnPct: result.metrics.totalReturnPct,
    daysPlayed: summary.daysPlayed,
    totalDays: summary.totalDays,
    endedEarly: summary.daysPlayed < summary.totalDays,
    lastDayPlayed: summary.daysPlayed > 0 ? (result.days.at(-1) ?? null) : null,
    names: result.instruments.map((instrument) => instrument.name),
    buyCount,
    sellCount,
    winCount,
    bestSale: best ? saleFact(best, dateOf) : null,
    worstSale: worst ? saleFact(worst, dateOf) : null,
    bot,
    mistakes: result.findings.filter((finding) => finding.polarity === "negative"),
    strengths: result.findings.filter((finding) => finding.polarity === "positive"),
    nameOf: (instrumentId) => (instrumentId === null ? "" : (instruments.get(instrumentId)?.name ?? instrumentId)),
    currencyOf: (instrumentId) => instruments.get(instrumentId)?.quoteCcy ?? "EUR",
    dateOf,
    netOf,
    positionOf: (finding) => positionFact(episodeOf(episodes, finding)),
    saleOf(finding) {
      if (finding.code !== "panic_sell" && finding.code !== "cut_loss_early") return null;
      const sales = result.fills.filter(
        (fill) =>
          fill.side === "sell" &&
          fill.instrumentId === finding.instrumentId &&
          fill.day === finding.day &&
          // A panic sale is a sale made by hand.
          (finding.code !== "panic_sell" || fill.trigger === "market"),
      );
      const [sale] = sales;
      if (!sale || sales.length !== 1) return null;
      const netEur = netOf(sale);
      return { netEur, paidEur: sale.cashDeltaEur - netEur };
    },
  };
}
