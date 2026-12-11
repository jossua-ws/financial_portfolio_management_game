import { describe, expect, it } from "vitest";
import { runBuyAndHold } from "./benchmark.ts";
import { BOT_PROFILE_IDS } from "./bot/profiles.ts";
import { runBot } from "./bot/run.ts";
import type { Finding, FindingCode } from "./detectors.ts";
import { DETECTOR_THRESHOLDS, FINDING_EVIDENCE_KEYS, FINDING_POLARITY, detectFindings, topFindings } from "./detectors.ts";
import { applyCommand, createSession } from "./session.ts";
import { mixedMarket, truncateScenario } from "./testing/market.ts";
import { exposureStats, positionTimeline } from "./timeline.ts";
import { advance, cancel, createRng, deepFreeze, makeScenario, place, play, randomCommand } from "./testing/scenario.ts";
import type { Command, OrderRequest, Scenario, SessionState } from "./types.ts";

/** Twenty bars of warm-up, so that the 14-bar indicators exist on the first day of the game (day 20). */
const WARMUP = 20;
const flat = (count: number, price: number): number[] => Array.from({ length: count }, () => price);
/** 100, 102, 100, 102... ends on 102. Its ATR is 2 and its RSI stays around 50. */
const zigzag = (count: number): number[] => Array.from({ length: count }, (_, index) => (index % 2 === 0 ? 100 : 102));
/** 100, 101, 102... Its RSI is 100. */
const ramp = (count: number): number[] => Array.from({ length: count }, (_, index) => 100 + index);

const game = (bars: Record<string, number[]>, extra: { feeRate?: number } = {}): Scenario =>
  makeScenario({ bars, startIndex: WARMUP, ...extra });

const buy = (instrumentId: string, size: { qty: number } | { amountEur: number }, extra: Partial<OrderRequest> = {}): Command =>
  place({ instrumentId, side: "buy", type: "market", ...size, ...extra });
const sell = (instrumentId: string, qty: number): Command => place({ instrumentId, side: "sell", type: "market", qty });
const TO_THE_END = advance(1_000);

const codesOf = (findings: readonly Finding[]): FindingCode[] => findings.map((finding) => finding.code);
const only = (findings: readonly Finding[], code: FindingCode): Finding | undefined => findings.find((finding) => finding.code === code);
const detect = (scenario: Scenario, commands: readonly Command[]): Finding[] => detectFindings(scenario, play(scenario, commands).state);

describe("a quiet game", () => {
  it("has no finding when nothing was traded", () => {
    const scenario = game({ X: [...flat(WARMUP, 100), 90, 80, 70] });
    expect(detectFindings(scenario, createSession(scenario))).toEqual([]);
    expect(detect(scenario, [TO_THE_END])).toEqual([]);
    // An order that never filled is not a trade either.
    expect(detect(scenario, [place({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 10 }), TO_THE_END])).toEqual([]);
  });

  it("does not judge a position that was only just opened", () => {
    const scenario = game({ X: [...flat(WARMUP, 100), ...flat(10, 100)] });
    // Bought on day 20; on day 22 the player still has a day left to place a stop.
    expect(detect(scenario, [buy("X", { qty: 10 }), advance(3)])).toEqual([]);
    expect(codesOf(detect(scenario, [buy("X", { qty: 10 }), advance(5)]))).toEqual(["no_stop_loss"]);
  });
});

describe("no_stop_loss and protected_positions", () => {
  // Bought at 102 on day 20, then a slide to 80. ATR 2: the reference stop is at 96, touched on day 23 at 95.
  const sliding = game({ X: [...zigzag(WARMUP), 102, 100, 97, 95, 90, 85, 80] });

  it("reports a position left without a stop, with what a stop would have saved", () => {
    expect(detect(sliding, [buy("X", { qty: 10 }), TO_THE_END])).toEqual([
      {
        code: "no_stop_loss",
        polarity: "negative",
        severity: "high",
        instrumentId: "X",
        day: 20,
        // The reference stop is 3 ATR under the purchase: 6 under 102.
        evidence: { positions: 1, unprotected: 1, worstAdversePct: expect.closeTo((1 - 80 / 102) * 100, 9), referenceStopPct: expect.closeTo((6 / 102) * 100, 9) },
        // Out at 95 instead of holding down to 80, on 10 units.
        amountEur: 150,
        score: 301.5,
      },
    ]);
  });

  it("praises a position that carried its stop, and the loss the stop cut short", () => {
    const findings = detect(sliding, [buy("X", { qty: 10 }, { stopLoss: 96 }), TO_THE_END]);
    expect(findings).toEqual([
      {
        code: "protected_positions",
        polarity: "positive",
        severity: "high",
        instrumentId: null,
        day: null,
        evidence: { positions: 1, protected: 1, stopsTriggered: 1 },
        amountEur: null,
        score: 300,
      },
      {
        code: "cut_loss_early",
        polarity: "positive",
        severity: "medium",
        instrumentId: "X",
        day: 23,
        // Sold at 95 for a loss of 70 on 1 020; the price then went to 80.
        evidence: { count: 1, lossPct: expect.closeTo((70 / 1_020) * 100, 9), fallAfterPct: expect.closeTo((1 - 80 / 95) * 100, 9) },
        amountEur: 150,
        score: 201.5,
      },
    ]);
  });

  it("grades the missing stop by how far the position fell", () => {
    const severityAfter = (closes: number[]): string | undefined =>
      only(detect(game({ X: [...flat(WARMUP, 100), 100, ...closes] }), [buy("X", { qty: 10 }), TO_THE_END]), "no_stop_loss")?.severity;
    expect(severityAfter([99, 98, 97, 96, 95, 94])).toBe("low");
    expect(severityAfter([99, 98, 97, 96, 95, 93])).toBe("medium");
    expect(severityAfter([99, 98, 97, 96, 95, 86])).toBe("medium");
    expect(severityAfter([99, 98, 97, 96, 95, 85])).toBe("high");
  });

  const calm = game({ X: [...flat(WARMUP, 100), ...flat(12, 100)] });
  const stopOrder = place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 90 });

  it("accepts a stop placed within the grace period, not later", () => {
    expect(DETECTOR_THRESHOLDS.stopGraceDays).toBe(3);
    // Bought on day 20: a stop placed after the close of day 23 is in time, after day 24 it is late.
    const inTime = detect(calm, [buy("X", { qty: 10 }), advance(4), stopOrder, TO_THE_END]);
    expect(codesOf(inTime)).toEqual(["protected_positions"]);
    expect(only(inTime, "protected_positions")).toMatchObject({ severity: "medium", evidence: { positions: 1, protected: 1, stopsTriggered: 0 } });
    const late = detect(calm, [buy("X", { qty: 10 }), advance(5), stopOrder, TO_THE_END]);
    expect(codesOf(late)).toEqual(["no_stop_loss"]);
    expect(only(late, "no_stop_loss")).toMatchObject({ severity: "low", amountEur: null, score: 100, evidence: { worstAdversePct: 0 } });
  });

  it("does not count a stop the player took off again", () => {
    const removed = detect(calm, [buy("X", { qty: 10 }, { stopLoss: 90 }), advance(2), cancel("o2"), TO_THE_END]);
    expect(codesOf(removed)).toEqual(["no_stop_loss"]);
    // Moving a stop is not removing it.
    const moved = detect(calm, [buy("X", { qty: 10 }, { stopLoss: 90 }), advance(2), cancel("o2"), place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 95 }), TO_THE_END]);
    expect(codesOf(moved)).toEqual(["protected_positions"]);
  });

  it("needs half of the positions unprotected to complain, and all of them protected to praise", () => {
    const three = game({ A: [...flat(WARMUP, 100), ...flat(12, 100)], B: [...flat(WARMUP, 100), ...flat(12, 100)], C: [...flat(WARMUP, 100), ...flat(12, 100)] });
    const stops = (protectedCount: number): Finding[] =>
      detect(three, [
        ...["A", "B", "C"].map((id, index) => buy(id, { qty: 10 }, index < protectedCount ? { stopLoss: 90 } : {})),
        TO_THE_END,
      ]).filter((finding) => finding.code === "no_stop_loss" || finding.code === "protected_positions");
    expect(stops(0).map((finding) => [finding.code, finding.evidence.unprotected])).toEqual([["no_stop_loss", 3]]);
    expect(stops(1).map((finding) => [finding.code, finding.evidence.unprotected])).toEqual([["no_stop_loss", 2]]);
    expect(stops(2)).toEqual([]);
    expect(stops(3).map((finding) => [finding.code, finding.evidence.protected])).toEqual([["protected_positions", 3]]);
  });

  it("estimates nothing when the price never moved before the purchase", () => {
    // ATR 0: there is no sensible place for the reference stop.
    const scenario = game({ X: [...flat(WARMUP, 100), 100, 90, 80, 70, 60] });
    expect(only(detect(scenario, [buy("X", { qty: 10 }), TO_THE_END]), "no_stop_loss")).toMatchObject({ severity: "high", amountEur: null, score: 300 });
  });

  it("counts what was really sold after the reference stop would have fired", () => {
    // The stop at 96 would have sold 10 units at 95 on day 23. The player sold 4 at 90 and kept 6, worth 80.
    const findings = detect(sliding, [buy("X", { qty: 10 }), advance(4), sell("X", 4), TO_THE_END]);
    expect(only(findings, "no_stop_loss")?.amountEur).toBeCloseTo(950 - (4 * 90 + 6 * 80), 9);
  });

  it("names the position that fell the furthest, with that position's own fall", () => {
    // A: bought at 102, reference stop at 96, sold at 95 by it instead of ending at 90: 50 saved. Its deepest close is 90, 11.8 % down.
    // B: bought at 100 after a flat history (no reference stop, no saving), ends at 70: 30 % down.
    const scenario = game({
      A: [...zigzag(WARMUP), 102, 100, 95, 90, 90, 90, 90, 90],
      B: [...flat(WARMUP, 100), 100, 95, 90, 85, 80, 75, 70, 70],
    });
    expect(only(detect(scenario, [buy("A", { qty: 10 }), buy("B", { qty: 10 }), TO_THE_END]), "no_stop_loss")).toEqual({
      code: "no_stop_loss",
      polarity: "negative",
      severity: "high",
      // The 30 % are B's: the finding must not put them under A's name because A has the saving.
      instrumentId: "B",
      day: 20,
      // B has no reference stop of its own (its price never moved before the purchase): none is told for it.
      evidence: { positions: 2, unprotected: 2, worstAdversePct: expect.closeTo(30, 9), referenceStopPct: 0 },
      amountEur: 50,
      score: 300.5,
    });
    // Bought two days later, B is still the one named, on its own day.
    const later = detect(scenario, [buy("A", { qty: 10 }), advance(3), buy("B", { qty: 10 }), TO_THE_END]);
    expect(only(later, "no_stop_loss")).toMatchObject({ instrumentId: "B", day: 23, evidence: { worstAdversePct: expect.closeTo((1 - 70 / 85) * 100, 9) } });
  });

  it("says where the reference stop of the position it names sits, and nothing when that position has none", () => {
    // Bought at 102 after a zigzag of ATR 2: the reference stop is 6 under the purchase, whatever the other position.
    const scenario = game({ A: [...zigzag(WARMUP), 102, 100, 97, 95, 90, 85, 80], B: [...flat(WARMUP, 100), 100, 99, 98, 97, 96, 95, 95] });
    const finding = only(detect(scenario, [buy("A", { qty: 10 }), buy("B", { qty: 10 }), TO_THE_END]), "no_stop_loss");
    expect(finding).toMatchObject({ instrumentId: "A", evidence: { unprotected: 2, referenceStopPct: expect.closeTo((6 / 102) * 100, 9) } });
    // A purchase at 51 after the same zigzag (bars around 100): three ATRs are still 6, a larger share of a lower price.
    const lower = game({ A: [...zigzag(WARMUP), 51, 50, 48, 45, 44, 43, 42] });
    expect(only(detect(lower, [buy("A", { qty: 10 }), TO_THE_END]), "no_stop_loss")?.evidence.referenceStopPct).toBeGreaterThan(10);
  });

  it("sets the stops that would have cost against the ones that would have helped", () => {
    const helped = [...zigzag(WARMUP), 102, 100, 97, 95, 90, 85, 80];
    // On both, the reference stop at 96 sells 10 units at 95 on day 23. A ends at 80: 150 saved.
    // B rebounds to 130: the stop would have cost 350. Stops on both positions lose 200 overall.
    const rebound = game({ A: helped, B: [...zigzag(WARMUP), 102, 100, 97, 95, 110, 120, 130] });
    expect(only(detect(rebound, [buy("A", { qty: 10 }), buy("B", { qty: 10 }), TO_THE_END]), "no_stop_loss")).toMatchObject({
      instrumentId: "A",
      severity: "high",
      evidence: { positions: 2, unprotected: 2, worstAdversePct: expect.closeTo((1 - 80 / 102) * 100, 9) },
      amountEur: null,
      score: 300,
    });
    // B only comes back to 98: the stop would have cost 30 there, and 120 are left of the 150.
    const smallRebound = game({ A: helped, B: [...zigzag(WARMUP), 102, 100, 97, 95, 96, 97, 98] });
    expect(only(detect(smallRebound, [buy("A", { qty: 10 }), buy("B", { qty: 10 }), TO_THE_END]), "no_stop_loss")).toMatchObject({
      instrumentId: "A",
      amountEur: 120,
      score: expect.closeTo(301.2, 9),
    });
  });

  describe("whose stop it is", () => {
    const stopsOf = (commands: readonly Command[]): Array<[FindingCode, Record<string, number>]> =>
      detect(calm, commands)
        .filter((finding) => finding.code === "no_stop_loss" || finding.code === "protected_positions")
        .map((finding) => [finding.code, finding.evidence]);

    it("does not call removed a stop cancelled on the evening the position is sold by hand", () => {
      // The stop stood for eight days; it is cancelled together with the sale that closes the position.
      expect(stopsOf([buy("X", { qty: 10 }, { stopLoss: 90 }), advance(8), cancel("o2"), sell("X", 10), TO_THE_END])).toEqual([
        ["protected_positions", { positions: 1, protected: 1, stopsTriggered: 0 }],
      ]);
      // The same game with the stop left to the engine reads the same.
      expect(stopsOf([buy("X", { qty: 10 }, { stopLoss: 90 }), advance(8), sell("X", 10), TO_THE_END])).toEqual([
        ["protected_positions", { positions: 1, protected: 1, stopsTriggered: 0 }],
      ]);
    });

    it("calls removed a stop taken off before the price went through its level", () => {
      // Stop at 96, cancelled after the close of day 21. Day 23 trades at 95: the stop would have sold there.
      // The position is sold by hand at 85 on day 25.
      const removed = detect(sliding, [buy("X", { qty: 10 }, { stopLoss: 96 }), advance(2), cancel("o2"), advance(3), sell("X", 10), TO_THE_END]);
      expect(only(removed, "no_stop_loss")).toMatchObject({ instrumentId: "X", evidence: { positions: 1, unprotected: 1 } });
      expect(only(removed, "protected_positions")).toBeUndefined();
      // Cancelled and sold on the same evening, before the price got there: sold at 97 on day 22, the stop was never missed.
      const tidy = detect(sliding, [buy("X", { qty: 10 }, { stopLoss: 96 }), advance(2), cancel("o2"), sell("X", 10), TO_THE_END]);
      expect(only(tidy, "no_stop_loss")).toBeUndefined();
      expect(only(tidy, "protected_positions")).toMatchObject({ evidence: { positions: 1, protected: 1 } });
    });

    it("does not credit a position with the bracket stop of the one bought after it", () => {
      // Day 23: the unprotected position is sold and the instrument bought again at the same open, this time with a stop.
      const commands = [buy("X", { qty: 10 }), advance(3), sell("X", 10), buy("X", { qty: 10 }, { stopLoss: 90 }), TO_THE_END];
      const { state } = play(calm, commands);
      expect(state.account.fills.map((fill) => [fill.day, fill.side])).toEqual([
        [20, "buy"],
        [23, "sell"],
        [23, "buy"],
      ]);
      expect(stopsOf(commands)).toEqual([["no_stop_loss", { positions: 2, unprotected: 1, worstAdversePct: 0, referenceStopPct: 0 }]]);
    });

    it("gives a stop placed by hand to the position held when it was placed", () => {
      // Same day 23, without a bracket: the stop is placed by hand after that close, on the second position.
      const commands = [buy("X", { qty: 10 }), advance(3), sell("X", 10), buy("X", { qty: 10 }), advance(1), stopOrder, TO_THE_END];
      expect(play(calm, commands).state.account.orders.filter((order) => order.type === "stop").map((order) => [order.createdDay, order.parentId])).toEqual([
        [23, undefined],
      ]);
      expect(stopsOf(commands)).toEqual([["no_stop_loss", { positions: 2, unprotected: 1, worstAdversePct: 0, referenceStopPct: 0 }]]);
    });
  });
});

describe("concentration", () => {
  const two = game({ X: [...flat(WARMUP, 100), ...flat(12, 100)], Y: [...flat(WARMUP, 100), ...flat(12, 100)] });

  it("reports one instrument weighing most of the portfolio", () => {
    expect(only(detect(two, [buy("X", { amountEur: 7_000 }), TO_THE_END]), "concentration")).toEqual({
      code: "concentration",
      polarity: "negative",
      severity: "medium",
      instrumentId: "X",
      day: 20,
      evidence: { maxWeightPct: 70, daysConcentrated: 12, shareOfDaysPct: 100, daysConcentratedAnyInstrument: 12 },
      amountEur: null,
      score: 200,
    });
  });

  it("is high from 80 % and silent under 60 %", () => {
    expect(only(detect(two, [buy("X", { amountEur: 8_000 }), TO_THE_END]), "concentration")?.severity).toBe("high");
    expect(only(detect(two, [buy("X", { amountEur: 6_000 }), TO_THE_END]), "concentration")?.severity).toBe("medium");
    expect(only(detect(two, [buy("X", { amountEur: 5_900 }), TO_THE_END]), "concentration")).toBeUndefined();
    expect(only(detect(two, [buy("X", { amountEur: 4_000 }), buy("Y", { amountEur: 4_000 }), TO_THE_END]), "concentration")).toBeUndefined();
  });

  it("needs enough days, and a real share of the game", () => {
    // Held from day 20 and sold at the open of day 24 or 25: four or five closes with the position, of twelve days.
    const heldFor = (days: number): Finding | undefined =>
      only(detect(two, [buy("X", { amountEur: 7_000 }), advance(days), sell("X", 7_000 / 100), TO_THE_END]), "concentration");
    expect(heldFor(4)).toBeUndefined();
    expect(heldFor(5)).toMatchObject({ evidence: { daysConcentrated: 5 } });
    // Five days of fifty: under a quarter of the game.
    const long = game({ X: [...flat(WARMUP, 100), ...flat(50, 100)], Y: [...flat(WARMUP, 100), ...flat(50, 100)] });
    expect(only(detect(long, [buy("X", { amountEur: 7_000 }), advance(5), sell("X", 70), TO_THE_END]), "concentration")).toBeUndefined();
  });

  it("says nothing in a game with a single instrument: there was no choice", () => {
    const single = game({ X: [...flat(WARMUP, 100), ...flat(12, 100)] });
    expect(only(detect(single, [buy("X", { amountEur: 9_000 }), TO_THE_END]), "concentration")).toBeUndefined();
  });

  describe("when two instruments dominated in turn", () => {
    const long = game({ X: [...flat(WARMUP, 100), ...flat(24, 100)], Y: [...flat(WARMUP, 100), ...flat(24, 100)] });
    /** X at 65 % for `daysOfX` closes from day 20, a day in cash, then Y at 95 % for `daysOfY` closes. */
    const turns = (daysOfX: number, daysOfY: number): Command[] => [
      buy("X", { amountEur: 6_500 }),
      advance(daysOfX),
      sell("X", 65),
      advance(1),
      buy("Y", { amountEur: 9_500 }),
      advance(daysOfY),
      sell("Y", 95),
      TO_THE_END,
    ];
    const inTurn = (daysOfX: number, daysOfY: number): Finding | undefined => only(detect(long, turns(daysOfX, daysOfY)), "concentration");

    it("names the one with the most days, with its own weight, its own days and its own first day, and gives the total apart", () => {
      // X: 6 days of 24 at 65 %. Y: 5 days at 95 %. Nothing of Y goes under X's name: neither its 95 %,
      // nor its days. The 11 days of the two are the total, in a key of their own.
      expect(inTurn(6, 5)).toEqual({
        code: "concentration",
        polarity: "negative",
        // X never weighed 80 %: the severity is read on the figure the finding shows.
        severity: "medium",
        instrumentId: "X",
        day: 20,
        evidence: { maxWeightPct: 65, daysConcentrated: 6, shareOfDaysPct: 25, daysConcentratedAnyInstrument: 11 },
        amountEur: null,
        score: 200,
      });
      // The other way round: Y has 7 days from day 26, X only 5.
      expect(inTurn(5, 7)).toEqual({
        code: "concentration",
        polarity: "negative",
        severity: "high",
        instrumentId: "Y",
        day: 26,
        evidence: { maxWeightPct: 95, daysConcentrated: 7, shareOfDaysPct: expect.closeTo((7 / 24) * 100, 9), daysConcentratedAnyInstrument: 12 },
        amountEur: null,
        score: 300,
      });
    });

    it("on equal days, names the heavier one", () => {
      expect(inTurn(6, 6)).toMatchObject({
        instrumentId: "Y",
        severity: "high",
        day: 27,
        evidence: { maxWeightPct: 95, daysConcentrated: 6, shareOfDaysPct: 25, daysConcentratedAnyInstrument: 12 },
      });
    });

    it("reports going all-in on one and then on the other, though neither dominated for long on its own", () => {
      // 4 days of X then 4 of Y: neither reaches 5 days, but one asset carried the portfolio on 8 days of 24.
      expect(inTurn(4, 4)).toEqual({
        code: "concentration",
        polarity: "negative",
        severity: "high",
        instrumentId: "Y",
        day: 25,
        evidence: { maxWeightPct: 95, daysConcentrated: 4, shareOfDaysPct: expect.closeTo((4 / 24) * 100, 9), daysConcentratedAnyInstrument: 8 },
        amountEur: null,
        score: 300,
      });
    });

    it("needs enough concentrated days in all, and a real share of the game", () => {
      // In the game of 12 days: 2 + 2 days are one short of five, 3 + 2 are enough.
      expect(only(detect(two, turns(2, 2)), "concentration")).toBeUndefined();
      expect(only(detect(two, turns(3, 2)), "concentration")).toMatchObject({
        instrumentId: "X",
        severity: "medium",
        evidence: { maxWeightPct: 65, daysConcentrated: 3, shareOfDaysPct: 25, daysConcentratedAnyInstrument: 5 },
      });
      // In the game of 24 days: the same five days are under a quarter of it, six are not.
      expect(inTurn(3, 2)).toBeUndefined();
      expect(inTurn(4, 2)).toMatchObject({ instrumentId: "X", evidence: { daysConcentrated: 4, daysConcentratedAnyInstrument: 6 } });
    });
  });
});

describe("panic_sell", () => {
  // Bought at 100 on day 20. A fall to 90 on day 23, sold at the open of day 24 at 88, back to 99 afterwards.
  const dip = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 90, 88, 92, 97, 99, 99] });

  it("reports a sale into a fall that bounced back", () => {
    const findings = detect(dip, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]);
    expect(only(findings, "panic_sell")).toEqual({
      code: "panic_sell",
      polarity: "negative",
      severity: "medium",
      instrumentId: "X",
      day: 24,
      evidence: { count: 1, dropPct: expect.closeTo(12, 9), reboundPct: expect.closeTo(12.5, 9), lossEur: 120 },
      // 10 units sold at 88 that are worth 99 on the last day.
      amountEur: 110,
      score: expect.closeTo(201.1, 9),
    });
    // It was not a loss cut short.
    expect(only(findings, "cut_loss_early")).toBeUndefined();
    expect(findings[0]?.code).toBe("panic_sell");
  });

  it("tells the loss of the sale with every fee counted, and reads a sale by that result", () => {
    // 1 % a fill. Bought 10 at 100 (1 010 paid), sold at 88 (871.20 received): 138.80 lost, not the 120 before fees.
    const withFees = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 90, 88, 92, 97, 99, 99] }, { feeRate: 0.01 });
    expect(only(detect(withFees, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")?.evidence.lossEur).toBeCloseTo(1_010 - 871.2, 9);

    // Bought at 87.50 and sold at 88: a gain of 5 before fees, a loss of 12.55 with them. The game shows
    // that sale as a loss, and so does the finding.
    const turned = game({ X: [...flat(WARMUP, 100), 87.5, 100, 100, 90, 88, 92, 97, 99, 99] }, { feeRate: 0.01 });
    const { state } = play(turned, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]);
    expect(state.account.fills.at(-1)?.realizedPnlEur).toBeCloseTo(5, 9);
    expect(only(detectFindings(turned, state), "panic_sell")).toMatchObject({ day: 24, evidence: { lossEur: expect.closeTo(8.75 + 8.8 - 5, 9) } });
    // Without fees the same sale is a gain, and no panic.
    const free = game({ X: [...flat(WARMUP, 100), 87.5, 100, 100, 90, 88, 92, 97, 99, 99] });
    expect(only(detect(free, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")).toBeUndefined();
  });

  it("is not a panic when a stop-loss did the selling", () => {
    const findings = detect(dip, [buy("X", { qty: 10 }, { stopLoss: 89 }), TO_THE_END]);
    expect(only(findings, "panic_sell")).toBeUndefined();
    expect(only(findings, "protected_positions")?.evidence.stopsTriggered).toBe(1);
  });

  it("is not a panic when the price did not bounce, when the fall was small, or when the sale made a gain", () => {
    const noBounce = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 90, 88, 90, 92, 94, 95] });
    expect(only(detect(noBounce, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")).toBeUndefined();
    const smallFall = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 95, 93, 99, 101, 102, 102] });
    expect(only(detect(smallFall, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")).toBeUndefined();
    const gain = game({ X: [...flat(WARMUP, 100), 80, 100, 100, 90, 88, 92, 97, 99, 99] });
    expect(only(detect(gain, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")).toBeUndefined();
  });

  it("measures the cost on the purchase that bought the units back, when there is one", () => {
    // Sold 10 at 88 on day 24, bought 5 back at 97 on day 26: 9 a unit on 5 units, whatever the rest of the game does.
    const findings = detect(dip, [buy("X", { qty: 10 }), advance(4), sell("X", 10), advance(2), buy("X", { qty: 5 }), TO_THE_END]);
    expect(only(findings, "panic_sell")).toMatchObject({ day: 24, amountEur: 45 });
    // Bought back lower than the sale: the panic is still one, but it cost nothing.
    const lower = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 90, 88, 96, 97, 85, 99] });
    const cheaper = detect(lower, [buy("X", { qty: 10 }), advance(4), sell("X", 10), advance(3), buy("X", { qty: 10 }), TO_THE_END]);
    expect(only(cheaper, "panic_sell")).toMatchObject({ day: 24, amountEur: null });
  });

  it("gives no amount when the price ended under the sale price after its bounce", () => {
    const bounceThenFall = game({ X: [...flat(WARMUP, 100), 100, 100, 100, 90, 88, 96, 97, 85, 80] });
    expect(only(detect(bounceThenFall, [buy("X", { qty: 10 }), advance(4), sell("X", 10), TO_THE_END]), "panic_sell")).toMatchObject({
      amountEur: null,
      severity: "low",
      score: 100,
    });
  });
});

describe("bought_overbought", () => {
  it("reports a purchase made with a high RSI that fell right after", () => {
    // RSI 100 on the eve. Bought at 120 on day 20, 112 two days later.
    const scenario = game({ X: [...ramp(WARMUP), 120, 121, 112, 113, 113, 113] });
    expect(only(detect(scenario, [buy("X", { qty: 10 }), TO_THE_END]), "bought_overbought")).toEqual({
      code: "bought_overbought",
      polarity: "negative",
      severity: "medium",
      instrumentId: "X",
      day: 20,
      // What the candles showed: from 105 to 119 over the fourteen bars before the purchase.
      evidence: { count: 1, rsi: 100, dropPct: expect.closeTo((8 / 120) * 100, 9), riseBeforePct: expect.closeTo((14 / 105) * 100, 9) },
      // On paper, at the lowest close: 8 a unit on 10 units. Not what the position brought in the end.
      amountEur: 80,
      score: expect.closeTo(200.8, 9),
    });
  });

  it("measures the run before the purchase from its low, as the candles show it", () => {
    // Flat at 100, a dip to 97, then eleven rises in a row to 113.50: the run is from 97, not from 100.
    const run = [...flat(8, 100), 97, 98.5, 100, 101.5, 103, 104.5, 106, 107.5, 109, 110.5, 112, 113.5];
    expect(run).toHaveLength(WARMUP);
    const scenario = game({ X: [...run, 114, 115, 106, 107, 107, 107] });
    const finding = only(detect(scenario, [buy("X", { qty: 10 }), TO_THE_END]), "bought_overbought");
    expect(finding?.evidence.rsi).toBeGreaterThan(DETECTOR_THRESHOLDS.overboughtRsi);
    expect(finding?.evidence.riseBeforePct).toBeCloseTo((113.5 / 97 - 1) * 100, 9);
  });

  it("says nothing when the price went on rising, when the RSI was not high, or when the fall is small", () => {
    const stillRising = game({ X: [...ramp(WARMUP), 120, 121, 122, 123, 124, 125] });
    expect(only(detect(stillRising, [buy("X", { qty: 10 }), TO_THE_END]), "bought_overbought")).toBeUndefined();
    const notOverbought = game({ X: [...zigzag(WARMUP), 102, 103, 95, 95, 95, 95] });
    expect(only(detect(notOverbought, [buy("X", { qty: 10 }), TO_THE_END]), "bought_overbought")).toBeUndefined();
    const smallFall = game({ X: [...ramp(WARMUP), 120, 121, 115, 116, 116, 116] });
    expect(only(detect(smallFall, [buy("X", { qty: 10 }), TO_THE_END]), "bought_overbought")).toBeUndefined();
  });

  it("waits for a few bars before judging a purchase", () => {
    const scenario = game({ X: [...ramp(WARMUP), 120, 121, 112, 113, 113, 113] });
    expect(DETECTOR_THRESHOLDS.minFollowBars).toBe(3);
    // Day 22: the fall is there, but only two bars after the purchase.
    expect(only(detect(scenario, [buy("X", { qty: 10 }), advance(3)]), "bought_overbought")).toBeUndefined();
    expect(only(detect(scenario, [buy("X", { qty: 10 }), advance(4)]), "bought_overbought")).toBeDefined();
  });

  it("counts the occurrences and points at the costliest", () => {
    const scenario = game({ X: [...ramp(WARMUP), 120, 121, 112, 113, 113, 113], Y: [...ramp(WARMUP), 120, 121, 100, 101, 101, 101] });
    const finding = only(detect(scenario, [buy("X", { qty: 10 }), buy("Y", { qty: 10 }), TO_THE_END]), "bought_overbought");
    expect(finding).toMatchObject({ instrumentId: "Y", amountEur: 200, evidence: { count: 2 } });
  });
});

/** Buys for `amountEur` and sells everything at the next open, `times` times. */
function roundTrips(scenario: Scenario, times: number, amountEur: number): SessionState {
  let state = createSession(scenario);
  const apply = (command: Command): void => {
    state = applyCommand(scenario, state, command).state;
  };
  for (let trip = 0; trip < times; trip++) {
    apply(buy("X", { amountEur }));
    apply(advance(1));
    apply(sell("X", state.account.positions.X?.qty ?? 0));
    apply(advance(1));
  }
  apply(TO_THE_END);
  return state;
}

describe("excessive_fees and overtrading", () => {
  const closes = { X: [...flat(WARMUP, 100), ...flat(12, 100)] };

  it("reports fees that ate a noticeable share of the stake", () => {
    // 1 % a fill: each round trip of 5 000 costs 49.50 twice.
    const scenario = game(closes, { feeRate: 0.01 });
    const fee = 5_000 - 5_000 / 1.01;
    expect(only(detectFindings(scenario, roundTrips(scenario, 2, 5_000)), "excessive_fees")).toEqual({
      code: "excessive_fees",
      polarity: "negative",
      severity: "medium",
      instrumentId: null,
      day: null,
      evidence: {
        feesEur: expect.closeTo(4 * fee, 6),
        feesPctOfStake: expect.closeTo((4 * fee) / 100, 6),
        fills: 4,
        turnover: expect.closeTo((4 * (5_000 / 1.01)) / 10_000, 6),
        quickRoundTrips: 2,
      },
      amountEur: expect.closeTo(4 * fee, 6),
      score: expect.closeTo(200 + (4 * fee) / 100, 6),
    });
    expect(only(detectFindings(scenario, roundTrips(scenario, 1, 5_000)), "excessive_fees")).toBeUndefined();
  });

  it("reports quick round trips when the fees themselves stay small, and not both", () => {
    const scenario = game(closes, { feeRate: 0.0001 });
    const fee = 5_000 - 5_000 / 1.0001;
    const three = detectFindings(scenario, roundTrips(scenario, 3, 5_000));
    expect(only(three, "overtrading")).toEqual({
      code: "overtrading",
      polarity: "negative",
      severity: "low",
      instrumentId: null,
      day: null,
      evidence: { quickRoundTrips: 3, feesEur: expect.closeTo(6 * fee, 6), netPnlEur: expect.closeTo(-6 * fee, 6) },
      amountEur: expect.closeTo(6 * fee, 6),
      score: expect.closeTo(100 + (6 * fee) / 100, 6),
    });
    expect(only(three, "excessive_fees")).toBeUndefined();
    expect(only(detectFindings(scenario, roundTrips(scenario, 2, 5_000)), "overtrading")).toBeUndefined();

    const costly = game(closes, { feeRate: 0.01 });
    const both = detectFindings(costly, roundTrips(costly, 3, 5_000));
    expect(only(both, "excessive_fees")?.evidence.quickRoundTrips).toBe(3);
    expect(only(both, "overtrading")).toBeUndefined();
  });

  it("starts at 1.5 % of the stake", () => {
    expect(DETECTOR_THRESHOLDS.feesPctOfStake).toBe(1.5);
    // One round trip at 1 % a fill costs 1.98 % of what is traded: 148.51 on 7 500, 150.50 on 7 600.
    const scenario = game(closes, { feeRate: 0.01 });
    expect(only(detectFindings(scenario, roundTrips(scenario, 1, 7_500)), "excessive_fees")).toBeUndefined();
    expect(only(detectFindings(scenario, roundTrips(scenario, 1, 7_600)), "excessive_fees")?.evidence.feesPctOfStake).toBeCloseTo(1.505, 3);
  });

  it("does not count a position closed at once by its own stop-loss", () => {
    // Three times: bought at 100 with a stop at 99, stopped at 98 on the next bar.
    const scenario = game({ X: [...flat(WARMUP, 100), 100, 98, 100, 100, 98, 100, 100, 98, 98] }, { feeRate: 0.0001 });
    const protectedBuy = buy("X", { qty: 10 }, { stopLoss: 99 });
    const { state } = play(scenario, [protectedBuy, advance(3), protectedBuy, advance(3), protectedBuy, TO_THE_END]);
    expect(state.account.fills.map((fill) => [fill.day, fill.side, fill.trigger])).toEqual([
      [20, "buy", "market"],
      [21, "sell", "stop"],
      [23, "buy", "market"],
      [24, "sell", "stop"],
      [26, "buy", "market"],
      [27, "sell", "stop"],
    ]);
    expect(only(detectFindings(scenario, state), "overtrading")).toBeUndefined();
  });

  it("does not call a position held for a few days a quick round trip", () => {
    const scenario = game(closes, { feeRate: 0.0001 });
    let state = createSession(scenario);
    for (let trip = 0; trip < 3; trip++) {
      // Bought at one open, sold three bars later.
      state = play(scenario, [buy("X", { qty: 10 }), advance(3), sell("X", 10), advance(1)], state).state;
    }
    expect(only(detectFindings(scenario, state), "overtrading")).toBeUndefined();
  });
});

describe("let_losses_run", () => {
  it("reports a position kept deep under its buy price", () => {
    // Bought at 100 on day 20; first close 15 % down on day 23, six such closes, still held at 80.
    const scenario = game({ X: [...flat(WARMUP, 100), 100, 95, 90, 84, 83, 82, 81, 80, 80] });
    expect(only(detect(scenario, [buy("X", { qty: 10 }), TO_THE_END]), "let_losses_run")).toEqual({
      code: "let_losses_run",
      polarity: "negative",
      severity: "medium",
      instrumentId: "X",
      day: 23,
      evidence: { worstLossPct: expect.closeTo(20, 9), closesUnderwater: 6, finalLossPct: expect.closeTo(20, 9) },
      // Selling at 84 instead of holding to 80, on 10 units.
      amountEur: 40,
      score: 200.4,
    });
  });

  it("measures a position finally sold against the price it was sold at", () => {
    const scenario = game({ X: [...flat(WARMUP, 100), 100, 95, 90, 84, 83, 82, 81, 80, 78] });
    const finding = only(detect(scenario, [buy("X", { qty: 10 }), advance(8), sell("X", 10), TO_THE_END]), "let_losses_run");
    expect(finding).toMatchObject({ amountEur: 60, evidence: { closesUnderwater: 5 } });
    expect(finding?.evidence.finalLossPct).toBeCloseTo(22, 9);
  });

  it("is high from a 25 % loss", () => {
    const scenario = game({ X: [...flat(WARMUP, 100), 100, 84, 80, 78, 76, 75, 75] });
    expect(only(detect(scenario, [buy("X", { qty: 10 }), TO_THE_END]), "let_losses_run")?.severity).toBe("high");
  });

  it("says nothing when the position came back, or was not left there for long", () => {
    const cameBack = game({ X: [...flat(WARMUP, 100), 100, 95, 90, 84, 83, 82, 81, 80, 90] });
    expect(only(detect(cameBack, [buy("X", { qty: 10 }), TO_THE_END]), "let_losses_run")).toBeUndefined();
    const fourCloses = game({ X: [...flat(WARMUP, 100), 100, 95, 90, 84, 83, 82, 81] });
    expect(only(detect(fourCloses, [buy("X", { qty: 10 }), TO_THE_END]), "let_losses_run")).toBeUndefined();
    const shallow = game({ X: [...flat(WARMUP, 100), 100, 95, 90, 86, 86, 86, 86, 86, 86] });
    expect(only(detect(shallow, [buy("X", { qty: 10 }), TO_THE_END]), "let_losses_run")).toBeUndefined();
  });
});

describe("cut_loss_early", () => {
  // Bought at 100 on day 20, sold at 95 at the open of day 22, then the price slides to 80.
  const slide = game({ X: [...flat(WARMUP, 100), 100, 96, 95, 90, 85, 82, 80] });

  it("praises a small loss taken before a bigger fall", () => {
    expect(only(detect(slide, [buy("X", { qty: 10 }), advance(2), sell("X", 10), TO_THE_END]), "cut_loss_early")).toEqual({
      code: "cut_loss_early",
      polarity: "positive",
      severity: "medium",
      instrumentId: "X",
      day: 22,
      evidence: { count: 1, lossPct: expect.closeTo(5, 9), fallAfterPct: expect.closeTo((1 - 80 / 95) * 100, 9) },
      amountEur: 150,
      score: 201.5,
    });
  });

  it("measures the loss accepted the way the game shows it, with the fees of the purchase and of the sale", () => {
    // 1 % a fill: 1 010 paid for the 10 units, 940.50 received. 69.50 lost on 1 010, not 50 on 1 000.
    const withFees = game({ X: [...flat(WARMUP, 100), 100, 96, 95, 90, 85, 82, 80] }, { feeRate: 0.01 });
    const finding = only(detect(withFees, [buy("X", { qty: 10 }), advance(2), sell("X", 10), TO_THE_END]), "cut_loss_early");
    expect(finding?.evidence.lossPct).toBeCloseTo((69.5 / 1_010) * 100, 9);
  });

  it("measures the saving on the purchase that bought the units back, when there is one", () => {
    // Sold 10 at 95 on day 22, bought back at 85 on day 24: 10 a unit, not the 15 of the fall to 80.
    const lower = detect(slide, [buy("X", { qty: 10 }), advance(2), sell("X", 10), advance(2), buy("X", { qty: 10 }), TO_THE_END]);
    expect(only(lower, "cut_loss_early")).toMatchObject({ day: 22, amountEur: 100 });
    // Bought back higher than the sale, after the dip: in the end the sale saved nothing.
    const dipThenUp = game({ X: [...flat(WARMUP, 100), 100, 96, 95, 88, 85, 97, 98] });
    const higher = detect(dipThenUp, [buy("X", { qty: 10 }), advance(2), sell("X", 10), advance(3), buy("X", { qty: 10 }), TO_THE_END]);
    expect(only(higher, "cut_loss_early")).toBeUndefined();
  });

  it("says nothing when the loss was large, when the price held, or when it ended above the sale price", () => {
    const largeLoss = game({ X: [...flat(WARMUP, 100), 100, 92, 91, 85, 80, 78, 75] });
    expect(only(detect(largeLoss, [buy("X", { qty: 10 }), advance(2), sell("X", 10), TO_THE_END]), "cut_loss_early")).toBeUndefined();
    const held = game({ X: [...flat(WARMUP, 100), 100, 96, 95, 94, 93, 93, 93] });
    expect(only(detect(held, [buy("X", { qty: 10 }), advance(2), sell("X", 10), TO_THE_END]), "cut_loss_early")).toBeUndefined();
    const recovered = game({ X: [...flat(WARMUP, 100), 100, 96, 95, 88, 85, 92, 97] });
    expect(only(detect(recovered, [buy("X", { qty: 10 }), advance(2), sell("X", 10), TO_THE_END]), "cut_loss_early")).toBeUndefined();
  });
});

describe("diversified", () => {
  const closes = [...flat(WARMUP, 100), ...flat(12, 100)];
  const three = game({ A: closes, B: closes, C: closes });

  it("praises several balanced positions held most of the time", () => {
    const findings = detect(three, [buy("A", { amountEur: 3_000 }), buy("B", { amountEur: 3_000 }), buy("C", { amountEur: 3_000 }), TO_THE_END]);
    expect(only(findings, "diversified")).toEqual({
      code: "diversified",
      polarity: "positive",
      severity: "high",
      instrumentId: null,
      day: null,
      evidence: { averagePositions: 3, shareOfDaysPct: 100 },
      amountEur: null,
      score: 300,
    });
    expect(only(findings, "concentration")).toBeUndefined();
  });

  it("says nothing with two positions, with one that dominates, or in a game of two instruments", () => {
    expect(only(detect(three, [buy("A", { amountEur: 3_000 }), buy("B", { amountEur: 3_000 }), TO_THE_END]), "diversified")).toBeUndefined();
    expect(only(detect(three, [buy("A", { amountEur: 5_000 }), buy("B", { amountEur: 1_000 }), buy("C", { amountEur: 1_000 }), TO_THE_END]), "diversified")).toBeUndefined();
    const two = game({ A: closes, B: closes });
    expect(only(detect(two, [buy("A", { amountEur: 3_000 }), buy("B", { amountEur: 3_000 }), TO_THE_END]), "diversified")).toBeUndefined();
  });

  it("is medium when it only held for part of the invested days", () => {
    // Twelve days invested, the third position bought for the last eight of them.
    const findings = detect(three, [buy("A", { amountEur: 3_000 }), buy("B", { amountEur: 3_000 }), advance(4), buy("C", { amountEur: 3_000 }), TO_THE_END]);
    expect(only(findings, "diversified")).toMatchObject({ severity: "medium", evidence: { shareOfDaysPct: expect.closeTo((8 / 12) * 100, 9) } });
  });

  it("is not praised in a game that is also told it was too concentrated", () => {
    const long = [...flat(WARMUP, 100), ...flat(40, 100)];
    const scenario = game({ A: long, B: long, C: long });
    // A at 90 % for 12 days of 40, then cut to 30 % beside B and C at 30 % each for the 27 days left.
    const spreadLater = [buy("A", { amountEur: 9_000 }), advance(12), sell("A", 60), advance(1), buy("B", { amountEur: 3_000 }), buy("C", { amountEur: 3_000 }), TO_THE_END];
    const findings = detect(scenario, spreadLater);
    expect(only(findings, "concentration")).toMatchObject({
      instrumentId: "A",
      severity: "high",
      evidence: { maxWeightPct: 90, daysConcentrated: 12, shareOfDaysPct: 30, daysConcentratedAnyInstrument: 12 },
    });
    expect(only(findings, "diversified")).toBeUndefined();
    // Without the concentrated start, the same spread is praised.
    const spread = detect(scenario, [advance(13), buy("A", { amountEur: 3_000 }), buy("B", { amountEur: 3_000 }), buy("C", { amountEur: 3_000 }), TO_THE_END]);
    expect(only(spread, "diversified")).toMatchObject({ severity: "high" });
    expect(only(spread, "concentration")).toBeUndefined();
  });
});

describe("beat_buy_and_hold and stayed_invested", () => {
  // X rises from 101 to 125 over the 25 days of the game, Y does not move.
  const rising = Array.from({ length: 25 }, (_, index) => 101 + index);
  const scenario = game({ X: [...flat(WARMUP, 100), ...rising], Y: [...flat(WARMUP, 100), ...flat(25, 100)] });

  it("praises a game that finished ahead of buy-and-hold, and the time spent in a rising market", () => {
    const findings = detect(scenario, [buy("X", { amountEur: 9_000 }), TO_THE_END]);
    const equity = 1_000 + (9_000 / 101) * 125;
    const benchmark = 5_000 + (5_000 / 101) * 125;
    expect(only(findings, "beat_buy_and_hold")).toEqual({
      code: "beat_buy_and_hold",
      polarity: "positive",
      severity: "high",
      instrumentId: null,
      day: null,
      evidence: {
        returnPct: expect.closeTo((equity / 10_000 - 1) * 100, 6),
        benchmarkReturnPct: expect.closeTo((benchmark / 10_000 - 1) * 100, 6),
        excessPct: expect.closeTo(((equity - benchmark) / 10_000) * 100, 6),
      },
      amountEur: expect.closeTo(equity - benchmark, 6),
      score: expect.closeTo(300 + ((equity - benchmark) / 10_000) * 100, 6),
    });
    expect(only(findings, "stayed_invested")).toMatchObject({ polarity: "positive", severity: "high", amountEur: null, score: 300 });
    expect(only(findings, "stayed_invested")?.evidence.daysInvestedPct).toBe(100);
    expect(only(findings, "stayed_invested")?.evidence.averageExposurePct).toBeGreaterThan(90);
  });

  it("ranks by score, then by the order of the codes, and keeps the top few of each polarity", () => {
    const findings = detect(scenario, [buy("X", { amountEur: 9_000 }), TO_THE_END]);
    expect(findings.map((finding) => [finding.code, Math.floor(finding.score)])).toEqual([
      ["beat_buy_and_hold", 309],
      ["concentration", 300],
      ["stayed_invested", 300],
      ["no_stop_loss", 100],
    ]);
    expect(codesOf(topFindings(findings))).toEqual(["beat_buy_and_hold", "concentration", "stayed_invested", "no_stop_loss"]);
    expect(codesOf(topFindings(findings, { negative: 1, positive: 1 }))).toEqual(["beat_buy_and_hold", "concentration"]);
    expect(topFindings(findings, { negative: 0, positive: 0 })).toEqual([]);
  });

  it("does not praise being ahead by less than a point, or too early in the game", () => {
    // Almost the benchmark itself: 5 100 of X instead of 5 000.
    const close = detect(scenario, [buy("X", { amountEur: 5_100 }), buy("Y", { amountEur: 4_900 }), TO_THE_END]);
    expect(only(close, "beat_buy_and_hold")).toBeUndefined();
    const early = detect(scenario, [buy("X", { amountEur: 9_000 }), advance(9)]);
    expect(only(early, "beat_buy_and_hold")).toBeUndefined();
    expect(only(detect(scenario, [buy("X", { amountEur: 9_000 }), advance(10)]), "beat_buy_and_hold")).toBeDefined();
  });

  it("does not praise staying invested in a market that fell, or with little money in", () => {
    const falling = game({ X: [...flat(WARMUP, 100), ...rising.map((price) => 200 - price)], Y: [...flat(WARMUP, 100), ...flat(25, 100)] });
    expect(only(detect(falling, [buy("X", { amountEur: 9_000 }), TO_THE_END]), "stayed_invested")).toBeUndefined();
    expect(only(detect(scenario, [buy("X", { amountEur: 4_000 }), TO_THE_END]), "stayed_invested")).toBeUndefined();
    expect(only(detect(scenario, [buy("X", { amountEur: 5_500 }), TO_THE_END]), "stayed_invested")?.severity).toBe("medium");
  });

  it("does not praise staying invested in the one instrument that fell while the market rose", () => {
    // X falls from 99 to 75 while Y rises from 103 to 175: buy-and-hold on both gains, X alone loses.
    const split = game({ X: [...flat(WARMUP, 100), ...rising.map((price) => 200 - price)], Y: [...flat(WARMUP, 100), ...rising.map((price) => 100 + (price - 100) * 3)] });
    const inTheLoser = play(split, [buy("X", { amountEur: 9_000 }), TO_THE_END]).state;
    expect(runBuyAndHold(split).equityByDay.at(-1)).toBeGreaterThan(11_000);
    expect(inTheLoser.equityByDay.at(-1)).toBeLessThan(8_000);
    expect(exposureStats(positionTimeline(split, inTheLoser))).toMatchObject({ daysInvestedPct: 100 });
    expect(only(detectFindings(split, inTheLoser), "stayed_invested")).toBeUndefined();
    // Invested just as much in the one that rose: praised.
    expect(only(detect(split, [buy("Y", { amountEur: 9_000 }), TO_THE_END]), "stayed_invested")).toMatchObject({ severity: "high" });
  });
});

/** A game played at random on a synthetic market, stopped on `untilDay` (or at its end). */
function randomGame(seed: number, scenario: Scenario, untilDay: number): SessionState {
  const rng = createRng(seed);
  let state = createSession(scenario);
  while (state.status === "active" && state.day < untilDay) {
    const command = randomCommand(rng, scenario, state);
    // The game must stop on the day asked for, not be finished by the generator.
    if (command.type === "finish") continue;
    state = applyCommand(scenario, state, command.type === "advance" ? advance(1) : command).state;
  }
  return state;
}

describe("on any game", () => {
  const games = Array.from({ length: 30 }, (_, index) => {
    const scenario = mixedMarket(100 + index);
    return { scenario, state: randomGame(index + 1, scenario, scenario.days.length - 1) };
  });
  const botGames = [1, 2, 3, 4].flatMap((seed) => {
    const scenario = mixedMarket(seed);
    return BOT_PROFILE_IDS.map((id) => ({ scenario, state: runBot(scenario, id).state }));
  });
  const everyFinding = [...games, ...botGames].flatMap(({ scenario, state }) => detectFindings(scenario, state));

  it("meets most of the codes on these games (otherwise the checks below prove little)", () => {
    expect(new Set(codesOf(everyFinding)).size).toBeGreaterThanOrEqual(8);
  });

  it("writes well-formed findings", () => {
    for (const finding of everyFinding) {
      expect(finding.polarity).toBe(FINDING_POLARITY[finding.code]);
      expect(Object.keys(finding.evidence).sort()).toEqual([...FINDING_EVIDENCE_KEYS[finding.code]].sort());
      for (const value of Object.values(finding.evidence)) expect(Number.isFinite(value)).toBe(true);
      if (finding.amountEur !== null) expect(finding.amountEur).toBeGreaterThan(0);
      const rank = { low: 1, medium: 2, high: 3 }[finding.severity];
      expect(finding.score).toBeGreaterThanOrEqual(rank * 100);
      expect(finding.score).toBeLessThanOrEqual(rank * 100 + 50);
      expect(JSON.parse(JSON.stringify(finding))).toEqual(finding);
    }
  });

  it("reports each code at most once, most important first", () => {
    for (const { scenario, state } of [...games, ...botGames]) {
      const findings = detectFindings(scenario, state);
      expect(new Set(codesOf(findings)).size).toBe(findings.length);
      expect(findings.map((finding) => finding.score)).toEqual(findings.map((finding) => finding.score).sort((a, b) => b - a));
      expect(codesOf(findings).includes("excessive_fees") && codesOf(findings).includes("overtrading")).toBe(false);
      expect(codesOf(findings).includes("no_stop_loss") && codesOf(findings).includes("protected_positions")).toBe(false);
      expect(codesOf(findings).includes("concentration") && codesOf(findings).includes("diversified")).toBe(false);
    }
  });

  it("gives the concentration figures of the instrument it names, and a missing stop to the position that fell the furthest", () => {
    let concentrations = 0;
    for (const { scenario, state } of [...games, ...botGames]) {
      const findings = detectFindings(scenario, state);
      const concentration = only(findings, "concentration");
      if (concentration) {
        concentrations++;
        // Recounted from the timeline: the days one instrument carried the portfolio, then those of the named one alone.
        const played = positionTimeline(scenario, state).slice(1);
        const concentrated = played.flatMap((point) => {
          const top = point.positions.reduce<(typeof point.positions)[number] | null>((best, position) => (best === null || position.valueEur > best.valueEur ? position : best), null);
          const weight = top && point.equityEur > 0 ? top.valueEur / point.equityEur : 0;
          return top && weight >= DETECTOR_THRESHOLDS.concentrationWeight ? [{ day: point.day, weight, instrumentId: top.instrumentId }] : [];
        });
        const weights = concentrated.filter((entry) => entry.instrumentId === concentration.instrumentId);
        expect(concentration.evidence.daysConcentratedAnyInstrument).toBe(concentrated.length);
        expect(concentration.evidence.daysConcentrated).toBe(weights.length);
        expect(concentration.evidence.maxWeightPct).toBeCloseTo(Math.max(...weights.map((entry) => entry.weight)) * 100, 9);
        expect(concentration.evidence.shareOfDaysPct).toBeCloseTo((weights.length / played.length) * 100, 9);
        expect(concentration.day).toBe(weights[0]?.day);
        expect(concentration.severity).toBe((concentration.evidence.maxWeightPct ?? 0) >= DETECTOR_THRESHOLDS.concentrationHighWeight * 100 ? "high" : "medium");
        // No other instrument has more days than the one named.
        for (const other of new Set(concentrated.map((entry) => entry.instrumentId))) {
          expect(concentrated.filter((entry) => entry.instrumentId === other).length).toBeLessThanOrEqual(weights.length);
        }
      }
      const noStop = only(findings, "no_stop_loss");
      if (noStop) {
        // The named position exists: a buy of that instrument filled on that day.
        expect(state.account.fills.some((fill) => fill.side === "buy" && fill.instrumentId === noStop.instrumentId && fill.day === noStop.day)).toBe(true);
      }
    }
    expect(concentrations).toBeGreaterThan(5);
  });

  it("finds every position of the bot protected", () => {
    for (const { scenario, state } of botGames) {
      const findings = detectFindings(scenario, state);
      expect(only(findings, "no_stop_loss")).toBeUndefined();
      if (state.account.fills.length > 0) expect(only(findings, "protected_positions")).toBeDefined();
    }
  });

  it("reads nothing after the day the game is on", () => {
    for (let index = 0; index < 12; index++) {
      const scenario = mixedMarket(200 + index);
      for (const offset of [8, 25, 50]) {
        const day = scenario.startIndex + offset;
        const state = randomGame(index + 50, scenario, day);
        expect(state.day).toBe(day);
        expect(detectFindings(truncateScenario(scenario, day), state)).toEqual(detectFindings(scenario, state));
      }
    }
  });

  it("is deterministic and does not mutate its inputs", () => {
    const { scenario, state } = games[0] as (typeof games)[number];
    const frozenScenario = deepFreeze(JSON.parse(JSON.stringify(scenario)) as Scenario);
    const frozenState = deepFreeze(JSON.parse(JSON.stringify(state)) as SessionState);
    expect(detectFindings(frozenScenario, frozenState)).toEqual(detectFindings(scenario, state));
  });
});
