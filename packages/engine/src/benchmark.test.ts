import { describe, expect, it } from "vitest";
import { runBuyAndHold } from "./benchmark.ts";
import { computeMetrics } from "./metrics.ts";
import { createSession } from "./session.ts";
import { mixedMarket, truncateScenario } from "./testing/market.ts";
import { advance, deepFreeze, makeScenario, place, play } from "./testing/scenario.ts";

describe("runBuyAndHold", () => {
  it("splits the stake equally, buys at the first open and holds to the end, fees included", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 105, 110], Y: [50, 50, 45, 40] }, feeRate: 0.01 });
    const state = runBuyAndHold(scenario);

    // 5 000 each, of which 1 % of the notional in fees: 4 950.495 of X at 100 and of Y at 50.
    const qtyX = 5_000 / 1.01 / 100;
    const qtyY = 5_000 / 1.01 / 50;
    expect(state.status).toBe("finished");
    expect(state.day).toBe(3);
    expect(state.account.cashEur).toBeCloseTo(0, 9);
    expect(state.account.positions.X?.qty).toBeCloseTo(qtyX, 9);
    expect(state.account.positions.Y?.qty).toBeCloseTo(qtyY, 9);
    expect(state.account.feesPaidEur).toBeCloseTo(10_000 - 10_000 / 1.01, 9);
    expect(state.account.fills.map((fill) => [fill.instrumentId, fill.side, fill.day, fill.price])).toEqual([
      ["X", "buy", 1, 100],
      ["Y", "buy", 1, 50],
    ]);
    expect(state.equityByDay.at(-1)).toBeCloseTo(qtyX * 110 + qtyY * 40, 9);
  });

  it("is an ordinary game: the same state as the same orders played by hand", () => {
    const scenario = mixedMarket(4);
    const amountEur = scenario.startingCashEur / 3;
    const byHand = play(scenario, [
      ...scenario.instruments.map((instrument) => place({ instrumentId: instrument.id, side: "buy", type: "market", amountEur })),
      advance(1_000),
    ]);
    expect(runBuyAndHold(scenario)).toEqual(byHand.state);
  });

  it("buys an instrument whose market is closed at its first later open, at the FX rate of that day", () => {
    const scenario = makeScenario({
      bars: { X: [100, 100, 100, 100], US: [10, null, 20, 20] },
      quoteCcy: { US: "USD" },
      fx: [1, 1, 0.5, 0.8],
    });
    const state = runBuyAndHold(scenario);
    expect(state.account.fills.map((fill) => [fill.instrumentId, fill.day, fill.price, fill.fx])).toEqual([
      ["X", 1, 100, 1],
      ["US", 2, 20, 0.5],
    ]);
    // 5 000 EUR buy 10 000 USD, 500 units; valued at 0.8 on the last day.
    expect(state.account.positions.US?.qty).toBe(500);
    expect(state.equityByDay).toEqual([10_000, 10_000, 10_000, 5_000 + 500 * 20 * 0.8]);
  });

  it("works with computeMetrics like any game", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 80, 120] } });
    const metrics = computeMetrics(scenario, runBuyAndHold(scenario));
    expect(metrics).toMatchObject({ fillCount: 1, sellCount: 0, winRatePct: null });
    expect(metrics.totalReturnPct).toBeCloseTo(20, 9);
    expect(metrics.maxDrawdownPct).toBeCloseTo(20, 9);
  });

  it("stops on the day asked for and reads nothing after it", () => {
    const scenario = mixedMarket(9);
    const day = scenario.startIndex + 20;
    const partial = runBuyAndHold(scenario, day);
    expect(partial.day).toBe(day);
    expect(partial.status).toBe("active");
    expect(partial.equityByDay).toEqual(runBuyAndHold(scenario).equityByDay.slice(0, 22));
    expect(partial.equityByDay).toEqual(runBuyAndHold(truncateScenario(scenario, day)).equityByDay);
  });

  it("places its orders and waits when asked for the day before the game starts", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100] } });
    const state = runBuyAndHold(scenario, 0);
    expect(state.day).toBe(0);
    expect(state.account.fills).toEqual([]);
    expect(state.account.orders.map((order) => order.status)).toEqual(["open"]);
    expect(state.equityByDay).toEqual(createSession(scenario).equityByDay);
  });

  it("leaves in cash a share too small to buy anything", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100], Y: [100, 100, 100], Z: [100, 100, 100] }, startingCashEur: 1.5 });
    const state = runBuyAndHold(scenario);
    expect(state.account.orders).toEqual([]);
    expect(state.equityByDay).toEqual([1.5, 1.5, 1.5]);
  });

  it("does not mutate the scenario", () => {
    const scenario = deepFreeze(mixedMarket(2));
    expect(() => runBuyAndHold(scenario)).not.toThrow();
  });
});
