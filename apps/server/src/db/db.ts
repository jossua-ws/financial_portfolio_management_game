/**
 * SQLite access (node:sqlite, built into Node).
 *
 * Adding a migration: drop a file named `NNN_snake_case_name.sql` into `./migrations/`, with NNN the
 * next free number. Nothing else to register. Each file runs once, in numeric order, inside a
 * transaction, and is recorded in `schema_migrations`. Never edit or renumber a file that has shipped.
 */
import { mkdirSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { DB_PATH } from "../paths.ts";

export type Db = DatabaseSync;

export interface Migration {
  version: number;
  name: string;
  sql: string;
}

export const MIGRATIONS_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), "migrations");

const MIGRATION_FILE = /^(\d{3})_([a-z0-9_]+)\.sql$/;

export interface OpenDbOptions {
  /** Database file, or ":memory:". Defaults to data/app.db at the repository root. */
  path?: string;
  /** Defaults to the migrations shipped next to this file. */
  migrations?: readonly Migration[];
  /** Clock used to date applied migrations. */
  now?: () => Date;
}

/** Opens the database (creating the file and its folder if needed) and brings the schema up to date. */
export function openDb(options: OpenDbOptions = {}): Db {
  const file = options.path ?? DB_PATH;
  if (file !== ":memory:") mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  try {
    // busy_timeout first: switching to WAL needs a lock another process may be holding.
    db.exec("PRAGMA busy_timeout = 5000");
    db.exec("PRAGMA journal_mode = WAL");
    db.exec("PRAGMA synchronous = NORMAL");
    db.exec("PRAGMA foreign_keys = ON");
    runMigrations(db, options.migrations ?? loadMigrations(), options.now);
  } catch (error) {
    db.close();
    throw error;
  }
  return db;
}

/** Reads the migration files of a folder, sorted by version. */
export function loadMigrations(dir: string = MIGRATIONS_DIR): Migration[] {
  const migrations: Migration[] = [];
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".sql")) continue;
    const match = MIGRATION_FILE.exec(file);
    if (!match) throw new Error(`Migration file "${file}" must be named NNN_snake_case_name.sql`);
    migrations.push({
      version: Number(match[1]),
      name: match[2] ?? "",
      sql: readFileSync(path.join(dir, file), "utf8"),
    });
  }
  return migrations.sort((a, b) => a.version - b.version);
}

/** Applies the migrations that are not recorded yet. Returns the names of those it applied. */
export function runMigrations(db: Db, migrations: readonly Migration[], now: () => Date = () => new Date()): string[] {
  const ordered = [...migrations].sort((a, b) => a.version - b.version);
  for (const [index, migration] of ordered.entries()) {
    if (ordered[index - 1]?.version === migration.version) {
      throw new Error(`Two migrations share the version ${migration.version}`);
    }
  }

  db.exec(
    "CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL) STRICT",
  );

  const applied: string[] = [];
  // One write transaction for the whole run, so two processes starting together cannot both apply a migration.
  withTransaction(db, () => {
    const known = new Map<number, string>();
    for (const row of db.prepare("SELECT version, name FROM schema_migrations").all()) {
      known.set(Number(row.version), String(row.name));
    }
    const record = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)");
    for (const migration of ordered) {
      const knownName = known.get(migration.version);
      if (knownName !== undefined) {
        if (knownName !== migration.name) {
          throw new Error(
            `Migration ${migration.version} was applied as "${knownName}" but is now named "${migration.name}"`,
          );
        }
        continue;
      }
      db.exec(migration.sql);
      record.run(migration.version, migration.name, now().toISOString());
      applied.push(migration.name);
    }
  });
  return applied;
}

/**
 * Runs `fn` in a write transaction: committed when it returns, rolled back when it throws.
 * A COMMIT that fails (deferred constraint, disk full, busy) is rolled back too, so the connection
 * never stays inside a transaction it can no longer finish. The error thrown is always the first one.
 */
export function withTransaction<T>(db: Db, fn: () => T): T {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = fn();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    // SQLite may already have rolled back on its own (disk full, constraint with ROLLBACK policy...).
    if (db.isTransaction) {
      try {
        db.exec("ROLLBACK");
      } catch {
        // The failure that brought us here is the one worth reporting, not the rollback's.
      }
    }
    throw error;
  }
}
