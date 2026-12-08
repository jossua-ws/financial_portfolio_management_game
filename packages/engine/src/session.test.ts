import { describe, expect, it } from "vitest";
import { lastDayIndex } from "./calendar.ts";
import { valuation } from "./portfolio.ts";
import { applyCommand, createSession } from "./session.ts";
import {
  FINISH,
  advance,
  cancel,
  cancellationsOf,
  createRng,
  deepFreeze,
  fillsOf,
  makeScenario,
  place,
  play,
  randomCommand,
  randomScenario,
  rejectionsOf,
} from "./testing/scenario.ts";
import type { Command, OrderRequest, Scenario, SessionEvent, SessionState } from "./types.ts";

const buyX: OrderRequest = { instrumentId: "X", side: "buy", type: "market", qty: 10 };

describe("createSession", () => {
  it("starts on the last warm-up day with the starting cash as only equity point", () => {
    const scenario = makeScenario({ bars: { X: [100, 101, 102, 103, 104] }, startIndex: 3, startingCashEur: 2_500 });
    expect(createSession(scenario)).toEqual({
      day: 2,
      status: "active",
      account: { cashEur: 2_500, positions: {}, orders: [], fills: [], feesPaidEur: 0, realizedPnlEur: 0, nextOrderSeq: 1 },
      equityByDay: [2_500],
    });
  });

  it("starts before the first bar when the scenario has no warm-up history", () => {
    const scenario = makeScenario({ bars: { X: [100, 101] }, startIndex: 0 });
    const { state, events } = play(scenario, [place(buyX), advance()]);
    expect(createSession(scenario).day).toBe(-1);
    expect(fillsOf(events).map((fill) => [fill.day, fill.price])).toEqual([[0, 100]]);
    expect(state.day).toBe(0);
  });
});

describe("advance", () => {
  const scenario = makeScenario({ bars: { X: [100, [100, 102, 99, 101], [101, 105, 100, 104], 110, 120] } });

  it("moves one day at a time: process the day, record the closing equity, emit day", () => {
    const { state, events } = play(scenario, [place(buyX), advance(2)]);
    expect(state.day).toBe(2);
    expect(state.status).toBe("active");
    expect(state.equityByDay).toEqual([10_000, 10_010, 10_040]);
    expect(events.map((event) => event.type)).toEqual(["order_placed", "fill", "day", "day"]);
    expect(events.filter((event) => event.type === "day")).toEqual([
      { type: "day", day: 1, equityEur: 10_010 },
      { type: "day", day: 2, equityEur: 10_040 },
    ]);
  });

  it("places orders on the last visible day", () => {
    const { state } = play(scenario, [advance(2), place(buyX)]);
    expect(state.account.orders.map((order) => order.createdDay)).toEqual([2]);
  });

  it("finishes when it reaches the last day of the scenario", () => {
    const { state, events } = play(scenario, [place(buyX), advance(4)]);
    expect(state.day).toBe(4);
    expect(state.status).toBe("finished");
    expect(state.equityByDay).toEqual([10_000, 10_010, 10_040, 10_100, 10_200]);
    expect(events.at(-2)).toEqual({ type: "day", day: 4, equityEur: 10_200 });
    expect(events.at(-1)).toEqual({ type: "finished", equityEur: 10_200 });
  });

  it("stops at the last day when asked for more days than are left", () => {
    const { state, events } = play(scenario, [advance(1_000)]);
    expect(state.day).toBe(4);
    expect(state.status).toBe("finished");
    expect(state.equityByDay).toHaveLength(5);
    expect(events.filter((event) => event.type === "day")).toHaveLength(4);
    expect(events.filter((event) => event.type === "finished")).toHaveLength(1);
  });

  it("gives the same result in one step or in several", () => {
    const commands = [place({ ...buyX, stopLoss: 95, takeProfit: 108 })];
    const atOnce = play(scenario, [...commands, advance(4)]);
    const stepByStep = play(scenario, [...commands, advance(), advance(2), advance()]);
    expect(stepByStep.state).toEqual(atOnce.state);
    expect(stepByStep.events).toEqual(atOnce.events);
  });

  it("cancels the orders still open when the last day is reached", () => {
    const { state, events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 10 }),
      advance(4),
    ]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o1", reason: "session_finished" }]);
    expect(state.account.orders.map((order) => order.status)).toEqual(["cancelled"]);
    expect(events.map((event) => event.type).slice(-3)).toEqual(["day", "order_cancelled", "finished"]);
  });

  it.each([0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY])("ignores advance by %s days", (days) => {
    const start = createSession(scenario);
    const result = applyCommand(scenario, start, advance(days));
    expect(result.state).toBe(start);
    expect(result.events).toEqual([]);
  });

  it("rounds a fractional number of days down", () => {
    expect(play(scenario, [advance(2.9)]).state.day).toBe(2);
  });
});

describe("finish", () => {
  const scenario = makeScenario({ bars: { X: [100, [100, 102, 99, 101], [101, 105, 100, 104], 110, 120] } });

  it("ends the game at the current day and cancels the open orders", () => {
    const { state, events } = play(scenario, [
      place(buyX),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 10, limitPrice: 150 }),
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 50 }),
      FINISH,
    ]);
    expect(state.status).toBe("finished");
    expect(state.day).toBe(1);
    expect(state.equityByDay).toEqual([10_000, 10_010]);
    expect(events.slice(-3)).toEqual([
      { type: "order_cancelled", orderId: "o2", reason: "session_finished" },
      { type: "order_cancelled", orderId: "o3", reason: "session_finished" },
      { type: "finished", equityEur: 10_010 },
    ]);
    expect(state.account.orders.map((order) => [order.status, order.cancelReason])).toEqual([
      ["filled", undefined],
      ["cancelled", "session_finished"],
      ["cancelled", "session_finished"],
    ]);
    // The position is kept and valued at the last close: that equity is what the wallet gets back.
    expect(state.account.positions.X?.qty).toBe(10);
  });

  it("can end a game that never started", () => {
    const { state, events } = play(scenario, [FINISH]);
    expect(state).toMatchObject({ status: "finished", day: 0, equityByDay: [10_000] });
    expect(events).toEqual([{ type: "finished", equityEur: 10_000 }]);
  });

  it("makes every later command inert", () => {
    const finished = play(scenario, [place(buyX), advance(), FINISH]).state;
    const frozen = deepFreeze(finished);

    const placed = applyCommand(scenario, frozen, place(buyX));
    expect(placed.state).toBe(frozen);
    expect(placed.events).toEqual([{ type: "order_rejected", request: buyX, reason: "session_finished" }]);

    for (const command of [advance(1), advance(50), cancel("o1"), FINISH]) {
      const result = applyCommand(scenario, frozen, command);
      expect(result.state).toBe(frozen);
      expect(result.events).toEqual([]);
    }
  });

  it("is inert as well after the natural end of the scenario", () => {
    const finished = play(scenario, [place(buyX), advance(10)]).state;
    const { state, events } = play(scenario, [place(buyX), advance(), cancel("o1"), FINISH], finished);
    expect(state).toBe(finished);
    expect(rejectionsOf(events)).toEqual(["session_finished"]);
    expect(events).toHaveLength(1);
  });
});

describe("cancel", () => {
  const scenario = makeScenario({ bars: { X: [100, 100, 100, 100] } });

  it("cancels an open order, which then never fills", () => {
    const { state, events } = play(scenario, [place(buyX), cancel("o1"), advance(2)]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o1", reason: "user" }]);
    expect(fillsOf(events)).toEqual([]);
    expect(state.account.cashEur).toBe(10_000);
  });

  it("leaves the other sibling of a bracket in place when the player cancels one", () => {
    const { state } = play(scenario, [place({ ...buyX, stopLoss: 90, takeProfit: 120 }), advance(), cancel("o2")]);
    expect(state.account.orders.map((order) => order.status)).toEqual(["filled", "cancelled", "open"]);
  });

  it("changes nothing for an unknown or already filled order", () => {
    const before = play(scenario, [place(buyX), advance()]).state;
    for (const orderId of ["o1", "o99", ""]) {
      const result = applyCommand(scenario, before, cancel(orderId));
      expect(result.state).toBe(before);
      expect(result.events).toEqual([]);
    }
  });
});

/* ---------------------------------------------------------------------------------------------------------
 * Property tests over seeded random scenarios and command sequences.
 * ------------------------------------------------------------------------------------------------------- */

const sum = (values: readonly number[]): number => values.reduce((total, value) => total + value, 0);

/** Floating-point slack: 1e-9 of the money at stake, a thousand times tighter than the 1e-6 the rules ask for. */
function expectMoneyEqual(actual: number, expected: number, scale: number, label: string): void {
  const tolerance = 1e-9 * Math.max(1, Math.abs(scale));
  if (!(Math.abs(actual - expected) <= tolerance)) {
    throw new Error(`${label}: got ${actual}, expected ${expected} (tolerance ${tolerance})`);
  }
}

function checkInvariants(scenario: Scenario, state: SessionState, label: string): void {
  const { account } = state;
  const start = scenario.startingCashEur;
  const marked = valuation(scenario, account, state.day);
  const scale = Math.max(start, marked.equityEur);

  // The accounting identity: what the game made is realized + unrealized - fees, to the last decimal.
  const unrealized = sum(marked.positions.map((position) => position.unrealizedPnlEur));
  expectMoneyEqual(marked.equityEur - start, account.realizedPnlEur + unrealized - account.feesPaidEur, scale, `${label} identity`);

  for (const position of marked.positions) {
    const held = account.positions[position.instrumentId];
    expectMoneyEqual(position.unrealizedPnlEur, position.priceEffectEur + position.fxEffectEur, scale, `${label} decomposition`);
    expectMoneyEqual(position.unrealizedPnlEur, position.valueEur - (held?.costEur ?? Number.NaN), scale, `${label} unrealized`);
  }

  // The books agree with the fills they were built from.
  expectMoneyEqual(account.cashEur - start, sum(account.fills.map((fill) => fill.cashDeltaEur)), scale, `${label} cash`);
  expectMoneyEqual(account.feesPaidEur, sum(account.fills.map((fill) => fill.feeEur)), scale, `${label} fees`);
  expectMoneyEqual(account.realizedPnlEur, sum(account.fills.map((fill) => fill.realizedPnlEur ?? 0)), scale, `${label} realized`);
  for (const fill of account.fills) {
    const notional = fill.qty * fill.price * fill.fx;
    expectMoneyEqual(fill.feeEur, notional * scenario.feeRate, scale, `${label} fee of ${fill.orderId}`);
    const expectedDelta = fill.side === "buy" ? -(notional + fill.feeEur) : notional - fill.feeEur;
    expectMoneyEqual(fill.cashDeltaEur, expectedDelta, scale, `${label} cash delta of ${fill.orderId}`);
  }

  // Long only, no leverage.
  if (account.cashEur < 0) throw new Error(`${label}: negative cash ${account.cashEur}`);
  for (const position of Object.values(account.positions)) {
    if (!(position.qty > 0) || !(position.costEur >= 0)) throw new Error(`${label}: bad position ${JSON.stringify(position)}`);
  }
  for (const order of account.orders) {
    if (order.status !== "open") continue;
    if (state.status === "finished") throw new Error(`${label}: open order ${order.id} in a finished session`);
    if (order.side !== "sell") continue;
    const held = account.positions[order.instrumentId];
    if (!held || (order.qty ?? Number.NaN) > held.qty) throw new Error(`${label}: sell ${order.id} exceeds the position`);
  }

  // The timeline.
  expect(state.equityByDay).toHaveLength(state.day - scenario.startIndex + 2);
  expectMoneyEqual(state.equityByDay.at(-1) ?? Number.NaN, marked.equityEur, scale, `${label} last equity point`);
  expect(account.orders.map((order) => order.id)).toEqual(account.orders.map((_, index) => `o${index + 1}`));
  expect(account.nextOrderSeq).toBe(account.orders.length + 1);
  if (state.day === lastDayIndex(scenario)) expect(state.status).toBe("finished");
}

interface RandomRun {
  scenario: Scenario;
  commands: Command[];
  states: SessionState[];
  events: SessionEvent[];
}

/** Plays a random game on a random scenario, freezing every input so that any mutation throws. */
function randomRun(seed: number, commandCount: number, check: boolean): RandomRun {
  const rng = createRng(seed);
  const scenario = deepFreeze(randomScenario(rng));
  let state = deepFreeze(createSession(scenario));
  const run: RandomRun = { scenario, commands: [], states: [state], events: [] };
  if (check) checkInvariants(scenario, state, `seed ${seed} start`);

  for (let step = 0; step < commandCount; step++) {
    const command = deepFreeze(randomCommand(rng, scenario, state));
    const result = applyCommand(scenario, state, command);
    state = deepFreeze(result.state);
    run.commands.push(command);
    run.states.push(state);
    run.events.push(...deepFreeze(result.events));
    if (check) checkInvariants(scenario, state, `seed ${seed} step ${step} (${command.type})`);
  }
  return run;
}

describe("accounting identity (seeded random games)", () => {
  it("holds after every command, on every day, across 300 random scenarios", () => {
    const seen = { fills: 0, sells: 0, stops: 0, usdFills: 0, days: 0, finished: 0 };
    const cancelReasons = new Set<string>();
    const rejectReasons = new Set<string>();

    for (let seed = 1; seed <= 300; seed++) {
      const run = randomRun(seed, 70, true);
      for (const event of run.events) {
        if (event.type === "fill") {
          seen.fills += 1;
          if (event.fill.side === "sell") seen.sells += 1;
          if (event.fill.trigger === "stop") seen.stops += 1;
          if (event.fill.fx !== 1) seen.usdFills += 1;
        } else if (event.type === "day") seen.days += 1;
        else if (event.type === "finished") seen.finished += 1;
        else if (event.type === "order_cancelled") cancelReasons.add(event.reason);
        else if (event.type === "order_rejected") rejectReasons.add(event.reason);
      }
    }

    // The generator must actually exercise the engine, otherwise the identity above proves nothing.
    expect(seen.fills).toBeGreaterThan(2_000);
    expect(seen.sells).toBeGreaterThan(500);
    expect(seen.stops).toBeGreaterThan(100);
    expect(seen.usdFills).toBeGreaterThan(500);
    expect(seen.days).toBeGreaterThan(5_000);
    expect(seen.finished).toBeGreaterThan(100);
    expect([...cancelReasons].sort()).toEqual(["insufficient_cash", "oco", "position_closed", "session_finished", "user"]);
    expect([...rejectReasons].sort()).toEqual([
      "amount_not_allowed_for_sell",
      "exceeds_position",
      "invalid_bracket",
      "invalid_quantity",
      "no_position",
      "session_finished",
      "stop_must_be_sell",
      "unknown_instrument",
    ]);
  });
});

describe("determinism", () => {
  it("replays the same commands into deep-equal states and events, without mutating its inputs", () => {
    for (let seed = 1_001; seed <= 1_040; seed++) {
      const original = randomRun(seed, 60, false);
      const snapshot = JSON.stringify([original.scenario, original.commands]);

      const replays = [0, 1].map(() => {
        let state = deepFreeze(createSession(original.scenario));
        const states = [state];
        const events: SessionEvent[] = [];
        for (const command of original.commands) {
          const result = applyCommand(original.scenario, state, command);
          state = deepFreeze(result.state);
          states.push(state);
          events.push(...result.events);
        }
        return { states, events };
      });

      const [first, second] = replays;
      expect(first?.states).toEqual(original.states);
      expect(first?.events).toEqual(original.events);
      expect(second?.states).toEqual(first?.states);
      expect(second?.events).toEqual(first?.events);
      // Bit-for-bit, not merely within a tolerance.
      expect(JSON.stringify(second)).toBe(JSON.stringify(first));
      expect(JSON.stringify([original.scenario, original.commands])).toBe(snapshot);
    }
  });

  it("does not depend on object identity: a state rebuilt from JSON continues the same way", () => {
    const original = randomRun(77, 40, false);
    const half = 20;
    const revived = JSON.parse(JSON.stringify(original.states[half])) as SessionState;
    const scenario = JSON.parse(JSON.stringify(original.scenario)) as Scenario;
    const { state } = play(scenario, original.commands.slice(half), revived);
    expect(state).toEqual(original.states.at(-1));
  });

  it("never writes to a frozen scenario, state or command", () => {
    const scenario = deepFreeze(
      makeScenario({ bars: { X: [100, [100, 106, 94, 100], [100, 120, 80, 100], 100] }, feeRate: 0.001 }),
    );
    const commands = deepFreeze<Command[]>([
      place({ ...buyX, stopLoss: 95, takeProfit: 105 }),
      place({ instrumentId: "X", side: "buy", type: "market", amountEur: 3_000, stopLoss: 90, takeProfit: 115 }),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 1 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 1 }),
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 5, limitPrice: 85 }),
      cancel("o1"),
      advance(),
      FINISH,
      advance(),
    ]);
    let state = deepFreeze(createSession(scenario));
    for (const command of commands) {
      state = deepFreeze(applyCommand(scenario, state, command).state);
    }
    expect(state.status).toBe("finished");
    expect(state.account.fills.length).toBeGreaterThan(3);
  });
});
