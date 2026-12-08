/**
 * Assembles a Scenario from dated bars. Pure: no network, no disk, no clock, inputs are not mutated.
 * See docs/plan-v1.md ("Règles du moteur": calendriers, devises, historique d'amorçage).
 */
import type { Bar, Instrument, Scenario } from "../types.ts";

/** Bars of its own every instrument must have before the first playable day. */
export const DEFAULT_WARMUP_BARS = 250;

/** Longest stretch, in calendar days, over which an FX fixing may be carried forward by default. */
export const MAX_FX_CARRY_DAYS = 5;

/**
 * The range every price of a bar and every FX fixing must lie in, bounds included. Nothing the game
 * trades comes near either bound; a value outside is a provider glitch. Such a value is a valid
 * number, and that is the danger: held in a portfolio, a price around 1e308 makes the equity overflow.
 */
export const MIN_PLAUSIBLE_VALUE = 1e-6;
export const MAX_PLAUSIBLE_VALUE = 1e9;

/** A daily bar with the exchange-local date it belongs to, "YYYY-MM-DD". */
export interface DatedBar extends Bar {
  date: string;
}

export interface BuildScenarioInput {
  id: string;
  instruments: readonly Instrument[];
  /**
   * Bars of each instrument, keyed by instrument id. Any order; history outside the scenario is
   * ignored, so passing more than needed is fine. Extra fields on a bar (volume...) are dropped.
   */
  bars: Readonly<Record<string, readonly DatedBar[]>>;
  /** EUR per 1 USD, keyed by ISO date. Only the days the FX market fixed need an entry. */
  fxEurPerUsd: Readonly<Record<string, number>>;
  /** First playable day is the first day of the calendar on or after this ISO date. */
  start: string;
  /** Last day of the scenario, inclusive, ISO date. */
  end: string;
  /** Defaults to DEFAULT_WARMUP_BARS. */
  warmupBars?: number;
  /**
   * Defaults to MAX_FX_CARRY_DAYS. Raise it only for a period known to have a hole in the FX source
   * (Yahoo has no EUR/USD between 2008-08-01 and 2008-08-25, except on the 8th).
   */
  maxFxCarryDays?: number;
  feeRate: number;
  startingCashEur: number;
}

export type ScenarioBuildErrorCode =
  /** An argument is malformed (dates, numbers, duplicate instrument...). */
  | "invalid_input"
  /**
   * A bar has a malformed date, a duplicate date, or a price that is not a number between
   * MIN_PLAUSIBLE_VALUE and MAX_PLAUSIBLE_VALUE.
   */
  | "invalid_bar"
  /** No instrument has a bar between start and end. */
  | "no_playable_day"
  /** The instrument has fewer than `warmupBars` bars of its own before the first playable day. */
  | "insufficient_warmup"
  /** The instrument has its warm-up history but not a single bar between start and end. */
  | "no_bar_in_period"
  /** An FX fixing is a positive number outside MIN_PLAUSIBLE_VALUE to MAX_PLAUSIBLE_VALUE. */
  | "invalid_fx"
  /** No FX fixing at or before a day of the calendar. */
  | "fx_missing"
  /** The latest FX fixing is more than `maxFxCarryDays` calendar days old on a day of the calendar. */
  | "fx_stale";

export class ScenarioBuildError extends Error {
  readonly code: ScenarioBuildErrorCode;
  /** Set for invalid_bar, insufficient_warmup and no_bar_in_period. */
  readonly instrumentId: string | undefined;
  /** The day the problem was found on, when there is one. */
  readonly date: string | undefined;

  constructor(code: ScenarioBuildErrorCode, message: string, details: { instrumentId?: string; date?: string } = {}) {
    super(message);
    this.name = "ScenarioBuildError";
    this.code = code;
    this.instrumentId = details.instrumentId;
    this.date = details.date;
  }
}

interface Series {
  id: string;
  /** Ascending, unique, all <= end. */
  dates: string[];
  byDate: Map<string, Bar>;
}

/**
 * Builds the frozen scenario a session plays on.
 *
 * - `days` is the union of the dates on which at least one instrument has a bar, from the start of
 *   the warm-up to `end`. An instrument that is closed on a day has `null` there.
 * - `startIndex` is the first day on or after `start`.
 * - The warm-up starts early enough for every instrument to have at least `warmupBars` bars of its
 *   own before `startIndex`, and no earlier: the instrument that needs the longest stretch gets
 *   exactly `warmupBars`.
 * - `fx.USD[i]` is the fixing of that day, or the latest earlier one when the FX market was closed.
 *
 * Throws a ScenarioBuildError when the data cannot make a fair scenario.
 */
export function buildScenario(input: BuildScenarioInput): Scenario {
  const { start, end } = input;
  const warmupBars = input.warmupBars ?? DEFAULT_WARMUP_BARS;
  const maxFxCarryDays = input.maxFxCarryDays ?? MAX_FX_CARRY_DAYS;
  validate(input, warmupBars, maxFxCarryDays);

  const series = input.instruments.map((instrument) => readSeries(instrument.id, input.bars[instrument.id] ?? [], end));

  let startDay: string | undefined;
  for (const { dates } of series) {
    const first = dates[lowerBound(dates, start)];
    if (first !== undefined && (startDay === undefined || first < startDay)) startDay = first;
  }
  if (startDay === undefined) {
    throw new ScenarioBuildError("no_playable_day", `No instrument has a bar between ${start} and ${end}`);
  }

  let warmupStart = startDay;
  for (const { id, dates } of series) {
    const before = lowerBound(dates, startDay);
    if (before < warmupBars) {
      throw new ScenarioBuildError(
        "insufficient_warmup",
        `Instrument ${id} has ${before} bars before ${startDay}, ${warmupBars} are required`,
        { instrumentId: id, date: startDay },
      );
    }
    if (before === dates.length) {
      throw new ScenarioBuildError("no_bar_in_period", `Instrument ${id} has no bar between ${start} and ${end}`, {
        instrumentId: id,
      });
    }
    const first = dates[before - warmupBars];
    if (first !== undefined && first < warmupStart) warmupStart = first;
  }

  const daySet = new Set<string>();
  for (const { dates } of series) {
    for (let i = lowerBound(dates, warmupStart); i < dates.length; i++) daySet.add(dates[i] as string);
  }
  // ISO dates sort chronologically as plain strings.
  const days = [...daySet].sort();

  const bars: Record<string, (Bar | null)[]> = {};
  for (const { id, byDate } of series) bars[id] = days.map((day) => byDate.get(day) ?? null);

  return {
    id: input.id,
    instruments: input.instruments.map(({ id, name, assetClass, quoteCcy }) => ({ id, name, assetClass, quoteCcy })),
    days,
    startIndex: lowerBound(days, startDay),
    bars,
    fx: { USD: alignFx(input.fxEurPerUsd, days, maxFxCarryDays) },
    feeRate: input.feeRate,
    startingCashEur: input.startingCashEur,
  };
}

function validate(input: BuildScenarioInput, warmupBars: number, maxFxCarryDays: number): void {
  const fail = (message: string): never => {
    throw new ScenarioBuildError("invalid_input", message);
  };
  if (!isIsoDate(input.start)) fail(`start must be an ISO date YYYY-MM-DD, got "${input.start}"`);
  if (!isIsoDate(input.end)) fail(`end must be an ISO date YYYY-MM-DD, got "${input.end}"`);
  if (input.start > input.end) fail(`start ${input.start} is after end ${input.end}`);
  if (!Number.isInteger(warmupBars) || warmupBars < 0) fail(`warmupBars must be a non-negative integer, got ${warmupBars}`);
  if (!Number.isInteger(maxFxCarryDays) || maxFxCarryDays < 0) {
    fail(`maxFxCarryDays must be a non-negative integer, got ${maxFxCarryDays}`);
  }
  if (!Number.isFinite(input.feeRate) || input.feeRate < 0 || input.feeRate >= 1) {
    fail(`feeRate must be in [0, 1), got ${input.feeRate}`);
  }
  if (!Number.isFinite(input.startingCashEur) || input.startingCashEur < 0) {
    fail(`startingCashEur must be a non-negative number, got ${input.startingCashEur}`);
  }
  if (input.instruments.length === 0) fail("A scenario needs at least one instrument");
  const ids = new Set<string>();
  for (const { id } of input.instruments) {
    if (ids.has(id)) fail(`Instrument ${id} is listed twice`);
    ids.add(id);
  }
}

function readSeries(id: string, rows: readonly DatedBar[], end: string): Series {
  const byDate = new Map<string, Bar>();
  for (const { date, o, h, l, c } of rows) {
    if (!isIsoDate(date)) {
      throw new ScenarioBuildError("invalid_bar", `Instrument ${id} has a bar with the malformed date "${date}"`, {
        instrumentId: id,
      });
    }
    if (date > end) continue;
    if (byDate.has(date)) {
      throw new ScenarioBuildError("invalid_bar", `Instrument ${id} has two bars on ${date}`, { instrumentId: id, date });
    }
    if (![o, h, l, c].every(isPlausible)) {
      throw new ScenarioBuildError(
        "invalid_bar",
        `Instrument ${id} has a price on ${date} that is not a number between ${MIN_PLAUSIBLE_VALUE} and ${MAX_PLAUSIBLE_VALUE}`,
        { instrumentId: id, date },
      );
    }
    byDate.set(date, { o, h, l, c });
  }
  return { id, dates: [...byDate.keys()].sort(), byDate };
}

/** One fixing per day: that day's, or the latest earlier one. */
function alignFx(fxEurPerUsd: Readonly<Record<string, number>>, days: readonly string[], maxCarryDays: number): number[] {
  const fixingDates = Object.keys(fxEurPerUsd).sort();
  for (const date of fixingDates) {
    const rate = fxEurPerUsd[date];
    if (!isIsoDate(date) || rate === undefined || !Number.isFinite(rate) || rate <= 0) {
      throw new ScenarioBuildError("invalid_input", `FX fixing "${date}" is malformed: ${rate}`, { date });
    }
    if (!isPlausible(rate)) {
      throw new ScenarioBuildError(
        "invalid_fx",
        `The EUR/USD fixing of ${date} is not between ${MIN_PLAUSIBLE_VALUE} and ${MAX_PLAUSIBLE_VALUE}: ${rate}`,
        { date },
      );
    }
  }

  const aligned: number[] = [];
  let next = 0;
  let fixingDate: string | undefined;
  for (const day of days) {
    for (let candidate = fixingDates[next]; candidate !== undefined && candidate <= day; candidate = fixingDates[next]) {
      fixingDate = candidate;
      next++;
    }
    if (fixingDate === undefined) {
      throw new ScenarioBuildError("fx_missing", `No EUR/USD fixing on or before ${day}`, { date: day });
    }
    const age = daysBetween(fixingDate, day);
    if (age > maxCarryDays) {
      throw new ScenarioBuildError(
        "fx_stale",
        `The EUR/USD fixing of ${fixingDate} would be carried ${age} days to ${day} (limit: ${maxCarryDays})`,
        { date: day },
      );
    }
    aligned.push(fxEurPerUsd[fixingDate] as number);
  }
  return aligned;
}

/** Index of the first element >= target in an ascending array (its length when there is none). */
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

/** A finite number within the range a price or an FX fixing can have. */
function isPlausible(value: number): boolean {
  return Number.isFinite(value) && value >= MIN_PLAUSIBLE_VALUE && value <= MAX_PLAUSIBLE_VALUE;
}

function isIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

function daysBetween(from: string, to: string): number {
  return Math.round((Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 86_400_000);
}
