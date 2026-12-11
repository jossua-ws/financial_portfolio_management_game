import { describe, expect, it } from "vitest";
import { lastDayIndex } from "../calendar.ts";
import { barSeriesUpTo } from "../indicators.ts";
import { netSaleResultEur } from "../metrics.ts";
import { valuation } from "../portfolio.ts";
import { applyCommand, createSession } from "../session.ts";
import { mixedMarket } from "../testing/market.ts";
import { bar, deepFreeze, fillsOf, makeScenario, placedOf } from "../testing/scenario.ts";
import type { Command, Scenario, SessionEvent, SessionState } from "../types.ts";
import type { BotProfile } from "./profiles.ts";
import { BOT_PROFILES, BOT_PROFILE_IDS } from "./profiles.ts";
import type { BotRun } from "./run.ts";
import { createBotRun, decideBot, runBot, settledCards, stepBot } from "./run.ts";

/** Same hand-checkable profile as in strategy.test.ts: on 100, 102, 100, 102, 104 it buys 5 200 with a stop at 100. */
const TINY: BotProfile = {
  id: "balanced",
  fastPeriod: 2,
  slowPeriod: 3,
  rsiPeriod: 2,
  rsiMax: 90,
  atrPeriod: 2,
  stopAtrMultiple: 2,
  trailingStop: true,
  takeProfitAtrMultiple: null,
  riskPerTrade: 0.02,
  maxPositionWeight: 0.6,
  cashReserve: 0.1,
  cooldownBars: 2,
};

const RISING = [100, 102, 100, 102, 104];

describe("createBotRun", () => {
  const scenario = makeScenario({ bars: { X: [...RISING, 106] }, startIndex: 5 });

  it("starts a session of its own on the last warm-up day, with nothing decided", () => {
    expect(createBotRun(scenario, "prudent")).toEqual({
      profile: BOT_PROFILES.prudent,
      state: createSession(scenario),
      cards: [],
      commands: [],
      refused: [],
      decidedDay: null,
    });
  });

  it("accepts a custom profile", () => {
    expect(createBotRun(scenario, TINY).profile).toBe(TINY);
  });
});

describe("decideBot", () => {
  const scenario = makeScenario({ bars: { X: [...RISING, 106, 108] }, startIndex: 5 });

  it("places the orders of the day through the reducer and numbers the cards", () => {
    const step = decideBot(scenario, createBotRun(scenario, TINY));
    expect(step.run.state.day).toBe(4);
    expect(step.run.decidedDay).toBe(4);
    expect(placedOf(step.events)).toEqual([
      { id: "o1", instrumentId: "X", side: "buy", type: "market", amountEur: 5_200, stopLoss: 100, createdDay: 4, status: "open" },
    ]);
    expect(step.run.state.account.orders).toEqual(placedOf(step.events));
    expect(step.cards).toHaveLength(1);
    expect(step.cards[0]).toMatchObject({ id: "c1", kind: "decision", action: "buy", day: 4, orderIds: ["o1"] });
    expect(step.run.cards).toEqual(step.cards);
    expect(step.run.commands).toEqual([
      { day: 4, command: { type: "place", order: { instrumentId: "X", side: "buy", type: "market", amountEur: 5_200, stopLoss: 100 } } },
    ]);
  });

  it("decides only once for a day", () => {
    const once = decideBot(scenario, createBotRun(scenario, TINY));
    const twice = decideBot(scenario, once.run);
    expect(twice.run).toBe(once.run);
    expect(twice.cards).toEqual([]);
    expect(twice.events).toEqual([]);
  });

  it("gives the same game whether the decision is taken ahead of the step or within it", () => {
    const direct = stepBot(scenario, createBotRun(scenario, TINY));
    const ahead = stepBot(scenario, decideBot(scenario, createBotRun(scenario, TINY)).run);
    expect(ahead.run).toEqual(direct.run);
    // The step that follows an early decision only reports what it added: the fills of the new day.
    expect(direct.cards.map((card) => card.id)).toEqual(["c1"]);
    expect(ahead.cards).toEqual([]);
  });

  it("does nothing on a finished game", () => {
    const finished = runBot(scenario, TINY);
    expect(finished.state.status).toBe("finished");
    expect(decideBot(scenario, finished).run).toBe(finished);
    expect(stepBot(scenario, finished).run).toBe(finished);
  });

  it("reports a decision the reducer refuses, and applies nothing of it", () => {
    // A take-profit under the price: 104 - 1 ATR = 102. The reducer refuses the bracket.
    // (No RSI ceiling, so that the bot asks again on day 5, with a target at 106 - 2 = 104.)
    const broken: BotProfile = { ...TINY, rsiMax: 101, takeProfitAtrMultiple: -1 };
    const fresh = createBotRun(scenario, broken);
    const step = decideBot(scenario, fresh);
    expect(step.run.refused).toEqual([
      {
        day: 4,
        reason: "invalid_bracket",
        decision: {
          card: expect.objectContaining({ action: "buy", instrumentId: "X", day: 4, takeProfit: 102 }),
          commands: [{ type: "place", order: { instrumentId: "X", side: "buy", type: "market", amountEur: 5_200, stopLoss: 100, takeProfit: 102 } }],
        },
      },
    ]);
    // Nothing else is left of it: no order, no card, no recorded command, no event.
    expect(step.run.state).toBe(fresh.state);
    expect(step.cards).toEqual([]);
    expect(step.run.cards).toEqual([]);
    expect(step.run.commands).toEqual([]);
    expect(step.events).toEqual([]);
    expect(step.run.decidedDay).toBe(4);
    // The run goes on, and keeps every refusal: the bot asks again after each close.
    const whole = runBot(scenario, broken);
    expect(whole.state.status).toBe("finished");
    expect(whole.state.account.fills).toEqual([]);
    expect(whole.refused.map((refusal) => [refusal.day, refusal.reason])).toEqual([
      [4, "invalid_bracket"],
      [5, "invalid_bracket"],
    ]);
    expect(JSON.parse(JSON.stringify(whole.refused))).toEqual(whole.refused);
  });

  it("keeps the same list of refusals when there is none to add", () => {
    const fresh = createBotRun(scenario, TINY);
    expect(decideBot(scenario, fresh).run.refused).toBe(fresh.refused);
  });
});

describe("stepBot", () => {
  it("decides, then moves one day: the purchase fills at the next open with its stop", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 108] }, startIndex: 5 });
    const step = stepBot(scenario, createBotRun(scenario, TINY));
    expect(step.run.state.day).toBe(5);
    expect(fillsOf(step.events).map((fill) => [fill.side, fill.day, fill.price])).toEqual([["buy", 5, 106]]);
    expect(step.run.state.account.positions.X?.qty).toBeCloseTo(5_200 / 106, 9);
    expect(step.run.state.account.orders.map((order) => [order.id, order.type, order.status, order.stopPrice])).toEqual([
      ["o1", "market", "filled", undefined],
      ["o2", "stop", "open", 100],
    ]);
    expect(step.run.state.equityByDay).toEqual([10_000, 10_000]);
  });

  it("moves the stop with a new order and cancels the old one, on a minor card", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 108] }, startIndex: 5 });
    const first = stepBot(scenario, createBotRun(scenario, TINY));
    const second = decideBot(scenario, first.run);
    expect(second.cards.map((card) => [card.id, card.action, card.importance, card.day, card.stopLoss, card.orderIds])).toEqual([
      ["c2", "move_stop", "minor", 5, 102, ["o3"]],
    ]);
    expect(second.run.state.account.orders.map((order) => [order.id, order.status, order.stopPrice])).toEqual([
      ["o1", "filled", undefined],
      ["o2", "cancelled", 100],
      ["o3", "open", 102],
    ]);
  });

  it("reports a stop-loss that was hit, and the gap that made it worse", () => {
    // Bought at 106, stop raised to 102, then the price opens at 100.
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, 100] }, startIndex: 5 });
    const run = runBot(scenario, TINY);
    const qty = 5_200 / 106;
    expect(run.cards.map((card) => [card.id, card.kind, card.action, card.day])).toEqual([
      ["c1", "decision", "buy", 4],
      ["c2", "decision", "move_stop", 5],
      ["c3", "outcome", "stop_loss_hit", 7],
    ]);
    expect(run.cards[2]).toEqual({
      id: "c3",
      kind: "outcome",
      importance: "major",
      day: 7,
      instrumentId: "X",
      action: "stop_loss_hit",
      size: { amountEur: expect.closeTo(qty * 100, 6), qty: expect.closeTo(qty, 9), weightPct: expect.closeTo(((qty * 100) / (10_000 - qty * 6)) * 100, 6), riskEur: null, limitedBy: null },
      referencePrice: 100,
      stopLoss: 102,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      reasons: [
        { rule: "stop_hit", indicator: "low", period: null, value: 100, threshold: 102, against: "stop", againstPeriod: null, verdict: "unfavorable" },
        { rule: "gap", indicator: "open", period: null, value: 100, threshold: 102, against: "stop", againstPeriod: null, verdict: "unfavorable" },
      ],
      orderIds: ["o3"],
      // No fee in this scenario: the result to tell is the one before fees.
      outcome: { realizedPnlEur: expect.closeTo(-qty * 6, 6), netPnlEur: expect.closeTo(-qty * 6, 6), feeEur: 0, gapped: true },
    });
    expect(run.state.status).toBe("finished");
    expect(run.state.account.positions).toEqual({});
  });

  it("reports a stop-loss hit at its level without a gap", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, bar(104, 104, 101, 103)] }, startIndex: 5 });
    const card = runBot(scenario, TINY).cards.at(-1);
    expect(card).toMatchObject({ action: "stop_loss_hit", referencePrice: 102, stopLoss: 102, outcome: { gapped: false } });
    expect(card?.reasons.map((reason) => [reason.rule, reason.value])).toEqual([["stop_hit", 101]]);
  });

  it("reports a take-profit that was reached", () => {
    // Take-profit 1 ATR above 104: 106. Bought at 104 on day 5, target touched on day 6.
    const scenario = makeScenario({
      bars: { X: [...RISING, bar(104, 105, 103.5, 104.5), bar(105, 107, 104.5, 106.5)] },
      startIndex: 5,
    });
    const run = runBot(scenario, { ...TINY, trailingStop: false, takeProfitAtrMultiple: 1 });
    expect(run.cards.map((card) => [card.id, card.action, card.day, card.orderIds])).toEqual([
      ["c1", "buy", 4, ["o1"]],
      ["c2", "take_profit_hit", 6, ["o3"]],
    ]);
    expect(run.cards[1]).toMatchObject({
      kind: "outcome",
      importance: "major",
      referencePrice: 106,
      stopLoss: null,
      takeProfit: 106,
      size: { qty: 50, amountEur: 5_300, riskEur: null },
      reasons: [{ rule: "target_hit", indicator: "high", value: 107, threshold: 106, against: "take_profit", verdict: "favorable" }],
      outcome: { realizedPnlEur: 100, feeEur: 0, gapped: false },
    });
    // The stop that came with the purchase is void once the target has sold the position.
    expect(run.state.account.orders.map((order) => [order.id, order.status, order.cancelReason])).toEqual([
      ["o1", "filled", undefined],
      ["o2", "cancelled", "oco"],
      ["o3", "filled", undefined],
    ]);
  });

  it("reads a take-profit that sold at a loss as unfavorable: the purchase had filled above its own target", () => {
    // Decided at 104 with a target at 106. The next open jumps to 110: bought at 110, above the target,
    // which sells the day after at 108.
    const scenario = makeScenario({
      bars: { X: [...RISING, bar(110, 110, 107, 108), bar(108, 109, 107, 108)] },
      startIndex: 5,
    });
    const run = runBot(scenario, { ...TINY, trailingStop: false, takeProfitAtrMultiple: 1 });
    const qty = 5_200 / 110;
    expect(fillsOf(collectEvents(scenario, run)).map((fill) => [fill.side, fill.day, fill.trigger, fill.price])).toEqual([
      ["buy", 5, "market", 110],
      ["sell", 6, "limit", 108],
    ]);
    expect(run.cards.map((card) => [card.action, card.day])).toEqual([
      ["buy", 4],
      ["take_profit_hit", 6],
    ]);
    expect(run.cards[1]).toMatchObject({
      referencePrice: 108,
      takeProfit: 106,
      reasons: [{ rule: "target_hit", indicator: "high", value: 109, threshold: 106, against: "take_profit", verdict: "unfavorable" }],
      outcome: { realizedPnlEur: expect.closeTo(-qty * 2, 6), gapped: false },
    });
  });

  it("reads a stop that had followed the price up and sold with a gain as favorable", () => {
    // Bought at 106. The stop goes to 102 on day 5, to 107 on day 7 (close 114, ATR 3.5), and sells at 107 on day 8.
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 110, 114, bar(113, 113, 106.5, 108)] }, startIndex: 5 });
    const run = runBot(scenario, TINY);
    expect(run.cards.map((card) => [card.action, card.day, card.stopLoss])).toEqual([
      ["buy", 4, 100],
      ["move_stop", 5, 102],
      ["move_stop", 7, 107],
      ["stop_loss_hit", 8, 107],
    ]);
    expect(run.cards[3]).toMatchObject({
      referencePrice: 107,
      reasons: [{ rule: "stop_hit", indicator: "low", value: 106.5, threshold: 107, against: "stop", verdict: "favorable" }],
      outcome: { realizedPnlEur: expect.closeTo(5_200 / 106, 6), gapped: false },
    });
  });

  it("tells a sale by its result with every fee counted, and reads the fill by that result", () => {
    // The same game with a fee of 1 % a fill: bought at 106, stopped at 107. Before fees the sale gains
    // one a unit; the two fees take more than that, and the card tells the loss the bot ends up with.
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 110, 114, bar(113, 113, 106.5, 108)] }, startIndex: 5, feeRate: 0.01 });
    const run = runBot(scenario, TINY);
    const [bought, sold] = run.state.account.fills;
    const card = run.cards.at(-1);
    if (!bought || !sold || !card?.outcome) throw new Error("the bot did not buy and get stopped");

    expect([bought.side, sold.side, sold.trigger, sold.price]).toEqual(["buy", "sell", "stop", 107]);
    expect(card).toMatchObject({ action: "stop_loss_hit", day: 8, orderIds: [sold.orderId] });
    expect(card.outcome.realizedPnlEur).toBeCloseTo(sold.qty, 6);
    expect(card.outcome.realizedPnlEur).toBeGreaterThan(0);
    // The position is closed by this one sale: what came back minus what went in, fees on both sides.
    expect(card.outcome.netPnlEur).toBeCloseTo(sold.cashDeltaEur + bought.cashDeltaEur, 6);
    expect(card.outcome.netPnlEur).toBeLessThan(0);
    expect(card.outcome.netPnlEur).toBe(netSaleResultEur(sold, scenario.feeRate));
    expect(card.outcome.feeEur).toBe(sold.feeEur);
    // A sale that lost money is not read as favorable because it gained before fees.
    expect(card.reasons.map((reason) => [reason.rule, reason.verdict])).toEqual([["stop_hit", "unfavorable"]]);
  });

  it("gives every outcome card of a real run the net result of its own fill", () => {
    let outcomes = 0;
    for (const seed of [1, 2, 3]) {
      const scenario = mixedMarket(seed, { played: 150 });
      for (const profile of BOT_PROFILE_IDS) {
        const run = runBot(scenario, profile);
        for (const card of run.cards) {
          if (!card.outcome) continue;
          const fill = run.state.account.fills.find((candidate) => candidate.orderId === card.orderIds[0]);
          if (!fill) throw new Error(`card ${card.id} has no fill`);
          outcomes += 1;
          expect(card.outcome.netPnlEur).toBe(netSaleResultEur(fill, scenario.feeRate));
          expect(card.outcome.netPnlEur).toBeLessThan(card.outcome.realizedPnlEur);
          const told = card.reasons.find((reason) => reason.rule === "stop_hit" || reason.rule === "target_hit");
          expect(told?.verdict).toBe(card.outcome.netPnlEur > 0 ? "favorable" : card.outcome.netPnlEur < 0 ? "unfavorable" : "neutral");
        }
      }
    }
    expect(outcomes).toBeGreaterThan(10);
  });

  it("produces no card for a sale it decided itself", () => {
    // A wide stop that stays put: the trend turns on day 7, the market sale fills on day 8.
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, 101, 100, 99] }, startIndex: 5 });
    const run = runBot(scenario, { ...TINY, stopAtrMultiple: 10, trailingStop: false });
    expect(run.cards.map((card) => [card.action, card.day])).toEqual([
      ["buy", 4],
      ["sell", 7],
    ]);
    expect(fillsOf(collectEvents(scenario, run)).map((fill) => [fill.side, fill.day, fill.trigger])).toEqual([
      ["buy", 5, "market"],
      ["sell", 8, "market"],
    ]);
  });
});

/** Replays the commands a run recorded, day by day, through the reducer alone. */
function replay(scenario: Scenario, run: BotRun): { state: SessionState; events: SessionEvent[] } {
  let state = createSession(scenario);
  const events: SessionEvent[] = [];
  const apply = (command: Command): void => {
    const result = applyCommand(scenario, state, command);
    state = result.state;
    events.push(...result.events);
  };
  let next = 0;
  while (state.status === "active" && state.day < run.state.day) {
    for (let record = run.commands[next]; record !== undefined && record.day === state.day; record = run.commands[next]) {
      apply(record.command);
      next++;
    }
    apply({ type: "advance", days: 1 });
  }
  // Decisions taken on the day the run stopped on, if any.
  for (let record = run.commands[next]; record !== undefined; record = run.commands[next]) {
    apply(record.command);
    next++;
  }
  return { state, events };
}

function collectEvents(scenario: Scenario, run: BotRun): SessionEvent[] {
  return replay(scenario, run).events;
}

describe("runBot", () => {
  it("stops on the day asked for, or at the end of the game", () => {
    const scenario = mixedMarket(1);
    const midway = runBot(scenario, "balanced", scenario.startIndex + 9);
    expect(midway.state.day).toBe(scenario.startIndex + 9);
    expect(midway.state.status).toBe("active");
    expect(midway.state.equityByDay).toHaveLength(11);
    const whole = runBot(scenario, "balanced");
    expect(whole.state.day).toBe(lastDayIndex(scenario));
    expect(whole.state.status).toBe("finished");
    expect(runBot(scenario, "balanced", scenario.startIndex - 1)).toEqual(createBotRun(scenario, "balanced"));
  });

  it("is deterministic and leaves the scenario untouched", () => {
    const scenario = deepFreeze(mixedMarket(2));
    for (const id of BOT_PROFILE_IDS) {
      expect(runBot(scenario, id)).toEqual(runBot(scenario, id));
    }
  });

  it("gives the same run in one go or step by step", () => {
    const scenario = mixedMarket(3);
    let run = createBotRun(scenario, "aggressive");
    const cards = [];
    while (run.state.status === "active") {
      const step = stepBot(scenario, run);
      cards.push(...step.cards);
      run = step.run;
    }
    expect(run).toEqual(runBot(scenario, "aggressive"));
    expect(cards).toEqual(run.cards);
  });
});

describe("settledCards", () => {
  // X is a stock: closed on the last day of the calendar. C trades every day and never moves (no trend, no trade).
  const still = (count: number): number[] => Array.from({ length: count }, () => 50);

  it("leaves out a purchase decided on the last bar of an instrument: the game ended before it could fill", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, null], C: still(6) }, startIndex: 5 });
    const run = runBot(scenario, TINY);
    expect(run.state.status).toBe("finished");
    expect(run.cards.map((card) => [card.id, card.action, card.day])).toEqual([["c1", "buy", 4]]);
    expect(run.state.account.orders.map((order) => [order.id, order.status, order.cancelReason])).toEqual([["o1", "cancelled", "session_finished"]]);
    expect(run.state.account.fills).toEqual([]);
    expect(settledCards(run)).toEqual([]);
  });

  it("leaves out a sale decided on the last bar of an instrument: the position is still in the final portfolio", () => {
    // Bought at 106 on day 5; the trend turns on day 7; day 8 is a day X does not trade, and the last of the game.
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, 101, null], C: still(9) }, startIndex: 5 });
    const patient: BotProfile = { ...TINY, stopAtrMultiple: 10, trailingStop: false };
    const run = runBot(scenario, patient);
    expect(run.cards.map((card) => [card.id, card.action, card.day])).toEqual([
      ["c1", "buy", 4],
      ["c2", "sell", 7],
    ]);
    expect(Object.keys(run.state.account.positions)).toEqual(["X"]);
    // The card that is kept is the very same object, with its id: nothing is renumbered or copied.
    const settled = settledCards(run);
    expect(settled).toHaveLength(1);
    expect(settled[0]).toBe(run.cards[0]);
    expect(run.cards).toHaveLength(2);

    // While the game goes on the sale is only waiting: its card stays.
    const waiting = decideBot(scenario, runBot(scenario, patient, 7)).run;
    expect(waiting.state.status).toBe("active");
    expect(settledCards(waiting)).toEqual(waiting.cards);
    expect(waiting.cards.map((card) => card.action)).toEqual(["buy", "sell"]);
    // A game stopped there by its caller: finishing the session cancels the sale, and the card goes.
    const stopped = applyCommand(scenario, waiting.state, { type: "finish" }).state;
    expect(settledCards({ state: stopped, cards: waiting.cards }).map((card) => card.action)).toEqual(["buy"]);
  });

  it("keeps every card of a game whose orders all had their bar", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, 100] }, startIndex: 5 });
    const run = runBot(scenario, TINY);
    // The stop moved on day 5 was replaced or hit later: a stop move is kept whatever became of its order.
    expect(run.cards.map((card) => card.action)).toEqual(["buy", "move_stop", "stop_loss_hit"]);
    expect(settledCards(run)).toEqual(run.cards);
  });

  it("on any finished game, tells exactly the trades that took place", () => {
    // 161 days: the last one is a weekend day, the stocks are closed and the crypto trades.
    // Seeds 10, 15 and 38 are games where a decision of the last Friday never fills.
    let dropped = 0;
    for (const seed of [1, 2, 3, 10, 15, 38]) {
      const scenario = mixedMarket(seed, { played: 71 });
      for (const id of BOT_PROFILE_IDS) {
        const run = runBot(scenario, id);
        const settled = settledCards(run);
        const fills = run.state.account.fills;
        const filledOrders = new Set(fills.map((fill) => fill.orderId));
        // In order, and nothing but cards of the run.
        expect(run.cards.filter((card) => settled.includes(card))).toEqual(settled);
        for (const card of run.cards) {
          const happened = card.orderIds.some((orderId) => filledOrders.has(orderId));
          const isTrade = card.action === "buy" || card.action === "sell";
          expect(settled.includes(card)).toBe(!isTrade || happened);
        }
        // What a debrief counts: one purchase per buy card, one sale per sell card or outcome.
        expect(settled.filter((card) => card.action === "buy")).toHaveLength(fills.filter((fill) => fill.side === "buy").length);
        expect(settled.filter((card) => card.action === "sell" || card.kind === "outcome")).toHaveLength(fills.filter((fill) => fill.side === "sell").length);
        dropped += run.cards.length - settled.length;
      }
    }
    expect(dropped).toBeGreaterThanOrEqual(5);
  });
});

describe("the bot plays by the player's rules", () => {
  const seeds = Array.from({ length: 12 }, (_, index) => index + 1);
  const runs = seeds.flatMap((seed) => {
    const scenario = mixedMarket(seed);
    return BOT_PROFILE_IDS.map((id) => ({ seed, id, scenario, run: runBot(scenario, id) }));
  });

  it("actually trades on these markets (otherwise the checks below prove nothing)", () => {
    for (const id of BOT_PROFILE_IDS) {
      const ofProfile = runs.filter((entry) => entry.id === id);
      const buys = ofProfile.reduce((sum, entry) => sum + entry.run.state.account.fills.filter((fill) => fill.side === "buy").length, 0);
      const stops = ofProfile.reduce((sum, entry) => sum + entry.run.cards.filter((card) => card.action === "stop_loss_hit").length, 0);
      const exits = ofProfile.reduce((sum, entry) => sum + entry.run.cards.filter((card) => card.action === "sell").length, 0);
      expect(buys).toBeGreaterThan(seeds.length);
      expect(stops).toBeGreaterThan(0);
      expect(exits).toBeGreaterThan(0);
    }
    const allCards = runs.flatMap((entry) => entry.run.cards);
    expect(allCards.some((card) => card.action === "move_stop")).toBe(true);
    expect(allCards.some((card) => card.action === "take_profit_hit")).toBe(true);
  });

  it("its state is exactly what the reducer makes of its recorded commands", () => {
    for (const { scenario, run } of runs) {
      expect(replay(scenario, run).state).toEqual(run.state);
    }
  });

  it("is never refused an order and never runs out of cash", () => {
    for (const { scenario, run } of runs) {
      // A refused decision is dropped before its command is recorded: the run itself must say there was none.
      expect(run.refused).toEqual([]);
      const events = collectEvents(scenario, run);
      expect(events.filter((event) => event.type === "order_rejected")).toEqual([]);
      expect(events.filter((event) => event.type === "order_cancelled" && event.reason === "insufficient_cash")).toEqual([]);
      expect(run.state.account.cashEur).toBeGreaterThanOrEqual(0);
      expect(run.state.equityByDay.every((value) => Number.isFinite(value) && value > 0)).toBe(true);
      expect(valuation(scenario, run.state.account, run.state.day).equityEur).toBeCloseTo(run.state.equityByDay.at(-1) ?? 0, 6);
    }
  });

  it("pays the scenario's fee on every fill", () => {
    for (const { scenario, run } of runs) {
      for (const fill of run.state.account.fills) {
        expect(fill.feeEur).toBeCloseTo(fill.qty * fill.price * fill.fx * scenario.feeRate, 6);
      }
    }
  });

  it("buys with a stop every time, and leaves the cash reserve of its profile at each purchase", () => {
    for (const { scenario, run } of runs) {
      for (const order of run.state.account.orders) {
        if (order.side !== "buy") continue;
        expect(order.type).toBe("market");
        expect(order.stopLoss).toBeGreaterThan(0);
        expect(order.takeProfit === undefined).toBe(run.profile.takeProfitAtrMultiple === null);
      }
      // Replay day by day: after each day's decisions, what is promised to purchases leaves the reserve in cash.
      let state = createSession(scenario);
      let next = 0;
      while (state.status === "active") {
        for (let record = run.commands[next]; record !== undefined && record.day === state.day; record = run.commands[next]) {
          state = applyCommand(scenario, state, record.command).state;
          next++;
        }
        const placedToday = state.account.orders.filter((order) => order.side === "buy" && order.status === "open" && order.createdDay === state.day);
        if (placedToday.length > 0) {
          const promised = state.account.orders.reduce((sum, order) => sum + (order.side === "buy" && order.status === "open" ? (order.amountEur ?? 0) : 0), 0);
          const equity = valuation(scenario, state.account, state.day).equityEur;
          expect(state.account.cashEur - promised).toBeGreaterThanOrEqual(run.profile.cashReserve * equity - 0.01);
          for (const order of placedToday) expect(order.amountEur ?? 0).toBeLessThanOrEqual(run.profile.maxPositionWeight * equity + 0.01);
        }
        state = applyCommand(scenario, state, { type: "advance", days: 1 }).state;
      }
    }
  });

  it("does not buy an instrument back before its cooldown is over", () => {
    let checked = 0;
    for (const { scenario, run } of runs) {
      const { fills, orders } = run.state.account;
      for (const sale of fills.filter((fill) => fill.side === "sell")) {
        const nextBuy = orders.find((order) => order.side === "buy" && order.instrumentId === sale.instrumentId && order.createdDay >= sale.day);
        if (!nextBuy) continue;
        const series = barSeriesUpTo(scenario, sale.instrumentId, nextBuy.createdDay);
        const barsSince = series.days.filter((day) => day > sale.day).length;
        expect(barsSince).toBeGreaterThanOrEqual(run.profile.cooldownBars);
        checked++;
      }
    }
    expect(checked).toBeGreaterThan(0);
  });

  it("only raises a stop on a close above every close the position has seen, and never lowers it", () => {
    let raised = 0;
    for (const { scenario, run } of runs) {
      for (const card of run.cards) {
        const moved = card.reasons.find((reason) => reason.rule === "trailing_stop");
        if (card.action !== "move_stop" || !moved) continue;
        raised++;
        expect(run.profile.trailingStop).toBe(true);
        // Recounted from the bars alone: the closes from the one the purchase was decided on to the eve of the card.
        const series = barSeriesUpTo(scenario, card.instrumentId, card.day);
        const entry = run.state.account.fills.findLast((fill) => fill.side === "buy" && fill.instrumentId === card.instrumentId && fill.day <= card.day);
        const from = series.days.indexOf(entry?.day ?? -1) - 1;
        expect(from).toBeGreaterThanOrEqual(0);
        const seen = series.bars.slice(from, -1).map((seenBar) => seenBar.c);
        expect(seen.length).toBeGreaterThan(0);
        expect(card.referencePrice).toBe(series.bars.at(-1)?.c);
        expect(card.referencePrice).toBeGreaterThan(Math.max(...seen));
        // New level above the old one, by a whole step.
        expect(moved.value).toBeGreaterThan(moved.threshold ?? Number.POSITIVE_INFINITY);
      }
    }
    expect(raised).toBeGreaterThan(20);
  });

  it("holds at most one stop per position once its decisions are taken", () => {
    for (const { scenario, id } of runs) {
      let run = createBotRun(scenario, id);
      while (run.state.status === "active") {
        run = decideBot(scenario, run).run;
        for (const instrument of scenario.instruments) {
          const stops = run.state.account.orders.filter((order) => order.status === "open" && order.type === "stop" && order.instrumentId === instrument.id);
          const held = run.state.account.positions[instrument.id];
          expect(stops.length).toBeLessThanOrEqual(1);
          // A position is never left without its stop.
          if (held) expect(stops.map((stop) => stop.qty)).toEqual([held.qty]);
        }
        run = stepBot(scenario, run).run;
      }
    }
  });

  it("dates every card on a day already reached, and numbers them in order", () => {
    for (const { scenario, id } of runs) {
      let run = createBotRun(scenario, id);
      while (run.state.status === "active") {
        const step = stepBot(scenario, run);
        for (const card of step.cards) {
          expect(card.day).toBeLessThanOrEqual(step.run.state.day);
          expect(card.day).toBeGreaterThanOrEqual(run.state.day);
        }
        run = step.run;
      }
      expect(run.cards.map((card) => card.id)).toEqual(run.cards.map((_, index) => `c${index + 1}`));
    }
  });

  it("writes cards that survive a JSON round trip, with every order id pointing at one of its orders", () => {
    for (const { run } of runs) {
      expect(JSON.parse(JSON.stringify(run.cards))).toEqual(run.cards);
      const ids = new Set(run.state.account.orders.map((order) => order.id));
      for (const card of run.cards) {
        expect(card.orderIds.length).toBeGreaterThan(0);
        for (const orderId of card.orderIds) expect(ids.has(orderId)).toBe(true);
        expect(card.importance).toBe(card.action === "move_stop" ? "minor" : "major");
        expect(card.kind).toBe(card.action === "stop_loss_hit" || card.action === "take_profit_hit" ? "outcome" : "decision");
        expect(card.confidence === null).toBe(card.action !== "buy");
        if (card.confidence !== null) {
          expect(card.confidence).toBeGreaterThanOrEqual(0.4);
          expect(card.confidence).toBeLessThanOrEqual(1);
        }
      }
    }
  });

  it("orders the three characters by risk taken", () => {
    const average = (id: string, measure: (run: BotRun, scenario: Scenario) => number): number => {
      const ofProfile = runs.filter((entry) => entry.id === id);
      return ofProfile.reduce((sum, entry) => sum + measure(entry.run, entry.scenario), 0) / ofProfile.length;
    };
    // Largest sum invested at any close, as a share of the equity that day.
    const peakExposure = (run: BotRun, scenario: Scenario): number => {
      let peak = 0;
      let state = createSession(scenario);
      let next = 0;
      while (state.status === "active") {
        for (let record = run.commands[next]; record !== undefined && record.day === state.day; record = run.commands[next]) {
          state = applyCommand(scenario, state, record.command).state;
          next++;
        }
        state = applyCommand(scenario, state, { type: "advance", days: 1 }).state;
        const valued = valuation(scenario, state.account, state.day);
        peak = Math.max(peak, 1 - valued.cashEur / valued.equityEur);
      }
      return peak;
    };
    const exposures = BOT_PROFILE_IDS.map((id) => average(id, peakExposure));
    expect(exposures[0]).toBeLessThan(exposures[1] ?? 0);
    expect(exposures[1]).toBeLessThan(exposures[2] ?? 0);
  });
});
