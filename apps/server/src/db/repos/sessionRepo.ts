import type { BotProfile, SessionStatus } from "@portfolio-game/engine";
import type { InstrumentView } from "@portfolio-game/protocol";
import type { Db } from "../db.ts";
import { parseStoredProfile, parseStoredProfileId } from "./storedProfile.ts";

/** The kinds of game. A demonstration is not one: it lives in its own table (see demoRepo.ts). */
export type GameKind = "preset" | "custom" | "quick";

/** A session without its scenario and its state: enough to list games and to route a command. */
export interface SessionRecord {
  id: string;
  kind: GameKind;
  /** Null for a custom or a quick game. */
  presetId: string | null;
  title: string;
  /** First and last day of the period, ISO. Public: the player knows them from the start. */
  start: string;
  end: string;
  /** The instruments of the game, as the client sees them. */
  instruments: InstrumentView[];
  status: SessionStatus;
  stakeEur: number;
  /** Index of the first playable day in the scenario calendar. */
  startIndex: number;
  /** Length of the scenario calendar, warm-up history included. */
  dayCount: number;
  /** Index of the current day: the last one the player may see. */
  day: number;
  /** Equity at the close of the current day. */
  equityEur: number;
  /**
   * The bot that plays the same period beside the player, with the parameters it had when the game
   * was created; null for a game played alone.
   */
  opponent: BotProfile | null;
  /**
   * The id of the stored profile, read even when its parameters are no longer a profile (`opponent`
   * is then null); null for a game played alone. A finished game names its opponent by it: the bot's
   * play was frozen with the result and is never computed again, so its parameters need not be read.
   */
  opponentId: BotProfile["id"] | null;
  /** The opponent's return over the days played, in percent: set when the game ends, null before and without opponent. */
  opponentReturnPct: number | null;
  createdAt: string;
  finishedAt: string | null;
}

export interface NewSession extends Omit<SessionRecord, "opponentId"> {
  scenarioJson: string;
  stateJson: string;
}

export interface SessionProgress {
  status: SessionStatus;
  day: number;
  equityEur: number;
  finishedAt: string | null;
  stateJson: string;
  /** Left as it is when absent. */
  opponentReturnPct?: number | null;
}

export interface SessionRepo {
  /** Writes the session and its frozen scenario. Two statements: call it inside a transaction. */
  insert(session: NewSession): void;
  find(id: string): SessionRecord | undefined;
  findActive(): SessionRecord | undefined;
  /** Most recent first. */
  list(): SessionRecord[];
  scenarioJson(id: string): string | undefined;
  stateJson(id: string): string | undefined;
  saveProgress(id: string, progress: SessionProgress): void;
  /**
   * Erases a game: its commands, its result, its analysis, its scenario and the session itself. The
   * lines of the wallet ledger are not touched. Several statements: call it inside a transaction.
   */
  delete(id: string): void;
}

const RECORD_COLUMNS =
  "id, kind, preset_id, title, start_date, end_date, instruments_json, status, stake_eur, start_index, day_count, day, equity_eur, created_at, finished_at, opponent_json, opponent_return_pct";

function toKind(value: unknown): GameKind {
  return value === "custom" || value === "quick" ? value : "preset";
}

function toRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    kind: toKind(row.kind),
    presetId: row.preset_id === null ? null : String(row.preset_id),
    title: String(row.title),
    start: String(row.start_date),
    end: String(row.end_date),
    // Written by `insert` below, or copied from a scenario by the migration that added the column.
    instruments: JSON.parse(String(row.instruments_json)) as InstrumentView[],
    status: row.status === "finished" ? "finished" : "active",
    stakeEur: Number(row.stake_eur),
    startIndex: Number(row.start_index),
    dayCount: Number(row.day_count),
    day: Number(row.day),
    equityEur: Number(row.equity_eur),
    // A profile that cannot be read back plays no more: a game in progress goes on alone. A finished
    // game still names the bot it was played against (see `sessionSummary`).
    opponent: parseStoredProfile(row.opponent_json),
    opponentId: parseStoredProfileId(row.opponent_json),
    opponentReturnPct: typeof row.opponent_return_pct === "number" ? row.opponent_return_pct : null,
    createdAt: String(row.created_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

export function createSessionRepo(db: Db): SessionRepo {
  const insert = db.prepare(
    `INSERT INTO sessions (${RECORD_COLUMNS}, state_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  const insertScenario = db.prepare("INSERT INTO session_scenarios (session_id, scenario_json) VALUES (?, ?)");
  const selectOne = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions WHERE id = ?`);
  const selectActive = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions WHERE status = 'active'`);
  const selectAll = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions ORDER BY created_at DESC, rowid DESC`);
  const selectScenario = db.prepare("SELECT scenario_json FROM session_scenarios WHERE session_id = ?");
  const selectState = db.prepare("SELECT state_json FROM sessions WHERE id = ?");
  const update = db.prepare(
    "UPDATE sessions SET status = ?, day = ?, equity_eur = ?, finished_at = ?, state_json = ? WHERE id = ?",
  );
  const updateOpponentReturn = db.prepare("UPDATE sessions SET opponent_return_pct = ? WHERE id = ?");
  // Children first: each of these tables references `sessions`.
  const deleteCommands = db.prepare("DELETE FROM commands WHERE session_id = ?");
  const deleteResult = db.prepare("DELETE FROM results WHERE session_id = ?");
  const deleteDebrief = db.prepare("DELETE FROM debriefs WHERE session_id = ?");
  const deleteScenario = db.prepare("DELETE FROM session_scenarios WHERE session_id = ?");
  const deleteSession = db.prepare("DELETE FROM sessions WHERE id = ?");

  return {
    insert(session) {
      insert.run(
        session.id,
        session.kind,
        session.presetId,
        session.title,
        session.start,
        session.end,
        JSON.stringify(session.instruments),
        session.status,
        session.stakeEur,
        session.startIndex,
        session.dayCount,
        session.day,
        session.equityEur,
        session.createdAt,
        session.finishedAt,
        session.opponent === null ? null : JSON.stringify(session.opponent),
        session.opponentReturnPct,
        session.stateJson,
      );
      insertScenario.run(session.id, session.scenarioJson);
    },
    find(id) {
      const row = selectOne.get(id);
      return row ? toRecord(row) : undefined;
    },
    findActive() {
      const row = selectActive.get();
      return row ? toRecord(row) : undefined;
    },
    list() {
      return selectAll.all().map(toRecord);
    },
    scenarioJson(id) {
      const row = selectScenario.get(id);
      return row ? String(row.scenario_json) : undefined;
    },
    stateJson(id) {
      const row = selectState.get(id);
      return row ? String(row.state_json) : undefined;
    },
    saveProgress(id, progress) {
      update.run(progress.status, progress.day, progress.equityEur, progress.finishedAt, progress.stateJson, id);
      if (progress.opponentReturnPct !== undefined) updateOpponentReturn.run(progress.opponentReturnPct, id);
    },
    delete(id) {
      deleteCommands.run(id);
      deleteResult.run(id);
      deleteDebrief.run(id);
      deleteScenario.run(id);
      deleteSession.run(id);
    },
  };
}
