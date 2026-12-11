import type { Db } from "../db.ts";

export type StoredDebriefState = "pending" | "done" | "failed";

/**
 * The analysis an AI wrote, or is writing, for one finished game, as the row holds it. Nothing here
 * is trusted further than its type: the service checks the provider, the failure code and the
 * content before any of it is sent.
 */
export interface DebriefRecord {
  sessionId: string;
  state: StoredDebriefState;
  provider: string;
  /** The model that was asked, then the one that answered. */
  model: string | null;
  /** The stored content, parsed from JSON; null unless the state is "done", or when it is not JSON. */
  content: unknown;
  /** Null unless the state is "failed". */
  failure: string | null;
  requestedAt: string;
  updatedAt: string;
}

/** How a request ended. */
export type DebriefOutcome = { state: "done"; model: string; contentJson: string } | { state: "failed"; failure: string };

export interface DebriefRepo {
  find(sessionId: string): DebriefRecord | undefined;
  /** Records that an analysis was asked for, in place of whatever was stored for that game. */
  begin(sessionId: string, request: { provider: string; model: string | null; at: string }): void;
  /**
   * Stores how a pending request ended. Returns false, and changes nothing, when no request is
   * pending for that game any more: the game was erased in the meantime.
   */
  complete(sessionId: string, outcome: DebriefOutcome, at: string): boolean;
  /**
   * Turns every pending request into a failure, and returns how many there were. For the start of
   * the server: a request that was pending when the previous process stopped will never be answered.
   */
  failPending(failure: string, at: string): number;
}

function parseJson(text: unknown): unknown {
  if (typeof text !== "string") return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function toState(value: unknown): StoredDebriefState {
  return value === "done" || value === "failed" ? value : "pending";
}

export function createDebriefRepo(db: Db): DebriefRepo {
  const selectOne = db.prepare(
    "SELECT session_id, state, provider, model, content_json, failure, requested_at, updated_at FROM debriefs WHERE session_id = ?",
  );
  const upsertPending = db.prepare(
    `INSERT INTO debriefs (session_id, state, provider, model, content_json, failure, requested_at, updated_at)
     VALUES (?, 'pending', ?, ?, NULL, NULL, ?, ?)
     ON CONFLICT (session_id) DO UPDATE SET
       state = 'pending', provider = excluded.provider, model = excluded.model, content_json = NULL, failure = NULL,
       requested_at = excluded.requested_at, updated_at = excluded.updated_at`,
  );
  const setDone = db.prepare(
    "UPDATE debriefs SET state = 'done', model = ?, content_json = ?, failure = NULL, updated_at = ? WHERE session_id = ? AND state = 'pending'",
  );
  const setFailed = db.prepare(
    "UPDATE debriefs SET state = 'failed', content_json = NULL, failure = ?, updated_at = ? WHERE session_id = ? AND state = 'pending'",
  );
  const failAllPending = db.prepare("UPDATE debriefs SET state = 'failed', content_json = NULL, failure = ?, updated_at = ? WHERE state = 'pending'");

  return {
    find(sessionId) {
      const row = selectOne.get(sessionId);
      if (!row) return undefined;
      return {
        sessionId: String(row.session_id),
        state: toState(row.state),
        provider: String(row.provider),
        model: row.model === null ? null : String(row.model),
        content: parseJson(row.content_json),
        failure: row.failure === null ? null : String(row.failure),
        requestedAt: String(row.requested_at),
        updatedAt: String(row.updated_at),
      };
    },
    begin(sessionId, { provider, model, at }) {
      upsertPending.run(sessionId, provider, model, at, at);
    },
    complete(sessionId, outcome, at) {
      const written =
        outcome.state === "done"
          ? setDone.run(outcome.model, outcome.contentJson, at, sessionId)
          : setFailed.run(outcome.failure, at, sessionId);
      return Number(written.changes) > 0;
    },
    failPending(failure, at) {
      return Number(failAllPending.run(failure, at).changes);
    },
  };
}
