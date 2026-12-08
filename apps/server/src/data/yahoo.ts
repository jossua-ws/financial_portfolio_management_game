/**
 * Yahoo Finance chart endpoint (unofficial, no key): stocks and EUR/USD.
 * Everything that knows what a Yahoo payload looks like is in this file.
 *
 * Facts checked against the live service:
 * - `range=max` silently downsamples, so the period is always explicit.
 * - Prices in `quote` are split-adjusted. Dividends are ignored on purpose: `adjclose` is not read.
 * - A day can come back with null prices: it is skipped. EUR/USD has 16 such days in August 2008.
 * - Paris stocks carry zero-volume placeholder rows on closed days (public holidays, a few days of
 *   missing data): 30 to 45 per stock between 1999 and 2021, none seen on US stocks. Some repeat the
 *   previous close; others have a close that is not split-adjusted, five times their open. A stock
 *   row with no volume is therefore dropped. EUR/USD never has volume and is not concerned.
 * - A few old bars (about twenty across the Paris stocks, 2000 to 2011) have a close 1 to 3 %
 *   outside [low, high]. High and low are widened to contain open and close.
 * - A bar's date is its timestamp read in `meta.exchangeTimezoneName`. EUR/USD bars are stamped at
 *   midnight London time, i.e. 23:00 UTC of the previous day in summer.
 * - The bar of the day in progress is part of the answer: it is dropped here.
 * - A range entirely before the first trade answers HTTP 400 "Data doesn't exist for startDate".
 */
import { z } from "zod";
import { assertIsoDate, isoDateInTimeZone, isoDateToUtcMs } from "./dates.ts";
import type { DailyBar, MarketDataProvider } from "./provider.ts";
import { ProviderError } from "./provider.ts";
import type { HttpQueue } from "./queue.ts";

const DAY_S = 86_400;

const priceColumn = z.array(z.number().nullable());

const chartSchema = z.object({
  chart: z.object({
    result: z
      .array(
        z.object({
          meta: z.object({
            symbol: z.string(),
            exchangeTimezoneName: z.string(),
            currency: z.string().nullish(),
            instrumentType: z.string().nullish(),
            dataGranularity: z.string().nullish(),
          }),
          // Absent when the range holds no trading day.
          timestamp: z.array(z.number()).optional(),
          indicators: z.object({
            quote: z
              .array(
                z.object({
                  open: priceColumn.optional(),
                  high: priceColumn.optional(),
                  low: priceColumn.optional(),
                  close: priceColumn.optional(),
                  volume: priceColumn.optional(),
                }),
              )
              .min(1),
          }),
        }),
      )
      .nullable(),
    error: z.object({ code: z.string(), description: z.string() }).nullable(),
  }),
});

export interface YahooChart {
  symbol: string;
  /** Quote currency reported by Yahoo, e.g. "EUR". */
  currency: string | null;
  /** IANA time zone of the exchange, e.g. "Europe/Paris". */
  exchangeTz: string;
  /** "EQUITY", "CURRENCY"... */
  instrumentType: string | null;
  /** Finished daily bars, ascending by date. */
  bars: DailyBar[];
}

/**
 * Reads a chart payload. Bars dated today or later in the exchange's time zone are dropped:
 * the current day is unfinished. Throws a ProviderError when the payload has an unexpected shape.
 */
export function parseYahooChart(payload: unknown, symbol: string, nowMs: number): YahooChart {
  const parsed = chartSchema.safeParse(payload);
  if (!parsed.success) {
    throw new ProviderError("yahoo", "unexpected_response", symbol, `unexpected chart payload: ${summarize(parsed.error)}`);
  }
  const { result, error } = parsed.data.chart;
  if (error) throw new ProviderError("yahoo", "http_error", symbol, `${error.code}: ${error.description}`);
  const chart = result?.[0];
  if (!chart) throw new ProviderError("yahoo", "unexpected_response", symbol, "chart.result is empty");

  const { meta } = chart;
  if (meta.dataGranularity != null && meta.dataGranularity !== "1d") {
    throw new ProviderError("yahoo", "unexpected_response", symbol, `expected daily bars, got granularity "${meta.dataGranularity}"`);
  }

  let today: string;
  try {
    today = isoDateInTimeZone(nowMs, meta.exchangeTimezoneName);
  } catch {
    throw new ProviderError("yahoo", "unexpected_response", symbol, `unknown exchange time zone "${meta.exchangeTimezoneName}"`);
  }

  const timestamps = chart.timestamp ?? [];
  const quote = chart.indicators.quote[0];
  const prices = [quote?.open, quote?.high, quote?.low, quote?.close];
  const misaligned =
    prices.some((column) => column?.length !== timestamps.length) ||
    (quote?.volume !== undefined && quote.volume.length !== timestamps.length);
  if (timestamps.length > 0 && misaligned) {
    throw new ProviderError("yahoo", "unexpected_response", symbol, "price columns do not line up with the timestamps");
  }

  const isStock = meta.instrumentType === "EQUITY";
  const byDate = new Map<string, DailyBar>();
  for (const [i, timestamp] of timestamps.entries()) {
    const o = quote?.open?.[i];
    const h = quote?.high?.[i];
    const l = quote?.low?.[i];
    const c = quote?.close?.[i];
    if (!isPrice(o) || !isPrice(h) || !isPrice(l) || !isPrice(c)) continue;
    const volume = quote?.volume?.[i] ?? 0;
    // A stock row without volume is a placeholder for a closed day, not a session (see the header).
    if (isStock && volume === 0) continue;
    const date = isoDateInTimeZone(timestamp * 1000, meta.exchangeTimezoneName);
    if (date >= today) continue;
    // Widened so that low <= open, close <= high always holds (see the header).
    byDate.set(date, { date, o, h: Math.max(o, h, l, c), l: Math.min(o, h, l, c), c, volume });
  }

  return {
    symbol: meta.symbol,
    currency: meta.currency ?? null,
    exchangeTz: meta.exchangeTimezoneName,
    instrumentType: meta.instrumentType ?? null,
    bars: [...byDate.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
  };
}

export interface YahooProviderOptions {
  queue: HttpQueue;
  now?: () => number;
  baseUrl?: string;
}

export interface YahooProvider extends MarketDataProvider {
  /**
   * Same range semantics as getDailyBars, plus what Yahoo says about the symbol.
   * Null when the whole range lies before the first trade (Yahoo then sends no metadata).
   */
  getChart(symbol: string, fromDate: string, toDate: string): Promise<YahooChart | null>;
}

export function createYahooProvider(options: YahooProviderOptions): YahooProvider {
  const { queue } = options;
  const now = options.now ?? (() => Date.now());
  const baseUrl = options.baseUrl ?? "https://query1.finance.yahoo.com";

  async function getChart(symbol: string, fromDate: string, toDate: string): Promise<YahooChart | null> {
    assertIsoDate(fromDate, "fromDate");
    assertIsoDate(toDate, "toDate");
    if (fromDate > toDate) return null;

    // A day of margin on each side: a bar's timestamp can fall on the neighbouring UTC date.
    const period1 = isoDateToUtcMs(fromDate) / 1000 - DAY_S;
    const period2 = isoDateToUtcMs(toDate) / 1000 + 2 * DAY_S;
    const url = `${baseUrl}/v8/finance/chart/${encodeURIComponent(symbol)}?period1=${period1}&period2=${period2}&interval=1d`;
    const { status, body } = await queue.get(url);

    let payload: unknown;
    try {
      payload = JSON.parse(body);
    } catch {
      throw new ProviderError("yahoo", status === 200 ? "unexpected_response" : "http_error", symbol, `HTTP ${status}, body is not JSON`);
    }

    if (status !== 200) {
      const description = errorDescription(payload);
      if (status === 404) throw new ProviderError("yahoo", "unknown_symbol", symbol, description ?? "HTTP 404");
      if (status === 400 && description?.startsWith("Data doesn't exist for startDate")) return null;
      throw new ProviderError("yahoo", "http_error", symbol, `HTTP ${status}${description ? `: ${description}` : ""}`);
    }

    const chart = parseYahooChart(payload, symbol, now());
    return { ...chart, bars: chart.bars.filter((bar) => bar.date >= fromDate && bar.date <= toDate) };
  }

  return {
    id: "yahoo",
    getChart,
    async getDailyBars(symbol, fromDate, toDate) {
      return (await getChart(symbol, fromDate, toDate))?.bars ?? [];
    },
  };
}

const errorSchema = z.object({ chart: z.object({ error: z.object({ description: z.string() }) }) });

function errorDescription(payload: unknown): string | undefined {
  const parsed = errorSchema.safeParse(payload);
  return parsed.success ? parsed.data.chart.error.description : undefined;
}

function isPrice(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function summarize(error: z.ZodError): string {
  return error.issues
    .slice(0, 3)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}
