/**
 * What a new game is made of, for each of the three ways to start one: a preset, a custom game
 * chosen by the player, a quick game drawn by the server. Decided before anything is loaded or
 * staked; the refusals raised here depend on the request and on the available history alone.
 */
import type { CreateSessionBody } from "@portfolio-game/protocol";
import { QUICK_GAME_MONTHS } from "@portfolio-game/protocol";
import type { MarketAvailability } from "../data/availability.ts";
import { addDays, daysInRange } from "../data/dates.ts";
import type { UniverseInstrument } from "../data/universe.ts";
import { findInstrument, UNIVERSE } from "../data/universe.ts";
import type { GameKind } from "../db/repos/sessionRepo.ts";
import { ApiFailure } from "../http/errors.ts";
import { formatFrenchDate, formatPeriod, latestStart, periodEnd } from "./period.ts";
import type { ScenarioPreset } from "./presets.ts";
import { findPreset } from "./presets.ts";
import { CUSTOM_GAME_NAME, QUICK_GAME_NAME } from "./views.ts";

export interface GamePlan {
  kind: GameKind;
  /** Null for a custom or a quick game. */
  presetId: string | null;
  /** French, shown as is. */
  title: string;
  /** First and last day of the period, ISO. Public: the player knows them from the start. */
  start: string;
  end: string;
  /** Ids of instruments of the universe, without duplicates. */
  instrumentIds: readonly string[];
}

type CustomGameBody = Extract<CreateSessionBody, { kind: "custom" }>;

/** The cache holds no history a game could be built from (the prices were never loaded on this machine). */
export function marketNotLoaded(): ApiFailure {
  return new ApiFailure(
    503,
    "scenario_unavailable",
    "Les cours ne sont pas encore chargés sur cet ordinateur : aucune partie ne peut être composée pour le moment.",
  );
}

export function planPresetGame(presets: readonly ScenarioPreset[], presetId: string): GamePlan {
  const preset = findPreset(presets, presetId);
  if (!preset) throw new ApiFailure(404, "unknown_preset", "Ce scénario n'existe pas.");
  return {
    kind: "preset",
    presetId: preset.id,
    title: preset.title,
    start: preset.start,
    end: preset.end,
    instrumentIds: preset.instrumentIds,
  };
}

/**
 * A game on the dates and the instruments the player chose. The period runs from `start` to the eve
 * of the same day `months` later. Throws an ApiFailure when the period leaves the known history, or
 * when an instrument is unknown, chosen twice, or not playable yet at that start.
 */
export function planCustomGame(body: CustomGameBody, availability: MarketAvailability): GamePlan {
  const { earliestStart, latestEnd, playableFrom } = availability;
  if (earliestStart === undefined) throw marketNotLoaded();

  // The start is checked on its own first. Dates are compared as text, which only holds for years of
  // four digits: a start in the year 9999 ends in the year 10000, written "+010000-…", and that text
  // sorts before every date. A start that is itself within the known history cannot end there.
  const end = body.start > latestEnd ? undefined : periodEnd(body.start, body.months);
  if (body.start < earliestStart || end === undefined || end > latestEnd) {
    throw new ApiFailure(
      400,
      "invalid_period",
      `Choisis une période comprise entre le ${formatFrenchDate(earliestStart)} et le ${formatFrenchDate(latestEnd)} : les cours ne sont connus qu'entre ces deux dates.`,
    );
  }

  const chosen = new Set<string>();
  for (const id of body.instrumentIds) {
    const instrument = findInstrument(id);
    // The messages name the asset as the universe does: nothing of the request is sent back.
    if (!instrument) throw new ApiFailure(400, "instrument_unavailable", "Un des actifs choisis n'existe pas.");
    if (chosen.has(id)) {
      throw new ApiFailure(400, "instrument_unavailable", `${instrument.name} figure deux fois dans ta sélection : garde chaque actif une seule fois.`);
    }
    chosen.add(id);
    const from = playableFrom.get(id);
    if (from === undefined) {
      throw new ApiFailure(400, "instrument_unavailable", `Les cours de ${instrument.name} ne sont pas disponibles pour le moment.`);
    }
    if (from > body.start) {
      throw new ApiFailure(
        400,
        "instrument_unavailable",
        `${instrument.name} ne peut pas être joué avant le ${formatFrenchDate(from)} : son historique de cours est trop court avant cette date.`,
      );
    }
  }

  return {
    kind: "custom",
    presetId: null,
    title: `${CUSTOM_GAME_NAME} · ${formatPeriod(body.start, end)}`,
    start: body.start,
    end,
    instrumentIds: body.instrumentIds,
  };
}

/** An index in [0, count), from a source expected in [0, 1); a source that misbehaves cannot leave the range. */
function drawIndex(random: () => number, count: number): number {
  const drawn = Math.floor(random() * count);
  return Number.isFinite(drawn) ? Math.min(Math.max(drawn, 0), count - 1) : 0;
}

function drawOne(random: () => number, candidates: readonly UniverseInstrument[]): UniverseInstrument | undefined {
  return candidates.length > 0 ? candidates[drawIndex(random, candidates.length)] : undefined;
}

/**
 * Whether a quick game can be drawn at all: the history must hold at least one period of the right length.
 */
export function quickGameStarts(availability: MarketAvailability): { first: string; count: number } | undefined {
  const { earliestStart, latestEnd } = availability;
  if (earliestStart === undefined) return undefined;
  const count = daysInRange({ from: earliestStart, to: latestStart(latestEnd, QUICK_GAME_MONTHS) });
  return count > 0 ? { first: earliestStart, count } : undefined;
}

/**
 * Draws a quick game: a period of six months and three instruments.
 *
 * The start is uniform among the dates that keep the whole period inside the known history. The
 * instruments are one French stock, one US stock, and one crypto when at least one can be played at
 * that start, otherwise a second stock. Returns undefined when that start cannot give such a trio
 * (the caller draws again), or when no period fits at all.
 */
export function drawQuickGame(
  availability: MarketAvailability,
  random: () => number,
  universe: readonly UniverseInstrument[] = UNIVERSE,
): GamePlan | undefined {
  const starts = quickGameStarts(availability);
  if (!starts) return undefined;
  const start = addDays(starts.first, drawIndex(random, starts.count));

  const playable = universe.filter((instrument) => {
    const from = availability.playableFrom.get(instrument.id);
    return from !== undefined && from <= start;
  });
  const french = drawOne(random, playable.filter((instrument) => instrument.assetClass === "stock_fr"));
  const american = drawOne(random, playable.filter((instrument) => instrument.assetClass === "stock_us"));
  if (!french || !american) return undefined;
  const cryptos = playable.filter((instrument) => instrument.assetClass === "crypto");
  const otherStocks = playable.filter((instrument) => instrument.assetClass !== "crypto" && instrument !== french && instrument !== american);
  const third = drawOne(random, cryptos.length > 0 ? cryptos : otherStocks);
  if (!third) return undefined;

  const end = periodEnd(start, QUICK_GAME_MONTHS);
  return {
    kind: "quick",
    presetId: null,
    title: `${QUICK_GAME_NAME} · ${formatPeriod(start, end)}`,
    start,
    end,
    instrumentIds: [french.id, american.id, third.id],
  };
}
