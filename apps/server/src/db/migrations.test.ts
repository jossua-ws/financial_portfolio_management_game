/**
 * The shipped migrations, applied to a database that already holds games: what milestone 1 stored
 * must come out of each later migration intact, and described the way the new code reads it.
 */
import { DatabaseSync } from "node:sqlite";
import { BOT_PROFILES } from "@portfolio-game/engine";
import { describe, expect, it } from "vitest";
import type { Db } from "./db.ts";
import { loadMigrations, runMigrations } from "./db.ts";
import { createDebriefRepo } from "./repos/debriefRepo.ts";
import { createDemoRepo } from "./repos/demoRepo.ts";
import { createResultRepo } from "./repos/resultRepo.ts";
import { createSessionRepo } from "./repos/sessionRepo.ts";
import { createSettingsRepo } from "./repos/settingsRepo.ts";
import { createWalletRepo } from "./repos/walletRepo.ts";

const NOW = () => new Date("2026-12-08T12:00:00Z");

/** A database as milestone 1 left it: the first two migrations, one finished game and one in progress. */
function milestoneOneDb(): Db {
  const db = new DatabaseSync(":memory:");
  db.exec("PRAGMA foreign_keys = ON");
  runMigrations(db, loadMigrations().filter((migration) => migration.version <= 2), NOW);

  const scenario = (days: string[], instruments: unknown[]): string =>
    JSON.stringify({ id: "krach-covid-2020", instruments, days, startIndex: 2, bars: {}, fx: { USD: days.map(() => 0.9) }, feeRate: 0.001, startingCashEur: 1_000 });
  const apple = { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" };
  const lvmh = { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" };
  const insertSession = db.prepare(
    `INSERT INTO sessions (id, preset_id, title, status, stake_eur, start_index, day_count, day, equity_eur, created_at, finished_at, state_json)
     VALUES (?, ?, ?, ?, ?, 2, ?, ?, ?, ?, ?, ?)`,
  );
  const insertScenario = db.prepare("INSERT INTO session_scenarios (session_id, scenario_json) VALUES (?, ?)");
  const insertLine = db.prepare("INSERT INTO wallet_ledger (kind, amount_eur, at, session_id) VALUES (?, ?, ?, ?)");

  insertSession.run("finished-game", "krach-covid-2020", "Krach Covid 2020", "finished", 1_000, 6, 5, 987.64, "2026-12-08T10:00:00.000Z", "2026-12-08T10:05:00.000Z", '{"day":5}');
  insertScenario.run("finished-game", scenario(["2019-12-30", "2019-12-31", "2020-01-02", "2020-01-03", "2020-01-04", "2020-06-30"], [apple, lvmh]));
  insertSession.run("active-game", "rallye-ia-2023", "Rallye de l'IA 2023", "active", 500, 5, 3, 510.5, "2026-12-08T11:00:00.000Z", null, '{"day":3}');
  insertScenario.run("active-game", scenario(["2022-12-29", "2022-12-30", "2023-01-02", "2023-01-03", "2023-12-29"], [lvmh]));

  insertLine.run("welcome", 10_000, "2026-12-08T09:00:00.000Z", null);
  insertLine.run("stake", -1_000, "2026-12-08T10:00:00.000Z", "finished-game");
  insertLine.run("payout", 987.64, "2026-12-08T10:05:00.000Z", "finished-game");
  insertLine.run("topup", 250.5, "2026-12-08T10:30:00.000Z", null);
  insertLine.run("stake", -500, "2026-12-08T11:00:00.000Z", "active-game");
  // A line was deleted once (a reset): ids are not consecutive, and must not be handed out again.
  db.exec("DELETE FROM wallet_ledger WHERE kind = 'topup'");

  db.prepare("INSERT INTO commands (session_id, cmd_id, type, payload_json, applied_at) VALUES (?, ?, 'advance', ?, ?)").run(
    "active-game",
    "cmd-00000001",
    '{"type":"advance","days":1}',
    "2026-12-08T11:01:00.000Z",
  );
  db.prepare("INSERT INTO results (session_id, final_equity_eur, payout_eur, metrics_json, equity_json, fills_json) VALUES (?, ?, ?, '{}', '[]', '[]')").run(
    "finished-game",
    987.642,
    987.64,
  );
  return db;
}

function migrate(db: Db): string[] {
  return runMigrations(db, loadMigrations(), NOW);
}

describe("migration 003 on a database that holds games", () => {
  it("describes the stored games as presets, with the period and the instruments of their scenario", () => {
    const db = milestoneOneDb();

    expect(migrate(db)).toEqual(["game_kinds_and_refund", "settings", "bot_demo_debrief"]);

    expect(createSessionRepo(db).list()).toEqual([
      {
        id: "active-game",
        kind: "preset",
        presetId: "rallye-ia-2023",
        title: "Rallye de l'IA 2023",
        start: "2023-01-02",
        end: "2023-12-29",
        instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
        status: "active",
        stakeEur: 500,
        startIndex: 2,
        dayCount: 5,
        day: 3,
        equityEur: 510.5,
        opponent: null,
        opponentId: null,
        opponentReturnPct: null,
        createdAt: "2026-12-08T11:00:00.000Z",
        finishedAt: null,
      },
      {
        id: "finished-game",
        kind: "preset",
        presetId: "krach-covid-2020",
        title: "Krach Covid 2020",
        start: "2020-01-02",
        end: "2020-06-30",
        instruments: [
          { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
          { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
        ],
        status: "finished",
        stakeEur: 1_000,
        startIndex: 2,
        dayCount: 6,
        day: 5,
        equityEur: 987.64,
        opponent: null,
        opponentId: null,
        opponentReturnPct: null,
        createdAt: "2026-12-08T10:00:00.000Z",
        finishedAt: "2026-12-08T10:05:00.000Z",
      },
    ]);
    // What the games are made of did not move.
    expect(createSessionRepo(db).stateJson("active-game")).toBe('{"day":3}');
    expect(createSessionRepo(db).findActive()?.id).toBe("active-game");
    expect(db.prepare("SELECT COUNT(*) AS n FROM commands").get()).toEqual({ n: 1 });
    expect(db.prepare("SELECT session_id, payout_eur FROM results").all()).toEqual([{ session_id: "finished-game", payout_eur: 987.64 }]);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  it("keeps every line of the ledger, in order, and goes on numbering after the last one ever written", () => {
    const db = milestoneOneDb();
    const before = db.prepare("SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id").all();

    migrate(db);

    expect(db.prepare("SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id").all()).toEqual(before);
    expect(createWalletRepo(db).entries().map((entry) => [entry.kind, entry.amountEur, entry.sessionId])).toEqual([
      ["welcome", 10_000, undefined],
      ["stake", -1_000, "finished-game"],
      ["payout", 987.64, "finished-game"],
      ["stake", -500, "active-game"],
    ]);
    createWalletRepo(db).append({ kind: "topup", amountEur: 10, at: "2026-12-08T12:00:00.000Z" });
    // The deleted line had the id 4, the last stake the id 5.
    expect(db.prepare("SELECT MAX(id) AS id FROM wallet_ledger").get()).toEqual({ id: 6 });
  });

  it("lets a game be erased while its stake and its refund stay in the ledger", () => {
    const db = milestoneOneDb();
    migrate(db);
    const ledger = createWalletRepo(db);

    ledger.append({ kind: "refund", amountEur: 500, at: "2026-12-08T12:00:00.000Z", sessionId: "active-game" });
    createSessionRepo(db).delete("active-game");

    expect(createSessionRepo(db).find("active-game")).toBeUndefined();
    expect(createSessionRepo(db).scenarioJson("active-game")).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM commands").get()).toEqual({ n: 0 });
    expect(ledger.entries().filter((entry) => entry.sessionId === "active-game").map((entry) => [entry.kind, entry.amountEur])).toEqual([
      ["stake", -500],
      ["refund", 500],
    ]);
    // The other game is whole.
    expect(createSessionRepo(db).find("finished-game")?.status).toBe("finished");
    expect(db.prepare("SELECT COUNT(*) AS n FROM results").get()).toEqual({ n: 1 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("closes a stake once: a payout or a refund, never both, never twice", () => {
    const db = milestoneOneDb();
    migrate(db);
    const ledger = createWalletRepo(db);
    const at = "2026-12-08T12:00:00.000Z";

    // Already paid out.
    expect(() => ledger.append({ kind: "refund", amountEur: 1_000, at, sessionId: "finished-game" })).toThrow(/UNIQUE/);
    expect(() => ledger.append({ kind: "payout", amountEur: 1_000, at, sessionId: "finished-game" })).toThrow(/UNIQUE/);
    ledger.append({ kind: "refund", amountEur: 500, at, sessionId: "active-game" });
    expect(() => ledger.append({ kind: "refund", amountEur: 500, at, sessionId: "active-game" })).toThrow(/UNIQUE/);
    expect(() => ledger.append({ kind: "payout", amountEur: 510.5, at, sessionId: "active-game" })).toThrow(/UNIQUE/);
    expect(() => ledger.append({ kind: "stake", amountEur: -500, at, sessionId: "active-game" })).toThrow(/UNIQUE/);
    expect(() => ledger.append({ kind: "welcome", amountEur: 10_000, at })).toThrow(/UNIQUE/);
    expect(ledger.entries()).toHaveLength(5);
  });

  it("stores no game without its kind, its period and its instruments, and a preset id only for a preset", () => {
    const db = milestoneOneDb();
    migrate(db);
    const insert = (kind: string, presetId: string | null, start: string | null) =>
      db
        .prepare(
          `INSERT INTO sessions (id, kind, preset_id, title, start_date, end_date, instruments_json, status, stake_eur, start_index, day_count, day, equity_eur, created_at, state_json)
           VALUES (?, ?, ?, 't', ?, '2020-06-30', '[]', 'finished', 100, 1, 2, 0, 100, 't', '{}')`,
        )
        .run(`${kind}-${presetId}-${start}`, kind, presetId, start);

    expect(() => insert("custom", "krach-covid-2020", "2020-01-02")).toThrow(/CHECK/);
    expect(() => insert("preset", null, "2020-01-02")).toThrow(/CHECK/);
    expect(() => insert("quick", null, null)).toThrow(/CHECK/);
    expect(() => insert("tournament", null, "2020-01-02")).toThrow(/CHECK/);
    insert("custom", null, "2020-01-02");
    insert("quick", null, "2020-01-02");
    insert("preset", "krach-covid-2020", "2020-01-02");
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 5 });
  });

  it("applies to an empty database as well", () => {
    const db = new DatabaseSync(":memory:");
    db.exec("PRAGMA foreign_keys = ON");

    // Later migrations add their own: the first three are the ones this file is about.
    expect(runMigrations(db, loadMigrations(), NOW).slice(0, 3)).toEqual(["market_data", "game", "game_kinds_and_refund"]);
    expect(createSessionRepo(db).list()).toEqual([]);
    expect(createWalletRepo(db).entries()).toEqual([]);
  });
});

describe("migration 004: the settings", () => {
  it("adds an empty table of settings and touches nothing else", () => {
    const db = milestoneOneDb();
    runMigrations(db, loadMigrations().filter((migration) => migration.version <= 3), NOW);
    const ledger = db.prepare("SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id").all();

    expect(runMigrations(db, loadMigrations().filter((migration) => migration.version <= 4), NOW)).toEqual(["settings"]);

    expect(createSettingsRepo(db).all()).toEqual(new Map());
    // Read with plain SQL: the repository reads columns that only the next migration adds.
    expect(db.prepare("SELECT id FROM sessions ORDER BY created_at DESC").all()).toEqual([{ id: "active-game" }, { id: "finished-game" }]);
    expect(db.prepare("SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id").all()).toEqual(ledger);
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("keeps one value per setting, the last one written, and only valid JSON", () => {
    const db = new DatabaseSync(":memory:");
    runMigrations(db, loadMigrations(), NOW);
    const settings = createSettingsRepo(db);

    settings.set("game.default_speed", "1", "2026-12-08T12:00:00.000Z");
    settings.set("ai.enabled", "true", "2026-12-08T12:00:00.000Z");
    settings.set("game.default_speed", "5", "2026-12-08T12:01:00.000Z");

    expect(settings.all()).toEqual(
      new Map([
        ["ai.enabled", "true"],
        ["game.default_speed", "5"],
      ]),
    );
    expect(db.prepare("SELECT updated_at FROM settings WHERE key = 'game.default_speed'").get()).toEqual({ updated_at: "2026-12-08T12:01:00.000Z" });
    expect(() => settings.set("ai.trigger", "auto", "2026-12-08T12:02:00.000Z")).toThrow(/CHECK/);
  });
});

describe("migration 005: the opponent, the demonstration, the details of a result and the AI's analysis", () => {
  /** The games of milestone 1, with every earlier migration applied. */
  function beforeMigration(): Db {
    const db = milestoneOneDb();
    runMigrations(db, loadMigrations().filter((migration) => migration.version <= 4), NOW);
    return db;
  }

  it("only adds: the games, their results and the ledger come out as they went in", () => {
    const db = beforeMigration();
    const read = () => ({
      sessions: db.prepare("SELECT id, kind, preset_id, title, status, stake_eur, day, equity_eur, state_json FROM sessions ORDER BY id").all(),
      results: db.prepare("SELECT session_id, final_equity_eur, payout_eur, metrics_json, equity_json, fills_json FROM results").all(),
      ledger: db.prepare("SELECT id, kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id").all(),
      commands: db.prepare("SELECT session_id, cmd_id FROM commands").all(),
    });
    const before = read();

    expect(runMigrations(db, loadMigrations().filter((migration) => migration.version <= 5), NOW)).toEqual(["bot_demo_debrief"]);

    expect(read()).toEqual(before);
    // The games stored so far were played alone, and their results have no stored details.
    expect(db.prepare("SELECT opponent_json, opponent_return_pct FROM sessions").all()).toEqual([
      { opponent_json: null, opponent_return_pct: null },
      { opponent_json: null, opponent_return_pct: null },
    ]);
    expect(db.prepare("SELECT details_json FROM results").all()).toEqual([{ details_json: null }]);
    expect(createResultRepo(db).find("finished-game")?.details).toBeUndefined();
    expect(db.prepare("SELECT COUNT(*) AS n FROM demos").get()).toEqual({ n: 0 });
    expect(db.prepare("SELECT COUNT(*) AS n FROM debriefs").get()).toEqual({ n: 0 });
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    expect(db.prepare("PRAGMA integrity_check").get()).toEqual({ integrity_check: "ok" });
  });

  it("keeps one analysis per game, in one of three states, and lets it go with its game", () => {
    const db = beforeMigration();
    migrate(db);
    const debriefs = createDebriefRepo(db);
    const at = "2026-12-08T12:00:00.000Z";

    debriefs.begin("finished-game", { provider: "anthropic", model: "claude-opus-5-5", at });
    expect(debriefs.find("finished-game")).toMatchObject({ state: "pending", provider: "anthropic", model: "claude-opus-5-5", content: null, failure: null });
    expect(debriefs.complete("finished-game", { state: "failed", failure: "timeout" }, at)).toBe(true);
    // Answered once: a second answer finds nothing pending.
    expect(debriefs.complete("finished-game", { state: "done", model: "m", contentJson: "{}" }, at)).toBe(false);
    expect(debriefs.find("finished-game")).toMatchObject({ state: "failed", failure: "timeout", content: null });
    debriefs.begin("finished-game", { provider: "openai_compatible", model: null, at });
    expect(debriefs.complete("finished-game", { state: "done", model: "llama", contentJson: '{"headline":"x"}' }, at)).toBe(true);
    expect(debriefs.find("finished-game")).toMatchObject({ state: "done", provider: "openai_compatible", model: "llama", content: { headline: "x" }, failure: null });

    // Only for a game that exists, and never in a state that contradicts what is stored.
    expect(() => debriefs.begin("no-such-game", { provider: "anthropic", model: null, at })).toThrow(/FOREIGN KEY/);
    const insert = (state: string, content: string | null, failure: string | null) =>
      db.prepare("INSERT INTO debriefs (session_id, state, provider, content_json, failure, requested_at, updated_at) VALUES ('active-game', ?, 'anthropic', ?, ?, ?, ?)").run(state, content, failure, at, at);
    expect(() => insert("done", null, null)).toThrow(/CHECK/);
    expect(() => insert("failed", null, null)).toThrow(/CHECK/);
    expect(() => insert("pending", "{}", null)).toThrow(/CHECK/);
    expect(() => insert("done", "not json", null)).toThrow(/CHECK/);
    expect(() => insert("written", null, null)).toThrow(/CHECK/);

    createSessionRepo(db).delete("finished-game");
    expect(debriefs.find("finished-game")).toBeUndefined();
    expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("turns the requests a stopped server left pending into failures", () => {
    const db = beforeMigration();
    migrate(db);
    const debriefs = createDebriefRepo(db);
    debriefs.begin("finished-game", { provider: "anthropic", model: "m", at: "2026-12-08T12:00:00.000Z" });

    expect(debriefs.failPending("timeout", "2026-12-08T13:00:00.000Z")).toBe(1);
    expect(debriefs.failPending("timeout", "2026-12-08T13:00:00.000Z")).toBe(0);

    expect(debriefs.find("finished-game")).toMatchObject({ state: "failed", failure: "timeout", updatedAt: "2026-12-08T13:00:00.000Z" });
  });

  it("stores a game with the parameters of its opponent, and reads back nothing that is not a profile", () => {
    const db = beforeMigration();
    migrate(db);
    const sessions = createSessionRepo(db);
    const setOpponent = (json: string | null) => db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = 'active-game'").run(json);

    setOpponent(JSON.stringify(BOT_PROFILES.balanced));
    expect(sessions.find("active-game")).toMatchObject({ opponent: BOT_PROFILES.balanced, opponentId: "balanced" });

    // A file edited by hand: the game goes on alone rather than with a bot nobody can vouch for.
    // The name of the bot is still read: nothing is computed from a name.
    setOpponent(JSON.stringify({ ...BOT_PROFILES.balanced, slowPeriod: 1e9 }));
    expect(sessions.find("active-game")).toMatchObject({ opponent: null, opponentId: "balanced" });
    setOpponent(JSON.stringify({ id: "prudent" }));
    expect(sessions.find("active-game")).toMatchObject({ opponent: null, opponentId: "prudent" });
    // A name the game does not know is no name at all.
    setOpponent(JSON.stringify({ ...BOT_PROFILES.balanced, id: "reckless" }));
    expect(sessions.find("active-game")).toMatchObject({ opponent: null, opponentId: null });
    setOpponent(JSON.stringify("balanced"));
    expect(sessions.find("active-game")).toMatchObject({ opponent: null, opponentId: null });
    setOpponent(null);
    expect(sessions.find("active-game")).toMatchObject({ opponent: null, opponentId: null });
    expect(() => setOpponent("{not json")).toThrow(/CHECK/);
  });

  it("keeps one demonstration: a new one replaces the previous", () => {
    const db = beforeMigration();
    migrate(db);
    const demos = createDemoRepo(db);
    const demo = (id: string) => ({
      id,
      demoId: "vagues",
      title: "Démonstration",
      profile: BOT_PROFILES.prudent,
      stakeEur: 10_000,
      status: "active" as const,
      day: 7,
      recentCmdIds: [] as string[],
      createdAt: "2026-12-08T12:00:00.000Z",
      scenarioJson: '{"days":[]}',
    });

    demos.replace(demo("first"));
    demos.replace(demo("second"));

    expect(demos.ids()).toEqual(["second"]);
    expect(demos.find("first")).toBeUndefined();
    const { scenarioJson: _scenario, ...record } = demo("second");
    expect(demos.find("second")).toEqual(record);
    expect(demos.scenarioJson("second")).toBe('{"days":[]}');
    demos.saveProgress("second", { status: "finished", day: 9, recentCmdIds: ["cmd-00000001", "cmd-00000002"] });
    expect(demos.find("second")).toMatchObject({ status: "finished", day: 9, recentCmdIds: ["cmd-00000001", "cmd-00000002"] });
    // A demonstration is no game: the table of games does not know it.
    expect(createSessionRepo(db).list().map((session) => session.id)).toEqual(["active-game", "finished-game"]);
    expect(demos.delete("second")).toBe(true);
    expect(demos.delete("second")).toBe(false);
  });

  it("stores the commands a demonstration remembers as a list, and reads back no id from anything else", () => {
    const db = beforeMigration();
    migrate(db);
    const demos = createDemoRepo(db);
    demos.replace({
      id: "demo",
      demoId: "vagues",
      title: "Démonstration",
      profile: BOT_PROFILES.prudent,
      stakeEur: 10_000,
      status: "active",
      day: 7,
      recentCmdIds: ["cmd-00000001"],
      createdAt: "2026-12-08T12:00:00.000Z",
      scenarioJson: '{"days":[]}',
    });
    const store = (value: string | null) => db.prepare("UPDATE demos SET recent_cmd_ids = ?").run(value);

    // The table only takes a JSON list.
    for (const refused of [null, "cmd-00000001", '"cmd-00000001"', '{"last":"cmd-00000001"}', "42"]) expect(() => store(refused), String(refused)).toThrow();
    expect(demos.find("demo")?.recentCmdIds).toEqual(["cmd-00000001"]);
    // A list of something else (a file edited by hand) is a list of no id at all.
    store("[1, 2]");
    expect(demos.find("demo")?.recentCmdIds).toEqual([]);
    store("[]");
    expect(demos.find("demo")?.recentCmdIds).toEqual([]);
  });
});
