import { describe, expect, it } from "vitest";
import { BOT_PROFILE_IDS } from "./bot/profiles.ts";
import { runBot } from "./bot/run.ts";
import { computeMetrics, dailyVolatilityPct, maxDrawdownPct, netSaleResultEur } from "./metrics.ts";
import { createSession } from "./session.ts";
import { mixedMarket } from "./testing/market.ts";
import { advance, createRng, makeScenario, place, play, randomCommand, randomScenario } from "./testing/scenario.ts";
import type { Fill, SessionState } from "./types.ts";

describe("netSaleResultEur", () => {
  /**
   * The result of a sale as the interface has always computed it (`saleResult` in
   * apps/web/src/lib/labels.ts), written out here: the rate is read from the fill's own fee, the cost
   * of the units sold from its realized gain, and the result is what was received minus what was paid.
   */
  function asTheInterfaceComputesIt(fill: Fill): number | null {
    if (fill.side !== "sell" || fill.realizedPnlEur === undefined) return null;
    const notionalEur = fill.qty * fill.price * fill.fx;
    const feeRate = notionalEur > 0 ? fill.feeEur / notionalEur : 0;
    const paidEur = (notionalEur - fill.realizedPnlEur) * (1 + feeRate);
    return fill.cashDeltaEur - paidEur;
  }

  const sellsOf = (state: SessionState): Fill[] => state.account.fills.filter((fill) => fill.side === "sell");

  it("is what was received minus what was paid, with the fee of the sale and the fee of the purchase", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 120, 120] }, feeRate: 0.01 });
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 10 }),
      advance(),
    ]);
    const [buy, sell] = state.account.fills;
    if (!buy || !sell) throw new Error("the round trip did not fill");

    // Paid 1 000 + 10 of fee; received 1 200 - 12 of fee. Before fees the sale reads +200.
    expect(sell.realizedPnlEur).toBeCloseTo(200, 9);
    expect(netSaleResultEur(sell, scenario.feeRate)).toBeCloseTo(1_188 - 1_010, 9);
    // The whole position is closed: the result is the cash that came back minus the cash that went in.
    expect(netSaleResultEur(sell, scenario.feeRate)).toBeCloseTo(state.account.cashEur - scenario.startingCashEur, 9);
    expect(netSaleResultEur(buy, scenario.feeRate)).toBeNull();
  });

  it("turns a sale that gained a little before fees into the loss it is", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100.5, 100.5] }, feeRate: 0.01 });
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 10 }),
      advance(),
    ]);
    const sell = sellsOf(state)[0];
    if (!sell) throw new Error("nothing was sold");

    expect(sell.realizedPnlEur).toBeCloseTo(5, 9);
    expect(netSaleResultEur(sell, scenario.feeRate)).toBeCloseTo(5 - 10 - 10.05, 9);
  });

  it("shares the purchase fees between the sales of a position, and counts the dollar at each end", () => {
    // Two purchases at 100 $ then 110 $, the dollar at 0.90 then 0.80; sold in two halves at 120 $ and 90 $.
    const scenario = makeScenario({
      bars: { US: [100, 100, 110, 120, 90, 90] },
      quoteCcy: { US: "USD" },
      fx: [0.9, 0.9, 0.8, 0.85, 0.95, 0.95],
      feeRate: 0.0025,
    });
    const { state } = play(scenario, [
      place({ instrumentId: "US", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "US", side: "buy", type: "market", amountEur: 1_500 }),
      advance(),
      place({ instrumentId: "US", side: "sell", type: "market", qty: 12 }),
      advance(),
    ]);
    const held = state.account.positions.US?.qty ?? 0;
    expect(held).toBeGreaterThan(1);
    const closed = play(scenario, [place({ instrumentId: "US", side: "sell", type: "market", qty: held }), advance()], state).state;
    const results = sellsOf(closed).map((fill) => netSaleResultEur(fill, scenario.feeRate) ?? Number.NaN);

    expect(results).toHaveLength(2);
    expect(closed.account.positions).toEqual({});
    // Position closed: every euro that went in and came back is in the two results, fees and exchange rate included.
    expect(results.reduce((sum, value) => sum + value, 0)).toBeCloseTo(closed.account.cashEur - scenario.startingCashEur, 6);
    // And each sale carries its own share: the first sold 12 units of a position that cost 12 times its average.
    const [first] = sellsOf(closed);
    if (!first) throw new Error("nothing was sold");
    const paidForTwelve = (first.qty * first.price * first.fx - (first.realizedPnlEur ?? 0)) * 1.0025;
    expect(results[0]).toBeCloseTo(first.cashDeltaEur - paidForTwelve, 9);
  });

  it("agrees with the interface's own computation on every sale of real games, the bots' and random ones", () => {
    let sales = 0;
    let turned = 0;
    const check = (fills: readonly Fill[], feeRate: number): void => {
      for (const fill of fills) {
        const net = netSaleResultEur(fill, feeRate);
        const shown = asTheInterfaceComputesIt(fill);
        if (fill.side === "buy") {
          expect(net).toBeNull();
          expect(shown).toBeNull();
          continue;
        }
        if (net === null || shown === null) throw new Error("a sale has no result");
        sales += 1;
        expect(Math.abs(net - shown)).toBeLessThan(1e-9 * Math.max(1, Math.abs(fill.cashDeltaEur)));
        // Fees only ever take away: the result told is never above the one before fees.
        expect(net).toBeLessThanOrEqual((fill.realizedPnlEur ?? 0) + 1e-9);
        if ((fill.realizedPnlEur ?? 0) > 0 && net < 0) turned += 1;
      }
    };

    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const scenario = mixedMarket(seed, { played: 150 });
      for (const profile of BOT_PROFILE_IDS) check(runBot(scenario, profile).state.account.fills, scenario.feeRate);
    }
    for (let seed = 1; seed <= 200; seed++) {
      const rng = createRng(seed);
      const scenario = randomScenario(rng);
      let state = createSession(scenario);
      for (let step = 0; step < 120 && state.status === "active"; step++) state = play(scenario, [randomCommand(rng, scenario, state)], state).state;
      check(state.account.fills, scenario.feeRate);
    }
    // Enough sales to mean something, and some whose sign the fees changed.
    expect(sales).toBeGreaterThan(300);
    expect(turned).toBeGreaterThan(0);
  });
});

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

describe("dailyVolatilityPct", () => {
  it.each([
    { name: "no point", equity: [], expected: 0 },
    { name: "a single return", equity: [100, 110], expected: 0 },
    { name: "a flat curve", equity: [100, 100, 100, 100], expected: 0 },
    { name: "a steady growth", equity: [100, 110, 121, 133.1], expected: 0 },
    // Returns +10 % and -10 %: mean 0, sample variance 0.02.
    { name: "a rise then a fall", equity: [100, 110, 99], expected: Math.sqrt(0.02) * 100 },
    // Returns +2 %, -1 %, +2 %: mean 1 %, sample variance (0.0001 + 0.0004 + 0.0001) / 2.
    { name: "three uneven returns", equity: [100, 102, 100.98, 102.9996], expected: Math.sqrt(0.0003) * 100 },
  ])("measures $name", ({ equity, expected }) => {
    expect(dailyVolatilityPct(equity)).toBeCloseTo(expected, 9);
  });

  it("skips a return that has no base to be measured from", () => {
    expect(dailyVolatilityPct([0, 100, 110, 99])).toBeCloseTo(Math.sqrt(0.02) * 100, 9);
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
