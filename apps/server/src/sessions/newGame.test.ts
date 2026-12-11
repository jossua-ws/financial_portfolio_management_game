import { describe, expect, it } from "vitest";
import { addDays, daysInRange } from "../data/dates.ts";
import { findInstrument } from "../data/universe.ts";
import { ApiFailure } from "../http/errors.ts";
import { testAvailability } from "../testing/harness.ts";
import { drawQuickGame, planCustomGame, planPresetGame, quickGameStarts } from "./newGame.ts";
import { periodEnd } from "./period.ts";

/** A small deterministic generator in [0, 1). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

const classOf = (id: string): string | undefined => findInstrument(id)?.assetClass;

describe("drawQuickGame", () => {
  const availability = testAvailability();
  const FIRST = "2005-01-03";
  const LAST = "2026-06-08";

  it("draws the start among every date that keeps the six months inside the known history, and no other", () => {
    expect(quickGameStarts(availability)).toEqual({ first: FIRST, count: daysInRange({ from: FIRST, to: LAST }) });
    expect(drawQuickGame(availability, () => 0)?.start).toBe(FIRST);
    expect(drawQuickGame(availability, () => 0.999999999)?.start).toBe(LAST);
    expect(periodEnd(LAST, 6)).toBe(availability.latestEnd);
    expect(periodEnd(addDays(LAST, 1), 6) > availability.latestEnd).toBe(true);
  });

  it("gives, over many draws, starts spread evenly over the whole range and trios that follow the rule", () => {
    const random = seeded(42);
    const count = daysInRange({ from: FIRST, to: LAST });
    const offsets: number[] = [];

    for (let draw = 0; draw < 3_000; draw++) {
      const plan = drawQuickGame(availability, random);
      if (!plan) throw new Error("a draw could not be built");
      expect(plan.start >= FIRST && plan.start <= LAST).toBe(true);
      expect(plan.end).toBe(periodEnd(plan.start, 6));
      expect(plan.end <= availability.latestEnd).toBe(true);
      expect(plan).toMatchObject({ kind: "quick", presetId: null });
      expect(plan.title.startsWith("Partie rapide · ")).toBe(true);

      const [french, american, third] = plan.instrumentIds as [string, string, string];
      expect(plan.instrumentIds).toHaveLength(3);
      expect(new Set(plan.instrumentIds).size).toBe(3);
      expect([classOf(french), classOf(american)]).toEqual(["stock_fr", "stock_us"]);
      // Every instrument can be played at that start.
      for (const id of plan.instrumentIds) expect((availability.playableFrom.get(id) ?? "9999") <= plan.start).toBe(true);
      // A crypto as soon as one can be played (the first from 2018-04-24), a second stock before.
      expect(classOf(third) === "crypto").toBe(plan.start >= "2018-04-24");
      offsets.push(daysInRange({ from: FIRST, to: plan.start }) - 1);
    }

    // Uniform over the range: each quarter of it gets about a quarter of the starts.
    for (let quarter = 0; quarter < 4; quarter++) {
      const share = offsets.filter((offset) => Math.floor((offset / count) * 4) === quarter).length / offsets.length;
      expect(share).toBeGreaterThan(0.22);
      expect(share).toBeLessThan(0.28);
    }
    expect(Math.min(...offsets)).toBeLessThan(30);
    expect(Math.max(...offsets)).toBeGreaterThan(count - 30);
  });

  it("stays inside the range whatever the source of randomness answers", () => {
    for (const value of [1, 7, -0.5, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const plan = drawQuickGame(availability, () => value);
      expect(plan && plan.start >= FIRST && plan.start <= LAST).toBe(true);
      expect(plan?.instrumentIds).toHaveLength(3);
    }
  });

  it("cannot build a game where a family of stocks is missing, or where no period fits", () => {
    const noFrench = testAvailability({ "MC.PA": null, "TTE.PA": null, "AIR.PA": null, "SAN.PA": null, "BNP.PA": null, "OR.PA": null, "SU.PA": null, "AI.PA": null, "RMS.PA": null, "CAP.PA": null });
    expect(drawQuickGame(noFrench, () => 0.9)).toBeUndefined();

    // Five months of history: no six-month period fits.
    const tooShort = testAvailability({}, "2005-06-01");
    expect(quickGameStarts(tooShort)).toBeUndefined();
    expect(drawQuickGame(tooShort, () => 0)).toBeUndefined();
    expect(quickGameStarts({ playableFrom: new Map(), earliestStart: undefined, latestEnd: "2026-12-07" })).toBeUndefined();
    // Exactly six months: one start, the first day.
    const justEnough = testAvailability({}, "2005-07-02");
    expect(quickGameStarts(justEnough)).toEqual({ first: FIRST, count: 1 });
    expect(drawQuickGame(justEnough, () => 0.7)?.start).toBe(FIRST);
  });
});

describe("planCustomGame", () => {
  const availability = testAvailability();
  const body = { kind: "custom" as const, start: "2019-06-03", months: 3 as const, instrumentIds: ["AIR.PA", "MSFT", "BTCUSDT"], stakeEur: 1_000 };

  it("keeps the instruments in the order they were chosen", () => {
    expect(planCustomGame(body, availability)).toEqual({
      kind: "custom",
      presetId: null,
      title: "Partie libre · 3 juin 2019 – 2 sept. 2019",
      start: "2019-06-03",
      end: "2019-09-02",
      instrumentIds: ["AIR.PA", "MSFT", "BTCUSDT"],
    });
  });

  it("refuses with a failure the interface can show, never with a bare error", () => {
    const refusal = (overrides: Partial<typeof body>): ApiFailure => {
      try {
        planCustomGame({ ...body, ...overrides }, availability);
      } catch (error) {
        if (error instanceof ApiFailure) return error;
        throw error;
      }
      throw new Error("the game was accepted");
    };

    expect(refusal({ start: "2004-12-31" })).toMatchObject({ statusCode: 400, code: "invalid_period" });
    // Three months from 2026-09-08 end on the last known day; one day later is one day too many.
    expect(planCustomGame({ ...body, start: "2026-09-08" }, availability).end).toBe("2026-12-07");
    expect(refusal({ start: "2026-09-09" })).toMatchObject({ statusCode: 400, code: "invalid_period" });
    expect(refusal({ start: "2018-04-23" })).toMatchObject({ statusCode: 400, code: "instrument_unavailable", message: expect.stringContaining("Bitcoin") });
    expect(refusal({ instrumentIds: ["MSFT", "MSFT"] })).toMatchObject({ code: "instrument_unavailable", message: expect.stringContaining("Microsoft") });
    expect(refusal({ instrumentIds: ["NOPE"] })).toMatchObject({ code: "instrument_unavailable" });
    expect(refusal({ instrumentIds: ["NOPE"] }).message).not.toContain("NOPE");
  });

  it("refuses a start beyond the known history before working out where its period would end", () => {
    // In the year 9999 a period ends in the year 10000: a date written "+010000-…", which sorts
    // before every date of four digits and would pass for one within the history.
    for (const start of ["9999-01-01", "9999-06-01", "9999-12-15", "9999-12-31", "2026-12-08", "5000-01-01"]) {
      for (const months of [1, 3, 6, 12] as const) {
        expect(() => planCustomGame({ ...body, start, months }, availability)).toThrow(expect.objectContaining({ statusCode: 400, code: "invalid_period" }));
      }
    }
    // The last start that fits is still accepted.
    expect(planCustomGame({ ...body, start: "2026-11-08", months: 1 }, availability).end).toBe("2026-12-07");
  });
});

describe("planPresetGame", () => {
  const presets = [{ id: "p", title: "Titre", description: "Une phrase.", instrumentIds: ["AAPL"], start: "2020-01-02", end: "2020-06-30" }];

  it("takes its period, its title and its instruments from the preset", () => {
    expect(planPresetGame(presets, "p")).toEqual({ kind: "preset", presetId: "p", title: "Titre", start: "2020-01-02", end: "2020-06-30", instrumentIds: ["AAPL"] });
  });

  it("refuses an unknown preset", () => {
    expect(() => planPresetGame(presets, "q")).toThrow(expect.objectContaining({ statusCode: 404, code: "unknown_preset" }));
  });
});
