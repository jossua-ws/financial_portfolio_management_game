/**
 * Test helpers for the bot and the detectors: seeded synthetic markets long enough for the indicators
 * to warm up, and the scenario cuts the no-look-ahead proofs are made of.
 * Not exported from the package index.
 */
import type { Bar, Currency, Instrument, Scenario } from "../types.ts";
import type { Rng } from "./scenario.ts";
import { createRng, isoDays } from "./scenario.ts";

/** A stretch of bars with a daily drift and a daily noise, both as fractions (0.01 is 1 %). */
export interface Segment {
  bars: number;
  drift: number;
  noise: number;
}

/** Bars of a random walk that follows the segments in turn; the last segment goes on as long as needed. */
export function syntheticBars(rng: Rng, count: number, startPrice: number, segments: readonly Segment[]): Bar[] {
  const bars: Bar[] = [];
  let previousClose = startPrice;
  let segmentIndex = 0;
  let inSegment = 0;
  for (let i = 0; i < count; i++) {
    let segment = segments[segmentIndex] ?? { bars: count, drift: 0, noise: 0.01 };
    if (inSegment >= segment.bars && segmentIndex < segments.length - 1) {
      segmentIndex += 1;
      inSegment = 0;
      segment = segments[segmentIndex] ?? segment;
    }
    inSegment += 1;
    const o = previousClose * (1 + (rng() - 0.5) * segment.noise);
    const c = o * (1 + segment.drift + (rng() - 0.5) * 2 * segment.noise);
    const h = Math.max(o, c) * (1 + rng() * segment.noise);
    const l = Math.min(o, c) * (1 - rng() * segment.noise);
    bars.push({ o, h, l, c });
    previousClose = c;
  }
  return bars;
}

export interface MarketInstrument {
  id: string;
  quoteCcy?: Currency;
  startPrice?: number;
  /** Closed two days out of seven, like a stock exchange. Defaults to false (trades every day, like a crypto). */
  weekends?: boolean;
  segments: readonly Segment[];
}

export interface MarketInput {
  seed: number;
  /** Days of the calendar, warm-up included. */
  days: number;
  /** First playable day. */
  startIndex: number;
  instruments: readonly MarketInstrument[];
  feeRate?: number;
  startingCashEur?: number;
}

function isWeekend(day: number): boolean {
  return day % 7 >= 5;
}

/** A scenario of synthetic prices: several instruments, some closed at weekends, a moving EUR/USD fixing. */
export function makeMarket(input: MarketInput): Scenario {
  const rng = createRng(input.seed);
  const instruments: Instrument[] = [];
  const bars: Scenario["bars"] = {};
  for (const spec of input.instruments) {
    const quoteCcy = spec.quoteCcy ?? "EUR";
    instruments.push({ id: spec.id, name: `Instrument ${spec.id}`, assetClass: quoteCcy === "USD" ? "stock_us" : "stock_fr", quoteCcy });
    const openDays: number[] = [];
    for (let day = 0; day < input.days; day++) if (!(spec.weekends && isWeekend(day))) openDays.push(day);
    const series = syntheticBars(rng, openDays.length, spec.startPrice ?? 100, spec.segments);
    const aligned: (Bar | null)[] = Array.from({ length: input.days }, () => null);
    openDays.forEach((day, index) => {
      aligned[day] = series[index] ?? null;
    });
    bars[spec.id] = aligned;
  }
  const usd: number[] = [];
  let fixing = 0.9;
  for (let day = 0; day < input.days; day++) {
    if (!isWeekend(day)) fixing *= 1 + (rng() - 0.5) * 0.01;
    usd.push(fixing);
  }
  return {
    id: `market-${input.seed}`,
    instruments,
    days: isoDays(input.days),
    startIndex: input.startIndex,
    bars,
    fx: { USD: usd },
    feeRate: input.feeRate ?? 0.001,
    startingCashEur: input.startingCashEur ?? 10_000,
  };
}

const UP: Segment = { bars: 60, drift: 0.004, noise: 0.012 };
const DOWN: Segment = { bars: 40, drift: -0.006, noise: 0.015 };
const FLAT: Segment = { bars: 30, drift: 0, noise: 0.02 };
const CRASH: Segment = { bars: 8, drift: -0.04, noise: 0.03 };
const RALLY: Segment = { bars: 30, drift: 0.01, noise: 0.02 };

/**
 * A market with a bit of everything: a EUR stock, a USD stock (both closed at weekends) and a
 * crypto-like USD instrument, going through rises, falls, a crash and a rebound in an order the seed picks.
 */
export function mixedMarket(seed: number, options: { warmup?: number; played?: number } = {}): Scenario {
  const warmup = options.warmup ?? 90;
  const played = options.played ?? 70;
  const rng = createRng(seed ^ 0x5bd1e995);
  const shapes: readonly Segment[] = [UP, DOWN, FLAT, CRASH, RALLY];
  const path = (): Segment[] => Array.from({ length: 8 }, () => shapes[Math.floor(rng() * shapes.length)] ?? UP);
  return makeMarket({
    seed,
    days: warmup + played,
    startIndex: warmup,
    instruments: [
      { id: "EURO", weekends: true, startPrice: 80, segments: [UP, ...path()] },
      { id: "DOLLAR", quoteCcy: "USD", weekends: true, startPrice: 250, segments: path() },
      { id: "COIN", quoteCcy: "USD", startPrice: 20_000, segments: [RALLY, ...path()].map((segment) => ({ ...segment, noise: segment.noise * 2 })) },
    ],
  });
}

/** The scenario with its calendar cut after `lastDay`: nothing later exists any more. */
export function truncateScenario(scenario: Scenario, lastDay: number): Scenario {
  const length = lastDay + 1;
  const bars: Scenario["bars"] = {};
  for (const [id, series] of Object.entries(scenario.bars)) bars[id] = series.slice(0, length);
  return { ...scenario, days: scenario.days.slice(0, length), bars, fx: { USD: scenario.fx.USD.slice(0, length) } };
}

/**
 * The scenario with one more day on which every market is closed (the FX fixing is carried forward).
 * It adds no information; it only keeps a game alive on what was its last day, so that a decision can still be taken there.
 */
export function withClosedDay(scenario: Scenario): Scenario {
  const bars: Scenario["bars"] = {};
  for (const [id, series] of Object.entries(scenario.bars)) bars[id] = [...series, null];
  const lastDate = scenario.days.at(-1) ?? "2021-01-04";
  const [, nextDate] = isoDays(2, lastDate);
  return {
    ...scenario,
    days: [...scenario.days, nextDate ?? lastDate],
    bars,
    fx: { USD: [...scenario.fx.USD, scenario.fx.USD.at(-1) ?? 1] },
  };
}
