import { describe, expect, it } from "vitest";
import { addDays, daysInRange, isIsoDate, isoDateInTimeZone, subtractRanges } from "./dates.ts";

describe("isoDateInTimeZone", () => {
  it("reads the date in the given zone, not in UTC", () => {
    const londonSummerMidnight = Date.parse("2024-03-31T23:00:00Z");
    expect(isoDateInTimeZone(londonSummerMidnight, "Europe/London")).toBe("2024-04-01");
    expect(isoDateInTimeZone(londonSummerMidnight, "UTC")).toBe("2024-03-31");
    expect(isoDateInTimeZone(londonSummerMidnight, "America/New_York")).toBe("2024-03-31");
  });

  it("handles the evening in New York, when UTC is already the next day", () => {
    expect(isoDateInTimeZone(Date.parse("2026-12-09T03:00:00Z"), "America/New_York")).toBe("2026-12-08");
  });

  it("rejects an unknown time zone", () => {
    expect(() => isoDateInTimeZone(0, "Mars/Olympus")).toThrow(RangeError);
  });
});

describe("addDays and isIsoDate", () => {
  it("crosses months, years and leap days", () => {
    expect(addDays("2020-02-28", 1)).toBe("2020-02-29");
    expect(addDays("2020-12-31", 1)).toBe("2021-01-01");
    expect(addDays("2024-03-01", -1)).toBe("2024-02-29");
  });

  it("accepts real calendar dates only", () => {
    expect(isIsoDate("2020-02-29")).toBe(true);
    expect(isIsoDate("2021-02-29")).toBe(false);
    expect(isIsoDate("2020-2-9")).toBe(false);
    expect(isIsoDate("20200209")).toBe(false);
  });

  it("counts the calendar days of a range, both ends included", () => {
    expect(daysInRange({ from: "2020-03-27", to: "2020-03-27" })).toBe(1);
    expect(daysInRange({ from: "2020-02-17", to: "2020-03-27" })).toBe(40);
    expect(daysInRange({ from: "2019-01-01", to: "2019-12-31" })).toBe(365);
    expect(daysInRange({ from: "2020-01-01", to: "2020-12-31" })).toBe(366);
    expect(daysInRange({ from: "2020-03-27", to: "2020-03-26" })).toBe(0);
  });
});

describe("subtractRanges", () => {
  const target = { from: "2020-01-10", to: "2020-01-20" };

  it("returns the whole target when nothing is covered", () => {
    expect(subtractRanges(target, [])).toEqual([target]);
  });

  it("returns nothing when the target is covered, even by several touching ranges", () => {
    expect(
      subtractRanges(target, [
        { from: "2020-01-15", to: "2020-01-25" },
        { from: "2020-01-01", to: "2020-01-14" },
      ]),
    ).toEqual([]);
  });

  it("returns the gaps before, between and after the covered ranges", () => {
    expect(
      subtractRanges(target, [
        { from: "2020-01-12", to: "2020-01-13" },
        { from: "2020-01-13", to: "2020-01-16" },
        { from: "2020-01-19", to: "2020-01-19" },
      ]),
    ).toEqual([
      { from: "2020-01-10", to: "2020-01-11" },
      { from: "2020-01-17", to: "2020-01-18" },
      { from: "2020-01-20", to: "2020-01-20" },
    ]);
  });

  it("ignores ranges outside the target and an inverted target", () => {
    expect(subtractRanges(target, [{ from: "2019-01-01", to: "2020-01-09" }, { from: "2020-01-21", to: "2020-02-01" }])).toEqual([target]);
    expect(subtractRanges({ from: "2020-01-20", to: "2020-01-10" }, [])).toEqual([]);
  });
});
