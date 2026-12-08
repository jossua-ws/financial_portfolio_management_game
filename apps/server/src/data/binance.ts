/**
 * Binance spot klines (public, no key): crypto pairs against USDT, which the game treats as USD.
 *
 * Facts checked against the live service:
 * - A call returns at most 1000 candles, so long ranges are read page by page.
 * - Rows are arrays `[openTime, open, high, low, close, volume, closeTime, ...]` with numbers as strings.
 * - Daily candles are UTC days. The candle of the current UTC day is part of the answer: it is dropped here.
 * - A start before the listing date is fine (the first candle comes back); an empty range answers `[]`.
 * - An unknown pair answers HTTP 400 with `{"code":-1121,"msg":"Invalid symbol."}`.
 */
import { z } from "zod";
import { assertIsoDate, isoDateToUtcMs, utcMsToIsoDate } from "./dates.ts";
import type { DailyBar, MarketDataProvider } from "./provider.ts";
import { ProviderError } from "./provider.ts";
import type { HttpQueue } from "./queue.ts";

const DAY_MS = 86_400_000;

/** Far more than any daily history needs (27 years is 10 pages): only there to stop a runaway loop. */
const MAX_PAGES = 100;

const klinesSchema = z.array(
  z.tuple([z.number(), z.string(), z.string(), z.string(), z.string(), z.string(), z.number()], z.unknown()),
);

const errorSchema = z.object({ code: z.number(), msg: z.string() });

/** Reads one page of klines. Throws a ProviderError when the payload has an unexpected shape. */
export function parseBinanceKlines(payload: unknown, symbol: string): DailyBar[] {
  const parsed = klinesSchema.safeParse(payload);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? `${issue.path.join(".") || "(root)"}: ${issue.message}` : "invalid";
    throw new ProviderError("binance", "unexpected_response", symbol, `unexpected klines payload: ${where}`);
  }
  return parsed.data.map((row) => {
    const bar: DailyBar = {
      date: utcMsToIsoDate(row[0]),
      o: Number(row[1]),
      h: Number(row[2]),
      l: Number(row[3]),
      c: Number(row[4]),
      volume: Number(row[5]),
    };
    const prices = [bar.o, bar.h, bar.l, bar.c];
    if (prices.some((price) => !Number.isFinite(price) || price <= 0) || !Number.isFinite(bar.volume)) {
      throw new ProviderError("binance", "unexpected_response", symbol, `candle of ${bar.date} has a non-numeric value`);
    }
    return bar;
  });
}

export interface BinanceProviderOptions {
  queue: HttpQueue;
  now?: () => number;
  baseUrl?: string;
  /** Candles per call, at most 1000. */
  pageLimit?: number;
}

export function createBinanceProvider(options: BinanceProviderOptions): MarketDataProvider {
  const { queue } = options;
  const now = options.now ?? (() => Date.now());
  const baseUrl = options.baseUrl ?? "https://api.binance.com";
  const pageLimit = options.pageLimit ?? 1000;

  return {
    id: "binance",
    async getDailyBars(symbol, fromDate, toDate) {
      assertIsoDate(fromDate, "fromDate");
      assertIsoDate(toDate, "toDate");
      const today = utcMsToIsoDate(now());
      const endTime = isoDateToUtcMs(toDate) + DAY_MS - 1;
      const bars: DailyBar[] = [];
      let startTime = isoDateToUtcMs(fromDate);

      for (let page = 0; startTime <= endTime; page++) {
        if (page >= MAX_PAGES) {
          throw new ProviderError("binance", "unexpected_response", symbol, `more than ${MAX_PAGES} pages for one range`);
        }
        const url =
          `${baseUrl}/api/v3/klines?symbol=${encodeURIComponent(symbol)}&interval=1d` +
          `&startTime=${startTime}&endTime=${endTime}&limit=${pageLimit}`;
        const { status, body } = await queue.get(url);

        let payload: unknown;
        try {
          payload = JSON.parse(body);
        } catch {
          throw new ProviderError("binance", status === 200 ? "unexpected_response" : "http_error", symbol, `HTTP ${status}, body is not JSON`);
        }
        if (status !== 200) {
          const error = errorSchema.safeParse(payload);
          const detail = error.success ? `${error.data.msg} (code ${error.data.code})` : `HTTP ${status}`;
          const unknown = error.success && error.data.code === -1121;
          throw new ProviderError("binance", unknown ? "unknown_symbol" : "http_error", symbol, detail);
        }

        const rows = parseBinanceKlines(payload, symbol);
        const last = rows.at(-1);
        if (!last) break;
        for (const bar of rows) {
          if (bar.date >= fromDate && bar.date <= toDate && bar.date < today) bars.push(bar);
        }
        if (rows.length < pageLimit) break;
        const next = isoDateToUtcMs(last.date) + DAY_MS;
        if (next <= startTime) break;
        startTime = next;
      }
      return bars;
    },
  };
}
