/**
 * Entry point: `npm run dev -w @portfolio-game/server` (or `start`).
 * Listens on 127.0.0.1 only, on PORT or 3001 (the port the Vite proxy of apps/web targets).
 *
 * Only the interface served by Vite on port 5173 may change anything. To serve it from another local
 * port as well, list its exact origins in ALLOWED_ORIGINS, separated by commas
 * (e.g. ALLOWED_ORIGINS=http://127.0.0.1:4173,http://localhost:4173 for `vite preview`).
 *
 * The database is data/app.db at the root of the repository. DB_PATH makes this server use another
 * file instead, e.g. a copy to try something on without touching the player's wallet and games:
 * DB_PATH=C:/Temp/try/app.db PORT=3101 npm run start -w @portfolio-game/server
 * The file and its folder are created when missing; a relative path is read from the working
 * directory. Only this entry point reads it: the data:* scripts always work on data/app.db.
 */
import path from "node:path";
import { buildApp } from "./app.ts";
import { loadScenario, openMarketData } from "./data/barCache.ts";
import { parseAllowedOrigins } from "./security/origin.ts";

const HOST = "127.0.0.1";
const DEFAULT_PORT = 3001;

function readPort(value: string | undefined): number {
  if (value === undefined || value === "") return DEFAULT_PORT;
  const port = Number(value);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error("PORT must be an integer between 1 and 65535");
  return port;
}

/** The database file DB_PATH names, or undefined for the default one. */
function readDbPath(value: string | undefined): string | undefined {
  return value === undefined || value.trim() === "" ? undefined : path.resolve(value.trim());
}

const port = readPort(process.env.PORT);
// Read before the database is opened: a malformed list stops the start with nothing to close.
const allowedOrigins = parseAllowedOrigins(process.env.ALLOWED_ORIGINS);
const dbPath = readDbPath(process.env.DB_PATH);
const { db, cache } = openMarketData({ dbPath });
const app = await buildApp({
  db,
  loadScenario: (request) => loadScenario(cache, request),
  now: () => new Date(),
  logger: true,
  allowedOrigins,
});

/** How long a clean shutdown may take before the process is ended anyway. */
const SHUTDOWN_DEADLINE_MS = 5_000;

let closing = false;
async function shutdown(): Promise<void> {
  // A second signal means "now".
  if (closing) process.exit(1);
  closing = true;
  // app.close() waits for the requests in flight, and one stuck in the HTTP queue's retries can take
  // over a minute. The timer is unref'd: it never keeps a process alive that has finished closing.
  setTimeout(() => process.exit(1), SHUTDOWN_DEADLINE_MS).unref();
  try {
    await app.close();
  } finally {
    db.close();
  }
}
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());

try {
  await app.listen({ host: HOST, port });
} catch (error) {
  app.log.error(error);
  db.close();
  process.exit(1);
}
