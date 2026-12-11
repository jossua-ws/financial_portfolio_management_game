/**
 * What the cached history lets a game be built from: the first date each instrument can be played
 * from, and the last day whose prices are final. Read-only: nothing here calls a provider.
 *
 * The rules are those of `loadScenario` and of the engine's `buildScenario`, so that a start date
 * offered to the player never fails for lack of history:
 * - an instrument needs `warmupBars` bars of its own before the start, all of them within the
 *   `warmupLookbackDays` calendar days that `loadScenario` reads;
 * - every day of a game's calendar, warm-up included, needs a EUR/USD fixing that is recent enough,
 *   so the warm-up cannot reach back before the EUR/USD history is usable;
 * - the instrument must have a bar during the game, even the shortest one.
 */
import { DEFAULT_WARMUP_BARS, MAX_FX_CARRY_DAYS } from "@portfolio-game/engine";
import type { Db } from "../db/db.ts";
import { warmupLookbackDays } from "./barCache.ts";
import type { DateRange } from "./dates.ts";
import { addDays, daysInRange, isoDateInTimeZone, isoDateToUtcMs } from "./dates.ts";
import type { SeriesSource, UniverseInstrument } from "./universe.ts";
import { ALL_SERIES, FX_EURUSD, UNIVERSE } from "./universe.ts";

/** A stretch of days on which the EUR/USD source is known to have published next to nothing. */
export interface KnownFxHole extends DateRange {
  /** How long the last fixing before or inside the hole must be carried to cover it, in calendar days. */
  carryDays: number;
}

/**
 * Yahoo has no EUR/USD fixing from 1 to 25 August 2008, except on the 8th. The fixing of the 8th
 * stands for the 17 days that follow it (and that of 31 July for the 7 days before). Nothing is
 * invented: the rate used is the last one published, exactly as over a weekend, only for longer.
 */
export const KNOWN_FX_HOLES: readonly KnownFxHole[] = [{ from: "2008-08-01", to: "2008-08-25", carryDays: 17 }];

/**
 * The `maxFxCarryDays` a scenario needs when its days touch a known hole of the EUR/USD source;
 * undefined everywhere else, where the engine's default limit applies and a stale fixing is an error.
 */
export function fxCarryDaysFor(range: DateRange): number | undefined {
  let carryDays: number | undefined;
  for (const hole of KNOWN_FX_HOLES) {
    if (hole.from <= range.to && range.from <= hole.to) carryDays = Math.max(carryDays ?? 0, hole.carryDays);
  }
  return carryDays;
}

/**
 * The same, for a game from `start` to `end`: its calendar begins with the warm-up history, which
 * `loadScenario` reads from `warmupLookbackDays` calendar days before the start.
 */
export function fxCarryDaysForGame(start: string, end: string, warmupBars: number = DEFAULT_WARMUP_BARS): number | undefined {
  return fxCarryDaysFor({ from: addDays(start, -warmupLookbackDays(warmupBars)), to: end });
}

/** The shortest game lasts one month: its last day is at least this many days after its first. */
const SHORTEST_GAME_SPAN_DAYS = 27;

const DAY_MS = 86_400_000;

function daysBetween(from: string, to: string): number {
  return daysInRange({ from, to }) - 1;
}

/** Index of the first date >= target in an ascending list (its length when there is none). */
function lowerBound(sorted: readonly string[], target: string): number {
  let low = 0;
  let high = sorted.length;
  while (low < high) {
    const mid = (low + high) >>> 1;
    if ((sorted[mid] as string) < target) low = mid + 1;
    else high = mid;
  }
  return low;
}

/**
 * The first fixing date from which the EUR/USD series can be relied on up to its end: no later gap
 * is longer than a fixing may be carried. Undefined when there is no fixing at all.
 *
 * `fxDates` are the dates that have a fixing, ascending.
 */
export function fxSoundFrom(fxDates: readonly string[]): string | undefined {
  for (let index = fxDates.length - 1; index > 0; index--) {
    const previous = fxDates[index - 1] as string;
    const current = fxDates[index] as string;
    // The day before `current` is the one that carries `previous` the longest.
    const carried = daysBetween(previous, current) - 1;
    if (carried <= 0) continue;
    const allowed = fxCarryDaysFor({ from: addDays(previous, 1), to: addDays(current, -1) }) ?? MAX_FX_CARRY_DAYS;
    if (carried > allowed) return current;
  }
  return fxDates[0];
}

export interface PlayableFromRules {
  /** Bars an instrument must have before the first playable day. */
  warmupBars: number;
  /** Calendar days of history read before the start (see `warmupLookbackDays`). */
  lookbackDays: number;
  /** See `fxSoundFrom`. No game can reach back before it. */
  fxSoundFrom: string;
}

/**
 * The first start date from which an instrument can be played, on every later date its history
 * covers; undefined when its history never allows it.
 *
 * A start S is refused when one of these holds, and the answer is the day after the last such S:
 * - fewer than `warmupBars` bars in the `lookbackDays` days before S (a listing that is too recent,
 *   or a long suspension);
 * - the warm-up would begin before the EUR/USD history is usable;
 * - no bar from S to the end of the shortest game (a suspension of a month or more).
 *
 * `barDates` are the dates the instrument has a bar on, ascending.
 */
export function playableFromDates(barDates: readonly string[], rules: PlayableFromRules): string | undefined {
  const { warmupBars, lookbackDays } = rules;
  const first = barDates[0];
  if (first === undefined) return undefined;

  // The warm-up of a start S begins on the bar `warmupBars` places before the first bar at or after S.
  // It can begin no earlier than the first bar the EUR/USD history covers: the first bar a game can
  // start on is `warmupBars` places after that one. Without it, there is nothing to trade.
  const firstTradable = lowerBound(barDates, rules.fxSoundFrom) + warmupBars;
  if (firstTradable >= barDates.length) return undefined;
  // Every S up to the bar before it lacks warm-up bars, or reaches back before the EUR/USD history.
  let lastRefused = firstTradable > 0 ? (barDates[firstTradable - 1] as string) : addDays(first, -1);

  // Day numbers, so that the two differences below cost a subtraction for each bar of a long history.
  const dayNumbers = barDates.map((date) => isoDateToUtcMs(date) / DAY_MS);
  for (let index = 1; index < barDates.length; index++) {
    const date = barDates[index] as string;
    const day = dayNumbers[index] as number;
    // A stretch without a bar longer than the shortest game: a game inside it has nothing to trade.
    if (day - (dayNumbers[index - 1] as number) > SHORTEST_GAME_SPAN_DAYS + 1) {
      const lastIdleStart = addDays(date, -(SHORTEST_GAME_SPAN_DAYS + 1));
      if (lastIdleStart > lastRefused) lastRefused = lastIdleStart;
    }
    // The warm-up bars of a start on `date` do not all fit in the days that are read before it.
    if (index >= warmupBars && day - (dayNumbers[index - warmupBars] as number) > lookbackDays && date > lastRefused) {
      lastRefused = date;
    }
  }
  return addDays(lastRefused, 1);
}

/** The last day whose prices are final on every exchange: yesterday, where the day began the latest. */
export function latestFinalDay(nowMs: number, series: readonly Pick<SeriesSource, "exchangeTz">[] = ALL_SERIES): string {
  let latest: string | undefined;
  for (const { exchangeTz } of series) {
    const lastFinished = addDays(isoDateInTimeZone(nowMs, exchangeTz), -1);
    if (latest === undefined || lastFinished < latest) latest = lastFinished;
  }
  if (latest === undefined) throw new Error("No series to tell the last final day from");
  return latest;
}

export interface MarketAvailability {
  /** First start date of a game with each instrument, by id. An instrument whose cached history is too short is absent. */
  playableFrom: ReadonlyMap<string, string>;
  /** Earliest start date of any game: the earliest `playableFrom`. Undefined when nothing can be played. */
  earliestStart: string | undefined;
  /** Last day a game can end on: the last day whose prices are final. */
  latestEnd: string;
}

export type AvailabilityReader = () => MarketAvailability;

export interface AvailabilityOptions {
  /** The database of the bar cache. */
  db: Db;
  /** Epoch milliseconds. */
  now: () => number;
  /** Defaults to the universe. */
  instruments?: readonly UniverseInstrument[];
  /** Defaults to the engine's warm-up. Must be what `loadScenario` is called with. */
  warmupBars?: number;
}

/**
 * Reads the availability from the bars stored in the cache. The dates only move when the cache
 * gains history, so they are computed again only after a fetch succeeded; `latestEnd` follows the clock.
 */
export function createAvailabilityReader(options: AvailabilityOptions): AvailabilityReader {
  const { db, now } = options;
  const instruments = options.instruments ?? UNIVERSE;
  const warmupBars = options.warmupBars ?? DEFAULT_WARMUP_BARS;
  const lookbackDays = warmupLookbackDays(warmupBars);

  const selectDates = db.prepare("SELECT date FROM bars_daily WHERE instrument_id = ? ORDER BY date");
  const selectLastFetch = db.prepare("SELECT MAX(id) AS last FROM fetch_log WHERE ok = 1");

  function datesOf(seriesId: string): string[] {
    return selectDates.all(seriesId).map((row) => String(row.date));
  }

  function readPlayableFrom(): Map<string, string> {
    const playableFrom = new Map<string, string>();
    const soundFrom = fxSoundFrom(datesOf(FX_EURUSD.id));
    if (soundFrom === undefined) return playableFrom;
    for (const { id } of instruments) {
      const date = playableFromDates(datesOf(id), { warmupBars, lookbackDays, fxSoundFrom: soundFrom });
      if (date !== undefined) playableFrom.set(id, date);
    }
    return playableFrom;
  }

  let memo: { lastFetch: number; playableFrom: Map<string, string>; earliestStart: string | undefined } | undefined;

  return () => {
    // Only a fetch that succeeded changes the stored bars, and each one adds a row to the log: the last
    // id of those rows tells whether the cache may have changed. A failed fetch adds a row too, and
    // changes nothing: a machine that is offline must not read every series again at each attempt.
    const lastFetch = Number(selectLastFetch.get()?.last ?? 0);
    if (memo?.lastFetch !== lastFetch) {
      const playableFrom = readPlayableFrom();
      let earliestStart: string | undefined;
      for (const date of playableFrom.values()) if (earliestStart === undefined || date < earliestStart) earliestStart = date;
      memo = { lastFetch, playableFrom, earliestStart };
    }
    return { playableFrom: memo.playableFrom, earliestStart: memo.earliestStart, latestEnd: latestFinalDay(now()) };
  };
}
