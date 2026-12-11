/**
 * The bot's play, beside a game or in a demonstration, kept in memory between two commands.
 *
 * A run is a deterministic function of the scenario and of the profile (engine, bot/run.ts): it is
 * never stored. After a restart, or whenever the run kept here is not the one asked for, it is
 * simply played again from the first day, and comes out identical.
 *
 * Nothing here decides what may be shown of a run: see views.ts.
 */
import type { BotProfile, BotRun, Scenario } from "@portfolio-game/engine";
import { createBotRun, stepBot } from "@portfolio-game/engine";

/** Runs kept at once: the game in progress, the demonstration, and the last results read. */
const DEFAULT_CAPACITY = 4;

export interface BotRuns {
  /**
   * The run of `profile` on `scenario`, brought to `day` (or to the last day of the scenario when
   * `day` is beyond it). It has seen nothing after `day`. `key` names the game or the demonstration
   * the run belongs to: the same key always goes with the same scenario and the same profile.
   */
  reach(key: string, scenario: Scenario, profile: BotProfile, day: number): BotRun;
  /** Keeps a run the caller stepped itself, in place of the one kept for that key. */
  keep(key: string, run: BotRun): void;
  forget(key: string): void;
  clear(): void;
}

export function createBotRuns(capacity: number = DEFAULT_CAPACITY): BotRuns {
  // A Map iterates in insertion order: the first key is the one kept for the longest.
  const runs = new Map<string, BotRun>();

  function keep(key: string, run: BotRun): void {
    runs.delete(key);
    runs.set(key, run);
    for (const oldest of runs.keys()) {
      if (runs.size <= capacity) break;
      runs.delete(oldest);
    }
  }

  return {
    keep,
    reach(key, scenario, profile, day) {
      const kept = runs.get(key);
      // A run that is already past the day asked for cannot be walked back: it is played again.
      let run = kept && kept.state.day <= day ? kept : createBotRun(scenario, profile);
      while (run.state.status === "active" && run.state.day < day) run = stepBot(scenario, run).run;
      keep(key, run);
      return run;
    },
    forget(key) {
      runs.delete(key);
    },
    clear() {
      runs.clear();
    },
  };
}
