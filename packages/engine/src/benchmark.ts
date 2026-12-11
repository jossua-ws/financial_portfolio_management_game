/**
 * Buy-and-hold: the yardstick a player's or a bot's result is compared with.
 *
 * The stake is split equally across the scenario's instruments, bought at the first opportunity and
 * never touched again. It goes through the same reducer as everyone else, so it pays the same fees
 * and fills by the same rules: each purchase is a market order placed before the first day, filled
 * at that instrument's first open of the game.
 */
import { lastDayIndex } from "./calendar.ts";
import { applyCommand, createSession } from "./session.ts";
import type { Scenario, SessionState } from "./types.ts";

/**
 * Plays buy-and-hold until `untilDay` (default: the last day, game finished) and returns its
 * SessionState, so `computeMetrics` and `state.equityByDay` apply to it as to any game.
 * The result only depends on the bars and fixings of index <= `untilDay`.
 */
export function runBuyAndHold(scenario: Scenario, untilDay: number = lastDayIndex(scenario)): SessionState {
  let state = createSession(scenario);
  const count = scenario.instruments.length;
  if (count > 0) {
    const amountEur = scenario.startingCashEur / count;
    for (const instrument of scenario.instruments) {
      // A share too small to buy anything is refused by the reducer: that slice simply stays in cash.
      state = applyCommand(scenario, state, {
        type: "place",
        order: { instrumentId: instrument.id, side: "buy", type: "market", amountEur },
      }).state;
    }
  }
  const days = Math.min(untilDay, lastDayIndex(scenario)) - state.day;
  if (days >= 1) state = applyCommand(scenario, state, { type: "advance", days }).state;
  return state;
}
