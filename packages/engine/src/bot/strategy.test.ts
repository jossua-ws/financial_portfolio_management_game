import { describe, expect, it } from "vitest";
import { createSession } from "../session.ts";
import { mixedMarket, truncateScenario } from "../testing/market.ts";
import { advance, bar, deepFreeze, makeScenario, place, play } from "../testing/scenario.ts";
import type { SessionState } from "../types.ts";
import type { BotProfile } from "./profiles.ts";
import { BOT_PROFILES, BOT_PROFILE_IDS } from "./profiles.ts";
import { createBotRun, runBot, stepBot } from "./run.ts";
import { MIN_ENTRY_WEIGHT, TRAIL_STEP_ATR, decideDay, entryConfidence, readMarket } from "./strategy.ts";

/**
 * A profile with look-backs short enough to check every number by hand.
 * On the closes 100, 102, 100, 102, 104 (flat bars) it reads, after the last one:
 * fast average (2) = 103, slow average (3) = 102, RSI (2) = 87.5, ATR (2) = 2.
 */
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

/** The game is on the last warm-up day: day 4, nothing played yet. */
const risingScenario = (extra: Parameters<typeof makeScenario>[0] = { bars: {} }) =>
  makeScenario({ ...extra, bars: { X: [...RISING, 106, 108], ...extra.bars }, startIndex: 5 });

describe("readMarket", () => {
  it("reads the indicators on the bars up to the day, and nothing later", () => {
    const scenario = risingScenario();
    expect(readMarket(scenario, TINY, "X", 4)).toEqual({
      instrumentId: "X",
      barDay: 4,
      barCount: 5,
      close: 104,
      fastMa: 103,
      slowMa: 102,
      rsi: 87.5,
      atr: 2,
      trend: "up",
      barsSinceLastSale: null,
      priorHighClose: null,
    });
    expect(readMarket(scenario, TINY, "X", 4)).toEqual(readMarket(truncateScenario(scenario, 4), TINY, "X", 4));
  });

  it("reads no trend at all on a market that does not move, whatever the price", () => {
    // Flat closes inside a daily range, so that the ATR is not zero. A rolling sum, or two plain sums of
    // 20 and 50 equal values, differ by a rounding error at most of these prices: the trend would read "up".
    for (const price of [0.1, 0.3, 1.1, 2.675, 33.33, 4_321.07]) {
      const flatMarket = makeScenario({ bars: { X: Array.from({ length: 300 }, () => bar(price, price * 1.02, price * 0.98, price)) }, startIndex: 251 });
      for (const id of BOT_PROFILE_IDS) {
        for (let day = 60; day < 300; day += 7) {
          expect(readMarket(flatMarket, BOT_PROFILES[id], "X", day)).toMatchObject({ fastMa: price, slowMa: price, trend: "down" });
        }
        expect(runBot(flatMarket, id).cards).toEqual([]);
      }
    }
  });

  it("leaves an indicator null while its history is too short", () => {
    const scenario = risingScenario();
    expect(readMarket(scenario, TINY, "X", 1)).toMatchObject({ barCount: 2, fastMa: 101, slowMa: null, rsi: null, atr: null, trend: "unknown" });
  });

  it("calls the trend down when the fast average is at or below the slow one", () => {
    const falling = makeScenario({ bars: { X: [104, 102, 100, 98, 96] } });
    expect(readMarket(falling, TINY, "X", 4)?.trend).toBe("down");
    const flat = makeScenario({ bars: { X: [100, 100, 100, 100] } });
    expect(readMarket(flat, TINY, "X", 3)).toMatchObject({ fastMa: 100, slowMa: 100, trend: "down" });
  });

  it("uses the latest bar when the market is closed on the day, and is null before the first bar", () => {
    const scenario = makeScenario({ bars: { X: [null, ...RISING, null] } });
    expect(readMarket(scenario, TINY, "X", 6)).toMatchObject({ barDay: 5, close: 104, barCount: 5 });
    expect(readMarket(scenario, TINY, "X", 0)).toBeNull();
    expect(readMarket(scenario, TINY, "NOPE", 3)).toBeNull();
  });
});

describe("entry", () => {
  it("buys on the trend it finds, with a stop under the price and a size that risks a fixed share of the equity", () => {
    const scenario = risingScenario();
    const decisions = decideDay(scenario, TINY, createSession(scenario));

    // Stop: 104 - 2 ATR = 100. Risk: 2 % of 10 000 = 200 over a 4 fall, hence 50 units, 5 200.
    expect(decisions).toEqual([
      {
        card: {
          kind: "decision",
          importance: "major",
          day: 4,
          instrumentId: "X",
          action: "buy",
          size: { amountEur: 5_200, qty: 50, weightPct: expect.closeTo(52, 9), riskEur: 200, limitedBy: "risk" },
          referencePrice: 104,
          stopLoss: 100,
          takeProfit: null,
          invalidation: [
            { code: "price_below_stop", level: 100 },
            { code: "trend_reversal", level: 102 },
          ],
          confidence: 0.49,
          reasons: [
            { rule: "trend", indicator: "sma_fast", period: 2, value: 103, threshold: 102, against: "sma_slow", againstPeriod: 3, verdict: "favorable" },
            { rule: "momentum", indicator: "close", period: null, value: 104, threshold: 103, against: "sma_fast", againstPeriod: 2, verdict: "favorable" },
            { rule: "rsi_filter", indicator: "rsi", period: 2, value: 87.5, threshold: 90, against: "parameter", againstPeriod: null, verdict: "favorable" },
            { rule: "trend_strength", indicator: "ma_gap_atr", period: null, value: 0.5, threshold: null, against: null, againstPeriod: null, verdict: "neutral" },
            { rule: "volatility", indicator: "atr", period: 2, value: 2, threshold: null, against: null, againstPeriod: null, verdict: "neutral" },
          ],
          outcome: null,
        },
        commands: [{ type: "place", order: { instrumentId: "X", side: "buy", type: "market", amountEur: 5_200, stopLoss: 100 } }],
      },
    ]);
  });

  it("adds a take-profit when the profile has one", () => {
    const scenario = risingScenario();
    const [decision] = decideDay(scenario, { ...TINY, takeProfitAtrMultiple: 3 }, createSession(scenario));
    expect(decision?.card.takeProfit).toBe(110);
    expect(decision?.commands).toEqual([
      { type: "place", order: { instrumentId: "X", side: "buy", type: "market", amountEur: 5_200, stopLoss: 100, takeProfit: 110 } },
    ]);
  });

  it.each([
    { name: "the trend is down", closes: [104, 102, 100, 98, 96], profile: TINY },
    // Fast 107, slow 104.67, but the close fell back to 104.
    { name: "the close is under the fast average", closes: [100, 100, 100, 110, 104], profile: TINY },
    { name: "the RSI is at or above the ceiling", closes: RISING, profile: { ...TINY, rsiMax: 87.5 } },
    { name: "the stop would be at or under zero", closes: RISING, profile: { ...TINY, stopAtrMultiple: 52 } },
  ])("stays out when $name", ({ closes, profile }) => {
    const scenario = makeScenario({ bars: { X: [...closes, 100] }, startIndex: 5 });
    expect(decideDay(scenario, profile, createSession(scenario))).toEqual([]);
  });

  it("stays out while the history is too short for its indicators", () => {
    const scenario = makeScenario({ bars: { X: [100, 102, 104, 106] }, startIndex: 2 });
    expect(decideDay(scenario, TINY, createSession(scenario))).toEqual([]);
  });

  it("caps the size by the maximum weight of a position", () => {
    const scenario = risingScenario();
    const [decision] = decideDay(scenario, { ...TINY, maxPositionWeight: 0.3 }, createSession(scenario));
    expect(decision?.card.size).toMatchObject({ amountEur: 3_000, limitedBy: "weight" });
    expect(decision?.card.size.riskEur).toBeCloseTo((3_000 / 104) * 4, 9);
  });

  it("caps the size by the cash left above the reserve", () => {
    const scenario = risingScenario();
    const [decision] = decideDay(scenario, { ...TINY, cashReserve: 0.6 }, createSession(scenario));
    expect(decision?.card.size).toMatchObject({ amountEur: 4_000, limitedBy: "cash" });
  });

  it("passes when the cash left would make a position too small to be worth it", () => {
    const scenario = risingScenario();
    const justEnough = 1 - MIN_ENTRY_WEIGHT;
    expect(decideDay(scenario, { ...TINY, cashReserve: justEnough }, createSession(scenario))).toHaveLength(1);
    expect(decideDay(scenario, { ...TINY, cashReserve: justEnough + 0.001 }, createSession(scenario))).toEqual([]);
  });

  it("orders whole cents", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106] }, startIndex: 5, startingCashEur: 3_333.33 });
    const [decision] = decideDay(scenario, TINY, createSession(scenario));
    // 2 % of 3 333.33 over a 4 fall at 104: 1 733.3316, rounded down.
    expect(decision?.card.size.amountEur).toBe(1_733.33);
  });

  it("estimates the quantity and the risk in euros for an instrument quoted in dollars, fees set aside", () => {
    const scenario = risingScenario({ bars: {}, quoteCcy: { X: "USD" }, fx: 0.5, feeRate: 0.04 });
    const [decision] = decideDay(scenario, TINY, createSession(scenario));
    // 5 200 EUR, of which 200 of fees: 5 000 EUR buy 10 000 USD, 96.15 units at 104.
    expect(decision?.card.size.amountEur).toBe(5_200);
    expect(decision?.card.size.qty).toBeCloseTo(5_000 / 52, 9);
    expect(decision?.card.size.riskEur).toBeCloseTo((5_000 / 52) * 4 * 0.5, 9);
  });

  it("serves the strongest trend first when the cash is short", () => {
    // Y: fast 103, slow 102, ATR 1.75, RSI 92.86. Its averages are 0.57 ATR apart, against 0.5 for X.
    const scenario = makeScenario({ bars: { X: [...RISING, 106], Y: [100, 101, 100, 102, 104, 106] }, startIndex: 5 });
    const decisions = decideDay(scenario, { ...TINY, rsiMax: 95 }, createSession(scenario));
    expect(decisions.map((decision) => [decision.card.instrumentId, decision.card.size.amountEur, decision.card.size.limitedBy])).toEqual([
      // 200 of risk over a 3.5 fall at 104: 5 942.85. Then 10 000 - 5 942.85 - 1 000 of reserve are left for X.
      ["Y", 5_942.85, "risk"],
      ["X", 3_057.15, "cash"],
    ]);
  });

  it("keeps the scenario order between equal trends", () => {
    const scenario = makeScenario({ bars: { B: [...RISING, 106], A: [...RISING, 106] }, startIndex: 5 });
    const decisions = decideDay(scenario, TINY, createSession(scenario));
    expect(decisions.map((decision) => decision.card.instrumentId)).toEqual(["B", "A"]);
  });

  it("does not buy again while its purchase is waiting to fill", () => {
    const scenario = risingScenario();
    const [decision] = decideDay(scenario, TINY, createSession(scenario));
    const { state } = play(scenario, decision?.commands ?? []);
    expect(state.account.orders).toHaveLength(1);
    expect(decideDay(scenario, TINY, state)).toEqual([]);
  });

  it("counts the purchases still waiting as cash already spent", () => {
    const scenario = makeScenario({ bars: { X: [...RISING, 106], Y: [100, 101, 100, 102, 104, 106] }, startIndex: 5 });
    // Someone already ordered 8 500 of X: only 500 are left above the reserve, 5 % of the equity.
    const { state } = play(scenario, [place({ instrumentId: "X", side: "buy", type: "market", amountEur: 8_500 })]);
    const decisions = decideDay(scenario, { ...TINY, rsiMax: 95 }, state);
    expect(decisions.map((decision) => [decision.card.instrumentId, decision.card.size.amountEur])).toEqual([["Y", 500]]);
  });
});

describe("the instruments examined", () => {
  const scenario = makeScenario({ bars: { X: [...RISING, null, 106, 108] }, startIndex: 1 });

  it("skips an instrument on a day its market is closed", () => {
    const onItsBar = play(scenario, [advance(4)]).state;
    const closedToday = play(scenario, [advance(5)]).state;
    expect([onItsBar.day, closedToday.day]).toEqual([4, 5]);
    expect(decideDay(scenario, TINY, onItsBar)).toHaveLength(1);
    expect(decideDay(scenario, TINY, closedToday)).toEqual([]);
  });

  it("examines every instrument on the first decision of the game, on its latest bar", () => {
    const startsOnClosedDay = { ...scenario, startIndex: 6 };
    const state = createSession(startsOnClosedDay);
    expect(state.day).toBe(5);
    expect(decideDay(startsOnClosedDay, TINY, state).map((decision) => [decision.card.day, decision.card.referencePrice])).toEqual([[5, 104]]);
  });
});

describe("exit", () => {
  // A wide stop that stays put, so that only the trend can end the position.
  const PATIENT: BotProfile = { ...TINY, stopAtrMultiple: 10, trailingStop: false, rsiMax: 101 };
  const scenario = makeScenario({ bars: { X: [...RISING, 106, 104, 101, 100, 104, 108, 112, 116] }, startIndex: 5 });

  /** Buys 10 units at 106 on day 5, with a stop at 84. */
  const holding = (days: number): SessionState =>
    play(scenario, [place({ instrumentId: "X", side: "buy", type: "market", qty: 10, stopLoss: 84 }), advance(days)]).state;

  it("holds while the fast average is above the slow one", () => {
    // Day 6: fast 105, slow 104.67.
    expect(decideDay(scenario, PATIENT, holding(2))).toEqual([]);
  });

  it("sells the whole position at the market when the fast average falls under the slow one", () => {
    // Day 7: fast (104 + 101) / 2 = 102.5, slow (106 + 104 + 101) / 3 = 103.67.
    const decisions = decideDay(scenario, PATIENT, holding(3));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.commands).toEqual([{ type: "place", order: { instrumentId: "X", side: "sell", type: "market", qty: 10 } }]);
    expect(decisions[0]?.card).toMatchObject({
      kind: "decision",
      importance: "major",
      day: 7,
      action: "sell",
      size: { amountEur: 1_010, qty: 10, riskEur: null, limitedBy: null },
      referencePrice: 101,
      stopLoss: 84,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      outcome: null,
    });
    expect(decisions[0]?.card.size.weightPct).toBeCloseTo((1_010 / 9_950) * 100, 9);
    expect(decisions[0]?.card.reasons).toEqual([
      { rule: "trend", indicator: "sma_fast", period: 2, value: 102.5, threshold: expect.closeTo(311 / 3, 9), against: "sma_slow", againstPeriod: 3, verdict: "unfavorable" },
      { rule: "position_result", indicator: "close", period: null, value: 101, threshold: 106, against: "entry_price", againstPeriod: null, verdict: "unfavorable" },
    ]);
  });

  it("reports on the card the stop-loss and the take-profit that stay in force until the sale fills", () => {
    const state = play(scenario, [place({ instrumentId: "X", side: "buy", type: "market", qty: 10, stopLoss: 84, takeProfit: 130 }), advance(3)]).state;
    expect(state.account.orders.filter((order) => order.status === "open").map((order) => [order.type, order.stopPrice ?? order.limitPrice])).toEqual([
      ["stop", 84],
      ["limit", 130],
    ]);
    const [decision] = decideDay(scenario, PATIENT, state);
    expect(decision?.card).toMatchObject({ action: "sell", stopLoss: 84, takeProfit: 130 });
    // The sale is all the card orders: the bracket is left where it is.
    expect(decision?.commands).toEqual([{ type: "place", order: { instrumentId: "X", side: "sell", type: "market", qty: 10 } }]);
  });

  it("does not sell twice while its sale is waiting to fill", () => {
    const state = holding(3);
    const [decision] = decideDay(scenario, PATIENT, state);
    const after = play(scenario, decision?.commands ?? [], state).state;
    expect(decideDay(scenario, PATIENT, after)).toEqual([]);
  });

  it("waits for the cooldown before buying back what it sold", () => {
    // Sold at the open of day 8. Day 9: trend up again (fast 102, slow 101.67, close 104), one bar since the sale.
    const sold = (days: number): SessionState => {
      const state = holding(3);
      const [decision] = decideDay(scenario, PATIENT, state);
      return play(scenario, [...(decision?.commands ?? []), advance(days)], state).state;
    };
    expect(sold(1).account.positions).toEqual({});
    expect(readMarket(scenario, PATIENT, "X", 9, sold(2).account)).toMatchObject({ trend: "up", barsSinceLastSale: 1 });
    expect(decideDay(scenario, PATIENT, sold(2))).toEqual([]);
    expect(readMarket(scenario, PATIENT, "X", 10, sold(3).account)).toMatchObject({ barsSinceLastSale: 2 });
    expect(decideDay(scenario, PATIENT, sold(3)).map((decision) => decision.card.action)).toEqual(["buy"]);
    expect(decideDay(scenario, { ...PATIENT, cooldownBars: 3 }, sold(3))).toEqual([]);
  });
});

describe("trailing stop", () => {
  const scenario = makeScenario({ bars: { X: [...RISING, 106, 108, 107, 112, 100] }, startIndex: 5 });

  /** Buys 10 units at 106 on day 5 with a stop at `stop`, then goes on to `day`. */
  const holding = (day: number, stop: number | null = 100): SessionState => {
    const order = { instrumentId: "X", side: "buy", type: "market", qty: 10 } as const;
    return play(scenario, [place(stop === null ? order : { ...order, stopLoss: stop }), advance(day - 4)]).state;
  };

  it("raises the stop to the same distance under the new close, new stop first", () => {
    // Day 5: close 106, ATR 2, target 102: one ATR above the stop at 100.
    const decisions = decideDay(scenario, TINY, holding(5));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]?.commands).toEqual([
      { type: "place", order: { instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 102 } },
      { type: "cancel", orderId: "o2" },
    ]);
    expect(decisions[0]?.card).toMatchObject({
      kind: "decision",
      importance: "minor",
      day: 5,
      action: "move_stop",
      size: { amountEur: 1_060, qty: 10, riskEur: 40, limitedBy: null },
      referencePrice: 106,
      stopLoss: 102,
      takeProfit: null,
      invalidation: [{ code: "price_below_stop", level: 102 }],
      confidence: null,
    });
    expect(decisions[0]?.card.reasons).toEqual([
      { rule: "trailing_stop", indicator: "stop", period: null, value: 102, threshold: 100, against: "stop", againstPeriod: null, verdict: "favorable" },
      { rule: "position_result", indicator: "close", period: null, value: 106, threshold: 106, against: "entry_price", againstPeriod: null, verdict: "favorable" },
      { rule: "volatility", indicator: "atr", period: 2, value: 2, threshold: null, against: null, againstPeriod: null, verdict: "neutral" },
    ]);
  });

  it("leaves the stop alone until it can be raised by a whole step", () => {
    // Day 5 with a stop already at 100.5: the target 102 is less than one ATR (2) above it.
    expect(TRAIL_STEP_ATR).toBe(1);
    expect(decideDay(scenario, TINY, holding(5, 100.5))).toEqual([]);
    expect(decideDay(scenario, TINY, holding(5, 100))).toHaveLength(1);
  });

  it("never lowers the stop", () => {
    // Day 7: close 107 after 108, ATR 1.5, target 104, under a stop already at 105.
    const state = holding(7, 105);
    expect(readMarket(scenario, TINY, "X", 7)).toMatchObject({ close: 107, atr: 1.5, trend: "up" });
    expect(decideDay(scenario, TINY, state)).toEqual([]);
  });

  it("does not trail when the profile keeps its stop where it is", () => {
    expect(decideDay(scenario, { ...TINY, trailingStop: false }, holding(5))).toEqual([]);
  });

  describe("on a market that calms down", () => {
    // Bought at 106 on day 5 with a stop at 100. The close then slips to 105.9 while the ATR halves,
    // and makes a new high at 106.5 the day after.
    const calming = makeScenario({ bars: { X: [...RISING, 106, 105.9, 106.5, 106.5, 106.5] }, startIndex: 5 });
    const held = (day: number): SessionState =>
      play(calming, [place({ instrumentId: "X", side: "buy", type: "market", qty: 10, stopLoss: 100 }), advance(day - 4)]).state;

    it("knows the highest close the position has seen, starting with the close it was bought on", () => {
      expect(readMarket(calming, TINY, "X", 5, held(5).account)).toMatchObject({ close: 106, priorHighClose: 104 });
      expect(readMarket(calming, TINY, "X", 6, held(6).account)).toMatchObject({ close: 105.9, priorHighClose: 106 });
      expect(readMarket(calming, TINY, "X", 7, held(7).account)).toMatchObject({ close: 106.5, priorHighClose: 106 });
      expect(readMarket(calming, TINY, "X", 8, held(8).account)).toMatchObject({ close: 106.5, priorHighClose: 106.5 });
      // Nothing held: nothing to follow.
      expect(readMarket(calming, TINY, "X", 6)?.priorHighClose).toBeNull();
      expect(readMarket(calming, TINY, "X", 6, createSession(calming).account)?.priorHighClose).toBeNull();
    });

    it("does not raise the stop on a day the price fell, however small the ATR has become", () => {
      // Day 6: ATR 1.05, so 105.9 - 2 ATR = 103.8, more than one ATR above the stop at 100. But the close fell.
      const read = readMarket(calming, TINY, "X", 6, held(6).account);
      expect(read).toMatchObject({ close: 105.9, trend: "up" });
      expect(read?.atr).toBeCloseTo(1.05, 9);
      expect(decideDay(calming, TINY, held(6))).toEqual([]);
    });

    it("raises it on the next close above every close seen so far", () => {
      // Day 7: 106.5 is above 106. ATR 0.825: the stop goes to 106.5 - 1.65.
      const decisions = decideDay(calming, TINY, held(7));
      expect(decisions.map((decision) => decision.card.action)).toEqual(["move_stop"]);
      expect(decisions[0]?.card.stopLoss).toBeCloseTo(104.85, 9);
      // Day 8: the same close again is not a new high, although the target (105.675) is far above the stop.
      expect(held(8).status).toBe("active");
      expect(readMarket(calming, TINY, "X", 8, held(8).account)).toMatchObject({ trend: "up", priorHighClose: 106.5 });
      expect(decideDay(calming, TINY, held(8))).toEqual([]);
    });
  });

  it("puts a stop back on a position that has none, whatever the profile", () => {
    for (const profile of [TINY, { ...TINY, trailingStop: false }]) {
      const decisions = decideDay(scenario, profile, holding(5, null));
      expect(decisions.map((decision) => decision.commands)).toEqual([
        [{ type: "place", order: { instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 102 } }],
      ]);
      expect(decisions[0]?.card.reasons.map((reason) => reason.rule)).toEqual(["position_result", "volatility"]);
    }
  });

  it("reports the take-profit still in place on the card", () => {
    const state = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10, stopLoss: 100, takeProfit: 130 }),
      advance(1),
    ]).state;
    expect(decideDay(scenario, TINY, state)[0]?.card).toMatchObject({ action: "move_stop", stopLoss: 102, takeProfit: 130 });
  });
});

describe("decideDay", () => {
  it("decides nothing on a finished game or before the first bar of the calendar", () => {
    const scenario = risingScenario();
    const finished = play(scenario, [advance(10)]).state;
    expect(finished.status).toBe("finished");
    expect(decideDay(scenario, TINY, finished)).toEqual([]);
    const noWarmup = makeScenario({ bars: { X: RISING }, startIndex: 0 });
    expect(decideDay(noWarmup, TINY, createSession(noWarmup))).toEqual([]);
  });

  it("lists exits first, then stop moves, then purchases", () => {
    // SELL turns down while it is held, TRAIL rises under a stop, BUY is free and rising.
    const scenario = makeScenario({
      bars: {
        BUY: [100, 100, 102, 100, 102, 104, 106],
        TRAIL: [100, 102, 100, 102, 104, 106, 108],
        SELL: [100, 102, 100, 102, 104, 100, 96],
      },
      startIndex: 5,
    });
    const { state } = play(scenario, [
      place({ instrumentId: "TRAIL", side: "buy", type: "market", qty: 10, stopLoss: 100 }),
      place({ instrumentId: "SELL", side: "buy", type: "market", qty: 10, stopLoss: 50 }),
      advance(1),
    ]);
    const decisions = decideDay(scenario, TINY, state);
    expect(decisions.map((decision) => [decision.card.action, decision.card.instrumentId])).toEqual([
      ["sell", "SELL"],
      ["move_stop", "TRAIL"],
      ["buy", "BUY"],
    ]);
  });

  it("does not mutate its inputs", () => {
    const scenario = deepFreeze(mixedMarket(3));
    const state = deepFreeze(play(scenario, [advance(5)]).state);
    expect(() => decideDay(scenario, BOT_PROFILES.aggressive, state)).not.toThrow();
  });

  it("reads nothing after the day it decides on, with or without positions", () => {
    const seen = { days: 0, holding: 0, sell: 0, move_stop: 0, buy: 0 };
    for (const seed of [11, 12]) {
      const scenario = mixedMarket(seed);
      for (const id of BOT_PROFILE_IDS) {
        // The bot's own game, day after day: accounts with positions, stops in place and sales on their way,
        // which is where the exit and the trailing rules read the market.
        let run = createBotRun(scenario, id);
        while (run.state.status === "active") {
          const { state } = run;
          const decisions = decideDay(scenario, BOT_PROFILES[id], state);
          expect(decideDay(truncateScenario(scenario, state.day), BOT_PROFILES[id], state)).toEqual(decisions);
          seen.days++;
          if (Object.keys(state.account.positions).length > 0) seen.holding++;
          for (const { card } of decisions) {
            if (card.action === "sell" || card.action === "move_stop" || card.action === "buy") seen[card.action]++;
          }
          run = stepBot(scenario, run).run;
        }
      }
    }
    // Every kind of decision was compared, most of them on days the bot held something.
    expect(seen.holding).toBeGreaterThan(seen.days / 2);
    expect(seen.sell).toBeGreaterThan(0);
    expect(seen.move_stop).toBeGreaterThan(0);
    expect(seen.buy).toBeGreaterThan(0);
  });
});

describe("entryConfidence", () => {
  it("starts at 0.4 and adds up to 0.3 for the trend and 0.3 for the room under the RSI ceiling", () => {
    // Averages 1 ATR apart: half of a strong trend. RSI 70 with a ceiling at 90: half of the room above 50.
    expect(entryConfidence(TINY, 102, 100, 2, 70)).toBe(0.7);
    expect(entryConfidence(TINY, 110, 100, 2, 40)).toBe(1);
    expect(entryConfidence(TINY, 100.0001, 100, 2, 89.999)).toBe(0.4);
  });
});
