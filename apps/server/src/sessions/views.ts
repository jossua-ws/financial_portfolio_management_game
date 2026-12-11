/**
 * Everything that leaves the server about a game or a demonstration is built here, from the frozen
 * scenario and the engine state. The scenario holds the whole period, future included; the player
 * may only see the days up to `state.day`. `visibleWindow` is the only function that reads the
 * scenario's series for an outbound payload, and it never goes past that day.
 *
 * The same holds for the bot that plays beside the player. While the game is being played, the one
 * thing shown of it is `OpponentCurve`: its equity at the close of each day the player has reached.
 * Its orders, fills, positions, cash and cards only leave through `opponentResult`, which the result
 * of a finished game calls, and through the views of a demonstration, where the bot is the show.
 */
import type {
  Account,
  Bar,
  BotProfileId,
  BotRun,
  DecisionCard,
  Instrument,
  Metrics,
  Order,
  Scenario,
  SessionEvent,
  SessionState,
} from "@portfolio-game/engine";
import { applyCommand, computeMetrics, maxDrawdownPct, netSaleResultEur, openOrders, positionOf, settledCards, valuation } from "@portfolio-game/engine";
import type {
  AccountView,
  BenchmarkResult,
  InstrumentView,
  OpponentResult,
  PositionView,
  ResultMetrics,
  ServerMessage,
  SessionSummary,
  SessionView,
} from "@portfolio-game/protocol";
import type { DemoRecord } from "../db/repos/demoRepo.ts";
import type { SessionRecord } from "../db/repos/sessionRepo.ts";

/** How many closed orders an account view carries. */
export const CLOSED_ORDERS_SHOWN = 20;

/** What a custom and a quick game are called, where their dates have no room. */
export const CUSTOM_GAME_NAME = "Partie libre";
export const QUICK_GAME_NAME = "Partie rapide";

export function instrumentView(instrument: Instrument): InstrumentView {
  return { id: instrument.id, name: instrument.name, assetClass: instrument.assetClass, quoteCcy: instrument.quoteCcy };
}

interface VisibleWindow {
  days: string[];
  bars: Record<string, (Bar | null)[]>;
  fxUsd: number[];
}

/** The scenario's series from day index `from` to the session's current day, both inclusive. */
function visibleWindow(scenario: Scenario, state: SessionState, from: number): VisibleWindow {
  const end = Math.max(0, Math.min(state.day + 1, scenario.days.length));
  const start = Math.max(0, Math.min(from, end));
  const bars: Record<string, (Bar | null)[]> = {};
  for (const { id } of scenario.instruments) bars[id] = (scenario.bars[id] ?? []).slice(start, end);
  return { days: scenario.days.slice(start, end), bars, fxUsd: scenario.fx.USD.slice(start, end) };
}

/**
 * The last orders that left the pending list, most recent first.
 *
 * An order does not record the day it was closed. That day is known for an order that filled (its
 * fill), for the other half of a pair one of which filled (that fill), and for what the end of the
 * game cancelled (the last day). For the rest (a cancellation by hand, a stop that went with its
 * position) the day the order was created stands in, so such an order may be listed lower than it
 * should among older ones; orders of the same day are listed newest first.
 */
function closedOrders(state: SessionState): Order[] {
  const { account } = state;
  const fillDay = new Map<string, number>();
  for (const fill of account.fills) fillDay.set(fill.orderId, fill.day);
  const pairDay = new Map<string, number>();
  for (const order of account.orders) {
    const day = fillDay.get(order.id);
    if (order.ocoGroup !== undefined && day !== undefined) pairDay.set(order.ocoGroup, day);
  }
  const closedDay = (order: Order): number => {
    if (order.cancelReason === "session_finished") return state.day;
    return fillDay.get(order.id) ?? (order.ocoGroup === undefined ? undefined : pairDay.get(order.ocoGroup)) ?? order.createdDay;
  };
  return account.orders
    .map((order, index) => ({ order, index, day: order.status === "open" ? -1 : closedDay(order) }))
    .filter(({ order }) => order.status !== "open")
    .sort((a, b) => b.day - a.day || b.index - a.index)
    .slice(0, CLOSED_ORDERS_SHOWN)
    .map(({ order }) => order);
}

/** The positions of an account, marked to market at the close of `day`. */
function positionViews(scenario: Scenario, account: Account, day: number): PositionView[] {
  return valuation(scenario, account, day).positions.map((position) => {
    const held = positionOf(account, position.instrumentId);
    return { ...position, avgPriceNative: held?.avgPriceNative ?? 0, costEur: held?.costEur ?? 0 };
  });
}

/** The books of a game (the player's, or the bot's in a demonstration), marked to market at the close of the current day. */
export function accountView(scenario: Scenario, state: SessionState): AccountView {
  const { account } = state;
  return {
    cashEur: account.cashEur,
    equityEur: valuation(scenario, account, state.day).equityEur,
    feesPaidEur: account.feesPaidEur,
    realizedPnlEur: account.realizedPnlEur,
    positions: positionViews(scenario, account, state.day),
    openOrders: openOrders(account),
    closedOrders: closedOrders(state),
  };
}

/** What may be shown of the opponent while the game is being played. */
export interface OpponentCurve {
  profile: BotProfileId;
  /** Its equity at the close of each day the player has reached, aligned on the player's `equityByDay`. */
  equityByDay: number[];
}

/**
 * The opponent's curve up to the day the player is on, and nothing else of its run. Null when a
 * point of it is not a number: the opponent is then left out, so that the player's own game goes on.
 */
export function opponentCurve(run: BotRun, state: SessionState): OpponentCurve | null {
  // Never longer than the player's own curve, whatever day the run was brought to.
  const equityByDay = run.state.equityByDay.slice(0, state.equityByDay.length);
  if (equityByDay.length !== state.equityByDay.length || !equityByDay.every(Number.isFinite)) return null;
  return { profile: run.profile.id, equityByDay };
}

function gameShortTitle(record: SessionRecord): string {
  if (record.kind === "custom") return CUSTOM_GAME_NAME;
  if (record.kind === "quick") return QUICK_GAME_NAME;
  return record.title;
}

/** Full state of a game as the player is allowed to see it. */
export function sessionView(record: SessionRecord, scenario: Scenario, state: SessionState, opponent: OpponentCurve | null): SessionView {
  const visible = visibleWindow(scenario, state, 0);
  return {
    sessionId: record.id,
    kind: record.kind,
    title: record.title,
    shortTitle: gameShortTitle(record),
    status: state.status,
    bot: opponent ? { profile: opponent.profile } : null,
    instruments: scenario.instruments.map(instrumentView),
    days: visible.days,
    startIndex: scenario.startIndex,
    totalDays: scenario.days.length - scenario.startIndex,
    day: state.day,
    bars: visible.bars,
    fxUsd: visible.fxUsd,
    account: accountView(scenario, state),
    equityByDay: [...state.equityByDay],
    opponentEquityByDay: opponent ? [...opponent.equityByDay] : null,
    cards: null,
    fills: [...state.account.fills],
    feeRate: scenario.feeRate,
    stakeEur: record.stakeEur,
  };
}

/** Answer to place / cancel. */
export function ackMessage(cmdId: string, scenario: Scenario, after: SessionState, events: SessionEvent[]): ServerMessage {
  const message: Extract<ServerMessage, { t: "ack" }> = { t: "ack", cmdId, account: accountView(scenario, after), events };
  for (const event of events) {
    if (event.type === "order_rejected") message.rejected = event.reason;
  }
  return message;
}

/** Answer to advance / finish: what became visible between the two states, and nothing later. */
export function tickMessage(
  cmdId: string,
  scenario: Scenario,
  before: SessionState,
  after: SessionState,
  events: SessionEvent[],
  opponent: OpponentCurve | null,
): ServerMessage {
  const revealed = visibleWindow(scenario, after, before.day + 1);
  return {
    t: "tick",
    cmdId,
    status: after.status,
    day: after.day,
    newDays: revealed.days,
    newBars: revealed.bars,
    newFxUsd: revealed.fxUsd,
    newEquity: after.equityByDay.slice(before.equityByDay.length),
    newOpponentEquity: opponent ? opponent.equityByDay.slice(before.equityByDay.length) : null,
    newCards: null,
    pause: false,
    newFills: after.account.fills.slice(before.account.fills.length),
    account: accountView(scenario, after),
    events,
  };
}

/* ---------------------------------------------------------------------------------------- demonstration */

/** The bot's books in a demonstration, on its current day: its game and the cards it has produced so far. */
export interface DemoBooks {
  state: SessionState;
  cards: readonly DecisionCard[];
}

/** The cards dated on or before the day shown. A run never holds a later one: this is the last line of defence. */
function visibleCards(books: DemoBooks): DecisionCard[] {
  return books.cards.filter((card) => card.day <= books.state.day);
}

/**
 * The cards a snapshot of a demonstration shows. While the bot plays, every card it has produced. Once
 * the demonstration is over, the decisions whose orders the end cancelled are left out: they never
 * became a trade, and a list that is read afterwards must not tell of one (the engine's `settledCards`).
 *
 * A tick does not go through here: it only ever adds cards, and the end of a demonstration adds no
 * decision. A client that kept the cards of the ticks may still hold such a decision until it opens
 * the demonstration again; the orders the same tick reports as cancelled say which.
 */
function shownCards(books: DemoBooks): DecisionCard[] {
  const visible = visibleCards(books);
  return books.state.status === "finished" ? settledCards({ state: books.state, cards: visible }) : visible;
}

/** A demonstration as the player watches it: the books and the cards are the bot's own. */
export function demoView(record: DemoRecord, scenario: Scenario, books: DemoBooks): SessionView {
  const { state } = books;
  const visible = visibleWindow(scenario, state, 0);
  return {
    sessionId: record.id,
    kind: "demo",
    title: record.title,
    shortTitle: record.title,
    status: state.status,
    bot: { profile: record.profile.id },
    instruments: scenario.instruments.map(instrumentView),
    days: visible.days,
    startIndex: scenario.startIndex,
    totalDays: scenario.days.length - scenario.startIndex,
    day: state.day,
    bars: visible.bars,
    fxUsd: visible.fxUsd,
    account: accountView(scenario, state),
    equityByDay: [...state.equityByDay],
    opponentEquityByDay: null,
    cards: shownCards(books),
    fills: [...state.account.fills],
    feeRate: scenario.feeRate,
    stakeEur: record.stakeEur,
  };
}

/** Answer to advance / finish in a demonstration: what the bot did and what became visible, and nothing later. */
export function demoTick(
  cmdId: string,
  scenario: Scenario,
  before: DemoBooks,
  after: DemoBooks,
  events: SessionEvent[],
  pause: boolean,
): ServerMessage {
  const revealed = visibleWindow(scenario, after.state, before.state.day + 1);
  return {
    t: "tick",
    cmdId,
    status: after.state.status,
    day: after.state.day,
    newDays: revealed.days,
    newBars: revealed.bars,
    newFxUsd: revealed.fxUsd,
    newEquity: after.state.equityByDay.slice(before.state.equityByDay.length),
    newOpponentEquity: null,
    newCards: visibleCards(after).slice(visibleCards(before).length),
    pause,
    newFills: after.state.account.fills.slice(before.state.account.fills.length),
    account: accountView(scenario, after.state),
    events,
  };
}

/* ------------------------------------------------------------------------------------------- summaries */

/**
 * One game in the list. `start` and `end` are the period the game was created for: the player chose
 * it, or was told it, before the first day. They say when the game ends, never what the prices do.
 *
 * The opponent of a game in progress is the bot that can still play: none when its stored parameters
 * cannot be read back, since the game then goes on alone. The opponent of a finished game is the bot
 * it was played against, named by the id stored with it: its play is in the result and is never
 * computed again. The return of an opponent is only ever told with its name, and the result of the
 * game follows this summary (see `result` in manager.ts).
 */
export function sessionSummary(record: SessionRecord): SessionSummary {
  const finished = record.status === "finished";
  const opponent = (finished ? record.opponentId : record.opponent?.id) ?? "none";
  return {
    sessionId: record.id,
    kind: record.kind,
    presetId: record.presetId,
    title: record.title,
    start: record.start,
    end: record.end,
    instruments: record.instruments,
    status: record.status,
    stakeEur: record.stakeEur,
    daysPlayed: Math.max(0, record.day - record.startIndex + 1),
    totalDays: record.dayCount - record.startIndex,
    equityEur: record.equityEur,
    returnPct: record.stakeEur > 0 ? (record.equityEur / record.stakeEur - 1) * 100 : 0,
    opponent,
    // How the bot did is part of what the end of the game reveals.
    opponentReturnPct: finished && opponent !== "none" ? record.opponentReturnPct : null,
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
  };
}

/** A demonstration, for the address that describes one game. Demonstrations are never listed. */
export function demoSummary(record: DemoRecord, scenario: Scenario, state: SessionState): SessionSummary {
  const equityEur = valuation(scenario, state.account, state.day).equityEur;
  return {
    sessionId: record.id,
    kind: "demo",
    presetId: null,
    title: record.title,
    // The period of a demonstration is told in the catalogue, before it starts.
    start: scenario.days[scenario.startIndex] ?? "",
    end: scenario.days.at(-1) ?? "",
    instruments: scenario.instruments.map(instrumentView),
    status: state.status,
    stakeEur: record.stakeEur,
    daysPlayed: Math.max(0, state.day - scenario.startIndex + 1),
    totalDays: scenario.days.length - scenario.startIndex,
    equityEur,
    returnPct: record.stakeEur > 0 ? (equityEur / record.stakeEur - 1) * 100 : 0,
    opponent: "none",
    opponentReturnPct: null,
    createdAt: record.createdAt,
    finishedAt: null,
  };
}

/* ---------------------------------------------------------------------------------------------- result */

/** The engine's metrics in the shape of the protocol: trades are reduced to their realized gain in EUR. */
export function resultMetrics(metrics: Metrics): ResultMetrics {
  return {
    totalReturnPct: metrics.totalReturnPct,
    maxDrawdownPct: metrics.maxDrawdownPct,
    feesEur: metrics.feesPaidEur,
    fillCount: metrics.fillCount,
    winRatePct: metrics.winRatePct,
    bestTradeEur: metrics.bestTrade ? (metrics.bestTrade.realizedPnlEur ?? 0) : null,
    worstTradeEur: metrics.worstTrade ? (metrics.worstTrade.realizedPnlEur ?? 0) : null,
  };
}

/** What the player still held when the game ended, valued on that day. */
export function finalPositions(scenario: Scenario, state: SessionState): PositionView[] {
  return positionViews(scenario, state.account, state.day);
}

/** Buy-and-hold played to the day the game ended on (`state` is the engine's `runBuyAndHold`). */
export function benchmarkResult(scenario: Scenario, state: SessionState): BenchmarkResult {
  const start = scenario.startingCashEur;
  const finalEquity = state.equityByDay.at(-1) ?? start;
  return {
    totalReturnPct: start > 0 ? (finalEquity / start - 1) * 100 : 0,
    maxDrawdownPct: maxDrawdownPct(state.equityByDay),
    equityByDay: [...state.equityByDay],
  };
}

/**
 * Everything the opponent did, for the result of a finished game: `run` must have been brought to the
 * day the game ended on, and no further.
 *
 * The game is over for the bot too, on that day. Its run may still be in progress there (the player
 * ended the game early, and a run is only ever stepped to the player's day): its game is ended first,
 * like the player's, which cancels the orders that were waiting for a later open. The cards are then
 * those of what took place: a decision to buy or to sell whose order was cancelled that way is left
 * out (the engine's `settledCards`), so that neither the result nor the analysis counts a trade that
 * never happened.
 */
export function opponentResult(scenario: Scenario, run: BotRun): OpponentResult {
  const state = run.state.status === "active" ? applyCommand(scenario, run.state, { type: "finish" }).state : run.state;
  return {
    profile: run.profile.id,
    metrics: resultMetrics(computeMetrics(scenario, state)),
    equityByDay: [...state.equityByDay],
    fills: [...state.account.fills],
    cards: settledCards({ state, cards: run.cards.filter((card) => card.day <= state.day) }),
    finalPositions: positionViews(scenario, state.account, state.day),
  };
}

/**
 * The opponent's play of a stored result, in the shape every reader expects today.
 *
 * A result is frozen when its game ends. One stored before the cards of a stop-loss or of a
 * take-profit carried their result with every fee counted (`outcome.netPnlEur`) is completed here,
 * when it is read: from the bot's own fill, with the engine's `netSaleResultEur`, the figure a card
 * made today carries. Should the fill be missing, the outcome itself gives it: the fee of the sale
 * tells its amount, and so what the units sold had cost.
 *
 * Nothing is written back, and nothing is touched when nothing is missing: the same object is returned.
 */
export function completedOpponentResult(opponent: OpponentResult, feeRate: number): OpponentResult {
  const incomplete = (card: DecisionCard): boolean => card.outcome !== null && typeof card.outcome.netPnlEur !== "number";
  if (!opponent.cards.some(incomplete)) return opponent;
  const cards = opponent.cards.map((card): DecisionCard => {
    const { outcome } = card;
    if (outcome === null || !incomplete(card)) return card;
    const fill = opponent.fills.find((candidate) => candidate.side === "sell" && card.orderIds.includes(candidate.orderId));
    const fromFill = fill ? netSaleResultEur(fill, feeRate) : null;
    // realized = amount - cost and fee = amount x rate: net = realized - fee - cost x rate = realized x (1 + rate) - 2 x fee.
    const netPnlEur = fromFill ?? outcome.realizedPnlEur * (1 + feeRate) - 2 * outcome.feeEur;
    return { ...card, outcome: { ...outcome, netPnlEur } };
  });
  return { ...opponent, cards };
}
