import { describe, expect, it } from "vitest";
import { fxRate, toEur } from "./fx.ts";
import { makeScenario } from "./testing/scenario.ts";

const scenario = makeScenario({ bars: { X: [1, 1, 1] }, fx: [0.9, 0.8, 0.85] });

describe("fx", () => {
  it("is always 1 for EUR, whatever the day", () => {
    expect(fxRate(scenario, "EUR", 0)).toBe(1);
    expect(fxRate(scenario, "EUR", -1)).toBe(1);
    expect(fxRate(scenario, "EUR", 99)).toBe(1);
  });

  it("is the fixing of the day for USD", () => {
    expect([0, 1, 2].map((day) => fxRate(scenario, "USD", day))).toEqual([0.9, 0.8, 0.85]);
  });

  it("converts native amounts to EUR", () => {
    expect(toEur(scenario, 200, "USD", 1)).toBe(160);
    expect(toEur(scenario, 200, "EUR", 1)).toBe(200);
  });

  it("fails loudly when the scenario has no usable fixing for the day", () => {
    expect(() => fxRate(scenario, "USD", 3)).toThrow(RangeError);
    expect(() => fxRate(scenario, "USD", -1)).toThrow(RangeError);
    const broken = makeScenario({ bars: { X: [1, 1] }, fx: [0.9, Number.NaN] });
    expect(() => fxRate(broken, "USD", 1)).toThrow(RangeError);
  });
});
