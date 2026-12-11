/**
 * Proof that the bot never looks ahead (docs/plan-v1.md, "Équité joueur/bot" and risk no. 1).
 *
 * For every day J of several scenarios, the bot is run on the scenario cut after J and on the full
 * scenario: everything it did up to J must be identical. Were a single decision to depend on a bar
 * or a fixing after its day, some J would tell the two runs apart.
 *
 * Two cuts are needed. A game ends on the last day of its calendar, so on the scenario cut at J the
 * bot can no longer decide on J itself: the plain cut proves the decisions of the days before J,
 * taken with bar J still in sight. The second cut adds one day on which every market is closed, which
 * carries no information but keeps the game alive: the bot then decides on J seeing nothing after J.
 * That is the cut that would catch a bot peeking at tomorrow's bar.
 */
import { describe, expect, it } from "vitest";
import { lastDayIndex } from "../calendar.ts";
import { makeMarket, mixedMarket, truncateScenario, withClosedDay } from "../testing/market.ts";
import type { Scenario } from "../types.ts";
import { BOT_PROFILES, BOT_PROFILE_IDS } from "./profiles.ts";
import type { BotRun } from "./run.ts";
import { decideBot, runBot } from "./run.ts";

const scenarios: { name: string; scenario: Scenario }[] = [
  { name: "mixed market, seed 5", scenario: mixedMarket(5, { played: 45 }) },
  { name: "mixed market, seed 6", scenario: mixedMarket(6, { played: 45 }) },
  { name: "mixed market, seed 7", scenario: mixedMarket(7, { played: 45 }) },
  {
    name: "a crash then a rebound on one instrument",
    scenario: makeMarket({
      seed: 21,
      days: 150,
      startIndex: 100,
      instruments: [
        {
          id: "SOLO",
          quoteCcy: "USD",
          segments: [
            { bars: 105, drift: 0.004, noise: 0.012 },
            { bars: 10, drift: -0.035, noise: 0.03 },
            { bars: 35, drift: 0.012, noise: 0.02 },
          ],
        },
      ],
    }),
  },
];

/** Each test replays the game from its start for every day: allow for a busy machine. */
const SLOW = 30_000;

/** What the bot did up to and including its current day: the decisions of that day are taken too. */
function everythingUpTo(scenario: Scenario, profileId: (typeof BOT_PROFILE_IDS)[number], day: number): BotRun {
  return decideBot(scenario, runBot(scenario, profileId, day)).run;
}

describe("the scenarios of this proof", () => {
  /**
   * The trailing rule compares today's close with the closes the position has already seen: it is the
   * one rule that reads a stretch of bars chosen from the bot's own books. The proof only covers it if
   * the bots that trail do raise stops on these scenarios, and exits and purchases are needed just as much.
   */
  it.each(BOT_PROFILE_IDS)("make %s take every kind of decision its profile has", (profileId) => {
    const cards = scenarios.flatMap(({ scenario }) => runBot(scenario, profileId).cards);
    const count = (action: string): number => cards.filter((card) => card.action === action).length;
    expect(count("buy")).toBeGreaterThan(0);
    expect(count("sell") + count("stop_loss_hit") + count("take_profit_hit")).toBeGreaterThan(0);
    const raised = cards.filter((card) => card.action === "move_stop" && card.reasons.some((reason) => reason.rule === "trailing_stop")).length;
    if (BOT_PROFILES[profileId].trailingStop) expect(raised).toBeGreaterThan(0);
    else expect(raised).toBe(0);
  });
});

describe.each(scenarios)("no look-ahead: $name", ({ scenario }) => {
  const last = lastDayIndex(scenario);

  it.each(BOT_PROFILE_IDS)("%s decides the same on the scenario cut at J and on the full one, for every J", (profileId) => {
    let commandsSeen = 0;
    for (let day = scenario.startIndex - 1; day < last; day++) {
      // Nothing after `day` exists; the closed day only keeps the game going so that `day` can be decided.
      const blind = everythingUpTo(withClosedDay(truncateScenario(scenario, day)), profileId, day);
      const sighted = everythingUpTo(scenario, profileId, day);
      expect(blind.state.day).toBe(day);
      expect(blind.decidedDay).toBe(day);
      expect(blind.commands).toEqual(sighted.commands);
      expect(blind.cards).toEqual(sighted.cards);
      expect(blind.refused).toEqual(sighted.refused);
      expect(blind.state).toEqual(sighted.state);
      commandsSeen = Math.max(commandsSeen, sighted.commands.length);
    }
    // A bot that never trades would pass for the wrong reason.
    expect(commandsSeen).toBeGreaterThan(0);
  }, SLOW);

  it.each(BOT_PROFILE_IDS)("%s plays the same game up to J on the scenario that ends on J, for every J", (profileId) => {
    for (let day = scenario.startIndex; day <= last; day++) {
      const cut = runBot(truncateScenario(scenario, day), profileId);
      const full = runBot(scenario, profileId, day);
      expect(cut.state.day).toBe(day);
      expect(cut.commands).toEqual(full.commands);
      expect(cut.cards).toEqual(full.cards);
      expect(cut.state.equityByDay).toEqual(full.state.equityByDay);
      expect(cut.state.account.fills).toEqual(full.state.account.fills);
    }
  }, SLOW);

  it.each(BOT_PROFILE_IDS)("%s never rewrites the past: each run to J is the beginning of the run to the end", (profileId) => {
    const whole = runBot(scenario, profileId);
    for (let day = scenario.startIndex - 1; day <= last; day += 3) {
      const partial = runBot(scenario, profileId, day);
      expect(whole.commands.filter((record) => record.day < day)).toEqual(partial.commands);
      expect(whole.cards.filter((card) => card.day <= day && !(card.kind === "decision" && card.day === day))).toEqual(partial.cards);
      expect(whole.state.equityByDay.slice(0, partial.state.equityByDay.length)).toEqual(partial.state.equityByDay);
    }
  }, SLOW);
});
