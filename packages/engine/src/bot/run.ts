/**
 * Plays the bot: its own SessionState, driven through the same reducer as the player's
 * (`createSession`, `applyCommand`), with the same execution rules and the same fees.
 *
 * A run is a deterministic function of the scenario and the profile: it can always be recomputed,
 * and running it up to day J never reads anything after J.
 *
 * One step of the bot is "decide after the close of the current day, then move to the next day".
 * The two halves are also available on their own (`decideBot`, then `stepBot`), so that a demo can
 * show the cards of the current day before the day moves on.
 */
import { barAt, lastDayIndex } from "../calendar.ts";
import { netSaleResultEur } from "../metrics.ts";
import { applyCommand, createSession } from "../session.ts";
import type { Fill, RejectReason, Scenario, SessionEvent, SessionState } from "../types.ts";
import type { CardDraft, DecisionCard, FactVerdict } from "./card.ts";
import { reasonFact } from "./card.ts";
import type { BotProfile, BotProfileId } from "./profiles.ts";
import { BOT_PROFILES } from "./profiles.ts";
import type { BotCommand, BotDecision } from "./strategy.ts";
import { decideDay } from "./strategy.ts";

/** A command the bot sent to its own session, with the day after whose close it was sent. */
export interface BotCommandRecord {
  day: number;
  command: BotCommand;
}

/** A decision the reducer refused. Nothing of it was applied: no order, no card, no recorded command. */
export interface BotRefusal {
  /** The day after whose close the decision was taken. */
  day: number;
  /** The move as the strategy wrote it. */
  decision: BotDecision;
  /** Why the reducer refused its order. */
  reason: RejectReason;
}

export interface BotRun {
  /** The parameters the bot plays with: one of BOT_PROFILES, or a custom set (calibration, tests). */
  profile: BotProfile;
  /** The bot's own game. `state.equityByDay` is its equity curve, one point per day reached. */
  state: SessionState;
  /**
   * Every card produced so far, oldest first. A card's `day` is never after `state.day`.
   *
   * A decision card says what the bot decided, not that it happened: the game can end before the
   * instrument's next bar, and the order is then cancelled without a fill. Whoever shows or counts
   * the cards of a game that is over must read them through `settledCards`.
   */
  cards: DecisionCard[];
  /** Every order placement and cancellation sent so far, oldest first. */
  commands: BotCommandRecord[];
  /**
   * Every decision the reducer refused, oldest first. The strategy only sends valid orders, so this
   * stays empty: an entry is a bug in the strategy, kept here so that it cannot go unseen.
   */
  refused: BotRefusal[];
  /** Last day after whose close the bot took its decisions; null before the first time. */
  decidedDay: number | null;
}

/** What one call added to a run. */
export interface BotStep {
  run: BotRun;
  /** The cards produced by this call only (they are also at the end of `run.cards`). */
  cards: DecisionCard[];
  /** The session events of this call only: the bot's order placements, fills, day changes. */
  events: SessionEvent[];
}

/** A new run on the last warm-up day, nothing decided yet. Takes a profile id, or a custom profile. */
export function createBotRun(scenario: Scenario, profile: BotProfileId | BotProfile): BotRun {
  return {
    profile: typeof profile === "string" ? BOT_PROFILES[profile] : profile,
    state: createSession(scenario),
    cards: [],
    commands: [],
    refused: [],
    decidedDay: null,
  };
}

function numbered(draft: CardDraft, sequence: number, orderIds: string[]): DecisionCard {
  return { ...draft, id: `c${sequence}`, orderIds };
}

/**
 * Takes the bot's decisions after the close of `run.state.day` and places their orders, without
 * moving to the next day. Does nothing when the game is finished or when that day was already decided,
 * so calling it twice is harmless.
 *
 * A decision whose order the reducer refuses is dropped whole, card included, and reported in
 * `run.refused` (the strategy only sends valid orders; this keeps a run going whatever happens,
 * without hiding that it happened).
 */
export function decideBot(scenario: Scenario, run: BotRun): BotStep {
  if (run.state.status !== "active" || (run.decidedDay !== null && run.decidedDay >= run.state.day)) {
    return { run, cards: [], events: [] };
  }
  const day = run.state.day;
  let state = run.state;
  const cards: DecisionCard[] = [];
  const commands: BotCommandRecord[] = [];
  const refused: BotRefusal[] = [];
  const events: SessionEvent[] = [];

  for (const decision of decideDay(scenario, run.profile, state)) {
    let next = state;
    const orderIds: string[] = [];
    const sent: BotCommandRecord[] = [];
    const emitted: SessionEvent[] = [];
    let rejection: RejectReason | null = null;
    for (const command of decision.commands) {
      const result = applyCommand(scenario, next, command);
      for (const event of result.events) {
        if (event.type === "order_rejected") rejection ??= event.reason;
      }
      if (rejection !== null) break;
      next = result.state;
      sent.push({ day, command });
      emitted.push(...result.events);
      for (const event of result.events) {
        if (event.type === "order_placed") orderIds.push(event.order.id);
      }
    }
    if (rejection !== null) {
      refused.push({ day, decision, reason: rejection });
      continue;
    }
    state = next;
    commands.push(...sent);
    events.push(...emitted);
    cards.push(numbered(decision.card, run.cards.length + cards.length + 1, orderIds));
  }

  return {
    run: {
      ...run,
      state,
      cards: [...run.cards, ...cards],
      commands: [...run.commands, ...commands],
      refused: refused.length > 0 ? [...run.refused, ...refused] : run.refused,
      decidedDay: day,
    },
    cards,
    events,
  };
}

/** How an order that filled reads for the bot: by what the sale brought, every fee counted (the figure the card shows). */
function verdictOf(netPnlEur: number): FactVerdict {
  if (netPnlEur > 0) return "favorable";
  return netPnlEur < 0 ? "unfavorable" : "neutral";
}

/** The card of a stop-loss or a take-profit that filled; null for any other fill. */
function outcomeCard(scenario: Scenario, state: SessionState, fill: Fill): CardDraft | null {
  if (fill.side !== "sell" || fill.trigger === "market") return null;
  const order = state.account.orders.find((candidate) => candidate.id === fill.orderId);
  const bar = barAt(scenario, fill.instrumentId, fill.day);
  if (!order || !bar) return null;
  const equityEur = state.equityByDay.at(-1) ?? 0;
  const base: Omit<CardDraft, "action" | "stopLoss" | "takeProfit" | "reasons" | "outcome"> = {
    kind: "outcome",
    importance: "major",
    day: fill.day,
    instrumentId: fill.instrumentId,
    size: {
      amountEur: fill.cashDeltaEur,
      qty: fill.qty,
      weightPct: equityEur > 0 ? (fill.cashDeltaEur / equityEur) * 100 : 0,
      riskEur: null,
      limitedBy: null,
    },
    referencePrice: fill.price,
    invalidation: [],
    confidence: null,
  };
  const realizedPnlEur = fill.realizedPnlEur ?? 0;
  // What the sale brought once its fee and the purchase fees of the units sold are counted: the
  // one result the card is told by.
  const netPnlEur = netSaleResultEur(fill, scenario.feeRate) ?? realizedPnlEur - fill.feeEur;
  // The fact that tells the fill is read by what the sale brought, not by the name of the order: a
  // stop raised above the buy price sells with a gain, and a take-profit sells at a loss when the
  // purchase itself filled above it (the open after the decision jumped over the target).
  const verdict = verdictOf(netPnlEur);

  if (fill.trigger === "stop") {
    const stop = order.stopPrice ?? fill.price;
    const gapped = bar.o < stop;
    const reasons = [reasonFact("stop_hit", "low", bar.l, verdict, { threshold: stop, against: "stop" })];
    // Opening under the stop always sells lower than planned, whatever the result.
    if (gapped) reasons.push(reasonFact("gap", "open", bar.o, "unfavorable", { threshold: stop, against: "stop" }));
    return {
      ...base,
      action: "stop_loss_hit",
      stopLoss: stop,
      takeProfit: null,
      reasons,
      outcome: { realizedPnlEur, netPnlEur, feeEur: fill.feeEur, gapped },
    };
  }
  const target = order.limitPrice ?? fill.price;
  return {
    ...base,
    action: "take_profit_hit",
    stopLoss: null,
    takeProfit: target,
    reasons: [reasonFact("target_hit", "high", bar.h, verdict, { threshold: target, against: "take_profit" })],
    outcome: { realizedPnlEur, netPnlEur, feeEur: fill.feeEur, gapped: false },
  };
}

/**
 * One day of the bot: decide after the close of the current day (unless `decideBot` already did),
 * then advance one day. The orders fill by the reducer's rules; a stop-loss or a take-profit that
 * fills produces an outcome card dated on the new day. Does nothing on a finished game.
 */
export function stepBot(scenario: Scenario, run: BotRun): BotStep {
  if (run.state.status !== "active") return { run, cards: [], events: [] };
  const decided = decideBot(scenario, run);
  const advanced = applyCommand(scenario, decided.run.state, { type: "advance", days: 1 });

  const cards = [...decided.cards];
  let sequence = decided.run.cards.length;
  for (const event of advanced.events) {
    if (event.type !== "fill") continue;
    const draft = outcomeCard(scenario, advanced.state, event.fill);
    if (!draft) continue;
    sequence += 1;
    cards.push(numbered(draft, sequence, [event.fill.orderId]));
  }

  return {
    run: { ...decided.run, state: advanced.state, cards: [...run.cards, ...cards] },
    cards,
    events: [...decided.events, ...advanced.events],
  };
}

/**
 * Runs a bot from the start until its game is on `untilDay` (default: the last day, game finished).
 * The result only depends on the bars and fixings of index <= `untilDay`.
 */
export function runBot(scenario: Scenario, profile: BotProfileId | BotProfile, untilDay: number = lastDayIndex(scenario)): BotRun {
  let run = createBotRun(scenario, profile);
  while (run.state.status === "active" && run.state.day < untilDay) {
    run = stepBot(scenario, run).run;
  }
  return run;
}

/**
 * The cards of a game that is over, without the purchases and the sales that never happened.
 *
 * A market order fills at the instrument's next bar. When the game ends first (a calendar that ends
 * on a weekend, for a stock decided on the Friday), the order is cancelled unfilled: the bot "sold"
 * a position that is still in its final portfolio, or "bought" one it never held. Such a `buy` or
 * `sell` decision is left out here, so that nobody is told, or counts, a trade that did not take place.
 * Everything else is kept as it is, in order, with its id: a stop that was moved was moved, whatever
 * became of the order, and an outcome is a fill by definition.
 *
 * Pure: `run.cards` and the cards themselves are untouched. Takes a `BotRun`, or the books of one.
 *
 * Use it wherever a finished run is shown, counted or handed to a debrief. On a run still in progress
 * it changes nothing (the orders of the latest decisions are open, not cancelled), so a caller that
 * ends a game before the last day of its calendar must finish the bot's session first
 * (`applyCommand(scenario, run.state, { type: "finish" })`) and pass that state: finishing is what
 * cancels the orders that will never fill.
 */
export function settledCards(run: { readonly state: SessionState; readonly cards: readonly DecisionCard[] }): DecisionCard[] {
  const statusOf = new Map(run.state.account.orders.map((order) => [order.id, order.status]));
  return run.cards.filter((card) => {
    if (card.kind !== "decision" || (card.action !== "buy" && card.action !== "sell")) return true;
    // An order fills whole or not at all: a cancelled one never traded. Gone for good when all of them are.
    const neverHappened = card.orderIds.length > 0 && card.orderIds.every((orderId) => statusOf.get(orderId) === "cancelled");
    return !neverHappened;
  });
}
