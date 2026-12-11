/**
 * What the result page says from the result itself, kept out of the screen so that it can be
 * tested: the verdict, the comparison of the player with the bot and with simply holding the
 * assets (on return and on risk), who wrote the analysis, and what became of each order.
 *
 * The analysis proper (`DebriefContent`) is written by the server, by its rules or by an AI; the
 * sentences here are the page's own, built from figures only.
 */
import { maxDrawdownPct, runBuyAndHold } from "@portfolio-game/engine";
import type { Fill, Order } from "@portfolio-game/engine";
import type { DebriefResponse, InstrumentView, SessionResultResponse, SessionView } from "@portfolio-game/protocol";
import { formatDay, formatEur, formatPct, formatPrice } from "./format.ts";
import { CANCEL_MESSAGES, botName, opponentLabel, saleResult, unitsLabel } from "./labels.ts";
import { gapBetween, outcomeSentence } from "./opponent.ts";
import { visibleScenario } from "./sessionView.ts";

/* ------------------------------------------------------------------------------------------ verdict */

/** The verdict in a few words, the title of the page: who won when there was an opponent, gain or loss otherwise. */
export function verdictTitle(result: Pick<SessionResultResponse, "summary" | "opponent" | "voided">): string {
  const { summary, opponent } = result;
  if (result.voided) return "Partie annulée : ta mise t'est rendue";
  if (opponent) {
    const botEur = opponent.equityByDay.at(-1) ?? summary.stakeEur;
    return outcomeSentence({ kind: "decided", profile: opponent.profile, ...gapBetween(summary.equityEur, botEur), opponentReturnPct: opponent.metrics.totalReturnPct });
  }
  const gain = gapBetween(summary.equityEur, summary.stakeEur);
  if (gain.standing === "level") return "Tu retrouves exactement ta mise";
  return gain.standing === "ahead" ? `Tu as gagné ${formatEur(gain.gapEur)}` : `Tu as perdu ${formatEur(gain.gapEur)}`;
}

/* --------------------------------------------------------------------------------------- comparison */

export interface ComparisonRow {
  /** Which line of the chart the row is: the same key as the series. */
  id: "player" | "bot" | "hold";
  name: string;
  /** Value at the end, in euros. */
  finalEur: number;
  returnPct: number;
  /** The deepest fall from a peak, in percent, positive: 12.4 means the portfolio lost 12,4 % from its top. */
  maxDrawdownPct: number;
  /** One value per day, aligned on the result's `equityByDay`. */
  values: readonly number[];
}

/** What "acheter et garder" is: said under the table, where the name is first met. */
export const HOLD_NAME = "Acheter et garder";
export const HOLD_EXPLANATION =
  "« Acheter et garder » : les mêmes actifs achetés le premier jour, à parts égales, et plus jamais touchés, frais compris. C'est ce que rapportait le marché sans aucune décision.";
export const DRAWDOWN_EXPLANATION =
  "La plus forte baisse est le plus grand recul d'un portefeuille entre un sommet et le creux qui a suivi : elle mesure le risque pris en chemin. Plus elle est faible, plus le parcours a été calme.";

/** The player, then the bot when there was one, then buy-and-hold: the lines of the chart and the rows of the table. */
export function comparisonRows(result: Pick<SessionResultResponse, "summary" | "metrics" | "equityByDay" | "opponent" | "benchmark">): ComparisonRow[] {
  const { summary, metrics, opponent, benchmark } = result;
  const rows: ComparisonRow[] = [
    { id: "player", name: "Toi", finalEur: summary.equityEur, returnPct: metrics.totalReturnPct, maxDrawdownPct: metrics.maxDrawdownPct, values: result.equityByDay },
  ];
  if (opponent) {
    rows.push({
      id: "bot",
      name: opponentLabel(opponent.profile),
      finalEur: opponent.equityByDay.at(-1) ?? summary.stakeEur,
      returnPct: opponent.metrics.totalReturnPct,
      maxDrawdownPct: opponent.metrics.maxDrawdownPct,
      values: opponent.equityByDay,
    });
  }
  if (benchmark) {
    rows.push({
      id: "hold",
      name: HOLD_NAME,
      finalEur: benchmark.equityByDay.at(-1) ?? summary.stakeEur,
      returnPct: benchmark.totalReturnPct,
      maxDrawdownPct: benchmark.maxDrawdownPct,
      values: benchmark.equityByDay,
    });
  }
  return rows;
}

/** A fall as it is written: "−12,4 %", and "0,0 %" when there was none worth the name. */
export function formatDrawdown(maxDrawdownPct: number): string {
  return maxDrawdownPct > 0.05 ? formatPct(-maxDrawdownPct) : formatPct(0, { signed: false });
}

/**
 * Two returns, or two falls, closer than this (in points, once rounded the way they are shown) are
 * "à peu près" the same: half a point is not a difference to draw a conclusion from. The analysis
 * written by the server follows the same rule.
 */
export const CLOSE_POINTS = 0.5;

/** How one figure stands against another: clearly above or below, the same as shown, or too close to tell. */
type Standing = "above" | "below" | "same" | "close";

function standing(a: number, b: number): Standing {
  // In tenths of a point, as both are shown (one decimal).
  const gap = Math.round(a * 10) - Math.round(b * 10);
  if (gap === 0) return "same";
  if (Math.abs(gap) < CLOSE_POINTS * 10) return "close";
  return gap > 0 ? "above" : "below";
}

/**
 * One portfolio against one of the two yardsticks, in one sentence: the return first, then the risk
 * taken on the way, then what the two together mean. A difference too small to mean anything is
 * said to be one ("à peu près le même résultat"), and no conclusion is drawn from it.
 * "Face au bot Prudent, tu fais mieux (+4,3 % contre +0,3 %), avec une baisse plus forte en chemin (…) : plus de gain, au prix de plus de risque."
 *
 * `who` is whose portfolio `player` is: the player's ("tu"), or the bot's at the end of a
 * demonstration ("il"), where the only yardstick is buy-and-hold.
 */
export function comparisonSentence(player: ComparisonRow, other: ComparisonRow, profile: Parameters<typeof botName>[0] | null, who: "you" | "bot" = "you"): string {
  const lead = other.id === "bot" && profile !== null ? `Face au ${botName(profile)}` : "Face à « acheter et garder »";
  const does = who === "you" ? "tu fais" : "il fait";
  const gain = standing(player.returnPct, other.returnPct);
  const fall = standing(player.maxDrawdownPct, other.maxDrawdownPct);
  const returns = `${formatPct(player.returnPct)} contre ${formatPct(other.returnPct)}`;
  const falls = `${formatDrawdown(player.maxDrawdownPct)} contre ${formatDrawdown(other.maxDrawdownPct)}`;

  const results: Record<Standing, string> = {
    above: `${does} mieux (${returns})`,
    below: `${does} moins bien (${returns})`,
    same: `${does} jeu égal (${formatPct(player.returnPct)})`,
    close: `${does} à peu près le même résultat (${returns})`,
  };
  const risks: Record<Standing, string> = {
    above: `avec une baisse plus forte en chemin (${falls})`,
    below: `avec une baisse plus faible en chemin (${falls})`,
    same: `avec la même baisse en chemin (${formatDrawdown(player.maxDrawdownPct)})`,
    close: `avec à peu près la même baisse en chemin (${falls})`,
  };

  // What the two together mean. A figure that is the same, or close, weighs nothing in it.
  const sameRisk = fall === "same" ? "pour le même risque" : "pour un risque comparable";
  const sameResult = gain === "same" ? "le même résultat" : "un résultat comparable";
  let meaning: string;
  if (gain === "above") meaning = fall === "above" ? "plus de gain, au prix de plus de risque" : fall === "below" ? "plus de gain, pour moins de risque" : `plus de gain, ${sameRisk}`;
  else if (gain === "below") meaning = fall === "above" ? "moins de gain, pour plus de risque" : fall === "below" ? "moins de gain, mais un parcours plus calme" : `moins de gain, ${sameRisk}`;
  else if (fall === "above") meaning = `${sameResult}, avec plus de risque`;
  else if (fall === "below") meaning = `${sameResult}, avec moins de risque`;
  else meaning = gain === "same" && fall === "same" ? "le même parcours" : "deux parcours très proches";
  return `${lead}, ${results[gain]}, ${risks[fall]} : ${meaning}.`;
}

/**
 * What simply holding the assets would have given over the days a demonstration was played: the
 * engine's own buy-and-hold on what the screen shows, the same yardstick as on the result page of a
 * game. Null before the first day is played: there is nothing to compare yet.
 */
export function demoBenchmark(view: SessionView): { returnPct: number; maxDrawdownPct: number; finalEur: number } | null {
  if (view.day < view.startIndex || !(view.stakeEur > 0)) return null;
  const held = runBuyAndHold(visibleScenario(view), view.day);
  const finalEur = held.equityByDay.at(-1) ?? view.stakeEur;
  return { returnPct: (finalEur / view.stakeEur - 1) * 100, maxDrawdownPct: maxDrawdownPct(held.equityByDay), finalEur };
}

/* ------------------------------------------------------------------------------------- the analysis */

/** Who wrote the analysis on screen. */
export function bylineText(debrief: Pick<DebriefResponse, "source" | "ai">): string {
  if (debrief.source === "ai") {
    return debrief.ai.model !== null && debrief.ai.model !== "" ? `Analyse rédigée par une IA (${debrief.ai.model}), à partir des chiffres de ta partie.` : "Analyse rédigée par une IA, à partir des chiffres de ta partie.";
  }
  return "Analyse rédigée par les règles du jeu, à partir des chiffres de ta partie.";
}

/** Time between two looks at an analysis being written, and how many looks before the page stops asking. */
export const DEBRIEF_POLL_MS = 2000;
export const DEBRIEF_MAX_POLLS = 150;

/* --------------------------------------------------------------------------------------- the orders */

export interface OrderOutcome {
  /** "executed": it filled. "cancelled": it left without filling. "open": still waiting when the game ended. */
  kind: "executed" | "cancelled" | "open";
  /** One sentence: what became of the order. */
  text: string;
  /** The execution, when there was one. */
  fill?: Fill;
}

export interface OrdersContext {
  instruments: readonly InstrumentView[];
  days: readonly string[];
  startIndex: number;
}

/** "jour 12 (3 févr.)", "avant le premier jour". */
export function gameDayLabel(context: Pick<OrdersContext, "days" | "startIndex">, day: number): string {
  const number = day - context.startIndex + 1;
  const iso = context.days[day];
  const date = iso !== undefined ? ` (${formatDay(iso, "short")})` : "";
  return number >= 1 ? `jour ${number}${date}` : `avant le premier jour${date}`;
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/** What became of an order of a finished game: executed (when, how much, at what price), or cancelled and why. */
export function orderOutcome(order: Order, fills: readonly Fill[], context: OrdersContext): OrderOutcome {
  const fill = fills.find((candidate) => candidate.orderId === order.id);
  if (fill) {
    const instrument = context.instruments.find((candidate) => candidate.id === fill.instrumentId);
    const day = gameDayLabel(context, fill.day);
    const what = `${unitsLabel(fill.qty, instrument)} à ${formatPrice(fill.price, instrument?.quoteCcy ?? "EUR")}`;
    const when = day.startsWith("avant") ? day : `le ${day}`;
    const text =
      fill.side === "buy"
        ? `Exécuté ${when} : ${what}, payé ${formatEur(-fill.cashDeltaEur)} frais compris.`
        : `Exécuté ${when} : ${what}, reçu ${formatEur(fill.cashDeltaEur)} frais déduits.`;
    return { kind: "executed", text, fill };
  }
  if (order.status === "cancelled") {
    return { kind: "cancelled", text: `${capitalized(order.cancelReason !== undefined ? CANCEL_MESSAGES[order.cancelReason] : "annulé")}.` };
  }
  if (order.status === "filled") return { kind: "executed", text: "Exécuté." };
  return { kind: "open", text: "Encore en attente quand la partie s'est terminée." };
}

/** The result of the sale an order made, fees included on both sides; null for a purchase or an order that never filled. */
export function orderSaleResult(outcome: OrderOutcome): number | null {
  return outcome.fill ? (saleResult(outcome.fill)?.resultEur ?? null) : null;
}
