/**
 * npm run data:reset-game -w @portfolio-game/server
 *
 * Deletes every game and the whole wallet ledger, and keeps the cached market data and the settings.
 * The next start of the server credits the welcome amount again.
 * Stop the server before running it. With the server running, the settings page does the same.
 */
import { openDb, withTransaction } from "../db/db.ts";
import { eraseGameData } from "../db/gameData.ts";

const db = openDb();
try {
  const { removed } = withTransaction(db, () => eraseGameData(db));
  const counts = Object.entries(removed).map(([table, rows]) => `${table}: ${rows}`);
  console.log(`Game data deleted (${counts.join(", ")}). Market data and settings kept.`);
} finally {
  db.close();
}
