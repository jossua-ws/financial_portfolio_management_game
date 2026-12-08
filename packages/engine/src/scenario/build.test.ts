import { describe, expect, it } from "vitest";
import type { Instrument } from "../types.ts";
import type { BuildScenarioInput, DatedBar } from "./build.ts";
import {
  buildScenario,
  DEFAULT_WARMUP_BARS,
  MAX_FX_CARRY_DAYS,
  MAX_PLAUSIBLE_VALUE,
  MIN_PLAUSIBLE_VALUE,
  ScenarioBuildError,
} from "./build.ts";

const STOCK: Instrument = { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" };
const US_STOCK: Instrument = { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" };
const CRYPTO: Instrument = { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" };

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
}

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

function datesBetween(from: string, to: string, keep: (date: string) => boolean = () => true): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) if (keep(date)) dates.push(date);
  return dates;
}

/** A bar whose prices encode its day of the month, so a misplaced bar is visible. */
function bar(date: string): DatedBar {
  const base = 100 + Number(date.slice(8));
  return { date, o: base, h: base + 2, l: base - 2, c: base + 1 };
}

/** One bar per day, every day (a crypto asset). */
function everyDay(from: string, to: string): DatedBar[] {
  return datesBetween(from, to).map(bar);
}

/** One bar per weekday, except on the given holidays (a stock). */
function weekdays(from: string, to: string, holidays: string[] = []): DatedBar[] {
  return datesBetween(from, to, (date) => !isWeekend(date) && !holidays.includes(date)).map(bar);
}

/** A fixing on every weekday, except on the given holidays. */
function fixings(from: string, to: string, rate: (date: string) => number = () => 0.9, holidays: string[] = []): Record<string, number> {
  const fx: Record<string, number> = {};
  for (const date of datesBetween(from, to, (d) => !isWeekend(d) && !holidays.includes(d))) fx[date] = rate(date);
  return fx;
}

/** Stock + crypto around March 2024. 2024-03-11 is a Monday. */
function baseInput(overrides: Partial<BuildScenarioInput> = {}): BuildScenarioInput {
  return {
    id: "test",
    instruments: [STOCK, CRYPTO],
    bars: {
      "MC.PA": weekdays("2024-01-01", "2024-04-30"),
      BTCUSDT: everyDay("2024-01-01", "2024-04-30"),
    },
    fxEurPerUsd: fixings("2023-12-25", "2024-04-30"),
    start: "2024-03-11",
    end: "2024-03-24",
    warmupBars: 5,
    feeRate: 0.001,
    startingCashEur: 10_000,
    ...overrides,
  };
}

function catchBuildError(input: BuildScenarioInput): ScenarioBuildError {
  try {
    buildScenario(input);
  } catch (error) {
    if (error instanceof ScenarioBuildError) return error;
    throw error;
  }
  throw new Error("buildScenario did not throw");
}

function barsBeforeStart(scenario: ReturnType<typeof buildScenario>, id: string): number {
  return (scenario.bars[id] ?? []).slice(0, scenario.startIndex).filter((b) => b !== null).length;
}

describe("calendar", () => {
  it("is the union of the days on which at least one instrument trades, warm-up included", () => {
    const scenario = buildScenario(baseInput());

    // The stock's 5 warm-up bars are the week of 2024-03-04; the crypto asset fills the weekends.
    expect(scenario.days).toEqual(datesBetween("2024-03-04", "2024-03-24"));
    expect(scenario.days).toHaveLength(21);
    expect(scenario.startIndex).toBe(7);
    expect(scenario.days[scenario.startIndex]).toBe("2024-03-11");
  });

  it("puts null where an instrument is closed and its own bar everywhere else", () => {
    const scenario = buildScenario(baseInput());
    const stock = scenario.bars["MC.PA"] ?? [];
    const crypto = scenario.bars["BTCUSDT"] ?? [];

    expect(stock).toHaveLength(scenario.days.length);
    expect(crypto).toHaveLength(scenario.days.length);
    for (const [i, day] of scenario.days.entries()) {
      expect(crypto[i]).toEqual({ o: 100 + Number(day.slice(8)), h: 102 + Number(day.slice(8)), l: 98 + Number(day.slice(8)), c: 101 + Number(day.slice(8)) });
      if (isWeekend(day)) expect(stock[i]).toBeNull();
      else expect(stock[i]).toEqual(crypto[i]);
    }
    // Saturday 2024-03-09 and Sunday 2024-03-10.
    expect(stock.slice(5, 7)).toEqual([null, null]);
  });

  it("leaves out the days on which nothing trades, and keeps a holiday only one market observes", () => {
    const goodFriday = "2024-03-29";
    const scenario = buildScenario(
      baseInput({
        instruments: [STOCK, US_STOCK],
        bars: { "MC.PA": weekdays("2024-01-01", "2024-04-30", [goodFriday]), AAPL: weekdays("2024-01-01", "2024-04-30") },
        start: "2024-03-25",
        end: "2024-04-02",
      }),
    );

    expect(scenario.days.slice(scenario.startIndex)).toEqual([
      "2024-03-25", "2024-03-26", "2024-03-27", "2024-03-28", "2024-03-29", "2024-04-01", "2024-04-02",
    ]);
    const friday = scenario.days.indexOf(goodFriday);
    expect(scenario.bars["MC.PA"]?.[friday]).toBeNull();
    expect(scenario.bars["AAPL"]?.[friday]).not.toBeNull();
  });

  it("stops at `end` and ignores the bars after it", () => {
    const scenario = buildScenario(baseInput({ end: "2024-03-20" }));

    expect(scenario.days.at(-1)).toBe("2024-03-20");
  });

  it("accepts bars in any order", () => {
    const input = baseInput();
    const shuffled = baseInput({
      bars: { "MC.PA": [...(input.bars["MC.PA"] ?? [])].reverse(), BTCUSDT: [...(input.bars["BTCUSDT"] ?? [])].reverse() },
    });

    expect(buildScenario(shuffled)).toEqual(buildScenario(input));
  });
});

describe("startIndex", () => {
  it("is the first day on or after `start`", () => {
    // Saturday 2024-03-09: the crypto asset trades, so the game starts that day.
    const withCrypto = buildScenario(baseInput({ start: "2024-03-09" }));
    expect(withCrypto.days[withCrypto.startIndex]).toBe("2024-03-09");

    // Stocks only: the first playable day is the Monday.
    const stocksOnly = buildScenario(baseInput({ instruments: [STOCK], start: "2024-03-09" }));
    expect(stocksOnly.days[stocksOnly.startIndex]).toBe("2024-03-11");
    expect(stocksOnly.days[stocksOnly.startIndex - 1]).toBe("2024-03-08");
  });

  it("is 0 when no warm-up is asked", () => {
    const scenario = buildScenario(baseInput({ warmupBars: 0 }));

    expect(scenario.startIndex).toBe(0);
    expect(scenario.days[0]).toBe("2024-03-11");
  });
});

describe("warm-up", () => {
  it("is counted in each instrument's own bars", () => {
    const scenario = buildScenario(baseInput({ warmupBars: 20 }));

    // 20 stock bars take 4 weeks; the crypto asset gets every day of those weeks.
    expect(scenario.days[0]).toBe("2024-02-12");
    expect(barsBeforeStart(scenario, "MC.PA")).toBe(20);
    expect(barsBeforeStart(scenario, "BTCUSDT")).toBe(28);
    expect(scenario.startIndex).toBe(28);
  });

  it("goes back as far as the instrument with the sparsest history needs", () => {
    // The US stock was suspended for all of February: its 10 bars reach back into January.
    const suspended = weekdays("2024-01-01", "2024-04-30").filter((b) => !b.date.startsWith("2024-02"));
    const scenario = buildScenario(
      baseInput({
        instruments: [STOCK, US_STOCK],
        bars: { "MC.PA": weekdays("2024-01-01", "2024-04-30"), AAPL: suspended },
        warmupBars: 10,
      }),
    );

    // March has 6 weekdays before the 11th, so 4 more come from the end of January.
    expect(scenario.days[0]).toBe("2024-01-26");
    expect(barsBeforeStart(scenario, "AAPL")).toBe(10);
    expect(barsBeforeStart(scenario, "MC.PA")).toBeGreaterThan(10);
  });

  it("defaults to 250 bars", () => {
    expect(DEFAULT_WARMUP_BARS).toBe(250);
    const input = baseInput({
      instruments: [CRYPTO],
      bars: { BTCUSDT: everyDay("2023-01-01", "2024-04-30") },
      fxEurPerUsd: fixings("2022-12-26", "2024-04-30"),
    });
    delete input.warmupBars;

    const scenario = buildScenario(input);

    expect(scenario.startIndex).toBe(250);
    expect(scenario.days[0]).toBe(addDays("2024-03-11", -250));
  });

  it("throws a typed error naming the instrument that lacks history", () => {
    // Listed on 2024-03-01: 6 bars before the start.
    const error = catchBuildError(
      baseInput({ bars: { "MC.PA": weekdays("2024-03-01", "2024-04-30"), BTCUSDT: everyDay("2024-01-01", "2024-04-30") }, warmupBars: 7 }),
    );

    expect(error).toMatchObject({ name: "ScenarioBuildError", code: "insufficient_warmup", instrumentId: "MC.PA" });
    expect(error.message).toBe("Instrument MC.PA has 6 bars before 2024-03-11, 7 are required");
  });

  it("accepts an instrument that has exactly the bars required", () => {
    const scenario = buildScenario(
      baseInput({ bars: { "MC.PA": weekdays("2024-03-01", "2024-04-30"), BTCUSDT: everyDay("2024-01-01", "2024-04-30") }, warmupBars: 6 }),
    );

    expect(scenario.days[0]).toBe("2024-03-01");
    expect(barsBeforeStart(scenario, "MC.PA")).toBe(6);
  });

  it("names an instrument that has no bars at all", () => {
    const error = catchBuildError(baseInput({ bars: { BTCUSDT: everyDay("2024-01-01", "2024-04-30") } }));

    expect(error).toMatchObject({ code: "insufficient_warmup", instrumentId: "MC.PA" });
  });
});

describe("FX", () => {
  it("gives every day its own fixing and carries the last one over weekends and holidays", () => {
    // The rate encodes the date of the fixing; Monday 2024-03-18 is an FX holiday.
    const rate = (date: string) => 0.9 + Number(date.slice(8)) / 1000;
    const scenario = buildScenario(baseInput({ fxEurPerUsd: fixings("2023-12-25", "2024-04-30", rate, ["2024-03-18"]) }));
    const fxOn = (day: string) => scenario.fx.USD[scenario.days.indexOf(day)];

    expect(scenario.fx.USD).toHaveLength(scenario.days.length);
    expect(fxOn("2024-03-14")).toBe(rate("2024-03-14"));
    expect(fxOn("2024-03-15")).toBe(rate("2024-03-15"));
    // Saturday, Sunday and the holiday Monday keep Friday's fixing.
    expect(fxOn("2024-03-16")).toBe(rate("2024-03-15"));
    expect(fxOn("2024-03-17")).toBe(rate("2024-03-15"));
    expect(fxOn("2024-03-18")).toBe(rate("2024-03-15"));
    expect(fxOn("2024-03-19")).toBe(rate("2024-03-19"));
  });

  it("carries a fixing that predates the first day", () => {
    // Warm-up starts on Saturday 2024-03-02 here: the fixing is Friday's.
    const scenario = buildScenario(
      baseInput({
        instruments: [CRYPTO],
        start: "2024-03-07",
        fxEurPerUsd: { "2024-03-01": 0.91, ...fixings("2024-03-04", "2024-04-30") },
      }),
    );

    expect(scenario.days[0]).toBe("2024-03-02");
    expect(scenario.fx.USD.slice(0, 3)).toEqual([0.91, 0.91, 0.9]);
  });

  it("throws when a fixing would be carried more than 5 calendar days", () => {
    expect(MAX_FX_CARRY_DAYS).toBe(5);
    // Last fixing on Friday 2024-03-15: fine until Wednesday the 20th (5 days), stale on the 21st.
    const fx = fixings("2023-12-25", "2024-03-15");

    const fine = buildScenario(baseInput({ fxEurPerUsd: fx, end: "2024-03-20" }));
    expect(fine.fx.USD.at(-1)).toBe(0.9);

    const error = catchBuildError(baseInput({ fxEurPerUsd: fx, end: "2024-03-21" }));
    expect(error).toMatchObject({ code: "fx_stale", date: "2024-03-21" });
    expect(error.message).toContain("fixing of 2024-03-15 would be carried 6 days to 2024-03-21");
  });

  it("throws on a hole in the middle of the series too", () => {
    const fx = { ...fixings("2023-12-25", "2024-03-08"), ...fixings("2024-03-18", "2024-04-30") };

    expect(catchBuildError(baseInput({ fxEurPerUsd: fx }))).toMatchObject({ code: "fx_stale", date: "2024-03-14" });
  });

  it("lets the caller accept a longer carry for a period with a known hole", () => {
    // No fixing from Saturday 2024-03-09 to Sunday the 17th: Friday's is carried up to 9 days.
    const fx = { ...fixings("2023-12-25", "2024-03-08", () => 0.91), ...fixings("2024-03-18", "2024-04-30", () => 0.93) };

    expect(catchBuildError(baseInput({ fxEurPerUsd: fx, maxFxCarryDays: 8 }))).toMatchObject({ code: "fx_stale", date: "2024-03-17" });

    const scenario = buildScenario(baseInput({ fxEurPerUsd: fx, maxFxCarryDays: 9 }));
    expect(scenario.fx.USD[scenario.days.indexOf("2024-03-17")]).toBe(0.91);
    expect(scenario.fx.USD[scenario.days.indexOf("2024-03-18")]).toBe(0.93);
  });

  it("throws when there is no fixing on or before the first day", () => {
    // The calendar starts on 2024-03-04; the first fixing is the day after.
    const error = catchBuildError(baseInput({ fxEurPerUsd: fixings("2024-03-05", "2024-04-30") }));

    expect(error).toMatchObject({ code: "fx_missing", date: "2024-03-04" });
    expect(catchBuildError(baseInput({ fxEurPerUsd: {} }))).toMatchObject({ code: "fx_missing" });
  });

  it("rejects a malformed fixing", () => {
    expect(catchBuildError(baseInput({ fxEurPerUsd: { ...fixings("2023-12-25", "2024-04-30"), "2024-03-12": 0 } }))).toMatchObject({
      code: "invalid_input",
      date: "2024-03-12",
    });
  });
});

describe("output", () => {
  it("carries the scenario settings and only the engine's view of instruments and bars", () => {
    const withExtras = baseInput({
      instruments: [{ ...STOCK, provider: "yahoo" } as Instrument, CRYPTO],
      bars: {
        "MC.PA": weekdays("2024-01-01", "2024-04-30").map((b) => ({ ...b, volume: 1234 })),
        BTCUSDT: everyDay("2024-01-01", "2024-04-30"),
      },
    });

    const scenario = buildScenario(withExtras);

    expect(scenario).toMatchObject({ id: "test", feeRate: 0.001, startingCashEur: 10_000 });
    expect(scenario.instruments).toStrictEqual([STOCK, CRYPTO]);
    expect(Object.keys(scenario.bars)).toEqual(["MC.PA", "BTCUSDT"]);
    expect(Object.keys(scenario.bars["MC.PA"]?.[0] ?? {})).toEqual(["o", "h", "l", "c"]);
    expect(Object.keys(scenario)).toEqual(["id", "instruments", "days", "startIndex", "bars", "fx", "feeRate", "startingCashEur"]);
  });

  it("is pure: same input, same output, and the input is left untouched", () => {
    const input = baseInput();
    const before: unknown = JSON.parse(JSON.stringify(input));
    Object.freeze(input.instruments);
    Object.freeze(input.bars["MC.PA"]);
    Object.freeze(input.fxEurPerUsd);

    const first = buildScenario(input);
    const second = buildScenario(input);

    expect(second).toEqual(first);
    expect(input).toEqual(before);
    expect(first.instruments[0]).not.toBe(input.instruments[0]);
  });
});

describe("refusals", () => {
  it("throws when no instrument trades in the period", () => {
    const error = catchBuildError(baseInput({ start: "2024-05-01", end: "2024-05-31" }));

    expect(error).toMatchObject({ code: "no_playable_day" });
  });

  it("throws when one instrument has history but no bar in the period", () => {
    // Delisted at the end of February.
    const error = catchBuildError(
      baseInput({ bars: { "MC.PA": weekdays("2024-01-01", "2024-02-29"), BTCUSDT: everyDay("2024-01-01", "2024-04-30") } }),
    );

    expect(error).toMatchObject({ code: "no_bar_in_period", instrumentId: "MC.PA" });
  });

  it("rejects malformed arguments", () => {
    const codes = [
      baseInput({ start: "2024-03-25", end: "2024-03-11" }),
      baseInput({ start: "11/03/2024" }),
      baseInput({ end: "2024-02-30" }),
      baseInput({ instruments: [] }),
      baseInput({ instruments: [STOCK, STOCK] }),
      baseInput({ warmupBars: -1 }),
      baseInput({ warmupBars: 2.5 }),
      baseInput({ maxFxCarryDays: -1 }),
      baseInput({ feeRate: Number.NaN }),
      baseInput({ feeRate: 1 }),
      baseInput({ startingCashEur: -1 }),
    ].map((input) => catchBuildError(input).code);

    expect(codes).toEqual(codes.map(() => "invalid_input"));
  });

  it("rejects malformed bars, naming the instrument and the day", () => {
    const good = weekdays("2024-01-01", "2024-04-30");
    const withBars = (stock: DatedBar[]) => baseInput({ bars: { "MC.PA": stock, BTCUSDT: everyDay("2024-01-01", "2024-04-30") } });

    expect(catchBuildError(withBars([...good, bar("2024-03-12")]))).toMatchObject({
      code: "invalid_bar",
      instrumentId: "MC.PA",
      date: "2024-03-12",
    });
    expect(catchBuildError(withBars([...good.slice(1), { ...bar("2024-01-01"), l: Number.NaN }]))).toMatchObject({
      code: "invalid_bar",
      date: "2024-01-01",
    });
    expect(catchBuildError(withBars([...good.slice(1), { ...bar("2024-01-01"), o: 0 }]))).toMatchObject({ code: "invalid_bar" });
    expect(catchBuildError(withBars([...good, { ...bar("2024-03-12"), date: "12 March" }]))).toMatchObject({
      code: "invalid_bar",
      instrumentId: "MC.PA",
    });
  });
});

describe("implausible values", () => {
  const good = weekdays("2024-01-01", "2024-04-30");
  /** The stock's bars, with one field of the bar of 2024-03-13 (a playable day) replaced. */
  function withPrice(field: "o" | "h" | "l" | "c", value: number, date = "2024-03-13"): BuildScenarioInput {
    const stock = good.map((b) => (b.date === date ? { ...b, [field]: value } : b));
    return baseInput({ bars: { "MC.PA": stock, BTCUSDT: everyDay("2024-01-01", "2024-04-30") } });
  }

  it("keeps to a range no real price comes near", () => {
    expect(MIN_PLAUSIBLE_VALUE).toBe(1e-6);
    expect(MAX_PLAUSIBLE_VALUE).toBe(1e9);
  });

  it.each([
    ["an open that would overflow any portfolio", "o", 1e308],
    ["the largest number there is, as a high", "h", Number.MAX_VALUE],
    ["a close just above the range", "c", 1_000_000_000.000_001],
    ["a low just under the range", "l", 0.000_000_999],
    ["a close too small to mean anything", "c", 1e-300],
    ["the smallest number there is, as an open", "o", Number.MIN_VALUE],
    ["an infinite high", "h", Number.POSITIVE_INFINITY],
  ] as const)("refuses a bar with %s, naming the instrument and the day", (_label, field, value) => {
    expect(catchBuildError(withPrice(field, value))).toMatchObject({
      name: "ScenarioBuildError",
      code: "invalid_bar",
      instrumentId: "MC.PA",
      date: "2024-03-13",
    });
  });

  it("refuses such a bar in the warm-up history too: it would be drawn and feed the indicators", () => {
    expect(catchBuildError(withPrice("c", 1e308, "2024-03-05"))).toMatchObject({ code: "invalid_bar", date: "2024-03-05" });
  });

  it("ignores such a bar after the end of the scenario, like any other bar it does not use", () => {
    expect(buildScenario(withPrice("c", 1e308, "2024-04-02")).days.at(-1)).toBe("2024-03-24");
  });

  it("accepts the bounds themselves", () => {
    const stock = good.map((b) => (b.date === "2024-03-13" ? { ...b, o: 1e-6, h: 1e9, l: 1e-6, c: 1e9 } : b));
    const scenario = buildScenario(baseInput({ bars: { "MC.PA": stock, BTCUSDT: everyDay("2024-01-01", "2024-04-30") } }));

    expect(scenario.bars["MC.PA"]?.[scenario.days.indexOf("2024-03-13")]).toEqual({ o: 1e-6, h: 1e9, l: 1e-6, c: 1e9 });
  });

  it.each([
    ["a fixing that would overflow any conversion", 1e308],
    ["a fixing just above the range", 1_000_000_000.000_001],
    ["a fixing just under the range", 0.000_000_999],
    ["a fixing too small to mean anything", 1e-300],
  ])("refuses %s, naming the day", (_label, rate) => {
    const error = catchBuildError(baseInput({ fxEurPerUsd: { ...fixings("2023-12-25", "2024-04-30"), "2024-03-12": rate } }));

    expect(error).toMatchObject({ name: "ScenarioBuildError", code: "invalid_fx", date: "2024-03-12" });
    expect(error.instrumentId).toBeUndefined();
  });

  it("refuses an implausible fixing wherever it is, even on a day the calendar never reads", () => {
    const fx = { ...fixings("2023-12-25", "2024-04-30"), "2024-04-29": 1e308 };

    expect(catchBuildError(baseInput({ fxEurPerUsd: fx }))).toMatchObject({ code: "invalid_fx", date: "2024-04-29" });
  });

  it("accepts a fixing on either bound", () => {
    const fx = { ...fixings("2023-12-25", "2024-04-30"), "2024-03-12": 1e-6, "2024-03-13": 1e9 };
    const scenario = buildScenario(baseInput({ fxEurPerUsd: fx }));

    expect(scenario.fx.USD[scenario.days.indexOf("2024-03-12")]).toBe(1e-6);
    expect(scenario.fx.USD[scenario.days.indexOf("2024-03-13")]).toBe(1e9);
  });

  it("still reports a fixing that is not a positive number as a malformed argument", () => {
    for (const rate of [0, -0.9, Number.NaN, Number.POSITIVE_INFINITY]) {
      const fx = { ...fixings("2023-12-25", "2024-04-30"), "2024-03-12": rate };
      expect(catchBuildError(baseInput({ fxEurPerUsd: fx }))).toMatchObject({ code: "invalid_input", date: "2024-03-12" });
    }
  });
});
