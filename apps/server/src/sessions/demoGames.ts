/**
 * The commented demonstration: the bot plays one of the periods of the catalogue (demos.ts) and the
 * player watches. Over the WebSocket only the clock moves.
 *
 * What is stored is the frozen scenario, the bot's parameters and the day reached. The bot's books
 * and its cards on that day are recomputed (they are a deterministic function of the three), so a
 * reload or a restart shows exactly what was on screen. The ids of the last commands applied are
 * stored beside them, so that a command sent twice moves the clock once.
 *
 * The day shown is always a day "after the close": the bars up to it are visible, the bot has taken
 * its decisions on them and placed its orders, and none of them has been executed yet. This is what
 * lets the clock stop on a card before anything else happens.
 *
 * Life of a demonstration:
 * - it starts on the last day of the warm-up history, where the bot takes its first decisions;
 * - it ends when the clock reaches the last day of the period, or when the player sends `finish`.
 *   Ended, it can still be opened and read; it takes no further command;
 * - there is one at a time: starting a demonstration deletes the previous one, in progress or not.
 *   It is also deleted by DELETE /api/sessions/:id and by the reset of the settings page.
 * Nothing else cleans it up, and nothing needs to: it holds no money and locks nothing.
 */
import { randomUUID } from "node:crypto";
import type { BotProfile, BotRun, Scenario, SessionEvent } from "@portfolio-game/engine";
import { applyCommand, createSession, decideBot, stepBot } from "@portfolio-game/engine";
import type { ServerMessage, SessionSummary, SessionView } from "@portfolio-game/protocol";
import type { Db } from "../db/db.ts";
import { withTransaction } from "../db/db.ts";
import type { DemoRecord, DemoRepo } from "../db/repos/demoRepo.ts";
import type { BotRuns } from "./botRuns.ts";
import type { DemoPeriod } from "./demos.ts";
import { DEMO_STAKE_EUR } from "./demos.ts";
import type { CommandMessage } from "./manager.ts";
import { protocolError } from "./protocolErrors.ts";
import type { DemoBooks } from "./views.ts";
import { demoSummary, demoTick, demoView } from "./views.ts";

export interface DemoGames {
  /**
   * Stores a new demonstration of `demo` played by `profile` on `scenario`, in place of the previous
   * one. Returns its id, and the ids of what it replaced.
   */
  start(demo: DemoPeriod, profile: BotProfile, scenario: Scenario): { sessionId: string; replaced: string[] };
  has(sessionId: string): boolean;
  /** Undefined when no demonstration has that id. */
  snapshot(sessionId: string): SessionView | undefined;
  summary(sessionId: string): SessionSummary | undefined;
  /** The answer to a command; an `unknown_session` error when no demonstration has that id. */
  execute(sessionId: string, message: CommandMessage): ServerMessage;
  /** Deletes a demonstration, whatever its status. Returns whether there was one. */
  discard(sessionId: string): boolean;
  /** Forgets what is kept in memory: for when the table was emptied from outside (the reset). */
  forgetAll(): void;
}

export interface DemoGamesDeps {
  db: Db;
  repo: DemoRepo;
  runs: BotRuns;
  now: () => Date;
}

/**
 * How many of the last commands applied a demonstration remembers, to answer one that is sent again
 * without applying it twice. A game keeps every command it applied; a demonstration keeps no journal,
 * only these ids, in its own row. A retry follows a lost answer or a reconnection: it is one of the
 * very last commands, sometimes after another one went through in between.
 */
export const DEMO_REMEMBERED_COMMANDS = 32;

/** The ids remembered once `cmdId` has been applied: the most recent ones, oldest first. */
function remembered(recent: readonly string[], cmdId: string): string[] {
  return [...recent, cmdId].slice(-DEMO_REMEMBERED_COMMANDS);
}

function watchOnly(cmdId: string): ServerMessage {
  return protocolError("invalid_message", cmdId, "Dans une démonstration, c'est le bot qui joue : tu ne peux pas passer d'ordre.");
}

export function createDemoGames({ db, repo, runs, now }: DemoGamesDeps): DemoGames {
  // A scenario never changes once stored: the one of the current demonstration is kept parsed.
  let parsed: { sessionId: string; scenario: Scenario } | undefined;

  function scenarioOf(sessionId: string): Scenario {
    if (parsed?.sessionId === sessionId) return parsed.scenario;
    const json = repo.scenarioJson(sessionId);
    if (json === undefined) throw new Error(`Demo ${sessionId} has no scenario`);
    const scenario = JSON.parse(json) as Scenario;
    parsed = { sessionId, scenario };
    return scenario;
  }

  /** The bot's run on the day the demonstration shows, its decisions of that day taken. */
  function runOf(record: DemoRecord, scenario: Scenario): BotRun {
    const run = decideBot(scenario, runs.reach(record.id, scenario, record.profile, record.day)).run;
    runs.keep(record.id, run);
    return run;
  }

  /** What is shown of a run: as it is, or closed when the player ended the demonstration before its last day. */
  function booksOf(record: DemoRecord, scenario: Scenario, run: BotRun): DemoBooks {
    if (record.status === "finished" && run.state.status === "active") {
      return { state: applyCommand(scenario, run.state, { type: "finish" }).state, cards: run.cards };
    }
    return { state: run.state, cards: run.cards };
  }

  function forget(sessionId: string): void {
    runs.forget(sessionId);
    if (parsed?.sessionId === sessionId) parsed = undefined;
  }

  return {
    start(demo, profile, scenario) {
      const sessionId = randomUUID();
      const state = createSession(scenario);
      const replaced = withTransaction(db, () => {
        const previous = repo.ids();
        repo.replace({
          id: sessionId,
          demoId: demo.id,
          title: demo.title,
          profile,
          stakeEur: DEMO_STAKE_EUR,
          status: state.status,
          day: state.day,
          recentCmdIds: [],
          createdAt: now().toISOString(),
          scenarioJson: JSON.stringify(scenario),
        });
        return previous;
      });
      for (const id of replaced) forget(id);
      parsed = { sessionId, scenario };
      return { sessionId, replaced };
    },

    has(sessionId) {
      return repo.find(sessionId) !== undefined;
    },

    snapshot(sessionId) {
      const record = repo.find(sessionId);
      if (!record) return undefined;
      const scenario = scenarioOf(sessionId);
      return demoView(record, scenario, booksOf(record, scenario, runOf(record, scenario)));
    },

    summary(sessionId) {
      const record = repo.find(sessionId);
      if (!record) return undefined;
      const scenario = scenarioOf(sessionId);
      return demoSummary(record, scenario, booksOf(record, scenario, runOf(record, scenario)).state);
    },

    execute(sessionId, message) {
      const { cmdId } = message;
      return withTransaction(db, () => {
        const record = repo.find(sessionId);
        if (!record) return protocolError("unknown_session", cmdId);
        const scenario = scenarioOf(sessionId);
        let run = runOf(record, scenario);
        const before = booksOf(record, scenario, run);

        // A retry of a command already applied (a lost answer, a reconnection), even when another one
        // was applied since: the client gets the truth as it stands, and the clock does not move twice.
        if (record.recentCmdIds.includes(cmdId)) return { t: "snapshot", view: demoView(record, scenario, before) };
        if (message.t === "place" || message.t === "cancel") return watchOnly(cmdId);
        if (before.state.status === "finished") return protocolError("session_finished", cmdId);
        const recentCmdIds = remembered(record.recentCmdIds, cmdId);

        if (message.t === "finish") {
          const closed = applyCommand(scenario, run.state, { type: "finish" });
          repo.saveProgress(sessionId, { status: "finished", day: run.state.day, recentCmdIds });
          return demoTick(cmdId, scenario, before, { state: closed.state, cards: run.cards }, closed.events, false);
        }

        // One day at a time: the orders of the day before are executed, then the bot decides on the
        // new close. The clock stops on the first day that brings a card worth reading.
        const events: SessionEvent[] = [];
        let pause = false;
        for (let step = 0; step < message.days && run.state.status === "active" && !pause; step++) {
          const moved = stepBot(scenario, run);
          const decided = decideBot(scenario, moved.run);
          run = decided.run;
          events.push(...moved.events, ...decided.events);
          pause = [...moved.cards, ...decided.cards].some((card) => card.importance === "major");
        }
        runs.keep(sessionId, run);
        repo.saveProgress(sessionId, { status: run.state.status, day: run.state.day, recentCmdIds });
        return demoTick(cmdId, scenario, before, { state: run.state, cards: run.cards }, events, pause);
      });
    },

    discard(sessionId) {
      const deleted = repo.delete(sessionId);
      if (deleted) forget(sessionId);
      return deleted;
    },

    forgetAll() {
      parsed = undefined;
    },
  };
}
