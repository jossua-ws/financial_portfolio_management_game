import { describe, expect, it } from "vitest";
import { barAt, findInstrument, isMarketOpen, lastBarDayAtOrBefore, lastCloseAtOrBefore, lastDayIndex } from "./calendar.ts";
import { makeScenario } from "./testing/scenario.ts";

const scenario = makeScenario({
  bars: {
    X: [[10, 12, 9, 11], null, null, [12, 13, 11, 12.5], null],
    Y: [null, null, 50, 51, 52],
  },
});

describe("calendar", () => {
  it("knows the last day of the scenario", () => {
    expect(lastDayIndex(scenario)).toBe(4);
  });

  it("finds instruments by id, and only those of the scenario", () => {
    expect(findInstrument(scenario, "X")?.id).toBe("X");
    expect(findInstrument(scenario, "Z")).toBeUndefined();
    expect(findInstrument(scenario, "constructor")).toBeUndefined();
  });

  it("returns the bar of a day, or null when the market is closed or the day is out of range", () => {
    expect(barAt(scenario, "X", 0)).toEqual({ o: 10, h: 12, l: 9, c: 11 });
    expect(barAt(scenario, "X", 1)).toBeNull();
    expect(barAt(scenario, "X", -1)).toBeNull();
    expect(barAt(scenario, "X", 99)).toBeNull();
    expect(barAt(scenario, "Z", 0)).toBeNull();
    expect(isMarketOpen(scenario, "X", 3)).toBe(true);
    expect(isMarketOpen(scenario, "X", 4)).toBe(false);
  });

  it("carries the last close forward over closed days", () => {
    expect(lastCloseAtOrBefore(scenario, "X", 0)).toBe(11);
    expect(lastCloseAtOrBefore(scenario, "X", 2)).toBe(11);
    expect(lastCloseAtOrBefore(scenario, "X", 3)).toBe(12.5);
    expect(lastCloseAtOrBefore(scenario, "X", 4)).toBe(12.5);
    expect(lastCloseAtOrBefore(scenario, "X", 99)).toBe(12.5);
    expect(lastBarDayAtOrBefore(scenario, "X", 2)).toBe(0);
    expect(lastBarDayAtOrBefore(scenario, "X", 4)).toBe(3);
  });

  it("has no close before the first bar", () => {
    expect(lastCloseAtOrBefore(scenario, "Y", 1)).toBeNull();
    expect(lastCloseAtOrBefore(scenario, "X", -1)).toBeNull();
    expect(lastBarDayAtOrBefore(scenario, "Y", 1)).toBeNull();
    expect(lastCloseAtOrBefore(scenario, "Z", 3)).toBeNull();
  });
});
