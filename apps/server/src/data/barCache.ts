/**
 * Daily bars served from SQLite. The network is only used for date ranges that were never fetched,
 * so a replay over a prefetched period works offline.
 *
 * What "already fetched" means: every successful provider call is recorded in `fetch_log` with the
 * range it covered. The union of those ranges is known, including the days without a bar (weekends,
 * holidays, days before the listing). The absence of a row in `bars_daily` therefore never triggers
 * a fetch on its own.
 *
 * An answer is only believed when it can be the truth for its range. An empty or truncated one
 * (`IncompleteAnswerError`) is logged as a failure and changes nothing, so the range is asked again.
 * The last few finished days are not recorded as covered until the provider has published a bar for
 * them or they have aged (see `coverageEnd`): a bar that is merely late must not be taken for a closed day.
 */
import type { Scenario } from "@portfolio-game/engine";
import { buildScenario, DEFAULT_WARMUP_BARS } from "@portfolio-game/engine";
import type { Db } from "../db/db.ts";
import { openDb, withTransaction } from "../db/db.ts";
import { createBinanceProvider } from "./binance.ts";
import type { DateRange } from "./dates.ts";
import { addDays, assertIsoDate, daysInRange, isoDateInTimeZone, subtractRanges } from "./dates.ts";
import type { DailyBar, MarketDataProvider, ProviderId } from "./provider.ts";
import type { FetchLike } from "./queue.ts";
import { createHttpQueue } from "./queue.ts";
import type { FxSeries, UniverseInstrument } from "./universe.ts";
import { ALL_SERIES, eurPerUsdByDate, findInstrument, FX_EURUSD, toEngineInstrument } from "./universe.ts";
import type { YahooProvider } from "./yahoo.ts";
import { createYahooProvider } from "./yahoo.ts";

export type CachedSeries = UniverseInstrument | FxSeries;

export class UnknownInstrumentError extends Error {
  readonly instrumentId: string;

  constructor(instrumentId: string) {
    super(`Unknown instrument "${instrumentId}"`);
    this.name = "UnknownInstrumentError";
    this.instrumentId = instrumentId;
  }
}

/** A refresh got no bar at all for a range the cache has bars for. Nothing was changed. */
export class EmptyRefreshError extends Error {
  readonly instrumentId: string;

  constructor(instrumentId: string, range: DateRange, storedBars: number) {
    super(
      `${instrumentId}: the provider returned no bar for ${range.from} to ${range.to}, where the cache holds ${storedBars}. The cache was left as it is.`,
    );
    this.name = "EmptyRefreshError";
    this.instrumentId = instrumentId;
  }
}

export type IncompleteAnswerReason =
  /** No bar at all, for a range too long to be a run of closed days. */
  | "empty"
  /** A refresh came back with far fewer bars than the cache holds for the range. */
  | "shrunk"
  /**
   * Far fewer bars than the calendar allows between the first one returned and the end of the range,
   * or over the whole range when the series is known to have been listed before it.
   */
  | "sparse";

/**
 * The provider answered, but with too little to be the truth for the range (an outage or a truncated
 * payload that still parses). Nothing was stored and the range was not recorded as covered.
 */
export class IncompleteAnswerError extends Error {
  /** Id of the series, as passed to `getDailyBars`. */
  readonly instrumentId: string;
  /** The range that was asked of the provider. */
  readonly range: DateRange;
  readonly reason: IncompleteAnswerReason;

  constructor(instrumentId: string, range: DateRange, reason: IncompleteAnswerReason, detail: string) {
    super(`${instrumentId}: incomplete answer for ${range.from} to ${range.to} (${detail}). Nothing was stored.`);
    this.name = "IncompleteAnswerError";
    this.instrumentId = instrumentId;
    this.range = { from: range.from, to: range.to };
    this.reason = reason;
  }
}

/** An empty answer is believed for a range of at most this many calendar days: a run of closed days. */
const MAX_EMPTY_RANGE_DAYS = 10;
/** A refresh must bring back at least this percentage of the bars already stored for its range. */
const MIN_REFRESH_PERCENT = 80;
/** Sparseness is only judged when at least this many bars are expected. */
const MIN_EXPECTED_BARS_TO_JUDGE = 30;
/** Bars expected per calendar day: one on Binance, about 252 trading days a year elsewhere. */
const EXPECTED_BARS_PER_DAY: Record<ProviderId, number> = { binance: 1, yahoo: 252 / 365 };
/** The last finished days of an exchange for which a missing bar may only be late, not absent. */
const UNSETTLED_DAYS = 3;
/**
 * Longest failure message kept in `fetch_log.error`, in characters. A message can quote what the
 * provider sent, and the log is written at every failed attempt: it must not grow with the answer.
 */
export const MAX_LOGGED_ERROR_CHARS = 500;

/** Earliest date of some bars, whatever their order; undefined when there is none. */
function firstDate(bars: readonly DailyBar[]): string | undefined {
  let first: string | undefined;
  for (const bar of bars) if (first === undefined || bar.date < first) first = bar.date;
  return first;
}

/** Latest date of some bars, whatever their order; undefined when there is none. */
function lastDate(bars: readonly DailyBar[]): string | undefined {
  let last: string | undefined;
  for (const bar of bars) if (last === undefined || bar.date > last) last = bar.date;
  return last;
}

export interface BarCacheOptions {
  db: Db;
  providers: Record<ProviderId, MarketDataProvider>;
  /** Epoch milliseconds. Decides which day is still in progress on each exchange. */
  now?: () => number;
  /** Defaults to the 25 instruments of the universe plus EUR/USD. */
  series?: readonly CachedSeries[];
}

export interface GetDailyBarsOptions {
  /**
   * Fetch the whole range again and replace what is stored with the answer. Needed after a stock
   * split (the provider rewrites the adjusted history) or a change of the provider's cleaning rules.
   */
  refresh?: boolean;
}

export interface BarCache {
  /**
   * Finished daily bars of an instrument (or of "EURUSD=X") with from <= date <= to, ascending.
   * Fetches only the sub-ranges that were never fetched; makes no network call when there is none.
   * A range that begins after everything the cache holds of the series is fetched from the day after
   * the last covered day, and one that ends before everything it holds is fetched up to the day before
   * the first covered day, so that the coverage of a series never has a hole in it (see `bridged`).
   * The day in progress on the instrument's exchange, and anything later, is never fetched nor returned.
   */
  getDailyBars(instrumentId: string, from: string, to: string, options?: GetDailyBarsOptions): Promise<DailyBar[]>;
  /** EUR per 1 USD by date, from the cached EUR/USD series (fetched like any other series). */
  getEurPerUsd(from: string, to: string): Promise<Record<string, number>>;
  /** The ranges a call to getDailyBars(from, to) would have to fetch right now: they can begin before `from`. */
  missingRanges(instrumentId: string, from: string, to: string): DateRange[];
}

export function createBarCache(options: BarCacheOptions): BarCache {
  const { db, providers } = options;
  const now = options.now ?? (() => Date.now());
  const seriesById = new Map<string, CachedSeries>();
  for (const series of options.series ?? ALL_SERIES) seriesById.set(series.id, series);

  const upsertInstrument = db.prepare(
    `INSERT INTO instruments (id, name, asset_class, quote_ccy, provider, provider_symbol, exchange_tz)
     VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (id) DO UPDATE SET
       name = excluded.name, asset_class = excluded.asset_class, quote_ccy = excluded.quote_ccy,
       provider = excluded.provider, provider_symbol = excluded.provider_symbol, exchange_tz = excluded.exchange_tz`,
  );
  withTransaction(db, () => {
    for (const s of seriesById.values()) {
      upsertInstrument.run(s.id, s.name, s.assetClass, s.quoteCcy, s.provider, s.providerSymbol, s.exchangeTz);
    }
  });

  const selectBars = db.prepare(
    "SELECT date, o, h, l, c, volume FROM bars_daily WHERE instrument_id = ? AND date >= ? AND date <= ? ORDER BY date",
  );
  const upsertBar = db.prepare(
    `INSERT INTO bars_daily (instrument_id, date, o, h, l, c, volume) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (instrument_id, date) DO UPDATE SET
       o = excluded.o, h = excluded.h, l = excluded.l, c = excluded.c, volume = excluded.volume`,
  );
  const countBars = db.prepare("SELECT COUNT(*) AS n FROM bars_daily WHERE instrument_id = ? AND date >= ? AND date <= ?");
  const selectFirstBarDate = db.prepare("SELECT MIN(date) AS first FROM bars_daily WHERE instrument_id = ?");
  const deleteBars = db.prepare("DELETE FROM bars_daily WHERE instrument_id = ? AND date >= ? AND date <= ?");
  const selectCoverage = db.prepare(
    "SELECT from_date, to_date FROM fetch_log WHERE instrument_id = ? AND ok = 1 AND to_date >= ? AND from_date <= ?",
  );
  const selectCoverageSpan = db.prepare("SELECT MIN(from_date) AS first, MAX(to_date) AS last FROM fetch_log WHERE instrument_id = ? AND ok = 1");
  const insertLog = db.prepare(
    `INSERT INTO fetch_log (instrument_id, provider, from_date, to_date, fetched_at, ok, bar_count, error)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
  );

  function resolve(instrumentId: string): CachedSeries {
    const series = seriesById.get(instrumentId);
    if (!series) throw new UnknownInstrumentError(instrumentId);
    return series;
  }

  /** The requested range, cut at the last finished day of the exchange. Null when nothing is left. */
  function fetchableRange(series: CachedSeries, from: string, to: string): DateRange | null {
    assertIsoDate(from, "from");
    assertIsoDate(to, "to");
    const lastFinishedDay = addDays(isoDateInTimeZone(now(), series.exchangeTz), -1);
    const cut = to < lastFinishedDay ? to : lastFinishedDay;
    return from <= cut ? { from, to: cut } : null;
  }

  function coveredRanges(series: CachedSeries, range: DateRange): DateRange[] {
    return selectCoverage
      .all(series.id, range.from, range.to)
      .map((row) => ({ from: String(row.from_date), to: String(row.to_date) }));
  }

  function readBars(series: CachedSeries, from: string, to: string): DailyBar[] {
    return selectBars.all(series.id, from, to).map((row) => ({
      date: String(row.date),
      o: Number(row.o),
      h: Number(row.h),
      l: Number(row.l),
      c: Number(row.c),
      volume: Number(row.volume),
    }));
  }

  async function fetchAndStore(series: CachedSeries, range: DateRange): Promise<void> {
    const provider = providers[series.provider];
    const logFailure = (error: unknown): void => {
      // Only the log is cut: the error itself is rethrown whole to the caller.
      const message = (error instanceof Error ? error.message : String(error)).slice(0, MAX_LOGGED_ERROR_CHARS);
      insertLog.run(series.id, series.provider, range.from, range.to, new Date(now()).toISOString(), 0, 0, message);
    };

    let bars: DailyBar[];
    try {
      bars = await provider.getDailyBars(series.providerSymbol, range.from, range.to);
    } catch (error) {
      logFailure(error);
      throw error;
    }
    // The range is recorded as covered below, so nothing outside it may slip in.
    const kept = bars.filter((bar) => bar.date >= range.from && bar.date <= range.to);

    const stored = Number(countBars.get(series.id, range.from, range.to)?.n ?? 0);
    if (kept.length === 0 && stored > 0) {
      // Only a refresh can get here. An empty answer for a range that has bars is a provider glitch.
      const error = new EmptyRefreshError(series.id, range, stored);
      logFailure(error);
      throw error;
    }
    const incomplete = incompleteAnswer(series, range, kept, stored);
    if (incomplete) {
      logFailure(incomplete);
      throw incomplete;
    }

    const coveredTo = coverageEnd(series, range, kept);
    // The stored range becomes exactly what the provider returned: a bar it no longer reports goes away.
    withTransaction(db, () => {
      deleteBars.run(series.id, range.from, range.to);
      for (const bar of kept) upsertBar.run(series.id, bar.date, bar.o, bar.h, bar.l, bar.c, bar.volume);
      // When nothing in the range is settled yet, no row is written: the same range is asked again next time.
      if (coveredTo >= range.from) {
        insertLog.run(series.id, series.provider, range.from, coveredTo, new Date(now()).toISOString(), 1, kept.length, null);
      }
    });
  }

  /**
   * Why an answer cannot be the truth for its range, or null when it can. `kept` holds the bars of the
   * answer that fall in the range, `stored` counts the bars the cache already has there.
   */
  function incompleteAnswer(
    series: CachedSeries,
    range: DateRange,
    kept: readonly DailyBar[],
    stored: number,
  ): IncompleteAnswerError | null {
    const first = firstDate(kept);
    if (first === undefined) {
      const days = daysInRange(range);
      if (days <= MAX_EMPTY_RANGE_DAYS) return null;
      // Before the first bar the cache knows of, an empty answer is what a range before the listing looks like.
      const firstStored = selectFirstBarDate.get(series.id)?.first;
      if (typeof firstStored === "string" && range.to < firstStored) return null;
      return new IncompleteAnswerError(series.id, range, "empty", `no bar at all over ${days} days`);
    }

    if (kept.length * 100 < stored * MIN_REFRESH_PERCENT) {
      const detail = `${kept.length} bars where the cache holds ${stored}`;
      return new IncompleteAnswerError(series.id, range, "shrunk", detail);
    }

    // Counted from the first bar returned, so that a range starting before the listing stays valid.
    // When the cache already holds an earlier bar, the series was listed before the range began: the
    // whole range is counted, or an answer cut at its start (the far end of a range stretched back
    // to the last covered day) would be believed, and the days it lacks recorded as closed days.
    const firstStored = selectFirstBarDate.get(series.id)?.first;
    const countedFrom = typeof firstStored === "string" && firstStored < range.from ? range.from : first;
    const expected = daysInRange({ from: countedFrom, to: range.to }) * EXPECTED_BARS_PER_DAY[series.provider];
    if (expected >= MIN_EXPECTED_BARS_TO_JUDGE && kept.length * 2 < expected) {
      const detail = `${kept.length} bars from ${countedFrom}, where about ${Math.round(expected)} are expected`;
      return new IncompleteAnswerError(series.id, range, "sparse", detail);
    }
    return null;
  }

  /**
   * The last day a fetched range is recorded as covered up to; before `range.from` when none is.
   *
   * A provider may publish the bar of a finished day late. Within the last UNSETTLED_DAYS finished days
   * of the exchange, a day is therefore only known once a bar at or after it came back: coverage stops at
   * the last bar returned, or at the day before that window when the answer ends earlier. An older range
   * is covered to its end, as its missing days are closed days.
   */
  function coverageEnd(series: CachedSeries, range: DateRange, kept: readonly DailyBar[]): string {
    const lastFinishedDay = addDays(isoDateInTimeZone(now(), series.exchangeTz), -1);
    const settledUntil = addDays(lastFinishedDay, -UNSETTLED_DAYS);
    if (range.to <= settledUntil) return range.to;
    const last = lastDate(kept);
    const known = last !== undefined && last > settledUntil ? last : settledUntil;
    return known < range.to ? known : range.to;
  }

  // Two overlapping requests for the same series must not fetch the same gap twice.
  const pending = new Map<string, Promise<unknown>>();

  function serialized<T>(key: string, task: () => Promise<T>): Promise<T> {
    const result = (pending.get(key) ?? Promise.resolve()).then(task);
    const settled = result.catch(() => undefined);
    pending.set(key, settled);
    void settled.then(() => {
      if (pending.get(key) === settled) pending.delete(key);
    });
    return result;
  }

  /**
   * The range a request makes the cache look at: the request itself, or, when it does not touch what
   * the cache holds of the series, the request stretched until it does. A request that begins after
   * everything covered is stretched back to the day after the last covered day; one that ends before
   * everything covered is stretched forward to the day before the first covered day.
   *
   * Without this, a game played far from the last one, later or earlier, leaves a stretch of days
   * that was never asked for between two fetched ranges. Nothing tells such a stretch from days on
   * which the market was closed: the availability reader takes it for a suspension of the instrument,
   * or for a hole in the EUR/USD fixings, and everything before it stops being playable. What the
   * cache holds of a series is therefore kept in one piece, whichever way it grows.
   */
  function bridged(series: CachedSeries, range: DateRange): DateRange {
    const span = selectCoverageSpan.get(series.id);
    if (typeof span?.first !== "string" || typeof span.last !== "string") return range;
    const next = addDays(span.last, 1);
    if (next < range.from) return { from: next, to: range.to };
    const previous = addDays(span.first, -1);
    if (range.to < previous) return { from: range.from, to: previous };
    return range;
  }

  function missingRanges(instrumentId: string, from: string, to: string): DateRange[] {
    const series = resolve(instrumentId);
    const range = fetchableRange(series, from, to);
    if (!range) return [];
    const wanted = bridged(series, range);
    return subtractRanges(wanted, coveredRanges(series, wanted));
  }

  async function getDailyBars(
    instrumentId: string,
    from: string,
    to: string,
    options: GetDailyBarsOptions = {},
  ): Promise<DailyBar[]> {
    const series = resolve(instrumentId);
    assertIsoDate(from, "from");
    assertIsoDate(to, "to");
    return serialized(series.id, async () => {
      const range = fetchableRange(series, from, to);
      if (range) {
        const wanted = bridged(series, range);
        const gaps = options.refresh ? [wanted] : subtractRanges(wanted, coveredRanges(series, wanted));
        for (const gap of gaps) await fetchAndStore(series, gap);
      }
      return readBars(series, from, to);
    });
  }

  return {
    getDailyBars,
    missingRanges,
    async getEurPerUsd(from, to) {
      return eurPerUsdByDate(await getDailyBars(FX_EURUSD.id, from, to));
    },
  };
}

export interface ProviderWiringOptions {
  fetch?: FetchLike;
  now?: () => number;
}

/** The real providers, each behind its own serial queue (one per host). */
export function createProviders(options: ProviderWiringOptions = {}): { yahoo: YahooProvider; binance: MarketDataProvider } {
  const { fetch, now } = options;
  return {
    yahoo: createYahooProvider({ queue: createHttpQueue({ fetch, now, minSpacingMs: 500 }), now }),
    binance: createBinanceProvider({ queue: createHttpQueue({ fetch, now, minSpacingMs: 250 }), now }),
  };
}

/** Opens data/app.db (or `dbPath`) and wires the cache to the real providers. */
export function openMarketData(options: ProviderWiringOptions & { dbPath?: string } = {}): { db: Db; cache: BarCache } {
  const db = openDb({ path: options.dbPath });
  return { db, cache: createBarCache({ db, providers: createProviders(options), now: options.now }) };
}

export interface ScenarioRequest {
  id: string;
  /** Ids of instruments of the universe. */
  instrumentIds: readonly string[];
  /** First playable date, ISO. */
  start: string;
  /** Last date, ISO, inclusive. */
  end: string;
  warmupBars?: number;
  /** See BuildScenarioInput.maxFxCarryDays: only for periods with a known hole in EUR/USD. */
  maxFxCarryDays?: number;
  feeRate: number;
  startingCashEur: number;
}

/**
 * Calendar days of history to load so that `warmupBars` bars exist before the start.
 * A stock trades about 252 days a year, i.e. 250 bars span about 362 calendar days; 1.5x plus
 * a month leaves room for holidays and suspensions.
 */
export function warmupLookbackDays(warmupBars: number): number {
  return Math.ceil(warmupBars * 1.5) + 30;
}

/**
 * Builds the Scenario of a game on `instrumentIds` between `start` and `end`, warm-up included,
 * from the cache (fetching what is missing). Throws the engine's ScenarioBuildError when the data
 * cannot make a scenario (e.g. an instrument listed too recently for the warm-up).
 */
export async function loadScenario(cache: BarCache, request: ScenarioRequest): Promise<Scenario> {
  const warmupBars = request.warmupBars ?? DEFAULT_WARMUP_BARS;
  assertIsoDate(request.start, "start");
  assertIsoDate(request.end, "end");
  const instruments = request.instrumentIds.map((id) => {
    const instrument = findInstrument(id);
    if (!instrument) throw new UnknownInstrumentError(id);
    return instrument;
  });

  const historyFrom = addDays(request.start, -warmupLookbackDays(warmupBars));
  const bars: Record<string, DailyBar[]> = {};
  // One after the other: the providers are rate-limited anyway, and progress stays easy to follow.
  for (const instrument of instruments) {
    bars[instrument.id] = await cache.getDailyBars(instrument.id, historyFrom, request.end);
  }
  // A week of margin so the first day of the calendar has a fixing to carry forward.
  const fxEurPerUsd = await cache.getEurPerUsd(addDays(historyFrom, -7), request.end);

  return buildScenario({
    id: request.id,
    instruments: instruments.map(toEngineInstrument),
    bars,
    fxEurPerUsd,
    start: request.start,
    end: request.end,
    warmupBars,
    maxFxCarryDays: request.maxFxCarryDays,
    feeRate: request.feeRate,
    startingCashEur: request.startingCashEur,
  });
}
