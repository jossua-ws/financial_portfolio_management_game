import { createAccount } from "./account.ts";
import { lastDayIndex } from "./calendar.ts";
import { processDay } from "./fills.ts";
import { cancelOpenOrders, cancelOrder, placeOrder } from "./orders.ts";
import { valuation } from "./portfolio.ts";
import type { Account, Command, CommandResult, Scenario, SessionEvent, SessionState } from "./types.ts";

/** A new game: nothing played yet, the last visible day is the last warm-up day. */
export function createSession(scenario: Scenario): SessionState {
  return {
    day: scenario.startIndex - 1,
    status: "active",
    account: createAccount(scenario.startingCashEur),
    equityByDay: [scenario.startingCashEur],
  };
}

function withAccount(state: SessionState, account: Account): SessionState {
  return account === state.account ? state : { ...state, account };
}

/** Ends the game at `state.day`: open orders are cancelled and the final equity is announced. */
function close(scenario: Scenario, state: SessionState, events: SessionEvent[]): CommandResult {
  const cancelled = cancelOpenOrders(state.account, "session_finished");
  events.push(...cancelled.events);
  const equityEur = valuation(scenario, cancelled.account, state.day).equityEur;
  events.push({ type: "finished", equityEur });
  return { state: { ...state, status: "finished", account: cancelled.account }, events };
}

function advance(scenario: Scenario, state: SessionState, days: number): CommandResult {
  const steps = Number.isFinite(days) ? Math.floor(days) : 0;
  if (steps < 1) return { state, events: [] };

  const last = lastDayIndex(scenario);
  const events: SessionEvent[] = [];
  const equityByDay = [...state.equityByDay];
  let account = state.account;
  let day = state.day;

  for (let step = 0; step < steps && day < last; step++) {
    day += 1;
    const processed = processDay(scenario, account, day);
    account = processed.account;
    events.push(...processed.events);
    const equityEur = valuation(scenario, account, day).equityEur;
    equityByDay.push(equityEur);
    events.push({ type: "day", day, equityEur });
  }

  const next: SessionState = { day, status: "active", account, equityByDay };
  return day >= last ? close(scenario, next, events) : { state: next, events };
}

/**
 * The session reducer: the game is a deterministic function of the scenario and the commands applied so far.
 * `state.day` is the last visible day; orders are placed after its close and evaluated on later bars.
 * A finished session is inert: every command leaves it unchanged, `place` is answered with a rejection.
 */
export function applyCommand(scenario: Scenario, state: SessionState, command: Command): CommandResult {
  if (state.status === "finished") {
    if (command.type === "place") {
      return { state, events: [{ type: "order_rejected", request: command.order, reason: "session_finished" }] };
    }
    return { state, events: [] };
  }

  switch (command.type) {
    case "place": {
      const placed = placeOrder(scenario, state.account, state.day, command.order);
      return { state: withAccount(state, placed.account), events: placed.events };
    }
    case "cancel": {
      const cancelled = cancelOrder(state.account, command.orderId);
      return { state: withAccount(state, cancelled.account), events: cancelled.events };
    }
    case "advance":
      return advance(scenario, state, command.days);
    case "finish":
      return close(scenario, state, []);
  }
}
