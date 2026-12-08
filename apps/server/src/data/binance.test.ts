import { describe, expect, it } from "vitest";
import { fakeFetch, fixtureJson, fixtureText, response } from "./__fixtures__/load.ts";
import { createBinanceProvider, parseBinanceKlines } from "./binance.ts";
import { ProviderError } from "./provider.ts";
import { createHttpQueue } from "./queue.ts";

/** Long after every recorded candle. */
const LATER = Date.parse("2026-12-08T19:00:00Z");

/** 40 real BTCUSDT daily candles, 2020-02-17 to 2020-03-27. */
const recorded = fixtureJson("binance-BTCUSDT-2020.json") as unknown[][];

/** A fake Binance that serves the recorded candles the way the real endpoint does. */
function fakeBinance(now = LATER, pageLimit?: number) {
  const net = fakeFetch((url) => {
    const startTime = Number(url.searchParams.get("startTime"));
    const endTime = Number(url.searchParams.get("endTime"));
    const limit = Number(url.searchParams.get("limit"));
    const rows = recorded.filter((row) => Number(row[0]) >= startTime && Number(row[0]) <= endTime).slice(0, limit);
    return response(200, JSON.stringify(rows));
  });
  const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 0 });
  return { net, provider: createBinanceProvider({ queue, now: () => now, pageLimit }) };
}

describe("parseBinanceKlines", () => {
  it("reads a recorded page: UTC dates, numbers parsed from strings", () => {
    const bars = parseBinanceKlines(recorded, "BTCUSDT");

    expect(bars).toHaveLength(40);
    expect(bars[0]).toEqual({ date: "2020-02-17", o: 9910.7, h: 9964.16, l: 9452.67, c: 9706, volume: 70261.011901 });
    expect(bars.at(-1)?.date).toBe("2020-03-27");
  });

  it("fails clearly when the payload changes shape", () => {
    expect(() => parseBinanceKlines({ rows: [] }, "BTCUSDT")).toThrow(ProviderError);
    expect(() => parseBinanceKlines([[1581897600000, 9910.7, 9964.16, 9452.67, 9706, 70261, 1581983999999]], "BTCUSDT")).toThrow(
      /binance BTCUSDT: unexpected klines payload: 0\.1/,
    );
    expect(() =>
      parseBinanceKlines([[1581897600000, "9910.7", "n/a", "9452.67", "9706", "70261", 1581983999999]], "BTCUSDT"),
    ).toThrow(/candle of 2020-02-17 has a non-numeric value/);
  });
});

describe("createBinanceProvider", () => {
  it("reads a range in one call when it fits in a page", async () => {
    const { net, provider } = fakeBinance();

    const bars = await provider.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27");

    expect(bars).toHaveLength(40);
    expect(net.urls).toHaveLength(1);
    const url = new URL(net.urls[0] ?? "");
    expect(url.origin + url.pathname).toBe("https://api.binance.com/api/v3/klines");
    expect(Object.fromEntries(url.searchParams)).toEqual({
      symbol: "BTCUSDT",
      interval: "1d",
      startTime: String(Date.parse("2020-02-17T00:00:00Z")),
      endTime: String(Date.parse("2020-03-27T23:59:59.999Z")),
      limit: "1000",
    });
  });

  it("follows the pages: the next one starts the day after the last candle received", async () => {
    const { net, provider } = fakeBinance(LATER, 25);

    const bars = await provider.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27");

    expect(net.urls).toHaveLength(2);
    const starts = net.urls.map((url) => Number(new URL(url).searchParams.get("startTime")));
    // 25 candles from 2020-02-17 end on 2020-03-12.
    expect(starts).toEqual([Date.parse("2020-02-17T00:00:00Z"), Date.parse("2020-03-13T00:00:00Z")]);
    expect(bars).toEqual(parseBinanceKlines(recorded, "BTCUSDT"));
    expect(new Set(bars.map((bar) => bar.date)).size).toBe(40);
  });

  it("asks once more after a full last page, and stops on the empty answer", async () => {
    const { net, provider } = fakeBinance(LATER, 20);

    const bars = await provider.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-31");

    expect(net.urls).toHaveLength(3);
    expect(bars).toHaveLength(40);
  });

  it("keeps the requested dates only, bounds included", async () => {
    const { provider } = fakeBinance();

    const bars = await provider.getDailyBars("BTCUSDT", "2020-02-29", "2020-03-02");

    expect(bars.map((bar) => bar.date)).toEqual(["2020-02-29", "2020-03-01", "2020-03-02"]);
  });

  it("drops the candle of the current UTC day", async () => {
    const { provider } = fakeBinance(Date.parse("2020-03-27T12:00:00Z"));

    const bars = await provider.getDailyBars("BTCUSDT", "2020-03-20", "2020-03-31");

    expect(bars.at(-1)?.date).toBe("2020-03-26");
  });

  it("reports an unknown pair", async () => {
    const net = fakeFetch(() => response(400, fixtureText("binance-invalid-symbol.json")));
    const provider = createBinanceProvider({ queue: createHttpQueue({ fetch: net.fetch, minSpacingMs: 0 }), now: () => LATER });

    const error = await provider.getDailyBars("NOSUCHUSDT", "2020-02-17", "2020-03-27").catch((e: unknown) => e);

    expect(error).toBeInstanceOf(ProviderError);
    expect(error).toMatchObject({ provider: "binance", kind: "unknown_symbol", symbol: "NOSUCHUSDT" });
    expect((error as Error).message).toContain("Invalid symbol.");
  });

  it("reports a refusal that is not about the symbol", async () => {
    const net = fakeFetch(() => response(418, '{"code":-1003,"msg":"Way too many requests; IP banned."}'));
    const provider = createBinanceProvider({ queue: createHttpQueue({ fetch: net.fetch, minSpacingMs: 0 }), now: () => LATER });

    await expect(provider.getDailyBars("BTCUSDT", "2020-02-17", "2020-03-27")).rejects.toMatchObject({ kind: "http_error" });
    expect(net.urls).toHaveLength(1);
  });
});
