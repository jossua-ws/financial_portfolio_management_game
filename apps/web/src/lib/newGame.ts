/**
 * The rules of launching a game, kept out of the screens: the stake, the period of a game on a
 * date of the player's choice, and which assets can be played from that date.
 */
import type {
  CUSTOM_GAME_MAX_INSTRUMENTS,
  CUSTOM_GAME_MONTHS,
  CreateSessionBody,
  Opponent,
  QUICK_GAME_MONTHS,
  UniverseInstrumentView,
  UniverseResponse,
} from "@portfolio-game/protocol";
import { formatDay, formatEur, formatEurWhole, moneyProblemText, parseMoney } from "./format.ts";

// Typed against the protocol's own constants (imported as types, so the schemas stay out of the bundle).
export const GAME_MONTHS: typeof CUSTOM_GAME_MONTHS = [1, 3, 6, 12];
export const MAX_INSTRUMENTS: typeof CUSTOM_GAME_MAX_INSTRUMENTS = 6;
export const QUICK_MONTHS: typeof QUICK_GAME_MONTHS = 6;

export type GameMonths = (typeof GAME_MONTHS)[number];

export const MIN_STAKE_EUR = 100;
export const DEFAULT_STAKE_EUR = 10_000;

/* ------------------------------------------------------------------------------------------- stake */

/** The stake a game starts with when the player changes nothing: 10 000 €, or the whole balance if it is smaller. */
export function defaultStake(balanceEur: number | null): number {
  return Math.min(DEFAULT_STAKE_EUR, balanceEur ?? DEFAULT_STAKE_EUR);
}

export type StakeCheck = { ok: true; stakeEur: number } | { ok: false; error: string };

/** Reads a stake typed by the player. `balanceEur` is null while the wallet is not known: the server then decides. */
export function checkStake(text: string, balanceEur: number | null): StakeCheck {
  const parsed = parseMoney(text);
  if (!parsed.ok) {
    return { ok: false, error: parsed.problem === "empty" ? "Indique ta mise en euros." : moneyProblemText(parsed.problem, "5000") };
  }
  if (parsed.value < MIN_STAKE_EUR) return { ok: false, error: `La mise minimale est de ${formatEurWhole(MIN_STAKE_EUR)}.` };
  if (balanceEur !== null && parsed.value > balanceEur) {
    return {
      ok: false,
      error: `Tu n'as que ${formatEur(balanceEur)} dans ton porte-monnaie. Baisse ta mise, ou recharge-le d'abord.`,
    };
  }
  return { ok: true, stakeEur: Math.round(parsed.value * 100) / 100 };
}

/* ------------------------------------------------------------------------------------------- dates */

function parseIso(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const date = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? date : null;
}

function toIso(date: Date): string {
  return date.toISOString().slice(0, 10);
}

/** The same day `months` later (or earlier); the 31st falls back on the last day of a shorter month. */
export function addMonths(iso: string, months: number): string {
  const date = parseIso(iso);
  if (!date) return iso;
  const day = date.getUTCDate();
  const target = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + months, 1));
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(day, lastDay));
  return toIso(target);
}

export function addDays(iso: string, days: number): string {
  const date = parseIso(iso);
  if (!date) return iso;
  date.setUTCDate(date.getUTCDate() + days);
  return toIso(date);
}

/** Last day of a game that starts on `start` and lasts `months`: the eve of the same day `months` later. */
export function periodEnd(start: string, months: number): string {
  return addDays(addMonths(start, months), -1);
}

/** The latest start date whose period still ends on or before `latestEnd`. */
export function latestStart(latestEnd: string, months: number): string {
  let start = addMonths(addDays(latestEnd, 1), -months);
  // Month lengths differ: step back until the period really fits...
  while (periodEnd(start, months) > latestEnd) start = addDays(start, -1);
  // ...then forward while it still does. Going back from the end of a short month lands too early:
  // a month before 29 February is 29 January, yet a game that starts on the 30th or the 31st also
  // ends on 28 February.
  while (start < latestEnd && periodEnd(addDays(start, 1), months) <= latestEnd) start = addDays(start, 1);
  return start;
}

/* ------------------------------------------------------------------------------------------ assets */

/** An asset can be played when its history covers the warm-up before the start of the game. */
export function isPlayable(instrument: Pick<UniverseInstrumentView, "playableFrom">, start: string): boolean {
  return instrument.playableFrom <= start;
}

export const FAMILIES = [
  { assetClass: "stock_fr", label: "Actions françaises" },
  { assetClass: "stock_us", label: "Actions américaines" },
  { assetClass: "crypto", label: "Cryptomonnaies" },
] as const;

/* --------------------------------------------------------------------------------------- the form */

export interface CustomGameForm {
  start: string;
  months: GameMonths;
  instrumentIds: readonly string[];
  stake: string;
  /** Who plays the same period beside the player: nobody, or one of the bots. */
  opponent: Opponent;
}

export interface CustomGameCheck {
  /** The request to send, or null while something is missing or wrong. */
  body: Extract<CreateSessionBody, { kind: "custom" }> | null;
  errors: { start?: string; instruments?: string; stake?: string };
  /** Bounds of the start date for the chosen duration. */
  minStart: string;
  maxStart: string;
  /** Last day of the period, when the start date is valid. */
  end: string | null;
}

export function checkCustomGame(form: CustomGameForm, universe: UniverseResponse, balanceEur: number | null): CustomGameCheck {
  const errors: CustomGameCheck["errors"] = {};
  const minStart = universe.earliestStart;
  const maxStart = latestStart(universe.latestEnd, form.months);
  let end: string | null = null;

  if (form.start === "") errors.start = "Choisis la date de début de ta partie.";
  else if (parseIso(form.start) === null) errors.start = "Cette date n'existe pas. Choisis-la dans le calendrier.";
  else if (form.start < minStart) errors.start = `Les cours ne remontent pas aussi loin : choisis une date à partir du ${formatDay(minStart, "medium")}.`;
  else if (form.start > maxStart) {
    errors.start = `Une partie de ${form.months} mois doit commencer au plus tard le ${formatDay(maxStart, "medium")}, pour se terminer sur des cours connus.`;
  } else end = periodEnd(form.start, form.months);

  const chosen = form.instrumentIds.flatMap((id) => universe.instruments.find((instrument) => instrument.id === id) ?? []);
  const tooEarly = errors.start === undefined ? chosen.filter((instrument) => !isPlayable(instrument, form.start)) : [];
  if (chosen.length === 0) errors.instruments = "Choisis au moins un actif.";
  else if (chosen.length > MAX_INSTRUMENTS) errors.instruments = `Choisis ${MAX_INSTRUMENTS} actifs au maximum.`;
  else if (tooEarly.length > 0) {
    const names = tooEarly.map((instrument) => instrument.name).join(", ");
    errors.instruments =
      tooEarly.length === 1
        ? `${names} : pas encore jouable à cette date. Retire-le, ou choisis une date plus récente.`
        : `${names} : pas encore jouables à cette date. Retire-les, ou choisis une date plus récente.`;
  }

  const stake = checkStake(form.stake, balanceEur);
  if (!stake.ok) errors.stake = stake.error;

  const valid = errors.start === undefined && errors.instruments === undefined && stake.ok;
  return {
    body: valid
      ? { kind: "custom", start: form.start, months: form.months, instrumentIds: chosen.map((instrument) => instrument.id), stakeEur: stake.stakeEur, opponent: form.opponent }
      : null,
    errors,
    minStart,
    maxStart,
    end,
  };
}
