import { describe, expect, it } from "vitest";
import type { UniverseResponse } from "@portfolio-game/protocol";
import { addMonths, checkCustomGame, checkStake, defaultStake, isPlayable, latestStart, periodEnd } from "./newGame.ts";

const universe: UniverseResponse = {
  instruments: [
    { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR", playableFrom: "2005-01-03" },
    { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD", playableFrom: "2005-01-03" },
    { id: "SOLUSDT", name: "Solana", assetClass: "crypto", quoteCcy: "USD", playableFrom: "2021-04-20" },
    ...["A", "B", "C", "D", "E"].map((id) => ({ id, name: `Action ${id}`, assetClass: "stock_fr" as const, quoteCcy: "EUR" as const, playableFrom: "2005-01-03" })),
  ],
  earliestStart: "2005-01-03",
  latestEnd: "2026-11-30",
};

describe("the period of a custom game", () => {
  it("adds months on the calendar, falling back on the end of a shorter month", () => {
    expect(addMonths("2020-01-02", 6)).toBe("2020-07-02");
    expect(addMonths("2020-01-31", 1)).toBe("2020-02-29");
    expect(addMonths("2019-12-15", 3)).toBe("2020-03-15");
    expect(addMonths("2020-03-31", -1)).toBe("2020-02-29");
  });

  it("ends on the eve of the same day, N months later", () => {
    expect(periodEnd("2020-01-02", 6)).toBe("2020-07-01");
    expect(periodEnd("2019-06-03", 3)).toBe("2019-09-02");
    expect(periodEnd("2023-01-01", 12)).toBe("2023-12-31");
  });

  it("finds the latest start whose period still ends on known prices", () => {
    for (const months of [1, 3, 6, 12]) {
      const start = latestStart("2026-11-30", months);
      expect(periodEnd(start, months) <= "2026-11-30").toBe(true);
      // One day later would end too late.
      const next = new Date(`${start}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      expect(periodEnd(next.toISOString().slice(0, 10), months) > "2026-11-30").toBe(true);
    }
    expect(latestStart("2026-11-30", 1)).toBe("2026-11-01");
  });

  it("does not stop short of the latest start when the period ends in a short month", () => {
    // A month before 29 February is 29 January, but the 30th and the 31st also end on 28 February.
    expect(periodEnd("2024-01-31", 1)).toBe("2024-02-28");
    expect(latestStart("2024-02-28", 1)).toBe("2024-01-31");
    expect(latestStart("2023-02-27", 1)).toBe("2023-01-31");
    expect(latestStart("2024-04-29", 3)).toBe("2024-01-31");
    // Whatever the end and the duration: the start found fits, and the next day does not.
    for (const end of ["2024-02-28", "2024-02-29", "2023-02-27", "2023-02-28", "2024-04-29", "2024-06-29", "2025-11-29", "2026-11-30"]) {
      for (const months of [1, 3, 6, 12]) {
        const start = latestStart(end, months);
        const next = new Date(`${start}T00:00:00Z`);
        next.setUTCDate(next.getUTCDate() + 1);
        expect(periodEnd(start, months) <= end, `${end}, ${months} months`).toBe(true);
        expect(periodEnd(next.toISOString().slice(0, 10), months) > end, `${end}, ${months} months`).toBe(true);
      }
    }
  });
});

describe("assets by date", () => {
  it("lets an asset be played from the date its history covers the warm-up", () => {
    expect(isPlayable({ playableFrom: "2021-04-20" }, "2021-04-19")).toBe(false);
    expect(isPlayable({ playableFrom: "2021-04-20" }, "2021-04-20")).toBe(true);
    expect(isPlayable({ playableFrom: "2005-01-03" }, "2020-01-02")).toBe(true);
  });
});

describe("the stake", () => {
  it("defaults to 10 000 € or the whole balance when it is smaller", () => {
    expect(defaultStake(25_000)).toBe(10_000);
    expect(defaultStake(4_321.5)).toBe(4_321.5);
    expect(defaultStake(null)).toBe(10_000);
  });

  it("is at least 100 € and at most the balance, with the French money rule", () => {
    expect(checkStake("1 500,50", 5_000)).toEqual({ ok: true, stakeEur: 1500.5 });
    expect(checkStake("99", 5_000)).toMatchObject({ ok: false });
    expect(checkStake("6000", 5_000)).toMatchObject({ ok: false });
    expect(checkStake("1.500", 5_000)).toMatchObject({ ok: false });
    expect(checkStake("6000", null)).toEqual({ ok: true, stakeEur: 6000 });
  });
});

describe("the custom game form", () => {
  const form = { start: "2020-01-02", months: 6 as const, instrumentIds: ["MC.PA", "AAPL"], stake: "1000", opponent: "prudent" as const };

  it("builds the request and the period when everything is right", () => {
    const check = checkCustomGame(form, universe, 5_000);
    expect(check.errors).toEqual({});
    expect(check.end).toBe("2020-07-01");
    expect(check.body).toEqual({ kind: "custom", start: "2020-01-02", months: 6, instrumentIds: ["MC.PA", "AAPL"], stakeEur: 1000, opponent: "prudent" });
    // Playing alone is said, not left out.
    expect(checkCustomGame({ ...form, opponent: "none" }, universe, 5_000).body?.opponent).toBe("none");
  });

  it("keeps the start date inside what the prices cover for the chosen duration", () => {
    expect(checkCustomGame({ ...form, start: "" }, universe, 5_000).errors.start).toContain("Choisis la date");
    expect(checkCustomGame({ ...form, start: "2004-12-31" }, universe, 5_000).errors.start).toContain("3 janv. 2005");
    const late = checkCustomGame({ ...form, start: "2026-09-01", months: 6 }, universe, 5_000);
    expect(late.body).toBeNull();
    expect(late.errors.start).toContain("au plus tard");
    expect(late.maxStart).toBe(latestStart("2026-11-30", 6));
    // The same date is fine for a one-month game.
    expect(checkCustomGame({ ...form, start: "2026-09-01", months: 1 }, universe, 5_000).errors.start).toBeUndefined();
  });

  it("asks for one to six assets, all playable at the chosen date", () => {
    expect(checkCustomGame({ ...form, instrumentIds: [] }, universe, 5_000).errors.instruments).toContain("au moins un");
    const seven = ["MC.PA", "AAPL", "A", "B", "C", "D", "E"];
    expect(checkCustomGame({ ...form, instrumentIds: seven }, universe, 5_000).errors.instruments).toContain("6 actifs au maximum");
    const early = checkCustomGame({ ...form, instrumentIds: ["MC.PA", "SOLUSDT"] }, universe, 5_000);
    expect(early.body).toBeNull();
    expect(early.errors.instruments).toContain("Solana");
    expect(checkCustomGame({ ...form, start: "2022-01-03", instrumentIds: ["MC.PA", "SOLUSDT"] }, universe, 5_000).body).not.toBeNull();
  });

  it("reports the stake with the others", () => {
    expect(checkCustomGame({ ...form, stake: "50" }, universe, 5_000).errors.stake).toContain("minimale");
    expect(checkCustomGame({ ...form, stake: "9000" }, universe, 5_000).errors.stake).toContain("porte-monnaie");
  });
});
