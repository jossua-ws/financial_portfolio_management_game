import { describe, expect, it } from "vitest";
import {
  directionOf,
  formatDay,
  formatEur,
  formatMoney,
  formatPct,
  formatPrice,
  formatQty,
  formatRate,
  moneyProblemText,
  parseDecimal,
  parseMoney,
  tieSeparators,
  toInputText,
  toMoneyInputText,
} from "./format.ts";

const NBSP = " ";
const NARROW = " ";
const MINUS = "−";

describe("amounts", () => {
  it("writes euros the French way, with non-breaking spaces", () => {
    expect(formatEur(1240)).toBe(`1${NARROW}240,00${NBSP}€`);
    expect(formatMoney(352.53, "USD")).toBe(`352,53${NBSP}$`);
  });

  it("uses a real minus sign and an optional plus sign", () => {
    expect(formatEur(-12.4)).toBe(`${MINUS}12,40${NBSP}€`);
    expect(formatEur(12.4, { signed: true })).toBe(`+12,40${NBSP}€`);
    expect(formatEur(0, { signed: true })).toBe(`0,00${NBSP}€`);
  });

  it("never shows a negative zero", () => {
    expect(formatPct(-0.04)).toBe(`0,0${NBSP}%`);
    expect(directionOf(-0.04, 1)).toBe(0);
    expect(directionOf(-0.06, 1)).toBe(-1);
  });

  it("signs percentages by default", () => {
    expect(formatPct(4.24)).toBe(`+4,2${NBSP}%`);
    expect(formatPct(-2.81)).toBe(`${MINUS}2,8${NBSP}%`);
    expect(formatPct(67, { digits: 0, signed: false })).toBe(`67${NBSP}%`);
  });

  it("gives small prices four decimals", () => {
    expect(formatPrice(0.2534, "USD")).toBe(`0,2534${NBSP}$`);
    expect(formatPrice(8912.456, "USD")).toBe(`8${NARROW}912,46${NBSP}$`);
  });

  it("writes a fee rate and a quantity without useless zeros", () => {
    expect(formatRate(0.001)).toBe(`0,1${NBSP}%`);
    expect(formatQty(1.5)).toBe("1,5");
    expect(formatQty(0.223416)).toBe("0,223416");
    expect(formatQty(45.04591)).toBe("45,0459");
  });
});

describe("dates", () => {
  it("formats an ISO day in French", () => {
    expect(formatDay("2020-02-03", "medium")).toBe("3 févr. 2020");
    expect(formatDay("2020-02-03", "weekday")).toBe("lun. 3 févr. 2020");
  });

  it("leaves a label that is not a date untouched", () => {
    expect(formatDay("Jour 12")).toBe("Jour 12");
  });

  it("ties a title where it must not break: before a separator, and inside a date", () => {
    expect(tieSeparators("Partie libre · 15 juil. 2008 – 1 mai 2009")).toBe(
      `Partie libre${NBSP}· 15${NBSP}juil.${NBSP}2008${NBSP}– 1${NBSP}mai${NBSP}2009`,
    );
    expect(tieSeparators("Krach Covid 2020")).toBe("Krach Covid 2020");
    expect(tieSeparators("Rallye de l'IA 2023")).toBe("Rallye de l'IA 2023");
  });
});

describe("amounts in euros typed by the player", () => {
  it("reads a comma as the decimal separator and spaces as grouping", () => {
    expect(parseMoney("1 500")).toEqual({ ok: true, value: 1500 });
    expect(parseMoney("12,50")).toEqual({ ok: true, value: 12.5 });
    expect(parseMoney("12.5")).toEqual({ ok: true, value: 12.5 });
    expect(parseMoney(" 500 € ")).toEqual({ ok: true, value: 500 });
  });

  it("asks instead of guessing when a dot is followed by three digits", () => {
    expect(parseMoney("1.500")).toEqual({ ok: false, problem: "ambiguous" });
    expect(moneyProblemText("ambiguous", "500")).toContain("1500");
  });

  it("names what is wrong with an amount it refuses", () => {
    expect(parseMoney("0,001")).toEqual({ ok: false, problem: "too_precise" });
    expect(parseMoney("-500")).toEqual({ ok: false, problem: "negative" });
    expect(parseMoney("−500")).toEqual({ ok: false, problem: "negative" });
    expect(parseMoney("0")).toEqual({ ok: false, problem: "zero" });
    expect(parseMoney("abc")).toEqual({ ok: false, problem: "invalid" });
    expect(parseMoney("")).toEqual({ ok: false, problem: "empty" });
    expect(moneyProblemText("too_precise", "500")).toContain("centime");
    expect(moneyProblemText("negative", "500")).toContain("négatif");
  });
});

describe("amount fields", () => {
  it("reads what a French speaker types", () => {
    expect(parseDecimal("1 234,56")).toBe(1234.56);
    expect(parseDecimal("1234.5")).toBe(1234.5);
    expect(parseDecimal(" 500 € ")).toBe(500);
  });

  it("rejects what is not a number", () => {
    expect(parseDecimal("")).toBeNull();
    expect(parseDecimal("abc")).toBeNull();
    expect(parseDecimal("1,2,3")).toBeNull();
    expect(parseDecimal("-5")).toBeNull();
    expect(parseDecimal(",")).toBeNull();
  });

  it("never rounds a quantity up when it fills a field", () => {
    expect(toInputText(1.2345678, 6)).toBe("1,234567");
    expect(toInputText(10000)).toBe("10000");
  });

  it("fills a euro field with whole euros or with two digits of cents, and what it fills is read back as the same amount", () => {
    expect(toMoneyInputText(10000)).toBe("10000");
    expect(toMoneyInputText(6301.1)).toBe("6301,10");
    expect(toMoneyInputText(6301.129)).toBe("6301,12");
    expect(toMoneyInputText(0.05)).toBe("0,05");
    expect(parseMoney(toMoneyInputText(6301.1))).toEqual({ ok: true, value: 6301.1 });
  });
});
