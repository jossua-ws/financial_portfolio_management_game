import type { SessionStatus } from "@portfolio-game/engine";
import type { Db } from "../db.ts";

/** A session without its scenario and its state: enough to list games and to route a command. */
export interface SessionRecord {
  id: string;
  presetId: string;
  title: string;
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
  createdAt: string;
  finishedAt: string | null;
}

export interface NewSession extends SessionRecord {
  scenarioJson: string;
  stateJson: string;
}

export interface SessionProgress {
  status: SessionStatus;
  day: number;
  equityEur: number;
  finishedAt: string | null;
  stateJson: string;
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
}

const RECORD_COLUMNS = "id, preset_id, title, status, stake_eur, start_index, day_count, day, equity_eur, created_at, finished_at";

function toRecord(row: Record<string, unknown>): SessionRecord {
  return {
    id: String(row.id),
    presetId: String(row.preset_id),
    title: String(row.title),
    status: row.status === "finished" ? "finished" : "active",
    stakeEur: Number(row.stake_eur),
    startIndex: Number(row.start_index),
    dayCount: Number(row.day_count),
    day: Number(row.day),
    equityEur: Number(row.equity_eur),
    createdAt: String(row.created_at),
    finishedAt: row.finished_at === null ? null : String(row.finished_at),
  };
}

export function createSessionRepo(db: Db): SessionRepo {
  const insert = db.prepare(`INSERT INTO sessions (${RECORD_COLUMNS}, state_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertScenario = db.prepare("INSERT INTO session_scenarios (session_id, scenario_json) VALUES (?, ?)");
  const selectOne = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions WHERE id = ?`);
  const selectActive = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions WHERE status = 'active'`);
  const selectAll = db.prepare(`SELECT ${RECORD_COLUMNS} FROM sessions ORDER BY created_at DESC, rowid DESC`);
  const selectScenario = db.prepare("SELECT scenario_json FROM session_scenarios WHERE session_id = ?");
  const selectState = db.prepare("SELECT state_json FROM sessions WHERE id = ?");
  const update = db.prepare(
    "UPDATE sessions SET status = ?, day = ?, equity_eur = ?, finished_at = ?, state_json = ? WHERE id = ?",
  );

  return {
    insert(session) {
      insert.run(
        session.id,
        session.presetId,
        session.title,
        session.status,
        session.stakeEur,
        session.startIndex,
        session.dayCount,
        session.day,
        session.equityEur,
        session.createdAt,
        session.finishedAt,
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
    },
  };
}
