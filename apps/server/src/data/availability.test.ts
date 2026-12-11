import type { DatedBar, Instrument } from "@portfolio-game/engine";
import { buildScenario, DEFAULT_WARMUP_BARS, ScenarioBuildError } from "@portfolio-game/engine";
import { afterEach, describe, expect, it } from "vitest";
import { periodEnd } from "../sessions/period.ts";
import { cleanup, madeUpHistories, MARKET_LAST_DAY, MARKET_NOW, startApp } from "../testing/harness.ts";
import { fixtureJson } from "./__fixtures__/load.ts";
import { createAvailabilityReader, fxCarryDaysFor, fxCarryDaysForGame, fxSoundFrom, latestFinalDay, playableFromDates } from "./availability.ts";
import { loadScenario, warmupLookbackDays } from "./barCache.ts";
import { addDays } from "./dates.ts";
import { parseYahooChart } from "./yahoo.ts";

afterEach(cleanup);

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

function datesBetween(from: string, to: string, keep: (date: string) => boolean = () => true): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) if (keep(date)) dates.push(date);
  return dates;
}

const weekdays = (from: string, to: string, except: (date: string) => boolean = () => false): string[] =>
  datesBetween(from, to, (date) => !isWeekend(date) && !except(date));

/** The real dates around the hole of August 2008, as Yahoo serves them: ..., 31 July, 8 August, 26 August, ... */
const HOLE_FIXTURE = parseYahooChart(fixtureJson("yahoo-EURUSD-2008-hole.json"), "EURUSD=X", Date.parse("2026-12-08T19:00:00Z")).bars.map(
  (bar) => bar.date,
);
const inHole = (date: string): boolean => date >= "2008-08-01" && date <= "2008-08-25" && date !== "2008-08-08";

describe("the known hole of the EUR/USD source", () => {
  it("is what the recorded answer of Yahoo shows: no fixing from 1 to 25 August 2008, except on the 8th", () => {
    expect(HOLE_FIXTURE.filter((date) => date >= "2008-07-31" && date <= "2008-08-26")).toEqual(["2008-07-31", "2008-08-08", "2008-08-26"]);
  });

  it("gives a longer carry to a range that touches it, and to no other", () => {
    expect(fxCarryDaysFor({ from: "2008-08-25", to: "2008-12-31" })).toBe(17);
    expect(fxCarryDaysFor({ from: "2008-01-01", to: "2008-08-01" })).toBe(17);
    expect(fxCarryDaysFor({ from: "2008-08-10", to: "2008-08-12" })).toBe(17);
    expect(fxCarryDaysFor({ from: "2008-08-26", to: "2009-08-26" })).toBeUndefined();
    expect(fxCarryDaysFor({ from: "2007-01-01", to: "2008-07-31" })).toBeUndefined();
    expect(fxCarryDaysFor({ from: "2020-01-02", to: "2020-06-30" })).toBeUndefined();
  });

  it("counts the warm-up of a game: its calendar begins long before its first day", () => {
    // 405 calendar days are read before the start: a game of September 2009 still reaches August 2008.
    expect(warmupLookbackDays(DEFAULT_WARMUP_BARS)).toBe(405);
    expect(fxCarryDaysForGame("2009-10-04", "2009-11-03")).toBe(17);
    expect(fxCarryDaysForGame("2009-10-05", "2009-11-04")).toBeUndefined();
    expect(fxCarryDaysForGame("2008-07-01", "2008-07-31")).toBeUndefined();
    expect(fxCarryDaysForGame("2008-07-02", "2008-08-01")).toBe(17);
    expect(fxCarryDaysForGame("2020-01-02", "2020-06-30")).toBeUndefined();
  });

  it("is exactly long enough: the builder accepts the hole with 17 days of carry, not with 16", () => {
    const instrument: Instrument = { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" };
    const bars = datesBetween("2008-07-25", "2008-09-04").map((date) => ({ date, o: 10, h: 11, l: 9, c: 10 }));
    const fxEurPerUsd = Object.fromEntries(HOLE_FIXTURE.map((date) => [date, 0.65]));
    const build = (maxFxCarryDays: number | undefined) =>
      buildScenario({ id: "hole", instruments: [instrument], bars: { BTCUSDT: bars }, fxEurPerUsd, start: "2008-07-30", end: "2008-09-04", warmupBars: 3, maxFxCarryDays, feeRate: 0, startingCashEur: 1_000 });

    expect(() => build(undefined)).toThrow(expect.objectContaining({ code: "fx_stale" }));
    expect(() => build(16)).toThrow(expect.objectContaining({ code: "fx_stale" }));
    const scenario = build(fxCarryDaysFor({ from: "2008-07-25", to: "2008-09-04" }));
    // Three warm-up days, then every day from 30 July to 4 September: the hole is played through.
    expect(scenario.days).toHaveLength(40);
    expect(scenario.fx.USD.every((fixing) => fixing === 0.65)).toBe(true);
  });
});

describe("fxSoundFrom", () => {
  it("is the first fixing of a history without a hole", () => {
    expect(fxSoundFrom(weekdays("2003-12-01", "2010-03-09", (date) => date < "2008-07-25" ? false : inHole(date)))).toBe("2003-12-01");
    expect(fxSoundFrom(weekdays("2003-12-01", "2004-12-31"))).toBe("2003-12-01");
  });

  it("bridges the known hole of August 2008", () => {
    expect(fxSoundFrom(HOLE_FIXTURE)).toBe("2008-07-25");
  });

  it("accepts a long weekend, and no more than the engine does", () => {
    // Thursday, then the Wednesday after: five days without a fixing, the most a fixing may be carried.
    expect(fxSoundFrom(["2025-04-16", "2025-04-17", "2025-04-23", "2025-04-24"])).toBe("2025-04-16");
    // One day more is a hole: the history is only usable after it.
    expect(fxSoundFrom(["2025-04-16", "2025-04-17", "2025-04-24", "2025-04-25"])).toBe("2025-04-24");
  });

  it("starts after the last hole nobody knows about", () => {
    const fixings = weekdays("2012-01-02", "2015-12-31", (date) => (date >= "2012-06-04" && date <= "2012-06-15") || (date >= "2014-03-03" && date <= "2014-03-14"));
    expect(fxSoundFrom(fixings)).toBe("2014-03-17");
  });

  it("has nothing to say without a fixing", () => {
    expect(fxSoundFrom([])).toBeUndefined();
    expect(fxSoundFrom(["2020-01-02"])).toBe("2020-01-02");
  });
});

/** Rules scaled down so that every start date of several years can be tried against the engine. */
const WARMUP = 20;
const LOOKBACK = warmupLookbackDays(WARMUP);

/**
 * What `loadScenario` and the engine would say of a one-month game on this instrument alone: the
 * bars and the fixings are cut the way `loadScenario` reads them, and the scenario is really built.
 */
function canBeBuilt(start: string, barDates: readonly string[], fxDates: readonly string[], quoteCcy: "EUR" | "USD" = "USD"): boolean {
  const end = periodEnd(start, 1);
  const historyFrom = addDays(start, -LOOKBACK);
  const instrument: Instrument = { id: "X", name: "X", assetClass: "stock_us", quoteCcy };
  const bars: DatedBar[] = barDates.filter((date) => date >= historyFrom && date <= end).map((date) => ({ date, o: 10, h: 11, l: 9, c: 10 }));
  const fxEurPerUsd = Object.fromEntries(fxDates.filter((date) => date >= addDays(historyFrom, -7) && date <= end).map((date) => [date, 0.8]));
  try {
    buildScenario({
      id: "probe",
      instruments: [instrument],
      bars: { X: bars },
      fxEurPerUsd,
      start,
      end,
      warmupBars: WARMUP,
      maxFxCarryDays: fxCarryDaysForGame(start, end, WARMUP),
      feeRate: 0,
      startingCashEur: 1_000,
    });
    return true;
  } catch (error) {
    if (error instanceof ScenarioBuildError) return false;
    throw error;
  }
}

function playableFrom(barDates: readonly string[], fxDates: readonly string[]): string | undefined {
  const soundFrom = fxSoundFrom(fxDates);
  if (soundFrom === undefined) return undefined;
  return playableFromDates(barDates, { warmupBars: WARMUP, lookbackDays: LOOKBACK, fxSoundFrom: soundFrom });
}

/** Every start from `from` to `to` that the engine accepts, and every one it refuses. */
function tryEveryStart(from: string, to: string, barDates: readonly string[], fxDates: readonly string[]): { accepted: string[]; refused: string[] } {
  const accepted: string[] = [];
  const refused: string[] = [];
  for (const start of datesBetween(from, to)) (canBeBuilt(start, barDates, fxDates) ? accepted : refused).push(start);
  return { accepted, refused };
}

describe("playableFromDates agrees with the engine", () => {
  const FX = weekdays("2010-03-01", "2011-12-31");

  it.each([
    ["a stock listed after the EUR/USD history begins", weekdays("2010-06-01", "2011-12-31"), "2010-06-29"],
    ["a stock listed long before the EUR/USD history begins", weekdays("2009-01-01", "2011-12-31"), "2010-03-27"],
    ["a crypto, which trades every day", datesBetween("2010-06-01", "2011-12-31"), "2010-06-21"],
    ["a crypto listed before the EUR/USD history begins", datesBetween("2010-01-01", "2011-12-31"), "2010-03-21"],
  ])("for %s: every start from that date on is accepted, and none before", (_label, barDates, expected) => {
    const from = playableFrom(barDates, FX);
    expect(from).toBe(expected);

    const { accepted, refused } = tryEveryStart("2009-12-01", "2011-11-30", barDates, FX);
    expect(accepted[0]).toBe(expected);
    expect(refused.every((start) => start < expected)).toBe(true);
    expect(accepted).toEqual(datesBetween(expected, "2011-11-30"));
  });

  it("waits for the end of a long suspension: too few bars before, then nothing to trade", () => {
    // No bar from 2011-03-01 to 2011-05-31: a quarter without trading.
    const barDates = weekdays("2010-06-01", "2011-12-31", (date) => date >= "2011-03-01" && date <= "2011-05-31");

    const from = playableFrom(barDates, FX);
    const { accepted, refused } = tryEveryStart("2010-05-01", "2011-11-30", barDates, FX);

    // Starts before the suspension were fine, and some inside it are refused: the date given is the
    // one from which every start is accepted, for good.
    expect(refused.some((start) => start > "2011-03-01")).toBe(true);
    const lastRefused = refused.at(-1) as string;
    expect(from).toBe(addDays(lastRefused, 1));
    // Trading resumes on 2011-06-01: the twentieth bar after that is the one of 2011-06-28.
    expect(from).toBe("2011-06-29");
    expect(datesBetween(from as string, "2011-11-30").every((start) => accepted.includes(start))).toBe(true);
  });

  it("waits for a month without a bar to be over, even when the warm-up would do", () => {
    // 35 days without a bar: a one-month game inside them would have nothing to trade.
    const barDates = datesBetween("2010-06-01", "2011-12-31", (date) => date < "2011-07-01" || date > "2011-08-04");

    const from = playableFrom(barDates, FX);
    const { accepted, refused } = tryEveryStart("2010-05-01", "2011-11-30", barDates, FX);

    expect(refused.some((start) => start >= "2011-07-01")).toBe(true);
    expect((from as string) > (refused.at(-1) as string)).toBe(true);
    expect(datesBetween(from as string, "2011-11-30").every((start) => accepted.includes(start))).toBe(true);
    // Never more than a few days too careful: the last refused start is close behind.
    expect(Date.parse(from as string) - Date.parse(refused.at(-1) as string)).toBeLessThanOrEqual(4 * 86_400_000);
  });

  it("plays through the hole of August 2008, warm-up included, as if it were a long weekend", () => {
    const fx = weekdays("2007-06-01", "2009-12-31", inHole);
    const barDates = datesBetween("2008-01-01", "2009-12-31");

    expect(playableFrom(barDates, fx)).toBe("2008-01-21");
    const { accepted, refused } = tryEveryStart("2008-01-01", "2009-11-30", barDates, fx);
    expect(refused).toEqual(datesBetween("2008-01-01", "2008-01-20"));
    // Every start whose warm-up or whose period crosses the hole is among the accepted ones.
    expect(accepted).toContain("2008-07-10");
    expect(accepted).toContain("2008-08-12");
    expect(accepted).toContain("2008-09-10");
  });

  it("does not reach back across a hole nobody knows about", () => {
    const fx = weekdays("2010-03-01", "2011-12-31", (date) => date >= "2011-02-07" && date <= "2011-02-18");
    const barDates = datesBetween("2010-06-01", "2011-12-31");

    const from = playableFrom(barDates, fx);
    const { accepted, refused } = tryEveryStart("2010-05-01", "2011-11-30", barDates, fx);

    expect(fxSoundFrom(fx)).toBe("2011-02-21");
    // The first bar the history covers is that of 2011-02-21: twenty warm-up bars later comes the first start.
    expect(from).toBe("2011-03-13");
    expect(refused.at(-1)).toBe("2011-03-12");
    expect(datesBetween(from as string, "2011-11-30").every((start) => accepted.includes(start))).toBe(true);
  });

  it("says nothing of an instrument that has no bar to trade after its warm-up", () => {
    const rules = { warmupBars: 20, lookbackDays: 60, fxSoundFrom: "2010-03-01" };
    expect(playableFromDates([], rules)).toBeUndefined();
    expect(playableFromDates(weekdays("2010-06-01", "2010-06-28"), rules)).toBeUndefined();
    expect(playableFromDates(weekdays("2010-06-01", "2010-06-29"), rules)).toBe("2010-06-29");
    // Twenty bars of its own, but all of them before the EUR/USD history begins.
    expect(playableFromDates(weekdays("2010-01-01", "2010-03-26"), rules)).toBeUndefined();
  });
});

describe("latestFinalDay", () => {
  it.each([
    ["while it is the same day everywhere", "2026-12-08T15:00:00Z", "2026-12-07"],
    ["after midnight in Paris and in London, where New York is still on the day before", "2026-12-09T02:00:00Z", "2026-12-07"],
    ["just before midnight in New York", "2026-12-09T04:59:00Z", "2026-12-07"],
    ["once the day is over in New York too", "2026-12-09T05:00:00Z", "2026-12-08"],
    ["in summer, when New York is four hours behind UTC", "2026-07-02T03:59:00Z", "2026-06-30"],
  ])("is yesterday where the day began the latest: %s", (_label, now, expected) => {
    expect(latestFinalDay(Date.parse(now))).toBe(expected);
  });
});

describe("the availability read from the bar cache", () => {
  it("gives the dates the made-up histories allow, with the real warm-up of 250 bars", async () => {
    const test = await startApp({ market: true });
    const read = createAvailabilityReader({ db: test.db, now: () => Date.parse(MARKET_NOW) });

    const availability = read();

    expect(Object.fromEntries(availability.playableFrom)).toEqual({
      // 250 weekdays after the first EUR/USD fixing, Monday 2003-12-01: the last one is Friday 2004-11-12.
      "MC.PA": "2004-11-13",
      AAPL: "2004-11-13",
      MSFT: "2004-11-13",
      // 250 weekdays after its listing on 2006-06-01.
      "AIR.PA": "2007-05-17",
      // 250 days after its listing on 2008-01-01.
      BTCUSDT: "2008-09-07",
    });
    expect(availability.earliestStart).toBe("2004-11-13");
    expect(availability.latestEnd).toBe(MARKET_LAST_DAY);
    // Nothing was fetched to answer.
    expect(test.market?.calls).toEqual([]);
  });

  it("agrees with the real loader on both sides of every date it gives", async () => {
    const test = await startApp({ market: true });
    const market = test.market;
    if (!market) throw new Error("no market");
    const { playableFrom } = createAvailabilityReader({ db: test.db, now: () => Date.parse(MARKET_NOW) })();
    const load = (instrumentId: string, start: string) => {
      const end = periodEnd(start, 1);
      return loadScenario(market.cache, { id: "probe", instrumentIds: [instrumentId], start, end, feeRate: 0.001, startingCashEur: 1_000, maxFxCarryDays: fxCarryDaysForGame(start, end) });
    };

    expect(playableFrom.size).toBe(5);
    for (const [instrumentId, from] of playableFrom) {
      const scenario = await load(instrumentId, from);
      expect(scenario.startIndex).toBe(250);
      await expect(load(instrumentId, addDays(from, -1))).rejects.toBeInstanceOf(ScenarioBuildError);
      // And a year later, and at the very end of the history.
      await expect(load(instrumentId, addDays(from, 365))).resolves.toBeDefined();
      await expect(load(instrumentId, "2010-02-10")).resolves.toBeDefined();
    }
    expect(market.calls).toEqual([]);
  });

  it("follows the cache: an instrument appears once its history is fetched, and the answer is not computed again in between", async () => {
    const histories = madeUpHistories();
    const airbus = histories["AIR.PA"] ?? [];
    delete histories["AIR.PA"];
    const test = await startApp({ market: { histories } });
    const market = test.market;
    if (!market) throw new Error("no market");
    const read = createAvailabilityReader({ db: test.db, now: () => Date.parse(MARKET_NOW) });

    const before = read();
    expect(before.playableFrom.has("AIR.PA")).toBe(false);
    expect(read().playableFrom).toBe(before.playableFrom);

    market.histories["AIR.PA"] = airbus;
    await market.cache.getDailyBars("AIR.PA", "1999-01-01", MARKET_LAST_DAY);

    const after = read();
    expect(after.playableFrom.get("AIR.PA")).toBe("2007-05-17");
    expect(after.playableFrom).not.toBe(before.playableFrom);
  });

  it("is not computed again after a fetch that failed: only one that succeeded can have changed the cache", async () => {
    const test = await startApp({ market: { cachedUntil: "2010-01-31" } });
    const market = test.market;
    if (!market) throw new Error("no market");
    const read = createAvailabilityReader({ db: test.db, now: () => Date.parse(MARKET_NOW) });
    const before = read();
    const failures = () => Number(test.db.prepare("SELECT COUNT(*) AS n FROM fetch_log WHERE ok = 0").get()?.n);

    // A machine that is offline: every attempt adds a failure to the log, and changes no bar.
    market.failWith(new Error("getaddrinfo ENOTFOUND query1.finance.yahoo.com"));
    for (const id of ["MC.PA", "AAPL", "EURUSD=X"]) await expect(market.cache.getDailyBars(id, "2010-02-01", "2010-03-04")).rejects.toThrow("ENOTFOUND");
    expect(failures()).toBe(3);

    // The very same answer, not one computed again from the 26 series.
    expect(read().playableFrom).toBe(before.playableFrom);

    market.failWith(undefined);
    await market.cache.getDailyBars("MC.PA", "2010-02-01", "2010-03-04");
    const after = read();
    expect(after.playableFrom).not.toBe(before.playableFrom);
    expect(after.playableFrom).toEqual(before.playableFrom);
    // And it settles again on that one, whatever fails afterwards.
    market.failWith(new Error("offline again"));
    await expect(market.cache.getDailyBars("AAPL", "2010-02-01", "2010-03-04")).rejects.toThrow("offline again");
    expect(read().playableFrom).toBe(after.playableFrom);
  });

  it("has nothing to offer on an empty cache", async () => {
    const test = await startApp();
    const read = createAvailabilityReader({ db: test.db, now: () => Date.parse(MARKET_NOW) });

    expect(read()).toEqual({ playableFrom: new Map(), earliestStart: undefined, latestEnd: MARKET_LAST_DAY });
  });
});
