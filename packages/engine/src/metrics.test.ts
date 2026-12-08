import { describe, expect, it } from "vitest";
import { computeMetrics, maxDrawdownPct } from "./metrics.ts";
import { createSession } from "./session.ts";
import { advance, makeScenario, place, play } from "./testing/scenario.ts";
import type { SessionState } from "./types.ts";

describe("maxDrawdownPct", () => {
  it.each([
    { name: "no point", equity: [], expected: 0 },
    { name: "a single point", equity: [100], expected: 0 },
    { name: "a steady rise", equity: [100, 110, 125], expected: 0 },
    { name: "one fall from the peak", equity: [100, 120, 90, 130], expected: 25 },
    { name: "the deepest of several falls", equity: [100, 90, 100, 200, 120, 210, 190], expected: 40 },
    { name: "a fall that never recovers", equity: [100, 80, 60], expected: 40 },
    { name: "a wipe-out", equity: [100, 0], expected: 100 },
  ])("measures $name", ({ equity, expected }) => {
    expect(maxDrawdownPct(equity)).toBeCloseTo(expected, 9);
  });
});

describe("computeMetrics", () => {
  it("reports a flat game when nothing was played", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] } });
    expect(computeMetrics(scenario, createSession(scenario))).toEqual({
      totalReturnPct: 0,
      maxDrawdownPct: 0,
      feesPaidEur: 0,
      fillCount: 0,
      sellCount: 0,
      winRatePct: null,
      bestTrade: null,
      worstTrade: null,
    });
  });

  it("summarises a game with a winning and a losing trade", () => {
    const scenario = makeScenario({
      bars: { X: [100, 100, 120, 120, 120, 120], Y: [50, 50, 50, 40, 40, 44] },
      feeRate: 0.01,
    });
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      place({ instrumentId: "Y", side: "buy", type: "market", qty: 20 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "Y", side: "sell", type: "market", qty: 10 }),
      advance(),
      advance(2),
    ]);

    // Buys: 1000 + 1000 of notional, 20 of fees. X sold at 120: +200, fee 12. Half of Y sold at 40: -100, fee 4.
    // Final equity: 10 000 + 200 - 100 - 36 of fees, and the 10 Y left are worth 440 against a cost of 500.
    const metrics = computeMetrics(scenario, state);
    expect(metrics.fillCount).toBe(4);
    expect(metrics.sellCount).toBe(2);
    expect(metrics.feesPaidEur).toBeCloseTo(36, 9);
    expect(metrics.winRatePct).toBe(50);
    expect(metrics.bestTrade).toMatchObject({ instrumentId: "X", side: "sell", day: 2 });
    expect(metrics.bestTrade?.realizedPnlEur).toBeCloseTo(200, 9);
    expect(metrics.worstTrade).toMatchObject({ instrumentId: "Y", side: "sell", day: 3 });
    expect(metrics.worstTrade?.realizedPnlEur).toBeCloseTo(-100, 9);
    expect(metrics.totalReturnPct).toBeCloseTo(((10_000 + 200 - 100 - 36 - 60) / 10_000 - 1) * 100, 9);

    // Equity by day: 10000, 9980 (fees), 10168 (X sold), 9964 (Y falls, half sold), 9964, 10004.
    expect(state.equityByDay.map((value) => Math.round(value * 100) / 100)).toEqual([10_000, 9_980, 10_168, 9_964, 9_964, 10_004]);
    expect(metrics.maxDrawdownPct).toBeCloseTo(((10_168 - 9_964) / 10_168) * 100, 9);
  });

  it("uses the same trade as best and worst when there is only one sell", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 90, 90] } });
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 10 }),
      advance(),
    ]);
    const metrics = computeMetrics(scenario, state);
    expect(metrics.winRatePct).toBe(0);
    expect(metrics.bestTrade?.realizedPnlEur).toBe(-100);
    expect(metrics.worstTrade).toBe(metrics.bestTrade);
    expect(metrics.totalReturnPct).toBeCloseTo(-1, 9);
    expect(metrics.maxDrawdownPct).toBeCloseTo(1, 9);
  });

  it("does not count a sell at break-even as a win", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100, 100] } });
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 10 }),
      advance(),
    ]);
    expect(computeMetrics(scenario, state)).toMatchObject({ sellCount: 1, winRatePct: 0, totalReturnPct: 0 });
  });

  it("reads the return and the drawdown from the daily equity", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] }, startingCashEur: 1_000 });
    const state: SessionState = { ...createSession(scenario), equityByDay: [1_000, 1_100, 990, 1_200] };
    const metrics = computeMetrics(scenario, state);
    expect(metrics.totalReturnPct).toBeCloseTo(20, 9);
    expect(metrics.maxDrawdownPct).toBeCloseTo(10, 9);
  });
});
