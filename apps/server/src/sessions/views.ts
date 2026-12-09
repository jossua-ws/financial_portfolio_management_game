/**
 * Everything that leaves the server about a game is built here, from the frozen scenario and the
 * engine state. The scenario holds the whole period, future included; the player may only see the
 * days up to `state.day`. `visibleWindow` is the only function that reads the scenario's series for
 * an outbound payload, and it never goes past that day.
 */
import type { Bar, Instrument, Metrics, Scenario, SessionEvent, SessionState } from "@portfolio-game/engine";
import { openOrders, positionOf, valuation } from "@portfolio-game/engine";
import type {
  AccountView,
  InstrumentView,
  PositionView,
  ServerMessage,
  SessionResultResponse,
  SessionSummary,
  SessionView,
} from "@portfolio-game/protocol";
import type { SessionRecord } from "../db/repos/sessionRepo.ts";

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

/** The player's books, marked to market at the close of the current day. */
export function accountView(scenario: Scenario, state: SessionState): AccountView {
  const { account } = state;
  const valued = valuation(scenario, account, state.day);
  const positions: PositionView[] = valued.positions.map((position) => {
    const held = positionOf(account, position.instrumentId);
    return { ...position, avgPriceNative: held?.avgPriceNative ?? 0, costEur: held?.costEur ?? 0 };
  });
  return {
    cashEur: account.cashEur,
    equityEur: valued.equityEur,
    feesPaidEur: account.feesPaidEur,
    realizedPnlEur: account.realizedPnlEur,
    positions,
    openOrders: openOrders(account),
  };
}

/** Full state of a game as the player is allowed to see it. */
export function sessionView(record: SessionRecord, scenario: Scenario, state: SessionState): SessionView {
  const visible = visibleWindow(scenario, state, 0);
  return {
    sessionId: record.id,
    title: record.title,
    status: state.status,
    instruments: scenario.instruments.map(instrumentView),
    days: visible.days,
    startIndex: scenario.startIndex,
    totalDays: scenario.days.length - scenario.startIndex,
    day: state.day,
    bars: visible.bars,
    fxUsd: visible.fxUsd,
    account: accountView(scenario, state),
    equityByDay: [...state.equityByDay],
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
    newFills: after.account.fills.slice(before.account.fills.length),
    account: accountView(scenario, after),
    events,
  };
}

/**
 * One game in the list. `start` and `end` are the period the game was created for: the player chose
 * it, or was told it, before the first day. They say when the game ends, never what the prices do.
 */
export function sessionSummary(record: SessionRecord): SessionSummary {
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
    createdAt: record.createdAt,
    finishedAt: record.finishedAt,
  };
}

/** The engine's metrics in the shape of the protocol: trades are reduced to their realized gain in EUR. */
export function resultMetrics(metrics: Metrics): SessionResultResponse["metrics"] {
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
