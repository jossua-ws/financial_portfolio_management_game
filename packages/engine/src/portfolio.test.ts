import { describe, expect, it } from "vitest";
import { createAccount } from "./account.ts";
import { decreasePosition, increasePosition, valuation } from "./portfolio.ts";
import { advance, makeScenario, place, play } from "./testing/scenario.ts";
import type { Account, Position } from "./types.ts";

describe("position arithmetic", () => {
  it("opens a position at the fill price", () => {
    expect(increasePosition(undefined, "X", 10, 100, 800)).toEqual({ instrumentId: "X", qty: 10, avgPriceNative: 100, costEur: 800 });
  });

  it("averages the native price by quantity and accumulates the EUR cost", () => {
    const first = increasePosition(undefined, "X", 10, 100, 800);
    const second = increasePosition(first, "X", 30, 120, 3_240);
    expect(second).toEqual({ instrumentId: "X", qty: 40, avgPriceNative: 115, costEur: 4_040 });
    expect(first.qty).toBe(10);
  });

  it("releases the cost pro rata on a partial sell and keeps the average price", () => {
    const position: Position = { instrumentId: "X", qty: 40, avgPriceNative: 115, costEur: 4_040 };
    const { position: remaining, costSoldEur } = decreasePosition(position, 10);
    expect(costSoldEur).toBe(1_010);
    expect(remaining).toEqual({ instrumentId: "X", qty: 30, avgPriceNative: 115, costEur: 3_030 });
    expect(position.qty).toBe(40);
  });

  it("returns no position when everything is sold", () => {
    const position: Position = { instrumentId: "X", qty: 40, avgPriceNative: 115, costEur: 4_040 };
    expect(decreasePosition(position, 40)).toEqual({ position: null, costSoldEur: 4_040 });
  });
});

describe("valuation", () => {
  it("is the cash alone when nothing is held", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] } });
    expect(valuation(scenario, createAccount(5_000), 1)).toEqual({ day: 1, cashEur: 5_000, positions: [], equityEur: 5_000 });
  });

  it("values a position at the close of the day", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 108, 99, 105]] } });
    const { state } = play(scenario, [place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }), advance()]);
    expect(valuation(scenario, state.account, 1)).toEqual({
      day: 1,
      cashEur: 9_000,
      positions: [
        { instrumentId: "X", qty: 10, price: 105, fx: 1, valueEur: 1_050, priceEffectEur: 50, fxEffectEur: 0, unrealizedPnlEur: 50 },
      ],
      equityEur: 10_050,
    });
  });

  it("carries the last close forward while the market is closed", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 108, 99, 105], null, null, 111] } });
    const { state } = play(scenario, [place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }), advance(3)]);
    expect(valuation(scenario, state.account, 3).positions.map((position) => position.price)).toEqual([105]);
    expect(state.equityByDay).toEqual([10_000, 10_050, 10_050, 10_050]);
  });

  it("values a USD position on a weekend with the carried-forward price and the fixing of that day", () => {
    // Day 1 is Friday: price 100 USD, fixing 0.80. Days 2 and 3 are the weekend: no bar, fixing carried forward.
    // Day 4 is Monday: price 110 USD, fixing 0.90.
    const scenario = makeScenario({
      bars: { US: [100, 100, null, null, 110, 110] },
      quoteCcy: { US: "USD" },
      fx: [0.75, 0.8, 0.8, 0.8, 0.9, 0.9],
    });
    const { state } = play(scenario, [place({ instrumentId: "US", side: "buy", type: "market", qty: 10 }), advance(4)]);
    expect(state.account.positions.US?.costEur).toBe(800);

    const saturday = valuation(scenario, state.account, 2);
    expect(saturday.positions).toEqual([
      { instrumentId: "US", qty: 10, price: 100, fx: 0.8, valueEur: 800, priceEffectEur: 0, fxEffectEur: 0, unrealizedPnlEur: 0 },
    ]);
    expect(saturday.equityEur).toBe(10_000);
    expect(valuation(scenario, state.account, 3)).toEqual({ ...saturday, day: 3 });

    const monday = valuation(scenario, state.account, 4);
    const [position] = monday.positions;
    expect(position).toMatchObject({ price: 110, fx: 0.9 });
    expect(position?.valueEur).toBeCloseTo(990, 9);
    expect(position?.priceEffectEur).toBeCloseTo(90, 9);
    expect(position?.fxEffectEur).toBeCloseTo(100, 9);
    expect(position?.unrealizedPnlEur).toBeCloseTo(190, 9);
    expect(monday.equityEur).toBeCloseTo(10_190, 9);
  });

  it("uses the fixing of the valuation day even when the instrument is closed that day", () => {
    // The dollar moves on a day the stock does not trade: only the FX effect changes.
    const scenario = makeScenario({
      bars: { US: [100, 100, null, 100] },
      quoteCcy: { US: "USD" },
      fx: [0.8, 0.8, 0.7, 0.7],
    });
    const { state } = play(scenario, [place({ instrumentId: "US", side: "buy", type: "market", qty: 10 }), advance(2)]);
    const [position] = valuation(scenario, state.account, 2).positions;
    expect(position).toMatchObject({ price: 100, fx: 0.7, priceEffectEur: 0 });
    expect(position?.fxEffectEur).toBeCloseTo(-100, 9);
    expect(state.equityByDay[2]).toBeCloseTo(9_900, 9);
  });

  it("splits the gain into a price effect and an FX effect that add up", () => {
    const scenario = makeScenario({ bars: { US: [100, 100, 120] }, quoteCcy: { US: "USD" }, fx: [0.8, 0.8, 0.7] });
    const account: Account = {
      ...createAccount(0),
      positions: { US: { instrumentId: "US", qty: 5, avgPriceNative: 100, costEur: 400 } },
    };
    const [position] = valuation(scenario, account, 2).positions;
    // Price: 5 x (120 - 100) x 0.7 = +70. FX: 5 x 100 x 0.7 - 400 = -50. Total: 420 - 400 = +20.
    expect(position?.priceEffectEur).toBeCloseTo(70, 9);
    expect(position?.fxEffectEur).toBeCloseTo(-50, 9);
    expect(position?.unrealizedPnlEur).toBeCloseTo(20, 9);
    expect(position?.valueEur).toBeCloseTo(420, 9);
  });

  it("lists positions in the scenario's instrument order", () => {
    const scenario = makeScenario({ bars: { A: [10, 10], B: [20, 20], C: [30, 30] } });
    const { state } = play(scenario, [
      place({ instrumentId: "C", side: "buy", type: "market", qty: 1 }),
      place({ instrumentId: "A", side: "buy", type: "market", qty: 1 }),
      advance(),
    ]);
    const result = valuation(scenario, state.account, 1);
    expect(result.positions.map((position) => position.instrumentId)).toEqual(["A", "C"]);
    expect(result.equityEur).toBe(10_000);
  });

  it("does not mutate the account", () => {
    const scenario = makeScenario({ bars: { X: [100, 105] } });
    const account: Account = Object.freeze({
      ...createAccount(100),
      positions: Object.freeze({ X: Object.freeze({ instrumentId: "X", qty: 1, avgPriceNative: 100, costEur: 100 }) }),
    });
    expect(valuation(scenario, account, 1).equityEur).toBe(205);
  });
});
