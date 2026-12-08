import { describe, expect, it } from "vitest";
import { fakeFetch, fixtureJson, fixtureText, response } from "./__fixtures__/load.ts";
import { ProviderError } from "./provider.ts";
import { createHttpQueue } from "./queue.ts";
import { eurPerUsdByDate } from "./universe.ts";
import { createYahooProvider, parseYahooChart } from "./yahoo.ts";

/** Long after every recorded bar except those of the "live day" fixture. */
const LATER = Date.parse("2026-12-08T19:00:00Z");

/** The recorded payload as plain data the tests may damage. */
function chartOf(name: string): any {
  return (fixtureJson(name) as any).chart.result[0];
}

function wrap(result: unknown): unknown {
  return { chart: { result: [result], error: null } };
}

function providerAnswering(status: number, body: string, now = LATER) {
  const net = fakeFetch(() => response(status, body));
  const provider = createYahooProvider({ queue: createHttpQueue({ fetch: net.fetch, minSpacingMs: 0 }), now: () => now });
  return { net, provider };
}

describe("parseYahooChart", () => {
  it("reads a Paris stock: dates in Paris time, raw (split-adjusted) prices, volume", () => {
    const chart = parseYahooChart(fixtureJson("yahoo-MC.PA-2020.json"), "MC.PA", LATER);

    expect(chart).toMatchObject({ symbol: "MC.PA", currency: "EUR", exchangeTz: "Europe/Paris", instrumentType: "EQUITY" });
    expect(chart.bars).toHaveLength(30);
    expect(chart.bars[0]).toEqual({
      date: "2020-02-17",
      o: 415.75,
      h: 418.6000061035156,
      l: 414.04998779296875,
      // `close`, not `adjclose` (364.64): dividends are ignored on purpose.
      c: 414.3999938964844,
      volume: 310146,
    });
    expect(chart.bars.at(-1)?.date).toBe("2020-03-27");
    expect(chart.bars.map((bar) => bar.date)).toEqual([...chart.bars.map((bar) => bar.date)].sort());
  });

  it("reads a US stock: dates in New York time, across the March clock change", () => {
    const chart = parseYahooChart(fixtureJson("yahoo-AAPL-2020.json"), "AAPL", LATER);

    expect(chart).toMatchObject({ currency: "USD", exchangeTz: "America/New_York" });
    expect(chart.bars).toHaveLength(29);
    // 2020-02-17 was Presidents' Day: the first bar is the 18th.
    expect(chart.bars[0]?.date).toBe("2020-02-18");
    expect(chart.bars.map((bar) => bar.date)).toContain("2020-03-09");
    expect(chart.bars.at(-1)?.date).toBe("2020-03-27");
  });

  it("skips the days Yahoo returns with null prices", () => {
    const raw = chartOf("yahoo-MC.PA-2020.json");
    const quote = raw.indicators.quote[0];
    // 2020-02-18: a fully empty row. 2020-02-19: only the close is missing.
    for (const column of ["open", "high", "low", "close", "volume"]) quote[column][1] = null;
    quote.close[2] = null;

    const chart = parseYahooChart(wrap(raw), "MC.PA", LATER);

    expect(chart.bars).toHaveLength(28);
    expect(chart.bars.slice(0, 2).map((bar) => bar.date)).toEqual(["2020-02-17", "2020-02-20"]);
  });

  it("skips the null rows of a real hole: EUR/USD in August 2008", () => {
    // 30 recorded rows, 16 of them null: 1-7 August and 11-25 August.
    const chart = parseYahooChart(fixtureJson("yahoo-EURUSD-2008-hole.json"), "EURUSD=X", LATER);

    expect(chart.bars.map((bar) => bar.date)).toEqual([
      "2008-07-25", "2008-07-28", "2008-07-29", "2008-07-30", "2008-07-31",
      "2008-08-08",
      "2008-08-26", "2008-08-27", "2008-08-28", "2008-08-29",
      "2008-09-01", "2008-09-02", "2008-09-03", "2008-09-04",
    ]);
    // A currency never has volume: its bars are kept all the same.
    expect(chart.bars.every((bar) => bar.volume === 0)).toBe(true);
  });

  it("drops the zero-volume placeholder rows Yahoo adds to a stock on closed days", () => {
    const raw = chartOf("yahoo-MC.PA-2000-placeholders.json");
    const chart = parseYahooChart(wrap(raw), "MC.PA", LATER);
    const dates = chart.bars.map((bar) => bar.date);

    // The recording has 50 rows; 6 have no volume, and a close five times their open.
    expect(raw.timestamp).toHaveLength(50);
    expect(raw.indicators.quote[0].volume[5]).toBe(0);
    expect(raw.indicators.quote[0].close[5] / raw.indicators.quote[0].open[5]).toBeCloseTo(5, 6);

    expect(dates).toHaveLength(44);
    // Good Friday, Easter Monday and 1 May, plus three ordinary days Yahoo has no data for.
    for (const closed of ["2000-03-13", "2000-04-14", "2000-04-21", "2000-04-24", "2000-05-01", "2000-05-09"]) {
      expect(dates).not.toContain(closed);
    }
    expect(chart.bars.every((bar) => bar.volume > 0 && bar.c / bar.o < 1.2 && bar.c / bar.o > 0.8)).toBe(true);
  });

  it("drops a stock row whose volume is null", () => {
    const raw = chartOf("yahoo-MC.PA-2020.json");
    raw.indicators.quote[0].volume[0] = null;

    expect(parseYahooChart(wrap(raw), "MC.PA", LATER).bars[0]?.date).toBe("2020-02-18");
  });

  it("widens high and low so that they always contain open and close", () => {
    const raw = chartOf("yahoo-MC.PA-2020.json");
    const quote = raw.indicators.quote[0];
    // First row as recorded: o 415.75, h 418.60, l 414.05, c 414.40.
    quote.close[0] = 410;
    quote.open[1] = 500;

    const [first, second] = parseYahooChart(wrap(raw), "MC.PA", LATER).bars;

    expect(first).toMatchObject({ o: 415.75, h: 418.6000061035156, l: 410, c: 410 });
    expect(second).toMatchObject({ o: 500, h: 500 });
    // Recorded bars are left as they are.
    const recorded = parseYahooChart(fixtureJson("yahoo-MC.PA-2020.json"), "MC.PA", LATER).bars;
    expect(recorded.every((bar) => bar.l <= Math.min(bar.o, bar.c) && bar.h >= Math.max(bar.o, bar.c))).toBe(true);
    expect(recorded[0]).toMatchObject({ h: 418.6000061035156, l: 414.04998779296875 });
  });

  it("dates EUR/USD bars in London time: a summer bar stamped 23:00 UTC belongs to the next day", () => {
    const raw = chartOf("yahoo-EURUSD-2024-dst.json");
    const chart = parseYahooChart(wrap(raw), "EURUSD=X", LATER);
    const dates = chart.bars.map((bar) => bar.date);

    // The recording really is stamped at London midnight on both sides of the clock change.
    expect(new Date(raw.timestamp[0] * 1000).toISOString()).toBe("2024-03-18T00:00:00.000Z");
    expect(new Date(raw.timestamp[10] * 1000).toISOString()).toBe("2024-03-31T23:00:00.000Z");

    expect(chart.exchangeTz).toBe("Europe/London");
    expect(dates[0]).toBe("2024-03-18");
    expect(dates[10]).toBe("2024-04-01");
    expect(dates).not.toContain("2024-03-31");
    expect(dates.at(-1)).toBe("2024-04-12");
    // Monday to Friday only, on both sides of the change.
    for (const date of dates) expect([1, 2, 3, 4, 5]).toContain(new Date(`${date}T00:00:00Z`).getUTCDay());
    expect(dates).toHaveLength(20);
  });

  it("drops the bar of the day still in progress on the exchange", () => {
    const payload = fixtureJson("yahoo-AAPL-live-day.json");

    // Recorded on 2026-12-08 during the New York session: the last bar is that unfinished day.
    const during = parseYahooChart(payload, "AAPL", Date.parse("2026-12-08T19:00:00Z"));
    expect(during.bars).toHaveLength(8);
    expect(during.bars.at(-1)?.date).toBe("2026-12-07");

    // 22:00 in New York: the session is over but the date has not changed there (it has in UTC).
    const evening = parseYahooChart(payload, "AAPL", Date.parse("2026-12-09T03:00:00Z"));
    expect(evening.bars.at(-1)?.date).toBe("2026-12-07");

    // Past midnight in New York: the bar is final.
    const nextDay = parseYahooChart(payload, "AAPL", Date.parse("2026-12-09T05:30:00Z"));
    expect(nextDay.bars).toHaveLength(9);
    expect(nextDay.bars.at(-1)?.date).toBe("2026-12-08");
  });

  it("returns no bar when the range holds no trading day", () => {
    expect(parseYahooChart(fixtureJson("yahoo-MC.PA-empty-weekend.json"), "MC.PA", LATER).bars).toEqual([]);
  });

  it("fails clearly when the payload changes shape", () => {
    const withoutQuote = chartOf("yahoo-MC.PA-2020.json");
    delete withoutQuote.indicators.quote;
    expect(() => parseYahooChart(wrap(withoutQuote), "MC.PA", LATER)).toThrow(/yahoo MC\.PA: unexpected chart payload: chart\.result\.0\.indicators\.quote/);

    const textTimestamps = chartOf("yahoo-MC.PA-2020.json");
    textTimestamps.timestamp = textTimestamps.timestamp.map(String);
    expect(() => parseYahooChart(wrap(textTimestamps), "MC.PA", LATER)).toThrow(ProviderError);

    const shortColumn = chartOf("yahoo-MC.PA-2020.json");
    shortColumn.indicators.quote[0].close.pop();
    expect(() => parseYahooChart(wrap(shortColumn), "MC.PA", LATER)).toThrow(/do not line up/);

    expect(() => parseYahooChart("<html>blocked</html>", "MC.PA", LATER)).toThrow(ProviderError);
  });

  it("refuses bars that are not daily (a downsampled answer)", () => {
    const monthly = chartOf("yahoo-MC.PA-2020.json");
    monthly.meta.dataGranularity = "1mo";

    expect(() => parseYahooChart(wrap(monthly), "MC.PA", LATER)).toThrow(/expected daily bars, got granularity "1mo"/);
  });
});

describe("createYahooProvider", () => {
  it("asks for an explicit period of daily bars and keeps the requested dates, bounds included", async () => {
    const { net, provider } = providerAnswering(200, fixtureText("yahoo-MC.PA-2020.json"));

    const bars = await provider.getDailyBars("MC.PA", "2020-02-24", "2020-03-06");

    expect(bars.map((bar) => bar.date)).toEqual([
      "2020-02-24", "2020-02-25", "2020-02-26", "2020-02-27", "2020-02-28",
      "2020-03-02", "2020-03-03", "2020-03-04", "2020-03-05", "2020-03-06",
    ]);
    expect(net.urls).toHaveLength(1);
    const url = new URL(net.urls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://query1.finance.yahoo.com/v8/finance/chart/MC.PA");
    expect(url.searchParams.get("interval")).toBe("1d");
    expect(url.searchParams.has("range")).toBe(false);
    // The period brackets the requested dates with a margin, in Unix seconds.
    expect(Number(url.searchParams.get("period1"))).toBe(Date.parse("2020-02-23T00:00:00Z") / 1000);
    expect(Number(url.searchParams.get("period2"))).toBe(Date.parse("2020-03-08T00:00:00Z") / 1000);
  });

  it("escapes the symbol in the URL", async () => {
    const { net, provider } = providerAnswering(200, fixtureText("yahoo-EURUSD-2024-dst.json"));

    await provider.getDailyBars("EURUSD=X", "2024-03-18", "2024-04-12");

    expect(net.urls[0]).toContain("/v8/finance/chart/EURUSD%3DX?");
  });

  it("exposes what Yahoo says about the symbol", async () => {
    const { provider } = providerAnswering(200, fixtureText("yahoo-AAPL-2020.json"));

    const chart = await provider.getChart("AAPL", "2020-02-17", "2020-03-27");

    expect(chart).toMatchObject({ symbol: "AAPL", currency: "USD", exchangeTz: "America/New_York" });
    expect(chart?.bars).toHaveLength(29);
  });

  it("never returns the unfinished day, whatever range is asked", async () => {
    const now = Date.parse("2026-12-08T19:00:00Z");
    const { provider } = providerAnswering(200, fixtureText("yahoo-AAPL-live-day.json"), now);

    const bars = await provider.getDailyBars("AAPL", "2026-11-25", "2026-12-31");

    expect(bars.at(-1)?.date).toBe("2026-12-07");
  });

  it("reports an unknown symbol", async () => {
    const { provider } = providerAnswering(404, fixtureText("yahoo-not-found.json"));

    const error = await provider.getDailyBars("NOSUCHSYM.PA", "2026-11-25", "2026-12-07").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ provider: "yahoo", kind: "unknown_symbol", symbol: "NOSUCHSYM.PA" });
    expect((error as Error).message).toContain("No data found, symbol may be delisted");
  });

  it("treats a range before the first trade as empty, not as an error", async () => {
    const { provider } = providerAnswering(400, fixtureText("yahoo-META-before-first-trade.json"));

    expect(await provider.getDailyBars("META", "1999-01-01", "1999-01-31")).toEqual([]);
    expect(await provider.getChart("META", "1999-01-01", "1999-01-31")).toBeNull();
  });

  it("reports any other refusal, and a body that is not JSON", async () => {
    const refused = providerAnswering(400, '{"chart":{"result":null,"error":{"code":"Bad Request","description":"Invalid input - interval=1x is not supported"}}}');
    await expect(refused.provider.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).rejects.toMatchObject({
      kind: "http_error",
      message: expect.stringContaining("HTTP 400: Invalid input"),
    });

    const html = providerAnswering(200, "<html>Too many requests</html>");
    await expect(html.provider.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).rejects.toMatchObject({
      kind: "unexpected_response",
    });
  });

  it("makes no call for an inverted range and rejects malformed dates", async () => {
    const { net, provider } = providerAnswering(200, fixtureText("yahoo-MC.PA-2020.json"));

    expect(await provider.getDailyBars("MC.PA", "2020-03-27", "2020-02-17")).toEqual([]);
    await expect(provider.getDailyBars("MC.PA", "17/02/2020", "2020-03-27")).rejects.toThrow(RangeError);
    expect(net.urls).toHaveLength(0);
  });
});

describe("eurPerUsdByDate", () => {
  it("inverts Yahoo's USD-per-EUR close into EUR per 1 USD", () => {
    const chart = parseYahooChart(fixtureJson("yahoo-EURUSD-2024-dst.json"), "EURUSD=X", LATER);

    const fixings = eurPerUsdByDate(chart.bars);

    expect(Object.keys(fixings)).toHaveLength(20);
    // Recorded close on 2024-04-01: 1.0792726278305054 USD for 1 EUR.
    expect(fixings["2024-04-01"]).toBeCloseTo(1 / 1.0792726278305054, 12);
    expect(fixings["2024-04-01"]).toBeCloseTo(0.92655, 5);
    expect(fixings["2024-03-31"]).toBeUndefined();
  });
});
