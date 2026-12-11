/**
 * Erasing what the player has played: every game, the demonstration being watched, and the whole
 * wallet ledger. The cached market data and the settings are other tables and are never touched here.
 *
 * Shared by the reset of the settings page (sessions/manager.ts) and by `npm run data:reset-game`.
 */
import type { Db } from "./db.ts";

/** Children first: every table before `sessions` references it or names its games. */
const GAME_TABLES = ["commands", "results", "debriefs", "session_scenarios", "wallet_ledger", "sessions", "demos"] as const;

export type GameTable = (typeof GAME_TABLES)[number];

export interface ErasedGameData {
  /** The games that existed, whatever their status, then the demonstration when there was one. */
  sessionIds: string[];
  /** Rows deleted from each table. */
  removed: Record<GameTable, number>;
}

/** Deletes every game, the demonstration and every line of the wallet. Several statements: call it inside a transaction. */
export function eraseGameData(db: Db): ErasedGameData {
  const ids = (table: "sessions" | "demos"): string[] =>
    db
      .prepare(`SELECT id FROM ${table}`)
      .all()
      .map((row) => String(row.id));
  const sessionIds = [...ids("sessions"), ...ids("demos")];
  const removed = {} as Record<GameTable, number>;
  for (const table of GAME_TABLES) removed[table] = Number(db.prepare(`DELETE FROM ${table}`).run().changes);
  return { sessionIds, removed };
}
