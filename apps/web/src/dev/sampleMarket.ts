/**
 * Development sample: invented prices, generated from a fixed seed so that every reload and every
 * screenshot shows the same market. Never shipped: only /dev routes import this folder.
 *
 * The series only borrow the shape of early 2020 (a calm start, a fall, a recovery) so that the
 * screens have something worth looking at. They are not real quotes.
 */
import { DEFAULT_WARMUP_BARS, buildScenario } from "@portfolio-game/engine";
import type { DatedBar, Scenario } from "@portfolio-game/engine";
import type { DemoView, ScenarioPresetView, UniverseInstrumentView, UniverseResponse } from "@portfolio-game/protocol";

/** mulberry32: small and fully determined by its seed. */
export function createRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const DAY_MS = 86_400_000;

function isoDays(from: string, to: string): string[] {
  const days: string[] = [];
  for (let ms = Date.parse(`${from}T00:00:00Z`); ms <= Date.parse(`${to}T00:00:00Z`); ms += DAY_MS) {
    days.push(new Date(ms).toISOString().slice(0, 10));
  }
  return days;
}

function isWeekend(iso: string): boolean {
  const day = new Date(`${iso}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

interface Phase {
  until: string;
  /** Average daily change. */
  drift: number;
  /** Size of the daily noise. */
  noise: number;
}

interface SeriesSpec {
  seed: number;
  startPrice: number;
  /** Closed on weekends and on these dates. Null: trades every day. */
  holidays: readonly string[] | null;
  phases: readonly Phase[];
  /** First day the asset is quoted; the whole sample range when absent. */
  listedFrom?: string;
}

/** The sample knows prices from DATA_FROM to DATA_TO; the last phase of a series runs to the end. */
const DATA_FROM = "2018-01-02";
const DATA_TO = "2020-12-31";

function generate(spec: SeriesSpec): DatedBar[] {
  const rng = createRng(spec.seed);
  const bars: DatedBar[] = [];
  let previous = spec.startPrice;
  for (const date of isoDays(spec.listedFrom ?? DATA_FROM, DATA_TO)) {
    if (spec.holidays !== null && (isWeekend(date) || spec.holidays.includes(date))) continue;
    const phase = spec.phases.find((candidate) => date <= candidate.until) ?? spec.phases.at(-1);
    if (!phase) continue;
    const o = previous * (1 + (rng() - 0.5) * phase.noise * 0.6);
    const c = o * (1 + phase.drift + (rng() - 0.5) * phase.noise * 1.6);
    const h = Math.max(o, c) * (1 + rng() * phase.noise * 0.5);
    const l = Math.min(o, c) * (1 - rng() * phase.noise * 0.5);
    bars.push({ date, o, h, l, c });
    previous = c;
  }
  return bars;
}

const PARIS_HOLIDAYS = ["2019-01-01", "2019-04-19", "2019-04-22", "2019-05-01", "2019-12-25", "2020-01-01", "2020-04-10", "2020-04-13", "2020-05-01"];
const NEW_YORK_HOLIDAYS = ["2019-01-01", "2019-04-19", "2019-07-04", "2019-11-28", "2019-12-25", "2020-01-01", "2020-01-20", "2020-04-10", "2020-05-25"];

const STOCK_PHASES: Phase[] = [
  { until: "2018-12-31", drift: 0.0002, noise: 0.015 },
  { until: "2019-12-31", drift: 0.0008, noise: 0.016 },
  { until: "2020-02-19", drift: 0.0012, noise: 0.014 },
  { until: "2020-03-18", drift: -0.019, noise: 0.045 },
  { until: "2020-06-30", drift: 0.0058, noise: 0.026 },
  { until: DATA_TO, drift: 0.0011, noise: 0.018 },
];

const CRYPTO_PHASES: Phase[] = [
  { until: "2018-12-15", drift: -0.0035, noise: 0.04 },
  { until: "2019-06-25", drift: 0.0058, noise: 0.04 },
  { until: "2019-12-31", drift: -0.0022, noise: 0.034 },
  { until: "2020-02-14", drift: 0.0075, noise: 0.03 },
  { until: "2020-03-16", drift: -0.022, noise: 0.07 },
  { until: "2020-06-30", drift: 0.0062, noise: 0.036 },
  { until: DATA_TO, drift: 0.004, noise: 0.034 },
];

interface SampleAsset extends Omit<UniverseInstrumentView, "playableFrom"> {
  spec: SeriesSpec;
}

const ASSETS: readonly SampleAsset[] = [
  { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR", spec: { seed: 20200102, startPrice: 245, holidays: PARIS_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "TTE.PA", name: "TotalEnergies", assetClass: "stock_fr", quoteCcy: "EUR", spec: { seed: 19240328, startPrice: 46, holidays: PARIS_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "AIR.PA", name: "Airbus", assetClass: "stock_fr", quoteCcy: "EUR", spec: { seed: 19701218, startPrice: 84, holidays: PARIS_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD", spec: { seed: 19760401, startPrice: 39, holidays: NEW_YORK_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "MSFT", name: "Microsoft", assetClass: "stock_us", quoteCcy: "USD", spec: { seed: 19750404, startPrice: 82, holidays: NEW_YORK_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "NVDA", name: "Nvidia", assetClass: "stock_us", quoteCcy: "USD", spec: { seed: 19930405, startPrice: 4.6, holidays: NEW_YORK_HOLIDAYS, phases: STOCK_PHASES } },
  { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD", spec: { seed: 20090103, startPrice: 12800, holidays: null, phases: CRYPTO_PHASES } },
  // Listed late on purpose: it shows an asset that cannot be picked yet for most start dates.
  { id: "SOLUSDT", name: "Solana", assetClass: "crypto", quoteCcy: "USD", spec: { seed: 20200316, startPrice: 0.9, holidays: null, phases: CRYPTO_PHASES, listedFrom: "2019-09-02" } },
];

const barsCache = new Map<string, DatedBar[]>();

function barsOf(id: string): DatedBar[] {
  let bars = barsCache.get(id);
  if (!bars) {
    const asset = ASSETS.find((candidate) => candidate.id === id);
    bars = asset ? generate(asset.spec) : [];
    barsCache.set(id, bars);
  }
  return bars;
}

/** EUR per 1 USD, weekdays only: the engine carries the fixing over the weekend. */
function generateFx(): Record<string, number> {
  const rng = createRng(19990104);
  const fixings: Record<string, number> = {};
  let rate = 0.83;
  for (const date of isoDays(DATA_FROM, DATA_TO)) {
    if (isWeekend(date)) continue;
    rate *= 1 + (rng() - 0.5) * 0.006 + (date < "2020-03-20" ? 0.00012 : -0.00025);
    fixings[date] = rate;
  }
  return fixings;
}

let fxCache: Record<string, number> | null = null;

export const SAMPLE_FEE_RATE = 0.001;

/** What a custom game can be built from, as GET /api/universe answers it. */
export function sampleUniverse(): UniverseResponse {
  const instruments: UniverseInstrumentView[] = ASSETS.map(({ spec: _spec, ...instrument }) => {
    // Playable once the warm-up history exists: the date of the bar that has 250 bars before it.
    const first = barsOf(instrument.id)[DEFAULT_WARMUP_BARS];
    return { ...instrument, playableFrom: first?.date ?? DATA_TO };
  });
  const earliestStart = instruments.reduce((earliest, instrument) => (instrument.playableFrom < earliest ? instrument.playableFrom : earliest), DATA_TO);
  return { instruments, earliestStart, latestEnd: DATA_TO };
}

function instrumentsOf(ids: readonly string[]): UniverseInstrumentView[] {
  const universe = sampleUniverse().instruments;
  return ids.flatMap((id) => universe.find((instrument) => instrument.id === id) ?? []);
}

export const SAMPLE_PRESET: ScenarioPresetView = {
  id: "exemple-2020",
  title: "Premier semestre 2020 (exemple)",
  description: "Une action française, une action américaine et une cryptomonnaie, pendant une chute des marchés puis leur rebond.",
  instruments: instrumentsOf(["MC.PA", "AAPL", "BTCUSDT"]).map(({ playableFrom: _playableFrom, ...instrument }) => instrument),
  start: "2020-01-02",
  end: "2020-06-30",
};

export const SAMPLE_PRESET_SHORT: ScenarioPresetView = {
  id: "exemple-printemps",
  title: "Printemps 2020 (exemple)",
  description: "Deux mois seulement, pour une partie rapide : le rebond d'avril et de mai.",
  instruments: instrumentsOf(["MC.PA", "AAPL"]).map(({ playableFrom: _playableFrom, ...instrument }) => instrument),
  start: "2020-04-01",
  end: "2020-05-29",
};

export const SAMPLE_PRESETS: ScenarioPresetView[] = [SAMPLE_PRESET, SAMPLE_PRESET_SHORT];

/**
 * The periods of the commented demonstration: three months and three assets each, chosen so that
 * the three bots take varied decisions on the sample market (purchases, stops that follow the price,
 * stop-losses hit in the fall, gains taken).
 */
export const SAMPLE_DEMOS: DemoView[] = [
  {
    id: "exemple-chute",
    title: "Une chute des marchés (exemple)",
    description: "Trois mois qui commencent bien, puis les cours décrochent : regarde le bot acheter, protéger ses positions et encaisser ses stop-loss.",
    instruments: instrumentsOf(["MC.PA", "AAPL", "BTCUSDT"]).map(({ playableFrom: _playableFrom, ...instrument }) => instrument),
    start: "2020-01-15",
    end: "2020-04-14",
  },
  {
    id: "exemple-calme",
    title: "Un marché qui monte doucement (exemple)",
    description: "Trois mois sans à-coup : le bot entre dans la tendance, remonte ses stop-loss au fil de la hausse et prend quelques gains.",
    instruments: instrumentsOf(["AIR.PA", "NVDA", "BTCUSDT"]).map(({ playableFrom: _playableFrom, ...instrument }) => instrument),
    start: "2019-10-01",
    end: "2019-12-31",
  },
];

/** The frozen scenario of a game on the sample market. Throws like the engine when the data cannot make one. */
export function sampleScenario(game: { id: string; instrumentIds: readonly string[]; start: string; end: string; stakeEur: number }): Scenario {
  fxCache ??= generateFx();
  const instruments = instrumentsOf(game.instrumentIds).map(({ playableFrom: _playableFrom, ...instrument }) => instrument);
  const bars: Record<string, DatedBar[]> = {};
  for (const instrument of instruments) bars[instrument.id] = barsOf(instrument.id);
  return buildScenario({
    id: game.id,
    instruments,
    bars,
    fxEurPerUsd: fxCache,
    start: game.start,
    end: game.end,
    feeRate: SAMPLE_FEE_RATE,
    startingCashEur: game.stakeEur,
  });
}
