import { describe, expect, it } from "vitest";
import { digitsApart } from "./format.ts";
import { tieSpaces } from "./typography.ts";

/** A non-breaking space, written so that no editor can mistake it for an ordinary one. */
const TIE = String.fromCharCode(160);

/** Shows the ties of a text: "~" where the space does not break. */
function shown(text: string): string {
  return tieSpaces(text).replaceAll(TIE, "~");
}

describe("French spacing that must not break a line", () => {
  it("ties the space before a colon, a semicolon, a question mark and an exclamation mark", () => {
    expect(shown("Le RSI (63) reste sous 80 : il n'a pas monté trop vite.")).toBe("Le RSI (63) reste sous 80~: il n'a pas monté trop vite.");
    expect(shown("Aucune règle ne les évite tous ; la sienne est de sortir vite.")).toBe("Aucune règle ne les évite tous~; la sienne est de sortir vite.");
    expect(shown("Comment lire ce graphique ?")).toBe("Comment lire ce graphique~?");
    expect(shown("Bravo !")).toBe("Bravo~!");
  });

  it("ties the inside of French quotation marks", () => {
    expect(shown("Clique sur « Continuer ».")).toBe("Clique sur «~Continuer~».");
  });

  it("keeps an amount typed by hand in one piece", () => {
    expect(shown("Il part avec 10 000 € fictifs.")).toBe("Il part avec 10~000~€ fictifs.");
    expect(shown("Il risque 2 % de son portefeuille, soit 1 250 000 $.")).toBe("Il risque 2~% de son portefeuille, soit 1~250~000~$.");
  });

  it("leaves every other space, and a text already tied, as they are", () => {
    expect(shown("Jour 12 sur 181 · ven. 17 janv. 2020")).toBe("Jour 12 sur 181 · ven. 17 janv. 2020");
    expect(shown("https://exemple.fr/a?b=1 et 20:29")).toBe("https://exemple.fr/a?b=1 et 20:29");
    const tied = tieSpaces("Ordre enregistré : il attend son prix.");
    expect(tieSpaces(tied)).toBe(tied);
    expect(tieSpaces("")).toBe("");
  });
});

describe("decimals that tell two figures apart", () => {
  it("adds decimals only when the usual ones would write the same figure", () => {
    expect(digitsApart(58.3, 65, 0)).toBe(0);
    expect(digitsApart(79.6, 80, 0)).toBe(1);
    expect(digitsApart(79.96, 80, 0)).toBe(2);
    expect(digitsApart(100.004, 100.001, 2)).toBe(3);
  });

  it("keeps the usual decimals for two figures that are the same, or that nothing reasonable separates", () => {
    expect(digitsApart(301.2, 301.2, 2)).toBe(2);
    expect(digitsApart(301.2, 301.2 + 1e-12, 2)).toBe(2);
    expect(digitsApart(1.00000001, 1.00000002, 2, 2)).toBe(2);
    expect(digitsApart(Number.NaN, 1, 2)).toBe(2);
  });
});
