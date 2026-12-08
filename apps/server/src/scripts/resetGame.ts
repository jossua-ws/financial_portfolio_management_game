/**
 * npm run data:reset-game -w @portfolio-game/server
 *
 * Deletes every game and the whole wallet ledger, and keeps the cached market data.
 * The next start of the server credits the welcome amount again.
 * Stop the server before running it.
 */
import { openDb, withTransaction } from "../db/db.ts";

// Children first: every table below references `sessions`.
const GAME_TABLES = ["commands", "results", "session_scenarios", "wallet_ledger", "sessions"] as const;

const db = openDb();
try {
  const removed = withTransaction(db, () =>
    GAME_TABLES.map((table) => {
      const { changes } = db.prepare(`DELETE FROM ${table}`).run();
      return `${table}: ${changes}`;
    }),
  );
  console.log(`Game data deleted (${removed.join(", ")}). Market data kept.`);
} finally {
  db.close();
}
