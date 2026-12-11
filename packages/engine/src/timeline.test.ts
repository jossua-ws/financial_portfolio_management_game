import { describe, expect, it } from "vitest";
import { BOT_PROFILE_IDS } from "./bot/profiles.ts";
import { createBotRun, stepBot } from "./bot/run.ts";
import { valuation } from "./portfolio.ts";
import { createSession } from "./session.ts";
import { mixedMarket } from "./testing/market.ts";
import { advance, makeScenario, place, play } from "./testing/scenario.ts";
import { exposureStats, positionEpisodes, positionTimeline } from "./timeline.ts";
import type { Valuation } from "./types.ts";

describe("positionEpisodes", () => {
  const scenario = makeScenario({ bars: { X: [100, 100, 110, 120, 120, 120, 120], Y: [50, 50, 50, 50, 50, 50, 50] } });

  it("has none for an account that never traded", () => {
    expect(positionEpisodes([])).toEqual([]);
    expect(positionEpisodes(createSession(scenario).account.fills)).toEqual([]);
  });

  it("tells one position from the next on the same instrument, and a position still held from one that is closed", () => {
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      place({ instrumentId: "Y", side: "buy", type: "market", qty: 5 }),
      advance(1),
      place({ instrumentId: "X", side: "buy", type: "market", qty: 2 }),
      advance(1),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 4 }),
      advance(1),
      // Sold out and bought again at the same open: two positions that meet on day 4.
      place({ instrumentId: "X", side: "sell", type: "market", qty: 8 }),
      place({ instrumentId: "X", side: "buy", type: "market", qty: 3 }),
      advance(2),
    ]);
    const { fills } = state.account;
    const episodes = positionEpisodes(fills);

    expect(episodes.map((episode) => [episode.instrumentId, episode.startDay, episode.endDay, episode.fills.map((fill) => [fill.day, fill.side, fill.qty])])).toEqual([
      ["X", 1, 4, [[1, "buy", 10], [2, "buy", 2], [3, "sell", 4], [4, "sell", 8]]],
      ["Y", 1, null, [[1, "buy", 5]]],
      ["X", 4, null, [[4, "buy", 3]]],
    ]);
    // Every fill belongs to exactly one position, and the fills are the books own.
    expect(episodes.flatMap((episode) => episode.fills)).toHaveLength(fills.length);
    for (const episode of episodes) for (const fill of episode.fills) expect(fills).toContain(fill);
  });

  it("closes every position of a bot whose books are flat, and leaves the others open", () => {
    for (const profile of BOT_PROFILE_IDS) {
      const market = mixedMarket(3);
      let run = createBotRun(market, profile);
      while (run.state.status === "active") run = stepBot(market, run).run;
      const stillHeld = positionEpisodes(run.state.account.fills).filter((episode) => episode.endDay === null);
      expect(stillHeld.map((episode) => episode.instrumentId).sort()).toEqual(Object.keys(run.state.account.positions).sort());
    }
  });
});

describe("positionTimeline", () => {
  const scenario = makeScenario({
    bars: { X: [100, 100, 110, 120, 120, 120], US: [10, 10, 10, null, 20, 20] },
    quoteCcy: { US: "USD" },
    fx: [1, 1, 1, 0.5, 0.5, 0.5],
  });

  it("rebuilds what was held at each close, valued at the last close and the day's FX rate", () => {
    const { state } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", qty: 10 }),
      place({ instrumentId: "US", side: "buy", type: "market", qty: 100 }),
      advance(2),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 4 }),
      advance(1),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 6 }),
      advance(2),
    ]);
    expect(positionTimeline(scenario, state)).toEqual([
      { day: 0, equityEur: 10_000, investedEur: 0, positions: [] },
      { day: 1, equityEur: 10_000, investedEur: 2_000, positions: [{ instrumentId: "X", qty: 10, valueEur: 1_000 }, { instrumentId: "US", qty: 100, valueEur: 1_000 }] },
      { day: 2, equityEur: 10_100, investedEur: 2_100, positions: [{ instrumentId: "X", qty: 10, valueEur: 1_100 }, { instrumentId: "US", qty: 100, valueEur: 1_000 }] },
      // 4 X sold at 120. US is closed: its last close, at the new FX rate.
      { day: 3, equityEur: 9_700, investedEur: 1_220, positions: [{ instrumentId: "X", qty: 6, valueEur: 720 }, { instrumentId: "US", qty: 100, valueEur: 500 }] },
      { day: 4, equityEur: 10_200, investedEur: 1_000, positions: [{ instrumentId: "US", qty: 100, valueEur: 1_000 }] },
      { day: 5, equityEur: 10_200, investedEur: 1_000, positions: [{ instrumentId: "US", qty: 100, valueEur: 1_000 }] },
    ]);
  });

  it("has a single point for a game that has not started", () => {
    expect(positionTimeline(scenario, createSession(scenario))).toEqual([{ day: 0, equityEur: 10_000, investedEur: 0, positions: [] }]);
  });

  it("agrees with the books on every day of a bot's game", () => {
    const market = mixedMarket(8);
    for (const id of BOT_PROFILE_IDS) {
      // The books as they stood at each close, kept while the game is played...
      const books: Valuation[] = [];
      let run = createBotRun(market, id);
      books.push(valuation(market, run.state.account, run.state.day));
      while (run.state.status === "active") {
        run = stepBot(market, run).run;
        books.push(valuation(market, run.state.account, run.state.day));
      }
      // ...against the timeline rebuilt afterwards from the final state alone: every point, not only the last.
      const timeline = positionTimeline(market, run.state);
      expect(timeline.map((point) => point.day)).toEqual(books.map((valued) => valued.day));
      expect(timeline).toHaveLength(market.days.length - market.startIndex + 1);
      let daysWithPositions = 0;
      for (const [index, point] of timeline.entries()) {
        const valued = books[index] as Valuation;
        expect(point.positions).toEqual(valued.positions.map(({ instrumentId, qty, valueEur }) => ({ instrumentId, qty, valueEur })));
        expect(point.investedEur).toBeCloseTo(valued.equityEur - valued.cashEur, 6);
        expect(point.equityEur).toBeCloseTo(valued.equityEur, 6);
        if (point.positions.length > 0) daysWithPositions++;
      }
      // A game with nothing held would agree for the wrong reason.
      expect(daysWithPositions).toBeGreaterThan(10);
    }
  });
});

describe("exposureStats", () => {
  it("measures the days invested and the average share of the equity in the market", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100, 100, 100] } });
    const { state } = play(scenario, [
      advance(1),
      place({ instrumentId: "X", side: "buy", type: "market", qty: 50 }),
      advance(2),
      place({ instrumentId: "X", side: "sell", type: "market", qty: 50 }),
      advance(1),
    ]);
    // Days 1 to 4: nothing, 50 %, 50 %, nothing.
    expect(exposureStats(positionTimeline(scenario, state))).toEqual({ daysPlayed: 4, daysInvestedPct: 50, averageExposurePct: 25 });
  });

  it("is all zeros before the first day", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] } });
    expect(exposureStats(positionTimeline(scenario, createSession(scenario)))).toEqual({ daysPlayed: 0, daysInvestedPct: 0, averageExposurePct: 0 });
  });
});
