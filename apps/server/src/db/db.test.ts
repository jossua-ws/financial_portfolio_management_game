import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Db, Migration } from "./db.ts";
import { loadMigrations, openDb, runMigrations, withTransaction } from "./db.ts";

const NOW = () => new Date("2026-12-08T12:00:00Z");

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "portfolio-game-db-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function tableNames(db: Db): string[] {
  return db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
}

const first: Migration = { version: 1, name: "first", sql: "CREATE TABLE a (id INTEGER PRIMARY KEY) STRICT;" };
const second: Migration = { version: 2, name: "second", sql: "CREATE TABLE b (id INTEGER PRIMARY KEY) STRICT; INSERT INTO b VALUES (1);" };

describe("openDb", () => {
  it("creates the market-data tables of the shipped migrations", () => {
    const db = openDb({ path: ":memory:", now: NOW });

    // Later migrations add more tables: only the ones of the first migration are asserted here.
    expect(tableNames(db)).toEqual(expect.arrayContaining(["bars_daily", "fetch_log", "instruments", "schema_migrations"]));
    expect(db.prepare("SELECT version, name, applied_at FROM schema_migrations WHERE version = 1").all()).toEqual([
      { version: 1, name: "market_data", applied_at: "2026-12-08T12:00:00.000Z" },
    ]);
    db.close();
  });

  it("creates the folder and the file, turns on WAL, a busy timeout and foreign keys, and reopens cleanly", () => {
    const file = path.join(tempDir(), "nested (dir)", "app.db");

    const db = openDb({ path: file, now: NOW });
    expect(db.prepare("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
    expect(db.prepare("PRAGMA busy_timeout").get()).toEqual({ timeout: 5000 });
    expect(db.prepare("PRAGMA foreign_keys").get()).toEqual({ foreign_keys: 1 });
    db.close();

    const again = openDb({ path: file, now: NOW });
    expect(again.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual({ n: loadMigrations().length });
    again.close();
  });
});

describe("runMigrations", () => {
  it("applies pending migrations in version order, once", () => {
    const db = new DatabaseSync(":memory:");

    expect(runMigrations(db, [second, first], NOW)).toEqual(["first", "second"]);
    expect(runMigrations(db, [first, second], NOW)).toEqual([]);
    expect(tableNames(db)).toEqual(["a", "b", "schema_migrations"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM b").get()).toEqual({ n: 1 });
  });

  it("applies only the migration added since the last run", () => {
    const db = new DatabaseSync(":memory:");
    runMigrations(db, [first], NOW);

    expect(runMigrations(db, [first, second], NOW)).toEqual(["second"]);
  });

  it("rolls everything back when a migration fails", () => {
    const db = new DatabaseSync(":memory:");
    const broken: Migration = { version: 3, name: "broken", sql: "CREATE TABLE c (id INTEGER); CREATE TABLE c (id INTEGER);" };

    expect(() => runMigrations(db, [first, second, broken], NOW)).toThrow(/already exists/);
    expect(tableNames(db)).toEqual(["schema_migrations"]);
    expect(db.prepare("SELECT COUNT(*) AS n FROM schema_migrations").get()).toEqual({ n: 0 });
  });

  it("refuses two migrations with the same version, and a renamed applied migration", () => {
    const db = new DatabaseSync(":memory:");

    expect(() => runMigrations(db, [first, { ...second, version: 1 }], NOW)).toThrow(/share the version 1/);
    runMigrations(db, [first], NOW);
    expect(() => runMigrations(db, [{ ...first, name: "renamed" }], NOW)).toThrow(/applied as "first"/);
  });
});

describe("loadMigrations", () => {
  it("reads the shipped folder", () => {
    const migrations = loadMigrations();

    expect(migrations.map((migration) => `${migration.version}:${migration.name}`)).toContain("1:market_data");
    expect(migrations.map((migration) => migration.version)).toEqual([...migrations.map((migration) => migration.version)].sort((a, b) => a - b));
  });

  it("sorts files by number and rejects a misnamed one", () => {
    const dir = tempDir();
    writeFileSync(path.join(dir, "010_later.sql"), "SELECT 10;");
    writeFileSync(path.join(dir, "002_earlier.sql"), "SELECT 2;");
    writeFileSync(path.join(dir, "notes.txt"), "ignored");

    expect(loadMigrations(dir)).toEqual([
      { version: 2, name: "earlier", sql: "SELECT 2;" },
      { version: 10, name: "later", sql: "SELECT 10;" },
    ]);

    writeFileSync(path.join(dir, "3-sessions.sql"), "SELECT 3;");
    expect(() => loadMigrations(dir)).toThrow(/must be named NNN_snake_case_name\.sql/);
  });
});

describe("withTransaction", () => {
  it("commits on return and rolls back on throw", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("CREATE TABLE t (v INTEGER)");

    expect(withTransaction(db, () => db.prepare("INSERT INTO t VALUES (1)").run().changes)).toBe(1);
    expect(() =>
      withTransaction(db, () => {
        db.exec("INSERT INTO t VALUES (2)");
        throw new Error("boom");
      }),
    ).toThrow("boom");

    expect(db.prepare("SELECT v FROM t").all()).toEqual([{ v: 1 }]);
    expect(db.isTransaction).toBe(false);
  });

  it("rolls back when the COMMIT itself fails, and leaves the connection usable", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("CREATE TABLE parent (id INTEGER PRIMARY KEY)");
    // A deferred constraint is only checked by COMMIT, which then fails and leaves the transaction open.
    db.exec("CREATE TABLE child (parent_id INTEGER NOT NULL REFERENCES parent (id) DEFERRABLE INITIALLY DEFERRED)");

    expect(() =>
      withTransaction(db, () => {
        db.exec("INSERT INTO child VALUES (42)");
        return "not returned";
      }),
    ).toThrow(/FOREIGN KEY constraint failed/);

    expect(db.isTransaction).toBe(false);
    expect(db.prepare("SELECT COUNT(*) AS n FROM child").get()).toEqual({ n: 0 });
    // Before the fix this second BEGIN IMMEDIATE failed: "cannot start a transaction within a transaction".
    expect(withTransaction(db, () => db.prepare("INSERT INTO parent VALUES (42)").run().changes)).toBe(1);
    expect(withTransaction(db, () => db.prepare("INSERT INTO child VALUES (42)").run().changes)).toBe(1);
    expect(db.isTransaction).toBe(false);
  });

  /** A connection that records its statements and fails on the ones listed. */
  function scriptedDb(failing: Record<string, string>, stillInTransaction: boolean) {
    const statements: string[] = [];
    const db = {
      isTransaction: stillInTransaction,
      exec(sql: string): void {
        statements.push(sql);
        const message = failing[sql];
        if (message !== undefined) throw new Error(message);
      },
    } as unknown as Db;
    return { db, statements };
  }

  it("reports the original error when the rollback fails as well", () => {
    const thrown = scriptedDb({ ROLLBACK: "rollback failed" }, true);
    expect(() =>
      withTransaction(thrown.db, () => {
        throw new Error("boom");
      }),
    ).toThrow("boom");
    expect(thrown.statements).toEqual(["BEGIN IMMEDIATE", "ROLLBACK"]);

    const commit = scriptedDb({ COMMIT: "commit failed", ROLLBACK: "rollback failed" }, true);
    expect(() => withTransaction(commit.db, () => 1)).toThrow("commit failed");
    expect(commit.statements).toEqual(["BEGIN IMMEDIATE", "COMMIT", "ROLLBACK"]);
  });

  it("does not roll back a transaction SQLite has already closed on its own", () => {
    const { db, statements } = scriptedDb({ COMMIT: "disk full" }, false);
    expect(() => withTransaction(db, () => 1)).toThrow("disk full");
    expect(statements).toEqual(["BEGIN IMMEDIATE", "COMMIT"]);
  });
});
