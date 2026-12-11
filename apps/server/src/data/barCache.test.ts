import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { Db } from "../db/db.ts";
import { openDb } from "../db/db.ts";
import { fixtureJson } from "./__fixtures__/load.ts";
import {
  createBarCache,
  EmptyRefreshError,
  IncompleteAnswerError,
  loadScenario,
  MAX_LOGGED_ERROR_CHARS,
  UnknownInstrumentError,
  warmupLookbackDays,
} from "./barCache.ts";
import { parseBinanceKlines } from "./binance.ts";
import { addDays } from "./dates.ts";
import type { DailyBar, MarketDataProvider, ProviderId } from "./provider.ts";
import { ProviderError } from "./provider.ts";
import { parseYahooChart } from "./yahoo.ts";

const LATER = Date.parse("2026-12-08T19:00:00Z");

// Real bars, 2020-02-17 to 2020-03-27: 30 for LVMH, 29 for Apple, 40 for Bitcoin.
const MC = parseYahooChart(fixtureJson("yahoo-MC.PA-2020.json"), "MC.PA", LATER).bars;
const AAPL = parseYahooChart(fixtureJson("yahoo-AAPL-2020.json"), "AAPL", LATER).bars;
const BTC = parseBinanceKlines(fixtureJson("binance-BTCUSDT-2020.json"), "BTCUSDT");
// Real EUR/USD bars, 2024-03-18 to 2024-04-12.
const EURUSD = parseYahooChart(fixtureJson("yahoo-EURUSD-2024-dst.json"), "EURUSD=X", LATER).bars;

/** A flat bar on every weekday of a period. */
function weekdayBars(from: string, to: string, price: number): DailyBar[] {
  const bars: DailyBar[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) {
    const weekday = new Date(`${date}T00:00:00Z`).getUTCDay();
    if (weekday !== 0 && weekday !== 6) bars.push({ date, o: price, h: price, l: price, c: price, volume: 1000 });
  }
  return bars;
}

/** The bars a provider running late has published so far. */
function publishedUntil(bars: readonly DailyBar[], last: string): DailyBar[] {
  return bars.filter((bar) => bar.date <= last);
}

interface Call {
  symbol: string;
  from: string;
  to: string;
}

/** A provider that serves bars from memory and remembers what it was asked. */
function fakeProvider(id: ProviderId, source: Record<string, DailyBar[]>) {
  const calls: Call[] = [];
  let failure: Error | undefined;
  const provider: MarketDataProvider = {
    id,
    async getDailyBars(symbol, from, to) {
      calls.push({ symbol, from, to });
      if (failure) throw failure;
      return (source[symbol] ?? []).filter((bar) => bar.date >= from && bar.date <= to);
    },
  };
  return {
    provider,
    calls,
    source,
    failWith(error: Error | undefined) {
      failure = error;
    },
  };
}

const openDbs: Db[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const db of openDbs.splice(0)) if (db.isOpen) db.close();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function setup(options: { now?: string; dbPath?: string } = {}) {
  const clock = { ms: Date.parse(options.now ?? "2026-12-08T19:00:00Z") };
  const db = openDb({ path: options.dbPath ?? ":memory:" });
  openDbs.push(db);
  const yahoo = fakeProvider("yahoo", { "MC.PA": [...MC], AAPL: [...AAPL], "EURUSD=X": [...EURUSD] });
  const binance = fakeProvider("binance", { BTCUSDT: [...BTC] });
  const cache = createBarCache({ db, providers: { yahoo: yahoo.provider, binance: binance.provider }, now: () => clock.ms });
  const count = (table: string) => Number(db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
  return { db, cache, yahoo, binance, clock, count };
}

describe("cache hits", () => {
  it("fetches a range once, then serves it and any part of it without a network call", async () => {
    const { cache, yahoo } = setup();

    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2020-02-17", to: "2020-03-27" }]);

    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    const week = await cache.getDailyBars("MC.PA", "2020-03-02", "2020-03-06");
    expect(week.map((bar) => bar.date)).toEqual(["2020-03-02", "2020-03-03", "2020-03-04", "2020-03-05", "2020-03-06"]);
    expect(yahoo.calls).toHaveLength(1);
  });

  it("works offline once the range is cached", async () => {
    const { cache, yahoo } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    yahoo.failWith(new Error("offline"));

    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(cache.missingRanges("MC.PA", "2020-02-17", "2020-03-27")).toEqual([]);
    expect(yahoo.calls).toHaveLength(1);
  });

  it("does not take a day without a bar for a day that was never fetched", async () => {
    const { cache, yahoo } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    // A weekend inside the fetched range.
    expect(await cache.getDailyBars("MC.PA", "2020-02-22", "2020-02-23")).toEqual([]);
    expect(yahoo.calls).toHaveLength(1);
  });

  it("survives a restart: the file keeps the bars and what was fetched", async () => {
    const dir = mkdtempSync(path.join(tmpdir(), "portfolio-game-cache-"));
    tempDirs.push(dir);
    const dbPath = path.join(dir, "app.db");

    const first = setup({ dbPath });
    await first.cache.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27");
    first.db.close();

    const second = setup({ dbPath });
    second.binance.failWith(new Error("offline"));
    expect(await second.cache.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27")).toEqual(BTC);
    expect(second.binance.calls).toHaveLength(0);
  });

  it("fetches a range once when two requests for it arrive together", async () => {
    const { cache, yahoo } = setup();

    const [a, b] = await Promise.all([
      cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27"),
      cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27"),
    ]);

    expect(a).toEqual(MC);
    expect(b).toEqual(MC);
    expect(yahoo.calls).toHaveLength(1);
  });
});

describe("partial fetches", () => {
  it("fetches only the missing parts of a wider range", async () => {
    const { cache, yahoo } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-24", "2020-03-13");

    expect(cache.missingRanges("MC.PA", "2020-02-17", "2020-03-27")).toEqual([
      { from: "2020-02-17", to: "2020-02-23" },
      { from: "2020-03-14", to: "2020-03-27" },
    ]);
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);

    expect(yahoo.calls).toEqual([
      { symbol: "MC.PA", from: "2020-02-24", to: "2020-03-13" },
      { symbol: "MC.PA", from: "2020-02-17", to: "2020-02-23" },
      { symbol: "MC.PA", from: "2020-03-14", to: "2020-03-27" },
    ]);
    expect(cache.missingRanges("MC.PA", "2020-02-17", "2020-03-27")).toEqual([]);
  });

  it("keeps each instrument's coverage separate and routes it to its provider", async () => {
    const { cache, yahoo, binance } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    expect(await cache.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27")).toEqual(BTC);
    expect(await cache.getDailyBars("AAPL", "2020-02-17", "2020-03-27")).toEqual(AAPL);

    expect(binance.calls).toEqual([{ symbol: "BTCUSDT", from: "2020-02-17", to: "2020-03-27" }]);
    expect(yahoo.calls.map((call) => call.symbol)).toEqual(["MC.PA", "AAPL"]);
  });

  it("fetches from the day after the last covered day when a range begins after everything it holds: no hole is left behind", async () => {
    const { cache, yahoo, db } = setup();
    yahoo.source["MC.PA"] = weekdayBars("2019-01-01", "2020-12-31", 100);
    await cache.getDailyBars("MC.PA", "2019-01-01", "2019-03-31");
    yahoo.calls.length = 0;

    // Fetched as asked, June 2020 would sit fourteen months after the rest, and nothing would tell
    // those months from fourteen months of closed market.
    expect(cache.missingRanges("MC.PA", "2020-06-01", "2020-06-30")).toEqual([{ from: "2019-04-01", to: "2020-06-30" }]);
    const june = await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30");

    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2019-04-01", to: "2020-06-30" }]);
    // What was asked for is what is returned.
    expect(june[0]?.date).toBe("2020-06-01");
    expect(june.at(-1)?.date).toBe("2020-06-30");
    expect(june).toHaveLength(22);
    // The stored bars run from the first to the last without a gap longer than a weekend.
    const dates = db
      .prepare("SELECT date FROM bars_daily WHERE instrument_id = 'MC.PA' ORDER BY date")
      .all()
      .map((row) => String(row.date));
    expect(dates[0]).toBe("2019-01-01");
    expect(dates.at(-1)).toBe("2020-06-30");
    for (let index = 1; index < dates.length; index++) expect(Date.parse(dates[index] as string) - Date.parse(dates[index - 1] as string)).toBeLessThanOrEqual(3 * 86_400_000);
    // And what lies in between is served without a call.
    yahoo.calls.length = 0;
    expect(await cache.getDailyBars("MC.PA", "2019-10-01", "2019-10-31")).toHaveLength(23);
    expect(cache.missingRanges("MC.PA", "2019-01-01", "2020-06-30")).toEqual([]);
    expect(yahoo.calls).toEqual([]);
  });

  it("fetches up to the day before the first covered day when a range ends before everything it holds: playing backwards leaves no hole either", async () => {
    const { cache, yahoo, db } = setup();
    yahoo.source["MC.PA"] = weekdayBars("2018-01-01", "2020-12-31", 100);
    await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30");
    yahoo.calls.length = 0;

    // Fetched as asked, the first quarter of 2019 would sit fourteen months before the rest.
    expect(cache.missingRanges("MC.PA", "2019-01-01", "2019-03-31")).toEqual([{ from: "2019-01-01", to: "2020-05-31" }]);
    const quarter = await cache.getDailyBars("MC.PA", "2019-01-01", "2019-03-31");

    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2019-01-01", to: "2020-05-31" }]);
    // What was asked for is what is returned.
    expect(quarter[0]?.date).toBe("2019-01-01");
    expect(quarter.at(-1)?.date).toBe("2019-03-29");
    expect(quarter).toHaveLength(64);
    // The stored bars run from the first to the last without a gap longer than a weekend.
    const dates = db
      .prepare("SELECT date FROM bars_daily WHERE instrument_id = 'MC.PA' ORDER BY date")
      .all()
      .map((row) => String(row.date));
    expect(dates[0]).toBe("2019-01-01");
    expect(dates.at(-1)).toBe("2020-06-30");
    for (let index = 1; index < dates.length; index++) expect(Date.parse(dates[index] as string) - Date.parse(dates[index - 1] as string)).toBeLessThanOrEqual(3 * 86_400_000);
    // And what lies in between is served without a call.
    yahoo.calls.length = 0;
    expect(await cache.getDailyBars("MC.PA", "2019-10-01", "2019-10-31")).toHaveLength(23);
    expect(cache.missingRanges("MC.PA", "2019-01-01", "2020-06-30")).toEqual([]);
    expect(yahoo.calls).toEqual([]);
  });

  it("keeps the coverage in one piece whichever way the requests come: later, earlier, then in between", async () => {
    const { cache, yahoo, db } = setup();
    yahoo.source["MC.PA"] = weekdayBars("2015-01-01", "2020-12-31", 100);

    await cache.getDailyBars("MC.PA", "2018-06-01", "2018-06-29");
    await cache.getDailyBars("MC.PA", "2020-03-02", "2020-03-31");
    await cache.getDailyBars("MC.PA", "2016-03-01", "2016-03-31");
    await cache.getDailyBars("MC.PA", "2019-01-01", "2019-01-31");

    expect(yahoo.calls).toEqual([
      { symbol: "MC.PA", from: "2018-06-01", to: "2018-06-29" },
      { symbol: "MC.PA", from: "2018-06-30", to: "2020-03-31" },
      { symbol: "MC.PA", from: "2016-03-01", to: "2018-05-31" },
    ]);
    // One stretch of covered days, from the earliest day asked for to the latest.
    const covered = db.prepare("SELECT from_date, to_date FROM fetch_log WHERE ok = 1 ORDER BY from_date").all();
    expect(covered).toEqual([
      { from_date: "2016-03-01", to_date: "2018-05-31" },
      { from_date: "2018-06-01", to_date: "2018-06-29" },
      { from_date: "2018-06-30", to_date: "2020-03-31" },
    ]);
    expect(cache.missingRanges("MC.PA", "2016-03-01", "2020-03-31")).toEqual([]);
  });

  it("stretches a range that lies before the listing like any other: the days before the first bar are known to hold nothing", async () => {
    const { cache, yahoo } = setup();
    // Listed on 2019-07-01. The cache holds June 2020.
    yahoo.source["MC.PA"] = weekdayBars("2019-07-01", "2020-12-31", 100);
    await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30");
    yahoo.calls.length = 0;

    // Stretched to the first covered day, the request brings back the first year of the listing.
    expect(await cache.getDailyBars("MC.PA", "2016-01-01", "2016-12-31")).toEqual([]);

    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2016-01-01", to: "2020-05-31" }]);
    expect((await cache.getDailyBars("MC.PA", "2019-06-01", "2019-07-31")).at(0)?.date).toBe("2019-07-01");
    // An earlier range still: three empty years that end before the first stored bar are believed.
    expect(await cache.getDailyBars("MC.PA", "2012-01-01", "2012-12-31")).toEqual([]);
    expect(yahoo.calls.at(-1)).toEqual({ symbol: "MC.PA", from: "2012-01-01", to: "2015-12-31" });
    expect(cache.missingRanges("MC.PA", "2012-01-01", "2020-06-30")).toEqual([]);
    expect(yahoo.calls).toHaveLength(2);
  });

  it("asks for a range as it is when it touches or overlaps what the cache holds, and when the cache holds nothing", async () => {
    const { cache, yahoo } = setup();
    yahoo.source["MC.PA"] = weekdayBars("2019-01-01", "2020-12-31", 100);

    // Nothing held yet: a first range is fetched as asked.
    await cache.getDailyBars("MC.PA", "2019-06-03", "2019-06-28");
    // The next day: adjacent. A range that overlaps: only what is missing.
    await cache.getDailyBars("MC.PA", "2019-06-29", "2019-07-31");
    await cache.getDailyBars("MC.PA", "2019-07-15", "2019-08-30");
    // The day before: adjacent on the other side. A range that overlaps the start: only what is missing.
    await cache.getDailyBars("MC.PA", "2019-05-01", "2019-06-02");
    await cache.getDailyBars("MC.PA", "2019-04-01", "2019-05-15");

    expect(yahoo.calls).toEqual([
      { symbol: "MC.PA", from: "2019-06-03", to: "2019-06-28" },
      { symbol: "MC.PA", from: "2019-06-29", to: "2019-07-31" },
      { symbol: "MC.PA", from: "2019-08-01", to: "2019-08-30" },
      { symbol: "MC.PA", from: "2019-05-01", to: "2019-06-02" },
      { symbol: "MC.PA", from: "2019-04-01", to: "2019-04-30" },
    ]);
  });

  it("does not let a fetch that failed count as coverage", async () => {
    const { cache, yahoo } = setup();
    yahoo.source["MC.PA"] = weekdayBars("2019-01-01", "2020-12-31", 100);
    await cache.getDailyBars("MC.PA", "2019-01-01", "2019-03-29");
    yahoo.failWith(new Error("offline"));
    await expect(cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30")).rejects.toThrow("offline");
    yahoo.failWith(undefined);
    yahoo.calls.length = 0;

    await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30");

    // Still from the day after the last day that was really fetched.
    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2019-03-30", to: "2020-06-30" }]);
  });
});

describe("the day in progress", () => {
  it("is never asked for: the range stops at the last finished day of the exchange", async () => {
    // 11:00 in Paris on Friday 2020-03-20.
    const { cache, yahoo, clock } = setup({ now: "2020-03-20T10:00:00Z" });

    const bars = await cache.getDailyBars("MC.PA", "2020-03-16", "2020-03-27");
    expect(bars.at(-1)?.date).toBe("2020-03-19");
    expect(yahoo.calls).toEqual([{ symbol: "MC.PA", from: "2020-03-16", to: "2020-03-19" }]);

    // The same request a week later only fetches what has happened since.
    clock.ms = Date.parse("2020-03-28T10:00:00Z");
    const later = await cache.getDailyBars("MC.PA", "2020-03-16", "2020-03-27");
    expect(later.at(-1)?.date).toBe("2020-03-27");
    expect(yahoo.calls[1]).toEqual({ symbol: "MC.PA", from: "2020-03-20", to: "2020-03-27" });
    expect(yahoo.calls).toHaveLength(2);
  });

  it("is judged in the exchange's own time zone", async () => {
    // 02:00 UTC on the 20th is still 22:00 on the 19th in New York: the 19th is not finished there.
    const { cache, yahoo, binance } = setup({ now: "2020-03-20T02:00:00Z" });

    await cache.getDailyBars("AAPL", "2020-03-16", "2020-03-27");
    await cache.getDailyBars("BTCUSDT", "2020-03-16", "2020-03-27");

    expect(yahoo.calls).toEqual([{ symbol: "AAPL", from: "2020-03-16", to: "2020-03-18" }]);
    expect(binance.calls).toEqual([{ symbol: "BTCUSDT", from: "2020-03-16", to: "2020-03-19" }]);
  });

  it("makes no call for a range that has not started yet", async () => {
    const { cache, yahoo } = setup({ now: "2020-03-20T10:00:00Z" });

    expect(await cache.getDailyBars("MC.PA", "2020-03-20", "2020-03-27")).toEqual([]);
    expect(yahoo.calls).toHaveLength(0);
  });
});

describe("bars the provider has not published yet", () => {
  // 11:00 in Paris on Friday 2020-03-20: the last finished day is the 19th, and the 17th to the 19th
  // are too recent for a missing bar to mean a closed day.
  const FRIDAY = "2020-03-20T10:00:00Z";

  it("records coverage up to the last bar returned, then asks for the late days only", async () => {
    const { cache, yahoo, db } = setup({ now: FRIDAY });
    // The provider is two days late.
    yahoo.source["MC.PA"] = publishedUntil(MC, "2020-03-17");

    const bars = await cache.getDailyBars("MC.PA", "2020-03-09", "2020-03-27");
    expect(bars.at(-1)?.date).toBe("2020-03-17");
    expect(db.prepare("SELECT from_date, to_date, ok, bar_count FROM fetch_log").all()).toEqual([
      { from_date: "2020-03-09", to_date: "2020-03-17", ok: 1, bar_count: 7 },
    ]);
    expect(cache.missingRanges("MC.PA", "2020-03-09", "2020-03-27")).toEqual([{ from: "2020-03-18", to: "2020-03-19" }]);

    yahoo.source["MC.PA"] = [...MC];
    const complete = await cache.getDailyBars("MC.PA", "2020-03-09", "2020-03-27");
    expect(complete.map((bar) => bar.date).slice(-3)).toEqual(["2020-03-17", "2020-03-18", "2020-03-19"]);
    expect(yahoo.calls).toEqual([
      { symbol: "MC.PA", from: "2020-03-09", to: "2020-03-19" },
      { symbol: "MC.PA", from: "2020-03-18", to: "2020-03-19" },
    ]);
    expect(cache.missingRanges("MC.PA", "2020-03-09", "2020-03-27")).toEqual([]);
  });

  it("records coverage up to the day before the last 3 finished days when the answer ends earlier", async () => {
    const { cache, yahoo } = setup({ now: FRIDAY });
    yahoo.source["MC.PA"] = publishedUntil(MC, "2020-03-13");

    await cache.getDailyBars("MC.PA", "2020-03-09", "2020-03-19");

    // Monday the 16th is old enough: without a bar it was a closed day. The 17th to the 19th are not known yet.
    expect(cache.missingRanges("MC.PA", "2020-03-09", "2020-03-19")).toEqual([{ from: "2020-03-17", to: "2020-03-19" }]);
  });

  it("records no coverage at all for an empty answer inside the last 3 finished days", async () => {
    const { cache, yahoo, count } = setup({ now: FRIDAY });
    yahoo.source["MC.PA"] = publishedUntil(MC, "2020-03-17");

    expect(await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19")).toEqual([]);
    expect(count("fetch_log")).toBe(0);
    expect(cache.missingRanges("MC.PA", "2020-03-18", "2020-03-19")).toEqual([{ from: "2020-03-18", to: "2020-03-19" }]);

    // The range is asked again each time, until the bars are out.
    expect(await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19")).toEqual([]);
    yahoo.source["MC.PA"] = [...MC];
    const bars = await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19");
    expect(bars.map((bar) => bar.date)).toEqual(["2020-03-18", "2020-03-19"]);
    expect(yahoo.calls).toHaveLength(3);

    expect(await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19")).toEqual(bars);
    expect(yahoo.calls).toHaveLength(3);
  });

  it("takes a day without a bar for a closed day once it is older than the last 3 finished days", async () => {
    const { cache, yahoo, clock } = setup({ now: FRIDAY });
    // The provider never publishes anything for the 18th and the 19th.
    yahoo.source["MC.PA"] = publishedUntil(MC, "2020-03-17");
    await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19");
    expect(cache.missingRanges("MC.PA", "2020-03-18", "2020-03-19")).toHaveLength(1);

    // Monday the 23rd: the last 3 finished days are now the 20th to the 22nd.
    clock.ms = Date.parse("2020-03-23T10:00:00Z");
    expect(await cache.getDailyBars("MC.PA", "2020-03-18", "2020-03-19")).toEqual([]);
    expect(cache.missingRanges("MC.PA", "2020-03-18", "2020-03-19")).toEqual([]);
    expect(yahoo.calls).toHaveLength(2);
  });

  it("counts the last finished days in the exchange's own time zone", async () => {
    // 22:00 on the 19th in New York, where the last finished day is the 18th. UTC is already on the 20th.
    const { cache, yahoo, binance } = setup({ now: "2020-03-20T02:00:00Z" });
    yahoo.source["AAPL"] = publishedUntil(AAPL, "2020-03-13");
    binance.source["BTCUSDT"] = publishedUntil(BTC, "2020-03-13");

    await cache.getDailyBars("AAPL", "2020-03-09", "2020-03-27");
    await cache.getDailyBars("BTCUSDT", "2020-03-09", "2020-03-27");

    expect(cache.missingRanges("AAPL", "2020-03-09", "2020-03-27")).toEqual([{ from: "2020-03-16", to: "2020-03-18" }]);
    expect(cache.missingRanges("BTCUSDT", "2020-03-09", "2020-03-27")).toEqual([{ from: "2020-03-17", to: "2020-03-19" }]);
  });
});

describe("answers that cannot be the truth", () => {
  it("refuses an empty answer for a range longer than 10 days: nothing stored, nothing covered, a failure logged", async () => {
    const { cache, yahoo, db, count } = setup();
    yahoo.source["MC.PA"] = [];

    const error = await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteAnswerError);
    expect(error).toMatchObject({
      name: "IncompleteAnswerError",
      instrumentId: "MC.PA",
      range: { from: "2020-02-17", to: "2020-03-27" },
      reason: "empty",
    });
    expect(count("bars_daily")).toBe(0);
    expect(db.prepare("SELECT from_date, to_date, ok, bar_count, error FROM fetch_log").all()).toEqual([
      { from_date: "2020-02-17", to_date: "2020-03-27", ok: 0, bar_count: 0, error: (error as Error).message },
    ]);
    expect(cache.missingRanges("MC.PA", "2020-02-17", "2020-03-27")).toEqual([{ from: "2020-02-17", to: "2020-03-27" }]);

    // The provider is back: the same range is fetched again.
    yahoo.source["MC.PA"] = [...MC];
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(yahoo.calls).toHaveLength(2);
  });

  it("believes an empty answer for a range of 10 days, not of 11", async () => {
    const { cache } = setup();

    // The recorded bars start in mid-February.
    expect(await cache.getDailyBars("MC.PA", "2020-01-01", "2020-01-10")).toEqual([]);
    expect(cache.missingRanges("MC.PA", "2020-01-01", "2020-01-10")).toEqual([]);

    await expect(cache.getDailyBars("AAPL", "2020-01-01", "2020-01-11")).rejects.toMatchObject({
      name: "IncompleteAnswerError",
      reason: "empty",
    });
    expect(cache.missingRanges("AAPL", "2020-01-01", "2020-01-11")).toEqual([{ from: "2020-01-01", to: "2020-01-11" }]);
  });

  it("believes a long empty answer that ends before the first stored bar: the range is before the listing", async () => {
    const { cache, yahoo } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    expect(await cache.getDailyBars("MC.PA", "2019-06-01", "2020-02-16")).toEqual([]);
    expect(cache.missingRanges("MC.PA", "2019-06-01", "2020-03-27")).toEqual([]);
    expect(yahoo.calls).toHaveLength(2);

    // After the stored bars, no listing explains three empty months.
    await expect(cache.getDailyBars("MC.PA", "2020-03-28", "2020-06-30")).rejects.toMatchObject({ reason: "empty" });
    expect(cache.missingRanges("MC.PA", "2020-03-28", "2020-06-30")).toEqual([{ from: "2020-03-28", to: "2020-06-30" }]);
  });

  it("refuses a refresh that brings back fewer than 80 % of the stored bars", async () => {
    const { cache, yahoo, db, count } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    // 23 bars where 30 are stored: the answer was cut short.
    yahoo.source["MC.PA"] = MC.slice(0, 23);
    const error = await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteAnswerError);
    expect(error).toMatchObject({ instrumentId: "MC.PA", range: { from: "2020-02-17", to: "2020-03-27" }, reason: "shrunk" });
    expect((error as Error).message).toContain("23 bars where the cache holds 30");
    expect(count("bars_daily")).toBe(30);
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(db.prepare("SELECT ok FROM fetch_log ORDER BY id").all()).toEqual([{ ok: 1 }, { ok: 0 }]);

    // 24 out of 30 is exactly 80 %: the range is replaced.
    yahoo.source["MC.PA"] = MC.slice(0, 24);
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true })).toEqual(MC.slice(0, 24));
    expect(count("bars_daily")).toBe(24);
  });

  it("refuses a sparse answer: fewer than half the bars the calendar allows", async () => {
    const { cache, yahoo, db, count } = setup();
    const year = weekdayBars("2019-01-01", "2019-12-31", 50);
    expect(year).toHaveLength(261);
    // The payload stops in May: 100 bars for a year that should hold about 252.
    yahoo.source["AAPL"] = year.slice(0, 100);

    const error = await cache.getDailyBars("AAPL", "2019-01-01", "2019-12-31").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteAnswerError);
    expect(error).toMatchObject({ instrumentId: "AAPL", range: { from: "2019-01-01", to: "2019-12-31" }, reason: "sparse" });
    expect(count("bars_daily")).toBe(0);
    expect(db.prepare("SELECT ok, bar_count FROM fetch_log").all()).toEqual([{ ok: 0, bar_count: 0 }]);
    expect(cache.missingRanges("AAPL", "2019-01-01", "2019-12-31")).toEqual([{ from: "2019-01-01", to: "2019-12-31" }]);

    yahoo.source["AAPL"] = year;
    expect(await cache.getDailyBars("AAPL", "2019-01-01", "2019-12-31")).toEqual(year);
  });

  it("measures sparseness from the first bar returned, so a range that starts before the listing is fine", async () => {
    const { cache, yahoo } = setup();
    // Listed on 2019-07-01: 132 bars at the end of a five-year range.
    const sinceListing = weekdayBars("2019-07-01", "2019-12-31", 50);
    yahoo.source["AAPL"] = sinceListing;

    expect(await cache.getDailyBars("AAPL", "2015-01-01", "2019-12-31")).toEqual(sinceListing);
    expect(cache.missingRanges("AAPL", "2015-01-01", "2019-12-31")).toEqual([]);
  });

  it("measures sparseness from the start of the range when the cache holds an earlier bar: an answer cut at its start is refused", async () => {
    const { cache, yahoo, db, count } = setup();
    const history = weekdayBars("2019-01-01", "2020-12-31", 100);
    yahoo.source["MC.PA"] = history;
    await cache.getDailyBars("MC.PA", "2019-01-01", "2019-03-29");
    const stored = count("bars_daily");

    // June 2020 is asked for from the day after the last covered day. The payload only holds its last
    // two months: counted from its first bar it looks complete, and thirteen months would be taken
    // for closed days.
    yahoo.source["MC.PA"] = history.filter((bar) => bar.date >= "2020-05-01");
    const error = await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(IncompleteAnswerError);
    expect(error).toMatchObject({ instrumentId: "MC.PA", range: { from: "2019-03-30", to: "2020-06-30" }, reason: "sparse" });
    expect((error as Error).message).toContain("43 bars from 2019-03-30");
    expect(count("bars_daily")).toBe(stored);
    expect(db.prepare("SELECT ok FROM fetch_log ORDER BY id").all()).toEqual([{ ok: 1 }, { ok: 0 }]);
    expect(cache.missingRanges("MC.PA", "2020-06-01", "2020-06-30")).toEqual([{ from: "2019-03-30", to: "2020-06-30" }]);

    // The whole stretch comes back at the next attempt.
    yahoo.source["MC.PA"] = history;
    expect(await cache.getDailyBars("MC.PA", "2020-06-01", "2020-06-30")).toHaveLength(22);
    expect(cache.missingRanges("MC.PA", "2019-01-01", "2020-06-30")).toEqual([]);
  });

  it("only judges a stock once 30 bars are expected: 44 calendar days", async () => {
    const { cache, yahoo } = setup();
    const quarter = weekdayBars("2020-01-01", "2020-03-31", 50);

    // 43 days from the first bar make 29.7 expected bars: too few to judge, even a single bar is believed.
    yahoo.source["AAPL"] = quarter.slice(0, 1);
    expect(await cache.getDailyBars("AAPL", "2020-01-01", "2020-02-12")).toHaveLength(1);

    // 44 days make 30.4 expected bars: 15 are fewer than half, 16 are not.
    yahoo.source["MSFT"] = quarter.slice(0, 15);
    await expect(cache.getDailyBars("MSFT", "2020-01-01", "2020-02-13")).rejects.toMatchObject({ reason: "sparse" });
    yahoo.source["MSFT"] = quarter.slice(0, 16);
    expect(await cache.getDailyBars("MSFT", "2020-01-01", "2020-02-13")).toHaveLength(16);
  });

  it("expects a bar on every calendar day from Binance", async () => {
    const { cache, binance } = setup();

    // 30 days from 2020-02-17 to 2020-03-17: 14 bars are fewer than half, 15 are not.
    binance.source["BTCUSDT"] = BTC.slice(0, 14);
    await expect(cache.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-17")).rejects.toMatchObject({ reason: "sparse" });
    binance.source["BTCUSDT"] = BTC.slice(0, 15);
    expect(await cache.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-17")).toHaveLength(15);

    // 29 days are too few to judge.
    binance.source["ETHUSDT"] = BTC.slice(0, 1);
    expect(await cache.getDailyBars("ETHUSDT", "2020-02-17", "2020-03-16")).toHaveLength(1);
  });
});

describe("writes", () => {
  it("inserts idempotently and overwrites on refresh", async () => {
    const { cache, yahoo, count } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");
    expect(count("bars_daily")).toBe(30);

    // The provider now reports a 2-for-1 split: the whole adjusted history changes.
    yahoo.source["MC.PA"] = MC.map((bar) => ({ ...bar, o: bar.o / 2, h: bar.h / 2, l: bar.l / 2, c: bar.c / 2 }));
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);

    const refreshed = await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true });
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true });

    expect(refreshed).toEqual(yahoo.source["MC.PA"]);
    expect(count("bars_daily")).toBe(30);
    expect(yahoo.calls).toHaveLength(3);
  });

  it("replaces the stored range on refresh: a bar the provider no longer reports goes away", async () => {
    const { cache, yahoo, count } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    yahoo.source["MC.PA"] = MC.filter((bar) => bar.date !== "2020-02-21" && bar.date !== "2020-03-02");
    const refreshed = await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true });

    expect(refreshed).toEqual(yahoo.source["MC.PA"]);
    expect(count("bars_daily")).toBe(28);
  });

  it("refuses to empty a cached range when a refresh gets no bar at all", async () => {
    const { cache, yahoo, db, count } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    yahoo.source["MC.PA"] = [];
    const error = await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27", { refresh: true }).catch((e: unknown) => e);

    expect(error).toBeInstanceOf(EmptyRefreshError);
    expect((error as Error).message).toContain("where the cache holds 30");
    expect(count("bars_daily")).toBe(30);
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(db.prepare("SELECT ok FROM fetch_log ORDER BY id").all()).toEqual([{ ok: 1 }, { ok: 0 }]);
  });

  it("records every fetch in fetch_log", async () => {
    const { cache, db } = setup({ now: "2026-12-08T19:00:00Z" });
    await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27");

    expect(db.prepare("SELECT instrument_id, provider, from_date, to_date, fetched_at, ok, bar_count, error FROM fetch_log").all()).toEqual([
      {
        instrument_id: "MC.PA",
        provider: "yahoo",
        from_date: "2020-02-17",
        to_date: "2020-03-27",
        fetched_at: "2026-12-08T19:00:00.000Z",
        ok: 1,
        bar_count: 30,
        error: null,
      },
    ]);
  });

  it("logs a failed fetch, rethrows it, stores nothing, and tries again next time", async () => {
    const { cache, yahoo, db, count } = setup();
    const failure = new ProviderError("yahoo", "unexpected_response", "MC.PA", "unexpected chart payload");
    yahoo.failWith(failure);

    await expect(cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).rejects.toBe(failure);
    expect(count("bars_daily")).toBe(0);
    expect(db.prepare("SELECT ok, bar_count, error FROM fetch_log").all()).toEqual([
      { ok: 0, bar_count: 0, error: "yahoo MC.PA: unexpected chart payload" },
    ]);
    expect(cache.missingRanges("MC.PA", "2020-02-17", "2020-03-27")).toEqual([{ from: "2020-02-17", to: "2020-03-27" }]);

    yahoo.failWith(undefined);
    expect(await cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).toEqual(MC);
    expect(yahoo.calls).toHaveLength(2);
  });

  it("keeps at most 500 characters of a failure in the log, and rethrows the failure whole", async () => {
    const { cache, yahoo, db } = setup();
    // An error page quoted by the provider's error: 120 000 characters.
    const failure = new ProviderError("yahoo", "http_error", "MC.PA", `HTTP 500: ${"<html>".repeat(20_000)}`);
    yahoo.failWith(failure);

    await expect(cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-27")).rejects.toBe(failure);

    expect(MAX_LOGGED_ERROR_CHARS).toBe(500);
    const logged = String(db.prepare("SELECT error FROM fetch_log").get()?.error);
    expect(logged).toHaveLength(500);
    expect(logged).toBe(failure.message.slice(0, 500));
    expect(logged.startsWith("yahoo MC.PA: HTTP 500: <html>")).toBe(true);
    expect(failure.message.length).toBeGreaterThan(120_000);
  });

  it("rejects when part of the range is missing and the provider is unreachable", async () => {
    const { cache, yahoo } = setup();
    await cache.getDailyBars("MC.PA", "2020-02-24", "2020-03-13");
    yahoo.failWith(new Error("offline"));

    await expect(cache.getDailyBars("MC.PA", "2020-02-17", "2020-03-13")).rejects.toThrow("offline");
  });

  it("registers the universe and EUR/USD in the instruments table", () => {
    const { db, count } = setup();

    expect(count("instruments")).toBe(26);
    expect(db.prepare("SELECT * FROM instruments WHERE id = 'MC.PA'").get()).toEqual({
      id: "MC.PA",
      name: "LVMH",
      asset_class: "stock_fr",
      quote_ccy: "EUR",
      provider: "yahoo",
      provider_symbol: "MC.PA",
      exchange_tz: "Europe/Paris",
    });
    expect(db.prepare("SELECT asset_class, exchange_tz FROM instruments WHERE id = 'EURUSD=X'").get()).toEqual({
      asset_class: "fx",
      exchange_tz: "Europe/London",
    });
  });
});

describe("arguments", () => {
  it("rejects an unknown instrument and malformed dates", async () => {
    const { cache, yahoo } = setup();

    await expect(cache.getDailyBars("GME", "2020-02-17", "2020-03-27")).rejects.toBeInstanceOf(UnknownInstrumentError);
    expect(() => cache.missingRanges("GME", "2020-02-17", "2020-03-27")).toThrow(UnknownInstrumentError);
    await expect(cache.getDailyBars("MC.PA", "2020-02-17", "27/03/2020")).rejects.toThrow(RangeError);
    expect(yahoo.calls).toHaveLength(0);
  });
});

describe("getEurPerUsd", () => {
  it("serves EUR per 1 USD from the cached EUR/USD series", async () => {
    const { cache, yahoo } = setup();

    const fixings = await cache.getEurPerUsd("2024-03-18", "2024-04-12");
    await cache.getEurPerUsd("2024-03-25", "2024-04-05");

    expect(yahoo.calls).toEqual([{ symbol: "EURUSD=X", from: "2024-03-18", to: "2024-04-12" }]);
    expect(Object.keys(fixings)).toHaveLength(20);
    // Recorded close on 2024-04-01: 1.0792726278305054 USD for 1 EUR.
    expect(fixings["2024-04-01"]).toBeCloseTo(1 / 1.0792726278305054, 12);
  });
});

describe("loadScenario", () => {
  /** EUR/USD at a flat 1.25 on every weekday of early 2020. */
  function flatEurUsd(): DailyBar[] {
    return weekdayBars("2020-01-01", "2020-04-30", 1.25);
  }

  it("refuses a calendar that crosses the real hole of EUR/USD in August 2008, unless told to carry further", async () => {
    const { cache, yahoo } = setup();
    // Real fixings: none from 1 to 7 August nor from 11 to 25 August 2008.
    yahoo.source["EURUSD=X"] = parseYahooChart(fixtureJson("yahoo-EURUSD-2008-hole.json"), "EURUSD=X", LATER).bars;
    yahoo.source["AAPL"] = weekdayBars("2008-07-25", "2008-09-04", 25);
    const request = {
      id: "crisis",
      instrumentIds: ["AAPL"],
      start: "2008-08-27",
      end: "2008-09-04",
      // 20 weekdays before the start: the warm-up begins on 2008-07-30 and crosses the hole.
      warmupBars: 20,
      feeRate: 0.001,
      startingCashEur: 10_000,
    };

    // The fixing of 31 July would be 6 days old on Wednesday 6 August.
    await expect(loadScenario(cache, request)).rejects.toMatchObject({ code: "fx_stale", date: "2008-08-06" });

    // The longest carry in the hole is 17 days: the fixing of 8 August, used until the 25th.
    await expect(loadScenario(cache, { ...request, maxFxCarryDays: 16 })).rejects.toMatchObject({ code: "fx_stale", date: "2008-08-25" });
    const scenario = await loadScenario(cache, { ...request, maxFxCarryDays: 17 });
    expect(scenario.days[0]).toBe("2008-07-30");
    expect(scenario.fx.USD[scenario.days.indexOf("2008-08-25")]).toBeCloseTo(1 / 1.5049, 4);
    expect(scenario.fx.USD[scenario.days.indexOf("2008-08-26")]).toBeCloseTo(1 / 1.4648, 4);
  });

  it("builds a scenario with its warm-up from cached bars", async () => {
    const { cache, yahoo, binance } = setup();
    yahoo.source["EURUSD=X"] = flatEurUsd();

    const scenario = await loadScenario(cache, {
      id: "covid",
      instrumentIds: ["MC.PA", "BTCUSDT"],
      start: "2020-03-02",
      end: "2020-03-13",
      warmupBars: 5,
      feeRate: 0.001,
      startingCashEur: 10_000,
    });

    // LVMH needs the week of 2020-02-24 for its 5 bars; Bitcoin, which trades every day, then has 7.
    expect(scenario.days[0]).toBe("2020-02-24");
    expect(scenario.days[scenario.startIndex]).toBe("2020-03-02");
    expect(scenario.days.at(-1)).toBe("2020-03-13");
    expect(scenario.days).toHaveLength(19);
    expect(scenario.bars["MC.PA"]?.slice(0, 7).map((bar) => bar !== null)).toEqual([true, true, true, true, true, false, false]);
    expect(scenario.bars["BTCUSDT"]?.every((bar) => bar !== null)).toBe(true);
    expect(scenario.fx.USD).toEqual(scenario.days.map(() => 0.8));
    expect(scenario.instruments).toEqual([
      { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
      { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
    ]);
    expect(scenario).toMatchObject({ id: "covid", feeRate: 0.001, startingCashEur: 10_000 });

    // History is requested far enough back for the warm-up, and EUR/USD a week further.
    const historyFrom = addDays("2020-03-02", -warmupLookbackDays(5));
    expect(yahoo.calls).toEqual([
      { symbol: "MC.PA", from: historyFrom, to: "2020-03-13" },
      { symbol: "EURUSD=X", from: addDays(historyFrom, -7), to: "2020-03-13" },
    ]);
    expect(binance.calls).toEqual([{ symbol: "BTCUSDT", from: historyFrom, to: "2020-03-13" }]);
  });

  it("refuses to build on a cached price or fixing that is a valid number and an absurd one", async () => {
    const request = {
      id: "covid",
      instrumentIds: ["MC.PA", "BTCUSDT"],
      start: "2020-03-02",
      end: "2020-03-13",
      warmupBars: 5,
      feeRate: 0.001,
      startingCashEur: 10_000,
    };

    // A provider glitch on one day. The cache stores it like any other bar; the scenario is refused.
    const glitch = setup();
    glitch.yahoo.source["EURUSD=X"] = flatEurUsd();
    glitch.yahoo.source["MC.PA"] = MC.map((bar) => (bar.date === "2020-03-05" ? { ...bar, h: 1e308, c: 1e308 } : bar));
    await expect(loadScenario(glitch.cache, request)).rejects.toMatchObject({
      name: "ScenarioBuildError",
      code: "invalid_bar",
      instrumentId: "MC.PA",
      date: "2020-03-05",
    });
    expect((await glitch.cache.getDailyBars("MC.PA", "2020-03-05", "2020-03-05")).map((bar) => bar.c)).toEqual([1e308]);

    // EUR/USD quoted at almost nothing: one dollar would be worth 1e300 euros.
    const rate = setup();
    rate.yahoo.source["EURUSD=X"] = flatEurUsd().map((bar) => (bar.date === "2020-03-04" ? { ...bar, o: 1e-300, h: 1e-300, l: 1e-300, c: 1e-300 } : bar));
    await expect(loadScenario(rate.cache, request)).rejects.toMatchObject({ name: "ScenarioBuildError", code: "invalid_fx", date: "2020-03-04" });
  });

  it("refuses ids that are not tradable instruments", async () => {
    const { cache } = setup();
    const request = { id: "x", start: "2020-03-02", end: "2020-03-13", feeRate: 0.001, startingCashEur: 10_000 };

    await expect(loadScenario(cache, { ...request, instrumentIds: ["GME"] })).rejects.toBeInstanceOf(UnknownInstrumentError);
    await expect(loadScenario(cache, { ...request, instrumentIds: ["EURUSD=X"] })).rejects.toBeInstanceOf(UnknownInstrumentError);
  });

  it("lets the engine's error through when an instrument lacks warm-up history", async () => {
    const { cache, yahoo } = setup();
    yahoo.source["EURUSD=X"] = flatEurUsd();

    // The recorded bars start on 2020-02-17: 10 before 2020-03-02, not the default 250.
    await expect(
      loadScenario(cache, { id: "x", instrumentIds: ["MC.PA"], start: "2020-03-02", end: "2020-03-13", feeRate: 0.001, startingCashEur: 10_000 }),
    ).rejects.toMatchObject({ name: "ScenarioBuildError", code: "insufficient_warmup", instrumentId: "MC.PA" });
  });
});
