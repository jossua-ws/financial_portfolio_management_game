/**
 * Development sample: invented prices, generated from a fixed seed so that every reload and every
 * screenshot shows the same market. Never shipped: only /dev routes import this folder.
 *
 * The series only borrow the shape of early 2020 (a calm start, a fall, a recovery) so that the
 * screens have something worth looking at. They are not real quotes.
 */
import { buildScenario } from "@portfolio-game/engine";
import type { DatedBar, Instrument, Scenario } from "@portfolio-game/engine";
import type { ScenarioPresetView } from "@portfolio-game/protocol";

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
}

function generate(spec: SeriesSpec, from: string, to: string): DatedBar[] {
  const rng = createRng(spec.seed);
  const bars: DatedBar[] = [];
  let previous = spec.startPrice;
  for (const date of isoDays(from, to)) {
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

const HISTORY_FROM = "2018-12-17";
const START = "2020-01-02";
const END = "2020-06-30";

const PARIS_HOLIDAYS = ["2019-01-01", "2019-04-19", "2019-04-22", "2019-05-01", "2019-12-25", "2020-01-01", "2020-04-10", "2020-04-13", "2020-05-01"];
const NEW_YORK_HOLIDAYS = ["2019-01-01", "2019-04-19", "2019-07-04", "2019-11-28", "2019-12-25", "2020-01-01", "2020-01-20", "2020-04-10", "2020-05-25"];

const STOCK_PHASES: Phase[] = [
  { until: "2019-12-31", drift: 0.0008, noise: 0.016 },
  { until: "2020-02-19", drift: 0.0012, noise: 0.014 },
  { until: "2020-03-18", drift: -0.019, noise: 0.045 },
  { until: "2020-06-30", drift: 0.0058, noise: 0.026 },
];

const CRYPTO_PHASES: Phase[] = [
  { until: "2019-06-25", drift: 0.0058, noise: 0.04 },
  { until: "2019-12-31", drift: -0.0022, noise: 0.034 },
  { until: "2020-02-14", drift: 0.0075, noise: 0.03 },
  { until: "2020-03-16", drift: -0.022, noise: 0.07 },
  { until: "2020-06-30", drift: 0.0062, noise: 0.036 },
];

export const SAMPLE_INSTRUMENTS: Instrument[] = [
  { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
  { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
  { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
];

const SPECS: Record<string, SeriesSpec> = {
  "MC.PA": { seed: 20200102, startPrice: 262, holidays: PARIS_HOLIDAYS, phases: STOCK_PHASES },
  AAPL: { seed: 19760401, startPrice: 41.5, holidays: NEW_YORK_HOLIDAYS, phases: STOCK_PHASES },
  BTCUSDT: { seed: 20090103, startPrice: 3650, holidays: null, phases: CRYPTO_PHASES },
};

/** EUR per 1 USD, weekdays only: the engine carries the fixing over the weekend. */
function generateFx(from: string, to: string): Record<string, number> {
  const rng = createRng(19990104);
  const fixings: Record<string, number> = {};
  let rate = 0.874;
  for (const date of isoDays(from, to)) {
    if (isWeekend(date)) continue;
    rate *= 1 + (rng() - 0.5) * 0.006 + (date < "2020-03-20" ? 0.00012 : -0.00025);
    fixings[date] = rate;
  }
  return fixings;
}

export const SAMPLE_FEE_RATE = 0.001;

export const SAMPLE_PRESET: ScenarioPresetView = {
  id: "exemple-2020",
  title: "Premier semestre 2020 (exemple)",
  description: "Une action française, une action américaine et une cryptomonnaie, pendant une chute des marchés puis leur rebond.",
  instruments: SAMPLE_INSTRUMENTS,
  start: START,
  end: END,
};

export const SAMPLE_PRESET_SHORT: ScenarioPresetView = {
  id: "exemple-printemps",
  title: "Printemps 2020 (exemple)",
  description: "Deux mois seulement, pour une partie rapide : le rebond d'avril et de mai.",
  instruments: SAMPLE_INSTRUMENTS.slice(0, 2),
  start: "2020-04-01",
  end: "2020-05-29",
};

export const SAMPLE_PRESETS: ScenarioPresetView[] = [SAMPLE_PRESET, SAMPLE_PRESET_SHORT];

const scenarioCache = new Map<string, Scenario>();

/** The frozen scenario of a preset for a given stake. Bars are generated once per preset. */
export function sampleScenario(preset: ScenarioPresetView, stakeEur: number): Scenario {
  let base = scenarioCache.get(preset.id);
  if (!base) {
    const bars: Record<string, DatedBar[]> = {};
    for (const instrument of preset.instruments) {
      const spec = SPECS[instrument.id];
      if (spec) bars[instrument.id] = generate(spec, HISTORY_FROM, END);
    }
    base = buildScenario({
      id: preset.id,
      instruments: preset.instruments,
      bars,
      fxEurPerUsd: generateFx(HISTORY_FROM, END),
      start: preset.start,
      end: preset.end,
      feeRate: SAMPLE_FEE_RATE,
      startingCashEur: 0,
    });
    scenarioCache.set(preset.id, base);
  }
  return { ...base, startingCashEur: stakeEur };
}
