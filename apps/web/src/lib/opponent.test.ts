import { describe, expect, it } from "vitest";
import { spreadLabels } from "./chartLabels.ts";
import { gapBetween, outcomeOf, outcomeSentence, raceSentence } from "./opponent.ts";

/** Amounts are written with non-breaking spaces (thousands, unit): compare with ordinary ones. */
function plain(text: string): string {
  return text.replace(/[  ]/g, " ");
}

describe("the player against the bot", () => {
  it("says who is ahead and by how much, to the cent", () => {
    expect(gapBetween(10_312.4, 10_000)).toEqual({ standing: "ahead", gapEur: 312.4 });
    expect(gapBetween(9_800, 10_000.5)).toEqual({ standing: "behind", gapEur: 200.5 });
    // Two amounts that read the same on screen are a tie, whatever their thousandths.
    expect(gapBetween(10_000.004, 10_000)).toEqual({ standing: "level", gapEur: 0 });
  });

  it("writes one sentence for the game screen", () => {
    expect(plain(raceSentence("balanced", 10_312.4, 10_000, 12))).toBe("Tu as 312,40 € d'avance sur le bot Équilibré.");
    expect(plain(raceSentence("prudent", 9_500, 10_000, 12))).toBe("Le bot Prudent a 500,00 € d'avance sur toi.");
    expect(raceSentence("aggressive", 10_000, 10_000, 3)).toBe("Tu es à égalité avec le bot Agressif.");
    // Before the first day nobody is ahead: the sentence says what the second curve is.
    expect(raceSentence("balanced", 10_000, 10_000, 0)).toBe("Le bot Équilibré part avec la même mise que toi.");
  });

  it("tells the outcome of a game for the list of games", () => {
    const game = { stakeEur: 8_000, returnPct: 15, opponentReturnPct: 11, status: "finished" as const };
    expect(outcomeOf({ ...game, opponent: "none", opponentReturnPct: null })).toEqual({ kind: "alone" });
    // Not finished: the opponent is named, the winner is not.
    expect(outcomeOf({ ...game, opponent: "prudent", status: "active", opponentReturnPct: null })).toEqual({ kind: "versus", profile: "prudent" });
    // Finished without a result of the bot (a cancelled game): the same.
    expect(outcomeOf({ ...game, opponent: "prudent", opponentReturnPct: null })).toEqual({ kind: "versus", profile: "prudent" });

    const won = outcomeOf({ ...game, opponent: "prudent" });
    expect(won).toMatchObject({ kind: "decided", profile: "prudent", standing: "ahead", opponentReturnPct: 11 });
    if (won.kind !== "decided") throw new Error("the game is decided");
    // Four points of 8 000 €.
    expect(won.gapEur).toBeCloseTo(320, 6);
    expect(plain(outcomeSentence(won))).toBe("Tu as battu le bot Prudent de 320,00 €");

    const lost = outcomeOf({ ...game, opponent: "balanced", returnPct: -29, opponentReturnPct: 1.25 });
    if (lost.kind !== "decided") throw new Error("the game is decided");
    expect(lost.standing).toBe("behind");
    expect(plain(outcomeSentence(lost))).toBe("Le bot Équilibré t'a battu de 2 420,00 €");

    const tie = outcomeOf({ ...game, opponent: "aggressive", opponentReturnPct: 15 });
    if (tie.kind !== "decided") throw new Error("the game is decided");
    expect(outcomeSentence(tie)).toBe("Égalité avec le bot Agressif");
  });
});

describe("the labels at the end of two lines", () => {
  const GAP = 15;

  it("leaves labels where they want to be when they do not touch", () => {
    expect(spreadLabels([40, 90], GAP, 12, 140)).toEqual([40, 90]);
    expect(spreadLabels([90, 40], GAP, 12, 140)).toEqual([90, 40]);
    expect(spreadLabels([60], GAP, 12, 140)).toEqual([60]);
    expect(spreadLabels([], GAP, 12, 140)).toEqual([]);
  });

  it("pushes two close labels apart, around the place they share", () => {
    const [first, second] = spreadLabels([70, 74], GAP, 12, 140);
    expect((second ?? 0) - (first ?? 0)).toBe(GAP);
    expect(((first ?? 0) + (second ?? 0)) / 2).toBe(72);
    // The one that was above stays above.
    const [low, high] = spreadLabels([74, 70], GAP, 12, 140);
    expect(low).toBeGreaterThan(high ?? 0);
    expect((low ?? 0) - (high ?? 0)).toBe(GAP);
  });

  it("keeps two lines that end at the same value apart, in the order they are given", () => {
    const [player, bot] = spreadLabels([80, 80], GAP, 12, 140);
    expect(player).toBe(72.5);
    expect(bot).toBe(87.5);
  });

  it("never leaves the plot, and never overlaps to stay inside it", () => {
    for (const wanted of [
      [10, 12],
      [139, 140],
      [12, 12],
      [140, 140],
      [5, 200],
    ]) {
      const placed = spreadLabels(wanted, GAP, 12, 140);
      for (const y of placed) {
        expect(y).toBeGreaterThanOrEqual(12);
        expect(y).toBeLessThanOrEqual(140);
      }
      expect(Math.abs((placed[0] ?? 0) - (placed[1] ?? 0))).toBeGreaterThanOrEqual(GAP);
    }
  });

  it("spreads three labels the same way", () => {
    const placed = spreadLabels([50, 52, 54], GAP, 12, 140);
    expect(placed).toEqual([37, 52, 67]);
  });
});
