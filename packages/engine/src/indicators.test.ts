import { describe, expect, it } from "vitest";
import { atr, barSeriesUpTo, closesOf, ema, lastValue, rsi, sma, trueRange } from "./indicators.ts";
import { syntheticBars } from "./testing/market.ts";
import { bar, createRng, makeScenario } from "./testing/scenario.ts";

const rounded = (series: readonly (number | null)[], digits = 6): (number | null)[] =>
  series.map((value) => (value === null ? null : Number(value.toFixed(digits))));

describe("barSeriesUpTo", () => {
  const scenario = makeScenario({ bars: { X: [10, null, 12, 13, null, 15], Y: [null, null, 5, 6, 7, 8] } });

  it("keeps the instrument's own bars and skips the days its market was closed", () => {
    const series = barSeriesUpTo(scenario, "X", 5);
    expect(series.days).toEqual([0, 2, 3, 5]);
    expect(closesOf(series.bars)).toEqual([10, 12, 13, 15]);
  });

  it("stops at the day asked for, that day included", () => {
    expect(barSeriesUpTo(scenario, "X", 3).days).toEqual([0, 2, 3]);
    expect(barSeriesUpTo(scenario, "X", 4).days).toEqual([0, 2, 3]);
    expect(barSeriesUpTo(scenario, "X", 0).days).toEqual([0]);
  });

  it("is empty before the first bar, before the calendar, and for an unknown instrument", () => {
    expect(barSeriesUpTo(scenario, "Y", 1)).toEqual({ days: [], bars: [] });
    expect(barSeriesUpTo(scenario, "X", -1)).toEqual({ days: [], bars: [] });
    expect(barSeriesUpTo(scenario, "NOPE", 5)).toEqual({ days: [], bars: [] });
  });

  it("does not run past the end of the calendar", () => {
    expect(barSeriesUpTo(scenario, "Y", 99).days).toEqual([2, 3, 4, 5]);
  });
});

describe("sma", () => {
  it("averages the last values and is null until there are enough", () => {
    expect(sma([1, 2, 3, 4, 5], 3)).toEqual([null, null, 2, 3, 4]);
  });

  it("is the series itself with a period of 1", () => {
    expect(sma([4, 8, 6], 1)).toEqual([4, 8, 6]);
  });

  it("is null everywhere when the series is shorter than the period", () => {
    expect(sma([1, 2], 3)).toEqual([null, null]);
    expect(sma([], 3)).toEqual([]);
  });

  it("is exactly the value itself on a flat series, for every period and at every index", () => {
    // 0.1 added 20 times and divided by 20 is 0.10000000000000002; added 50 times and divided by 50,
    // 0.09999999999999996: a fast average "above" the slow one on a market that never moved.
    for (const value of [0.1, 0.3, 1.1, 2.675, 33.33, 4_321.07, 61_234.56]) {
      const flat = Array.from({ length: 120 }, () => value);
      for (const period of [2, 3, 10, 20, 30, 50]) {
        expect(sma(flat, period).slice(period - 1)).toEqual(Array.from({ length: 120 - period + 1 }, () => value));
      }
    }
  });

  it("does not carry the rounding of earlier values into a later window", () => {
    // Once the series turns flat for a whole window, the average is that value again, whatever came before.
    const moving = closesOf(syntheticBars(createRng(3), 200, 0.1, [{ bars: 200, drift: 0.001, noise: 0.05 }]));
    const closes = [...moving, ...Array.from({ length: 60 }, () => 0.3)];
    expect(sma(closes, 20).slice(-41)).toEqual(Array.from({ length: 41 }, () => 0.3));
    expect(sma(closes, 50).slice(-11)).toEqual(Array.from({ length: 11 }, () => 0.3));
  });

  it("stays within rounding of the plain mean of the window", () => {
    const closes = closesOf(syntheticBars(createRng(11), 300, 87.3, [{ bars: 300, drift: 0.002, noise: 0.03 }]));
    for (const period of [1, 7, 20, 50]) {
      const averages = sma(closes, period);
      for (let i = period - 1; i < closes.length; i++) {
        const mean = closes.slice(i - period + 1, i + 1).reduce((sum, value) => sum + value, 0) / period;
        expect(Math.abs((averages[i] as number) - mean) / mean).toBeLessThan(1e-13);
      }
    }
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses the period %s", (period) => {
    expect(() => sma([1, 2, 3], period)).toThrow(RangeError);
  });
});

describe("ema", () => {
  it("starts from the simple average, then weighs the newest value by 2 / (period + 1)", () => {
    // Seed at index 2: (2 + 4 + 6) / 3 = 4. Then alpha = 0.5: 0.5 * 8 + 0.5 * 4 = 6, 0.5 * 4 + 0.5 * 6 = 5.
    expect(ema([2, 4, 6, 8, 4], 3)).toEqual([null, null, 4, 6, 5]);
  });

  it("is the series itself with a period of 1", () => {
    expect(ema([4, 8, 6], 1)).toEqual([4, 8, 6]);
  });

  it("refuses an invalid period", () => {
    expect(() => ema([1, 2, 3], 0)).toThrow(RangeError);
  });
});

describe("rsi", () => {
  it("follows Wilder's smoothing", () => {
    // Changes: +1, -1, +2, -3. Period 2.
    // Index 2: gains (1 + 0) / 2 = 0.5, losses (0 + 1) / 2 = 0.5, RSI 50.
    // Index 3: gains (0.5 + 2) / 2 = 1.25, losses (0.5 + 0) / 2 = 0.25, RS 5, RSI 100 - 100 / 6.
    // Index 4: gains (1.25 + 0) / 2 = 0.625, losses (0.25 + 3) / 2 = 1.625, RSI 100 - 100 / (1 + 0.625 / 1.625).
    expect(rounded(rsi([10, 11, 10, 12, 9], 2))).toEqual([null, null, 50, Number((100 - 100 / 6).toFixed(6)), Number((100 - 100 / (1 + 0.625 / 1.625)).toFixed(6))]);
  });

  it("is 100 when the price only rose, 0 when it only fell, 50 when it never moved", () => {
    expect(rsi([1, 2, 3, 4, 5], 3).at(-1)).toBe(100);
    expect(rsi([5, 4, 3, 2, 1], 3).at(-1)).toBe(0);
    expect(rsi([7, 7, 7, 7, 7], 3).at(-1)).toBe(50);
  });

  it("needs period + 1 closes", () => {
    expect(rsi([1, 2, 3], 3)).toEqual([null, null, null]);
    expect(rsi([1, 2, 3, 4], 3)).toEqual([null, null, null, 100]);
  });

  it("stays between 0 and 100 on a random walk", () => {
    const closes = closesOf(syntheticBars(createRng(7), 300, 50, [{ bars: 300, drift: 0, noise: 0.03 }]));
    for (const value of rsi(closes, 14).slice(14)) {
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThanOrEqual(100);
    }
  });
});

describe("trueRange and atr", () => {
  // Previous closes: 10, 11, 9, 9.
  const bars = [bar(10, 11, 9, 10), bar(10, 12, 10, 11), bar(8, 9, 7, 9), bar(9, 9.5, 8.5, 9), bar(12, 13, 11, 12)];

  it("measures the true range with the previous close, gaps included", () => {
    // 12 - 10 = 2. Gap down: |7 - 11| = 4. 9.5 - 8.5 = 1. Gap up: |13 - 9| = 4.
    expect(trueRange(bars)).toEqual([null, 2, 4, 1, 4]);
  });

  it("follows Wilder's smoothing", () => {
    // Period 2. Index 2: (2 + 4) / 2 = 3. Index 3: (3 + 1) / 2 = 2. Index 4: (2 + 4) / 2 = 3.
    expect(atr(bars, 2)).toEqual([null, null, 3, 2, 3]);
  });

  it("needs period + 1 bars", () => {
    expect(atr(bars.slice(0, 2), 2)).toEqual([null, null]);
    expect(atr([], 14)).toEqual([]);
  });

  it("refuses an invalid period", () => {
    expect(() => atr(bars, 0)).toThrow(RangeError);
    expect(() => rsi([1, 2], -3)).toThrow(RangeError);
  });
});

describe("lastValue", () => {
  it("returns the last value, or null when there is none yet", () => {
    expect(lastValue([null, 1, 2])).toBe(2);
    expect(lastValue([null, null])).toBeNull();
    expect(lastValue([])).toBeNull();
  });
});

describe("no look-ahead", () => {
  it("never changes a value when later inputs are cut off", () => {
    const bars = syntheticBars(createRng(42), 120, 100, [
      { bars: 40, drift: 0.004, noise: 0.02 },
      { bars: 40, drift: -0.006, noise: 0.03 },
      { bars: 40, drift: 0.002, noise: 0.01 },
    ]);
    const closes = closesOf(bars);
    const full = { sma: sma(closes, 10), ema: ema(closes, 10), rsi: rsi(closes, 14), atr: atr(bars, 14) };
    for (let end = 0; end < bars.length; end++) {
      const head = closes.slice(0, end + 1);
      // Strict equality: the truncated computation must take exactly the same steps.
      expect(sma(head, 10).at(-1)).toBe(full.sma[end]);
      expect(ema(head, 10).at(-1)).toBe(full.ema[end]);
      expect(rsi(head, 14).at(-1)).toBe(full.rsi[end]);
      expect(atr(bars.slice(0, end + 1), 14).at(-1)).toBe(full.atr[end]);
    }
  });
});
