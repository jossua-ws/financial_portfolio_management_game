import type { ScenarioPresetView } from "@portfolio-game/protocol";
import { findInstrument, toEngineInstrument } from "../data/universe.ts";

/** A ready-made sandbox game: a set of instruments over a period of history. */
export interface ScenarioPreset {
  id: string;
  /** French, shown as is. */
  title: string;
  /** French, one sentence. */
  description: string;
  /** Ids of instruments of the universe. */
  instrumentIds: readonly string[];
  /** First playable date, ISO. */
  start: string;
  /** Last date, inclusive, ISO. */
  end: string;
}

/** Proportional fee on every fill (docs/plan-v1.md, "Choix par défaut"): 0.1 %. */
export const FEE_RATE = 0.001;

export const PRESETS: readonly ScenarioPreset[] = [
  {
    id: "krach-covid-2020",
    title: "Krach Covid 2020",
    description:
      "De janvier à juin 2020, traverse l'effondrement éclair des marchés puis leur rebond avec Apple, LVMH et le Bitcoin.",
    instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"],
    start: "2020-01-02",
    end: "2020-06-30",
  },
  {
    id: "marche-baissier-2022",
    title: "Marché baissier 2022",
    description:
      "Inflation, hausse des taux et chute de la tech : tiens toute l'année 2022 avec Tesla, Meta, TotalEnergies, BNP Paribas et le Bitcoin.",
    instrumentIds: ["TSLA", "META", "TTE.PA", "BNP.PA", "BTCUSDT"],
    start: "2022-01-03",
    end: "2022-12-30",
  },
  {
    id: "rallye-ia-2023",
    title: "Rallye de l'IA 2023",
    description:
      "En 2023, l'intelligence artificielle emporte les marchés : joue l'année avec Nvidia, Microsoft, Hermès, Airbus et l'Ethereum.",
    instrumentIds: ["NVDA", "MSFT", "RMS.PA", "AIR.PA", "ETHUSDT"],
    start: "2023-01-02",
    end: "2023-12-29",
  },
];

export function findPreset(presets: readonly ScenarioPreset[], id: string): ScenarioPreset | undefined {
  return presets.find((preset) => preset.id === id);
}

/** The preset as the client sees it. Throws when a preset names an instrument outside the universe. */
export function presetView(preset: ScenarioPreset): ScenarioPresetView {
  return {
    id: preset.id,
    title: preset.title,
    description: preset.description,
    instruments: preset.instrumentIds.map((id) => {
      const instrument = findInstrument(id);
      if (!instrument) throw new Error(`Preset ${preset.id} uses the unknown instrument ${id}`);
      return toEngineInstrument(instrument);
    }),
    start: preset.start,
    end: preset.end,
  };
}
