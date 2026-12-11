/**
 * How the server writes its figures: the conventions of the interface (apps/web/src/lib/format.ts),
 * so that an amount reads the same in the analysis and on the rest of the page.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { count, euros, figure, MINUS, money, NARROW_NBSP, NBSP, percent, points, price, signedMoney, signedPercent, times, typeset, wholePercent } from "./format.ts";

describe("the figures of a sentence", () => {
  it("carry a real minus sign, never the hyphen of the keyboard", () => {
    expect(signedMoney(-133.65)).toBe(`${MINUS}133,65${NBSP}€`);
    expect(euros(-131)).toBe(`${MINUS}131${NBSP}€`);
    expect(signedPercent(-6.4)).toBe(`${MINUS}6,4${NBSP}%`);
    expect(euros(-1_234.6)).toBe(`${MINUS}1${NARROW_NBSP}235${NBSP}€`);
    expect(money(-0.5)).toBe(`${MINUS}0,50${NBSP}€`);
    expect(percent(-2.84)).toBe(`${MINUS}2,8${NBSP}%`);
    expect(price(-12.5, "USD")).toBe(`${MINUS}12,50${NBSP}$`);
    expect(figure(-2.5)).toBe(`${MINUS}2,5`);
    for (const written of [signedMoney(-133.65), euros(-131), signedPercent(-6.4), euros(-1_234.6), money(-0.5), percent(-2.84), price(-12.5, "USD"), figure(-2.5)]) {
      expect(written).not.toContain("-");
    }
  });

  it("write a gain with its plus when a sign is asked for, and a zero with none", () => {
    expect(signedMoney(384.7)).toBe(`+384,70${NBSP}€`);
    expect(signedPercent(4.25)).toBe(`+4,3${NBSP}%`);
    // What rounds to zero has no sign: neither "−0,0 %" nor "+0,00 €".
    expect(signedPercent(-0.04)).toBe(`0,0${NBSP}%`);
    expect(signedPercent(0.04)).toBe(`0,0${NBSP}%`);
    expect(signedMoney(-0.004)).toBe(`0,00${NBSP}€`);
    expect(signedMoney(0.004)).toBe(`0,00${NBSP}€`);
    expect(money(-0.004)).toBe(`0,00${NBSP}€`);
    expect(euros(-0.001)).toBe(`0,00${NBSP}€`);
    expect(percent(-0.01)).toBe(`0${NBSP}%`);
  });

  it("never break between a number and its unit, nor inside a number", () => {
    expect(money(1_240)).toBe(`1${NARROW_NBSP}240,00${NBSP}€`);
    expect(euros(10_000)).toBe(`10${NARROW_NBSP}000${NBSP}€`);
    expect(euros(12.34)).toBe(`12,34${NBSP}€`);
    expect(price(63_328.4, "USD")).toBe(`63${NARROW_NBSP}328${NBSP}$`);
    expect(price(0.51234, "USD")).toBe(`0,5123${NBSP}$`);
    expect(wholePercent(60)).toBe(`60${NBSP}%`);
    expect(points(-2.14)).toBe(`2,1${NBSP}points`);
    expect(points(1)).toBe(`1,0${NBSP}point`);
    expect(count(1_234, "jour", "jours")).toBe(`1${NARROW_NBSP}234${NBSP}jours`);
    expect(count(1, "jour", "jours")).toBe(`1${NBSP}jour`);
    expect(times(3)).toBe(`3${NBSP}fois`);
    for (const written of [money(1_240), euros(10_000), price(63_328.4, "USD"), count(1_234, "jour", "jours"), points(2.1)]) expect(written).not.toContain(" ");
  });

  it("write the result of a sale to the cent, like the list of orders, and a rounded amount without cents from 100 euros on", () => {
    expect(money(384.7)).toBe(`384,70${NBSP}€`);
    expect(money(50)).toBe(`50,00${NBSP}€`);
    expect(euros(384.7)).toBe(`385${NBSP}€`);
    expect(euros(50)).toBe(`50${NBSP}€`);
  });
});

describe("the sentences written in the code of the server", () => {
  /** Every source file of the server that can write to the player: not the tests, their helpers, nor the scripts of the developer. */
  function sources(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(folder, entry.name);
      if (entry.isDirectory()) return entry.name === "testing" || entry.name === "scripts" ? [] : sources(full);
      return entry.name.endsWith(".ts") && !entry.name.endsWith(".test.ts") ? [full] : [];
    });
  }

  it("carry no amount typed with a breaking space before its unit or between its thousands, and no hyphen for a minus", () => {
    const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
    const files = sources(root);
    expect(files.length).toBeGreaterThan(40);
    for (const file of files) {
      // What is left once the comments are out is code and the sentences it writes.
      const code = readFileSync(file, "utf8")
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/.*$/gm, "");
      const name = path.relative(root, file);
      expect(code.match(/\d [€%$]/), `${name}: a plain space before a unit`).toBeNull();
      expect(code.match(/\d \d{3} ?[€$]/), `${name}: a plain space between thousands`).toBeNull();
      expect(code.match(/[ (]-\d[\d,]* ?[€%]/), `${name}: a hyphen for a minus`).toBeNull();
    }
  });
});

describe("a text written by somebody else", () => {
  it("gets the minus sign in front of its negative figures, and no break before a unit", () => {
    expect(typeset("Tu termines à -6,4 % (-640 €), le bot à +2,0 %.")).toBe(`Tu termines à ${MINUS}6,4${NBSP}% (${MINUS}640${NBSP}€), le bot à +2,0${NBSP}%.`);
    expect(typeset("-131 € sur LVMH")).toBe(`${MINUS}131${NBSP}€ sur LVMH`);
    expect(typeset("Une ligne.\n-12 $ sur la suivante")).toBe(`Une ligne.\n${MINUS}12${NBSP}$ sur la suivante`);
  });

  it("keeps the hyphens that are hyphens", () => {
    const kept = "Ton stop-loss, placé mi-janvier, valait 10-12 fois l'écart : dis-le, là-bas, c'est-à-dire ici.";
    expect(typeset(kept)).toBe(kept);
    // Already set as it should be: nothing moves.
    const set = `Une perte de 133,65${NBSP}€ (${MINUS}5,2${NBSP}%).`;
    expect(typeset(set)).toBe(set);
  });
});
