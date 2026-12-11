/**
 * npm run bot:calibrate -w @portfolio-game/server -- [--periods=40] [--seed=1] [--details]
 *
 * Runs the three bot profiles on the presets and on seeded quick games (six months, three
 * instruments, drawn like the server draws them), and prints one table to tune the profiles with:
 * return, maximum drawdown, volatility, trades, win rate, time invested, and buy-and-hold next to them.
 *
 * It never touches data/app.db: the database is copied with VACUUM INTO through a read-only
 * connection, the copy is read, then deleted. It never calls a provider either: a period whose
 * prices are not in the cache is skipped and counted. Fill the cache first with data:prefetch.
 *
 * The periods depend on the seed and on a fixed last day, not on the clock: two runs give the same table.
 */
import { rmSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { BotProfileId, Scenario, SessionState } from "@portfolio-game/engine";
import {
  BOT_PROFILE_IDS,
  computeMetrics,
  dailyVolatilityPct,
  exposureStats,
  positionTimeline,
  runBot,
  runBuyAndHold,
} from "@portfolio-game/engine";
import { createAvailabilityReader, fxCarryDaysForGame } from "../data/availability.ts";
import type { ScenarioRequest } from "../data/barCache.ts";
import { createBarCache, loadScenario } from "../data/barCache.ts";
import { isoDateToUtcMs } from "../data/dates.ts";
import type { MarketDataProvider, ProviderId } from "../data/provider.ts";
import { DATA_DIR, DB_PATH } from "../paths.ts";
import { drawQuickGame } from "../sessions/newGame.ts";
import { FEE_RATE, PRESETS } from "../sessions/presets.ts";

/** The seeded periods end on or before this day, whatever the day the script runs. */
const LATEST_END_CLOCK = Date.parse("2026-12-01T12:00:00Z");
const STAKE_EUR = 10_000;
const DEFAULT_PERIODS = 40;
const DEFAULT_SEED = 1;
/** Draws allowed per period wanted, before giving up on a cache that is too thin. */
const DRAWS_PER_PERIOD = 10;

function readArgs(): { periods: number; seed: number; details: boolean } {
  let periods = DEFAULT_PERIODS;
  let seed = DEFAULT_SEED;
  let details = false;
  for (const arg of process.argv.slice(2)) {
    const [name, value] = arg.split("=");
    if (name === "--details" && value === undefined) details = true;
    else if (name === "--periods" && Number.isInteger(Number(value)) && Number(value) >= 0) periods = Number(value);
    else if (name === "--seed" && Number.isInteger(Number(value))) seed = Number(value);
    else {
      console.error("Usage: npm run bot:calibrate -w @portfolio-game/server -- [--periods=40] [--seed=1] [--details]");
      process.exit(2);
    }
  }
  return { periods, seed, details };
}

/** mulberry32: a small generator fully determined by its seed, returning numbers in [0, 1). */
function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Copies the database (DB_PATH, like the server, or data/app.db) without writing to it: the source is opened read-only. */
function copyDatabase(target: string): void {
  removeCopy(target);
  const source = new DatabaseSync(process.env.DB_PATH ?? DB_PATH, { readOnly: true });
  try {
    source.exec(`VACUUM INTO '${target.replaceAll("'", "''")}'`);
  } finally {
    source.close();
  }
}

function removeCopy(target: string): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${target}${suffix}`, { force: true });
}

function offlineProvider(id: ProviderId): MarketDataProvider {
  return {
    id,
    getDailyBars: (symbol, from, to) =>
      Promise.reject(new Error(`${symbol} from ${from} to ${to} is not in the cache, and the calibration never calls a provider`)),
  };
}

interface Row {
  returnPct: number;
  maxDrawdownPct: number;
  /** Annualised, in percent. */
  volatilityPct: number;
  /** Purchases filled. */
  trades: number;
  /** Null when nothing was sold. */
  winRatePct: number | null;
  daysInvestedPct: number;
  averageExposurePct: number;
}

/** Days of the scenario's calendar in a year: about 252 for stocks alone, 365 with a crypto. */
function daysPerYear(scenario: Scenario): number {
  const first = scenario.days[scenario.startIndex];
  const last = scenario.days.at(-1);
  if (first === undefined || last === undefined || first === last) return 252;
  const years = (isoDateToUtcMs(last) - isoDateToUtcMs(first)) / 86_400_000 / 365.25;
  return (scenario.days.length - 1 - scenario.startIndex) / years;
}

function measure(scenario: Scenario, state: SessionState): Row {
  const metrics = computeMetrics(scenario, state);
  const exposure = exposureStats(positionTimeline(scenario, state));
  return {
    returnPct: metrics.totalReturnPct,
    maxDrawdownPct: metrics.maxDrawdownPct,
    volatilityPct: dailyVolatilityPct(state.equityByDay) * Math.sqrt(daysPerYear(scenario)),
    trades: metrics.fillCount - metrics.sellCount,
    winRatePct: metrics.winRatePct,
    daysInvestedPct: exposure.daysInvestedPct,
    averageExposurePct: exposure.averageExposurePct,
  };
}

interface Result {
  label: string;
  bots: Record<BotProfileId, Row>;
  buyAndHold: Row;
}

function evaluate(label: string, scenario: Scenario): Result {
  const bots = {} as Record<BotProfileId, Row>;
  for (const id of BOT_PROFILE_IDS) bots[id] = measure(scenario, runBot(scenario, id).state);
  return { label, bots, buyAndHold: measure(scenario, runBuyAndHold(scenario)) };
}

function mean(values: readonly number[]): number {
  return values.length === 0 ? Number.NaN : values.reduce((sum, value) => sum + value, 0) / values.length;
}

function meanRow(rows: readonly Row[]): Row {
  const winRates = rows.flatMap((row) => (row.winRatePct === null ? [] : [row.winRatePct]));
  return {
    returnPct: mean(rows.map((row) => row.returnPct)),
    maxDrawdownPct: mean(rows.map((row) => row.maxDrawdownPct)),
    volatilityPct: mean(rows.map((row) => row.volatilityPct)),
    trades: mean(rows.map((row) => row.trades)),
    winRatePct: winRates.length === 0 ? null : mean(winRates),
    daysInvestedPct: mean(rows.map((row) => row.daysInvestedPct)),
    averageExposurePct: mean(rows.map((row) => row.averageExposurePct)),
  };
}

function average(label: string, results: readonly Result[]): Result {
  const bots = {} as Record<BotProfileId, Row>;
  for (const id of BOT_PROFILE_IDS) bots[id] = meanRow(results.map((result) => result.bots[id]));
  return { label, bots, buyAndHold: meanRow(results.map((result) => result.buyAndHold)) };
}

const COLUMNS = ["Scenario", "Profile", "Return %", "Max DD %", "Vol %/y", "Trades", "Win %", "Days in %", "Exposure %", "B&H ret %", "B&H DD %"];

function num(value: number | null, digits = 1): string {
  return value === null || !Number.isFinite(value) ? "-" : value.toFixed(digits);
}

function printTable(results: readonly Result[]): void {
  const lines: string[][] = [COLUMNS];
  for (const result of results) {
    for (const id of BOT_PROFILE_IDS) {
      const row = result.bots[id];
      lines.push([
        id === BOT_PROFILE_IDS[0] ? result.label : "",
        id,
        num(row.returnPct),
        num(row.maxDrawdownPct),
        num(row.volatilityPct),
        num(row.trades),
        num(row.winRatePct, 0),
        num(row.daysInvestedPct, 0),
        num(row.averageExposurePct, 0),
        num(result.buyAndHold.returnPct),
        num(result.buyAndHold.maxDrawdownPct),
      ]);
    }
  }
  const widths = COLUMNS.map((_, column) => Math.max(...lines.map((line) => (line[column] ?? "").length)));
  for (const [index, line] of lines.entries()) {
    // Text columns to the left, numbers to the right.
    console.log(line.map((cell, column) => (column < 2 ? cell.padEnd(widths[column] ?? 0) : cell.padStart(widths[column] ?? 0))).join("  "));
    if (index === 0) console.log(widths.map((width) => "-".repeat(width)).join("  "));
  }
}

const args = readArgs();
const copyPath = path.join(DATA_DIR, `calibration-${process.pid}.db`);
copyDatabase(copyPath);
const db = new DatabaseSync(copyPath);
try {
  const now = (): number => LATEST_END_CLOCK;
  const cache = createBarCache({ db, providers: { yahoo: offlineProvider("yahoo"), binance: offlineProvider("binance") }, now });
  const availability = createAvailabilityReader({ db, now })();

  const request = (id: string, instrumentIds: readonly string[], start: string, end: string): ScenarioRequest => {
    const scenarioRequest: ScenarioRequest = { id, instrumentIds, start, end, feeRate: FEE_RATE, startingCashEur: STAKE_EUR };
    const fxCarryDays = fxCarryDaysForGame(start, end);
    if (fxCarryDays !== undefined) scenarioRequest.maxFxCarryDays = fxCarryDays;
    return scenarioRequest;
  };

  const presets: Result[] = [];
  for (const preset of PRESETS) {
    const scenario = await loadScenario(cache, request(preset.id, preset.instrumentIds, preset.start, preset.end));
    presets.push(evaluate(preset.id, scenario));
  }

  const random = createRng(args.seed);
  const periods: Result[] = [];
  let skipped = 0;
  for (let draw = 0; periods.length < args.periods && draw < args.periods * DRAWS_PER_PERIOD; draw++) {
    const plan = drawQuickGame(availability, random);
    if (!plan) {
      skipped++;
      continue;
    }
    let scenario: Scenario;
    try {
      scenario = await loadScenario(cache, request(`quick-${draw}`, plan.instrumentIds, plan.start, plan.end));
    } catch {
      // Prices missing from the cache, or a history that cannot make this game: another draw will do.
      skipped++;
      continue;
    }
    // Outside the try: a bot or a benchmark that throws is a bug to see, not a draw to skip.
    periods.push(evaluate(`${plan.start} ${plan.instrumentIds.join(" ")}`, scenario));
  }

  const results = [...presets];
  if (periods.length > 0) results.push(average(`mean of ${periods.length} quick games (seed ${args.seed})`, periods));
  if (args.details) results.push(...periods);
  printTable(results);
  console.log("");
  console.log("Trades: purchases filled. Win %: sales closed with a gain. Days in %: days ending with a position.");
  console.log("Exposure %: average share of the equity invested. Vol %/y: annualised volatility of the daily equity.");
  if (skipped > 0) console.log(`${skipped} draw(s) skipped: no trio at that start, or prices missing from the cache.`);
  if (periods.length < args.periods) {
    console.log(`Only ${periods.length} of the ${args.periods} periods could be built: run data:prefetch to fill the cache.`);
    process.exitCode = 1;
  }
} finally {
  db.close();
  removeCopy(copyPath);
}
