import type { Command } from "@portfolio-game/engine";
import type { Db } from "../db.ts";

export interface AppliedCommand {
  sessionId: string;
  /** Client-generated id, unique within the session. */
  cmdId: string;
  command: Command;
  appliedAt: string;
}

export interface CommandRepo {
  /** Whether this command was already applied to the session. */
  has(sessionId: string, cmdId: string): boolean;
  /** Throws on a duplicate (session, cmdId): the unique key is the last line of defence. */
  insert(command: AppliedCommand): void;
}

export function createCommandRepo(db: Db): CommandRepo {
  const selectOne = db.prepare("SELECT 1 AS found FROM commands WHERE session_id = ? AND cmd_id = ?");
  const insert = db.prepare(
    "INSERT INTO commands (session_id, cmd_id, type, payload_json, applied_at) VALUES (?, ?, ?, ?, ?)",
  );

  return {
    has(sessionId, cmdId) {
      return selectOne.get(sessionId, cmdId) !== undefined;
    },
    insert({ sessionId, cmdId, command, appliedAt }) {
      insert.run(sessionId, cmdId, command.type, JSON.stringify(command), appliedAt);
    },
  };
}
