/**
 * The player against the bot: who is ahead, by how much, and how to say it. Both play the same
 * period with the same stake, so the gap between them is an amount in euros.
 */
import type { BotProfileId } from "@portfolio-game/engine";
import type { SessionSummary } from "@portfolio-game/protocol";
import { formatEur } from "./format.ts";
import { botName } from "./labels.ts";

export type Standing = "ahead" | "behind" | "level";

export interface Gap {
  /** The player's place: "ahead" when the player has more than the bot. */
  standing: Standing;
  /** The distance between them, in euros, always positive. */
  gapEur: number;
}

/** Who is ahead once the gap is rounded the way it is shown, to the cent: two equal amounts on screen are a tie. */
export function gapBetween(playerEur: number, botEur: number): Gap {
  const cents = Math.round((playerEur - botEur) * 100);
  return { standing: cents > 0 ? "ahead" : cents < 0 ? "behind" : "level", gapEur: Math.abs(cents) / 100 };
}

/**
 * One sentence for the game screen: who is ahead today, and by how much.
 * `daysPlayed` is 0 before the first day: nothing has happened yet, and the sentence says what will.
 */
export function raceSentence(profile: BotProfileId, playerEur: number, botEur: number, daysPlayed: number): string {
  const bot = botName(profile);
  if (daysPlayed === 0) return `Le ${bot} part avec la même mise que toi.`;
  const { standing, gapEur } = gapBetween(playerEur, botEur);
  if (standing === "level") return `Tu es à égalité avec le ${bot}.`;
  return standing === "ahead" ? `Tu as ${formatEur(gapEur)} d'avance sur le ${bot}.` : `Le ${bot} a ${formatEur(gapEur)} d'avance sur toi.`;
}

export type GameOutcome =
  /** Played alone. */
  | { kind: "alone" }
  /** Against a bot, and the result is not known: the game is not finished, or it was cancelled. */
  | { kind: "versus"; profile: BotProfileId }
  | { kind: "decided"; profile: BotProfileId; standing: Standing; gapEur: number; opponentReturnPct: number };

/** What "Mes parties" says of the opponent of a game: who it was, and who won once the game is finished. */
export function outcomeOf(game: Pick<SessionSummary, "opponent" | "opponentReturnPct" | "returnPct" | "stakeEur" | "status">): GameOutcome {
  if (game.opponent === "none") return { kind: "alone" };
  if (game.status !== "finished" || game.opponentReturnPct === null) return { kind: "versus", profile: game.opponent };
  // Same stake on both sides: each return is an amount of the same money.
  const gap = gapBetween(game.stakeEur * (1 + game.returnPct / 100), game.stakeEur * (1 + game.opponentReturnPct / 100));
  return { kind: "decided", profile: game.opponent, ...gap, opponentReturnPct: game.opponentReturnPct };
}

/** "Tu as battu le bot Prudent de 340,51 €." */
export function outcomeSentence(outcome: Extract<GameOutcome, { kind: "decided" }>): string {
  const bot = botName(outcome.profile);
  if (outcome.standing === "level") return `Égalité avec le ${bot}`;
  return outcome.standing === "ahead" ? `Tu as battu le ${bot} de ${formatEur(outcome.gapEur)}` : `Le ${bot} t'a battu de ${formatEur(outcome.gapEur)}`;
}
