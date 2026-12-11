import { describe, expect, it } from "vitest";
import { addMonths, formatFrenchDate, formatPeriod, latestStart, periodEnd } from "./period.ts";

describe("addMonths", () => {
  it.each([
    ["2015-03-03", 6, "2015-09-03"],
    ["2020-01-02", 1, "2020-02-02"],
    ["2019-12-15", 3, "2020-03-15"],
    ["2023-01-01", 12, "2024-01-01"],
    ["2020-11-30", 3, "2021-02-28"],
    ["2020-03-31", -1, "2020-02-29"],
    ["2026-06-08", -6, "2025-12-08"],
  ])("%s plus %i months is %s", (date, months, expected) => {
    expect(addMonths(date, months)).toBe(expected);
  });

  it("falls back on the last day of a month that is too short", () => {
    expect(addMonths("2019-01-31", 1)).toBe("2019-02-28");
    expect(addMonths("2020-01-31", 1)).toBe("2020-02-29");
    expect(addMonths("2021-08-31", 1)).toBe("2021-09-30");
    expect(addMonths("2021-05-31", 6)).toBe("2021-11-30");
  });
});

describe("periodEnd", () => {
  it.each([
    ["2015-03-03", 6, "2015-09-02"],
    ["2020-01-02", 6, "2020-07-01"],
    ["2019-06-03", 3, "2019-09-02"],
    ["2023-01-01", 12, "2023-12-31"],
    ["2021-02-01", 1, "2021-02-28"],
    ["2020-02-01", 1, "2020-02-29"],
    ["2019-01-31", 1, "2019-02-27"],
    ["2024-03-01", 12, "2025-02-28"],
  ])("a game starting on %s for %i months ends on %s, the eve of the same day", (start, months, expected) => {
    expect(periodEnd(start, months)).toBe(expected);
  });

  it("never lasts less than 28 days", () => {
    for (let day = 0; day < 800; day++) {
      const start = new Date(Date.UTC(2019, 0, 1 + day)).toISOString().slice(0, 10);
      const length = (Date.parse(periodEnd(start, 1)) - Date.parse(start)) / 86_400_000 + 1;
      expect(length).toBeGreaterThanOrEqual(28);
      expect(length).toBeLessThanOrEqual(31);
    }
  });
});

describe("latestStart", () => {
  it.each([1, 3, 6, 12])("is the last start whose %i months still end on known prices", (months) => {
    for (const latestEnd of ["2026-12-07", "2026-11-30", "2024-02-29", "2023-03-30", "2010-03-09"]) {
      const start = latestStart(latestEnd, months);
      expect(periodEnd(start, months) <= latestEnd).toBe(true);
      const nextDay = new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10);
      expect(periodEnd(nextDay, months) > latestEnd).toBe(true);
    }
  });

  it("gives the day after the same day, months earlier, in the plain case", () => {
    expect(latestStart("2026-12-07", 6)).toBe("2026-06-08");
    expect(latestStart("2026-12-07", 12)).toBe("2025-12-08");
  });

  it("does not stop short at the end of a month: several starts can end on the same day", () => {
    // The 29th, the 30th and the 31st of January 2024 all end their month on 28 February.
    for (const start of ["2024-01-29", "2024-01-30", "2024-01-31"]) expect(periodEnd(start, 1)).toBe("2024-02-28");
    expect(periodEnd("2024-02-01", 1)).toBe("2024-02-29");
    expect(latestStart("2024-02-28", 1)).toBe("2024-01-31");
    // The same in a year that is not a leap year, and over longer periods.
    expect(latestStart("2023-02-27", 1)).toBe("2023-01-31");
    expect(latestStart("2023-02-27", 3)).toBe("2022-11-30");
    expect(latestStart("2023-02-27", 12)).toBe("2022-02-28");
    expect(latestStart("2024-04-29", 1)).toBe("2024-03-31");
    expect(latestStart("2024-06-29", 6)).toBe("2023-12-31");
  });

  it("is exact on every day of four years: the start it gives fits, and the next day does not", () => {
    for (let latestEnd = "2023-01-01"; latestEnd <= "2026-12-31"; latestEnd = new Date(Date.parse(latestEnd) + 86_400_000).toISOString().slice(0, 10)) {
      for (const months of [1, 3, 6, 12]) {
        const start = latestStart(latestEnd, months);
        const nextDay = new Date(Date.parse(start) + 86_400_000).toISOString().slice(0, 10);
        if (periodEnd(start, months) > latestEnd || periodEnd(nextDay, months) <= latestEnd) {
          throw new Error(`latestStart(${latestEnd}, ${months}) gave ${start}`);
        }
      }
    }
  });
});

describe("dates written for the player", () => {
  it("writes a date the way the interface does", () => {
    expect(formatFrenchDate("2015-03-03")).toBe("3 mars 2015");
    expect(formatFrenchDate("2015-09-02")).toBe("2 sept. 2015");
    expect(formatFrenchDate("2020-01-01")).toBe("1 janv. 2020");
    expect(formatFrenchDate("2008-08-25")).toBe("25 août 2008");
    expect(formatFrenchDate("2026-12-07")).toBe("7 déc. 2026");
  });

  it("writes a period with an en dash", () => {
    expect(formatPeriod("2015-03-03", "2015-09-02")).toBe("3 mars 2015 – 2 sept. 2015");
  });
});
