/**
 * Technical indicators, computed on an instrument's own bars: a day on which its market is closed has
 * no bar and is skipped, never carried forward (docs/plan-v1.md, "Calendriers").
 *
 * Every function returns a series aligned on its input: the value at index i only depends on the
 * inputs at indexes <= i, and is null while there is not enough history. Cutting the input after
 * index i therefore never changes the value at i: that is what keeps the bot from looking ahead.
 */
import { barAt, lastDayIndex } from "./calendar.ts";
import type { Bar, Scenario } from "./types.ts";

/** An instrument's bars with the day each one belongs to; closed days are absent. */
export interface BarSeries {
  /** Day index, in the scenario calendar, of each bar. Ascending. */
  days: number[];
  /** bars[i] is the bar of days[i]. */
  bars: Bar[];
}

/**
 * The bars of an instrument up to and including `day`, warm-up history included.
 * Nothing after `day` is read. An unknown instrument, or a day before its first bar, gives an empty series.
 */
export function barSeriesUpTo(scenario: Scenario, instrumentId: string, day: number): BarSeries {
  const series: BarSeries = { days: [], bars: [] };
  const last = Math.min(day, lastDayIndex(scenario));
  for (let d = 0; d <= last; d++) {
    const bar = barAt(scenario, instrumentId, d);
    if (bar === null) continue;
    series.days.push(d);
    series.bars.push(bar);
  }
  return series;
}

/** The closes of some bars, in order. */
export function closesOf(bars: readonly Bar[]): number[] {
  return bars.map((bar) => bar.c);
}

/** The last value of an indicator series, or null when the series is empty or not warmed up yet. */
export function lastValue(series: readonly (number | null)[]): number | null {
  return series.at(-1) ?? null;
}

function assertPeriod(period: number): void {
  if (!Number.isInteger(period) || period < 1) throw new RangeError(`An indicator period must be a positive integer, got ${period}`);
}

/**
 * Simple moving average: the mean of the last `period` values.
 * Null for the first `period - 1` indexes.
 *
 * Each window is summed on its own, as distances to its latest value: latest + mean(value - latest).
 * A running sum would carry its rounding from index 0, and even a plain sum of each window rounds
 * differently for two periods: on a flat series the fast average would then sit a hair above or under
 * the slow one, and a trend would be read where there is none. Written this way, the average of equal
 * values is exactly that value, whatever the period.
 */
export function sma(values: readonly number[], period: number): (number | null)[] {
  assertPeriod(period);
  const out: (number | null)[] = [];
  for (let i = 0; i < values.length; i++) {
    if (i < period - 1) {
      out.push(null);
      continue;
    }
    const latest = values[i] as number;
    let distance = 0;
    for (let k = i - period + 1; k < i; k++) distance += (values[k] as number) - latest;
    out.push(latest + distance / period);
  }
  return out;
}

/**
 * Exponential moving average with the usual smoothing factor 2 / (period + 1).
 * Seeded with the simple average of the first `period` values, so it is null for the first `period - 1` indexes.
 */
export function ema(values: readonly number[], period: number): (number | null)[] {
  assertPeriod(period);
  const alpha = 2 / (period + 1);
  const out: (number | null)[] = [];
  let seedSum = 0;
  let previous: number | null = null;
  for (let i = 0; i < values.length; i++) {
    const value = values[i] as number;
    if (previous === null) {
      seedSum += value;
      if (i === period - 1) previous = seedSum / period;
    } else {
      previous = alpha * value + (1 - alpha) * previous;
    }
    out.push(previous);
  }
  return out;
}

/**
 * Relative Strength Index, Wilder's smoothing, between 0 and 100.
 *
 * The first value, at index `period`, uses the simple averages of the first `period` gains and losses;
 * each later one smooths them: average = (previous average * (period - 1) + today's) / period.
 * RSI = 100 - 100 / (1 + average gain / average loss). With no loss at all it is 100; with no
 * movement at all (no gain and no loss) it is 50, neither overbought nor oversold.
 */
export function rsi(closes: readonly number[], period = 14): (number | null)[] {
  assertPeriod(period);
  const out: (number | null)[] = [];
  let averageGain = 0;
  let averageLoss = 0;
  for (let i = 0; i < closes.length; i++) {
    if (i === 0) {
      out.push(null);
      continue;
    }
    const change = (closes[i] as number) - (closes[i - 1] as number);
    const gain = change > 0 ? change : 0;
    const loss = change < 0 ? -change : 0;
    if (i <= period) {
      averageGain += gain / period;
      averageLoss += loss / period;
    } else {
      averageGain = (averageGain * (period - 1) + gain) / period;
      averageLoss = (averageLoss * (period - 1) + loss) / period;
    }
    if (i < period) out.push(null);
    else if (averageLoss === 0) out.push(averageGain === 0 ? 50 : 100);
    else out.push(100 - 100 / (1 + averageGain / averageLoss));
  }
  return out;
}

/**
 * True range of each bar: the largest of high - low, |high - previous close| and |low - previous close|.
 * It needs the previous close, so it is null at index 0.
 */
export function trueRange(bars: readonly Bar[]): (number | null)[] {
  return bars.map((bar, i) => {
    const previous = bars[i - 1];
    if (!previous) return null;
    return Math.max(bar.h - bar.l, Math.abs(bar.h - previous.c), Math.abs(bar.l - previous.c));
  });
}

/**
 * Average True Range, Wilder's smoothing, in the quote currency: how much the price typically moves in a day.
 *
 * The first value, at index `period`, is the simple average of the first `period` true ranges;
 * each later one is (previous ATR * (period - 1) + today's true range) / period.
 */
export function atr(bars: readonly Bar[], period = 14): (number | null)[] {
  assertPeriod(period);
  const ranges = trueRange(bars);
  const out: (number | null)[] = [];
  let average = 0;
  for (let i = 0; i < bars.length; i++) {
    const range = ranges[i];
    if (range === null || range === undefined) {
      out.push(null);
      continue;
    }
    if (i <= period) average += range / period;
    else average = (average * (period - 1) + range) / period;
    out.push(i >= period ? average : null);
  }
  return out;
}
