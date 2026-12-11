/**
 * POST /api/settings/reset: every game and the wallet are erased, the prices and the settings stay,
 * and nothing of an erased game is left behind, in the database, in memory or on a connection.
 */
import type { Scenario } from "@portfolio-game/engine";
import { decideBot, runBot, ScenarioBuildError } from "@portfolio-game/engine";
import { RESET_CONFIRMATION } from "@portfolio-game/protocol";
import type { DebriefContent, ResetResponse, ServerMessage, SessionsResponse, SessionView, SettingsResponse, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { StartOptions, TestApp, TestSocket } from "../testing/harness.ts";
import { analysisResponse, BOT_MARKET, cleanup, cmdId, createGame, createGameFrom, finishGame, startApp } from "../testing/harness.ts";

afterEach(cleanup);

const NOW = "2026-12-08T12:00:00.000Z";
const KEY = "sk-ant-api03-SENTINEL-aaaaaaaaaaaaaaaaaaaaaaaa-WXYZ";

/** Every table that holds something the player has played: none of them may keep a row. */
const GAME_TABLES = ["sessions", "session_scenarios", "commands", "results", "debriefs", "demos", "wallet_ledger"] as const;

function count(test: TestApp, table: (typeof GAME_TABLES)[number] | "bars_daily" | "instruments" | "fetch_log" | "settings"): number {
  return Number(test.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
}

function counts(test: TestApp): Record<string, number> {
  return Object.fromEntries(GAME_TABLES.map((table) => [table, count(test, table)]));
}

const NOTHING_LEFT = { sessions: 0, session_scenarios: 0, commands: 0, results: 0, debriefs: 0, demos: 0, wallet_ledger: 1 };

/** What the made-up AI provider writes about a finished game. */
const WRITTEN: DebriefContent = {
  headline: "Une partie arrêtée avant son premier jour.",
  summary: "Tu n'as rien joué.",
  comparison: "Rien à comparer.",
  strengths: [],
  mistakes: [],
  botLessons: [],
  nextSteps: ["Rejoue une partie jusqu'au bout."],
};

/** An app whose AI provider answers: `playSome` has it write the analysis of a game. */
function start(options: StartOptions = {}): Promise<TestApp> {
  return startApp({ ai: (request) => analysisResponse(request, WRITTEN), ...options });
}

/** Lets what is in flight run until `condition` holds. Fails after a bounded number of turns of the loop. */
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 500; turn++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the condition never came true");
}

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

/** Sends the reset with `body`, which may be anything, nothing included. */
function resetWith(test: TestApp, body: unknown) {
  return test.rest("POST", "/api/settings/reset", { body, headers: { "content-type": "application/json" } });
}

function reset(test: TestApp) {
  return resetWith(test, { confirm: RESET_CONFIRMATION });
}

/**
 * A finished game with its analysis written by the AI, a top-up, a demonstration being watched, then
 * a game in progress with one day played: a row at least in every table of `GAME_TABLES`.
 * The app must have been started with `start`. Returns the ids of the two games and of the demonstration.
 */
async function playSome(test: TestApp): Promise<{ finished: string; active: string; demo: string }> {
  await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
  await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true, trigger: "auto" } } });
  const finished = await createGame(test, "solo", 500);
  await finishGame(test, finished);
  await until(() => test.db.prepare("SELECT state FROM debriefs").get()?.state === "done");
  await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 250 } });
  const demo = await createGameFrom(test, { kind: "demo", demoId: "vagues", profile: "balanced" });
  const active = await createGame(test, "trio", 2_000);
  const socket = await test.connect();
  await socket.ask({ t: "hello", sessionId: active });
  as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick");
  await socket.close();
  return { finished, active, demo };
}

describe("POST /api/settings/reset", () => {
  it("is called EFFACER: the word the player types to confirm", () => {
    expect(RESET_CONFIRMATION).toBe("EFFACER");
  });

  it("erases every game, its analysis, the demonstration and the wallet, and gives the welcome amount again", async () => {
    const test = await start({ now: NOW });
    const { finished, demo } = await playSome(test);
    expect(counts(test)).toEqual({ sessions: 2, session_scenarios: 2, commands: 2, results: 1, debriefs: 1, demos: 1, wallet_ledger: 5 });
    expect(await wallet(test)).toMatchObject({ balanceEur: 8_250, committedEur: 2_000, depositedEur: 10_250, canTopUp: false });
    test.clock.advance(3_600_000);

    const response = await reset(test);

    expect(response.status).toBe(200);
    const fresh: WalletResponse = {
      balanceEur: 10_000,
      committedEur: 0,
      depositedEur: 10_000,
      canTopUp: true,
      entries: [{ kind: "welcome", amountEur: 10_000, at: "2026-12-08T13:00:00.000Z" }],
    };
    expect(response.body as ResetResponse).toEqual({ wallet: fresh });
    expect(await wallet(test)).toEqual(fresh);
    expect(counts(test)).toEqual(NOTHING_LEFT);
    expect(((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions).toEqual([]);
    for (const url of [`/api/sessions/${finished}/debrief`, `/api/sessions/${finished}/result`, `/api/sessions/${demo}`]) expect((await test.rest("GET", url)).status).toBe(404);
    expect(test.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
  });

  it("does not give the welcome amount twice: a restart after it changes nothing", async () => {
    const first = await start({ now: NOW });
    await playSome(first);
    await reset(first);
    await reset(first);
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });

    expect(await wallet(second)).toMatchObject({ balanceEur: 10_000, depositedEur: 10_000, entries: [{ kind: "welcome", amountEur: 10_000, at: NOW }] });
  });

  it("keeps the prices and the settings", async () => {
    const test = await startApp({ market: true });
    await test.rest("PATCH", "/api/settings", {
      body: { ai: { enabled: true, trigger: "on_demand", openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } }, game: { defaultSpeed: 5 } },
    });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
    await createGameFrom(test, { kind: "custom", start: "2009-06-01", months: 1, instrumentIds: ["MC.PA", "BTCUSDT"], stakeEur: 1_000 });
    const settings = (await test.rest("GET", "/api/settings")).body as SettingsResponse;
    const prices = { bars_daily: count(test, "bars_daily"), instruments: count(test, "instruments"), fetch_log: count(test, "fetch_log") };
    expect(prices.bars_daily).toBeGreaterThan(1_000);
    expect(count(test, "sessions")).toBe(1);

    expect((await reset(test)).status).toBe(200);

    expect({ bars_daily: count(test, "bars_daily"), instruments: count(test, "instruments"), fetch_log: count(test, "fetch_log") }).toEqual(prices);
    expect((await test.rest("GET", "/api/settings")).body).toEqual(settings);
    expect(settings.ai).toMatchObject({ enabled: true, ready: true, anthropic: { key: { source: "settings", hint: "WXYZ" } } });
    expect(count(test, "sessions")).toBe(0);
    // The history is still playable without fetching anything again.
    await createGameFrom(test, { kind: "custom", start: "2009-06-01", months: 1, instrumentIds: ["MC.PA", "BTCUSDT"], stakeEur: 1_000 });
    expect(test.market?.calls).toEqual([]);
  });

  it("works on a wallet that has nothing to erase", async () => {
    const test = await startApp({ now: NOW });

    const response = await reset(test);

    expect(response.status).toBe(200);
    expect((response.body as ResetResponse).wallet).toMatchObject({ balanceEur: 10_000, entries: [{ kind: "welcome", amountEur: 10_000, at: NOW }] });
  });

  it.each([
    ["the wrong word", { confirm: "effacer" }],
    ["another word", { confirm: "OUI" }],
    ["a boolean", { confirm: true }],
    ["no word", {}],
    ["nothing", undefined],
    ["a text", "EFFACER"],
  ])("erases nothing without the confirmation: %s", async (_label, body) => {
    const test = await start();
    await playSome(test);
    const before = counts(test);

    const response = await resetWith(test, body);

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: "La requête est invalide." });
    expect(counts(test)).toEqual(before);
    expect(await wallet(test)).toMatchObject({ balanceEur: 8_250, committedEur: 2_000 });
  });

  it("erases everything or nothing", async () => {
    const test = await start();
    const { active, demo } = await playSome(test);
    const before = counts(test);
    expect(before).toEqual({ sessions: 2, session_scenarios: 2, commands: 2, results: 1, debriefs: 1, demos: 1, wallet_ledger: 5 });
    const ledger = test.db.prepare("SELECT * FROM wallet_ledger ORDER BY id").all();
    // The last table of games to be emptied refuses: what was already deleted must come back.
    test.db.exec("CREATE TRIGGER keep_sessions BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'sessions are read-only'); END");

    const response = await reset(test);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "internal_error", message: expect.any(String) });
    expect(response.raw).not.toContain("read-only");
    expect(counts(test)).toEqual(before);
    expect(test.db.prepare("SELECT * FROM wallet_ledger ORDER BY id").all()).toEqual(ledger);
    // The game in progress is still there, and still playable; so is the demonstration.
    const socket = await test.connect();
    expect(as(await socket.ask({ t: "hello", sessionId: active }), "snapshot").view.status).toBe("active");
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").status).toBe("active");
    expect(as(await socket.ask({ t: "hello", sessionId: demo }), "snapshot").view.kind).toBe("demo");
  });

  it("does not stop a game whose prices are loading when it erased nothing", async () => {
    const test = await start();
    const release = test.loader.hold();
    const pending = test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 500 } });
    await until(() => test.loader.requests.length === 1);
    test.db.exec("CREATE TRIGGER keep_ledger BEFORE DELETE ON wallet_ledger BEGIN SELECT RAISE(ABORT, 'the ledger is read-only'); END");

    expect((await reset(test)).status).toBe(500);
    release();

    // Nothing was erased: the game that was asked for is created, on the wallet it was asked on.
    expect((await pending).status).toBe(201);
    expect(await wallet(test)).toMatchObject({ balanceEur: 9_500, committedEur: 500 });
  });

  it("wins over a game whose prices are still loading: no game appears afterwards, and the new wallet is not debited", async () => {
    const test = await start({ now: NOW });
    const { active } = await playSome(test);
    // The game in progress is given up, and another one is asked for: its prices are slow to come.
    await test.rest("DELETE", `/api/sessions/${active}`);
    const release = test.loader.hold();
    const requested = test.loader.requests.length;
    const pending = test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 3_000 } });
    await until(() => test.loader.requests.length === requested + 1);

    // Not made to wait for the load, which may take minutes.
    expect((await reset(test)).status).toBe(200);
    expect(counts(test)).toEqual(NOTHING_LEFT);
    release();
    const response = await pending;

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "session_not_active", message: expect.stringContaining("remis à zéro") });
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect(counts(test)).toEqual(NOTHING_LEFT);
    expect(await wallet(test)).toEqual({ balanceEur: 10_000, committedEur: 0, depositedEur: 10_000, canTopUp: true, entries: [{ kind: "welcome", amountEur: 10_000, at: NOW }] });
    expect(((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions).toEqual([]);

    // The way is free again: the same game, asked for after the erasure, is created and staked.
    expect((await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 3_000 } })).status).toBe(201);
    expect(await wallet(test)).toMatchObject({ balanceEur: 7_000, committedEur: 3_000 });
  });

  it("wins over a demonstration whose prices are still loading, and over a quick game that would have drawn again", async () => {
    const test = await start();
    const release = test.loader.hold();
    const demo = test.rest("POST", "/api/sessions", { body: { kind: "demo", demoId: "vagues", profile: "balanced" } });
    await until(() => test.loader.requests.length === 1);

    expect((await reset(test)).status).toBe(200);
    release();

    expect((await demo).body).toEqual({ error: "session_not_active", message: expect.stringContaining("remis à zéro") });
    expect(counts(test)).toEqual(NOTHING_LEFT);

    // A quick game whose first draw cannot be built would draw again: not once everything was erased.
    await until(() => test.deadlines.pending().length === 0);
    test.loader.failWith(new ScenarioBuildError("no_bar_in_period", "Instrument X has no bar"));
    const held = test.loader.hold();
    const quick = test.rest("POST", "/api/sessions", { body: { kind: "quick", stakeEur: 1_000 } });
    await until(() => test.loader.requests.length === 2);
    expect((await reset(test)).status).toBe(200);
    held();

    const refused = await quick;
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "session_not_active", message: expect.stringContaining("remis à zéro") });
    expect(test.loader.requests).toHaveLength(2);
    expect(counts(test)).toEqual(NOTHING_LEFT);
  });

  it("tells every connection that follows a game, and lets none of them act on it any more", async () => {
    const test = await start();
    const { finished, active } = await playSome(test);
    const playing = await test.connect();
    as(await playing.ask({ t: "hello", sessionId: active }), "snapshot");
    const watching = await test.connect();
    as(await watching.ask({ t: "hello", sessionId: active }), "snapshot");
    const reviewing = await test.connect();
    as(await reviewing.ask({ t: "hello", sessionId: finished }), "snapshot");
    const idle = await test.connect();

    expect((await reset(test)).status).toBe(200);

    // Told without having asked, as when one game is erased: the notice carries no command id.
    const notice = { t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." };
    expect(await playing.next()).toEqual(notice);
    expect(await watching.next()).toEqual(notice);
    expect(await reviewing.next()).toEqual(notice);

    // From then on every command for an erased game is refused, and the game cannot be opened again.
    const late = cmdId();
    expect(await playing.ask({ t: "advance", cmdId: late, days: 1 })).toEqual({ t: "error", cmdId: late, error: "unknown_session", message: expect.any(String) });
    expect(as(await watching.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "buy", type: "market", qty: 1 } }), "error").error).toBe("unknown_session");
    expect(as(await reviewing.ask({ t: "hello", sessionId: finished }), "error").error).toBe("unknown_session");
    // The connection that followed nothing was told nothing: its next frame answers its next message.
    expect(as(await idle.ask({ t: "hello", sessionId: active }), "error").error).toBe("unknown_session");
    for (const url of [`/api/sessions/${active}`, `/api/sessions/${finished}/result`]) expect((await test.rest("GET", url)).status).toBe(404);
    // Nothing was written by the refused commands.
    expect(counts(test)).toEqual(NOTHING_LEFT);
  });

  it("leaves a game that can start over: the same connection plays the next game, on its own scenario", async () => {
    const test = await start();
    const { active } = await playSome(test);
    const socket = await test.connect();
    const erased = as(await socket.ask({ t: "hello", sessionId: active }), "snapshot").view;
    await reset(test);
    await socket.next();

    // A game on another preset: nothing of the erased game's scenario may show through.
    const next = await createGame(test, "solo", 10_000);
    const view = as(await socket.ask({ t: "hello", sessionId: next }), "snapshot").view;

    expect(view.sessionId).toBe(next);
    expect(view.instruments.map((instrument) => instrument.id)).toEqual(["MC.PA"]);
    expect(erased.instruments.map((instrument) => instrument.id)).toEqual(["AAPL", "MC.PA", "BTCUSDT"]);
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").status).toBe("active");
    expect(await wallet(test)).toMatchObject({ balanceEur: 0, committedEur: 10_000 });
    expect(counts(test)).toEqual({ ...NOTHING_LEFT, sessions: 1, session_scenarios: 1, commands: 1, wallet_ledger: 2 });
  });

  it("keeps nothing of what it erased in memory: a game and a demonstration put back under their ids, on other prices, are read from the database", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const body = { instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"], start: "2021-03-01" };
    const demo = await createGameFrom(test, { kind: "demo", demoId: "vagues", profile: "aggressive" });
    const game = await createGameFrom(test, { ...body, kind: "custom", months: 3, stakeEur: 1_000, opponent: "aggressive" });
    // Both a few weeks in: their scenarios are parsed and the bot's play on them is kept, in memory.
    const open = async (sessionId: string, socket: TestSocket): Promise<SessionView> => as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    const watching = await test.connect();
    const playing = await test.connect();
    await open(demo, watching);
    await open(game, playing);
    for (const socket of [watching, playing]) as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 25 }), "tick");
    as(await watching.ask({ t: "advance", cmdId: cmdId(), days: 25 }), "tick");
    const before = { demo: await open(demo, watching), game: await open(game, playing) };
    expect(new Set(before.game.opponentEquityByDay).size).toBeGreaterThan(10);

    // What a copy of the database holds of them.
    const rowsOf = (table: string, column: string, id: string) => test.db.prepare(`SELECT * FROM ${table} WHERE ${column} = ?`).all(id);
    const saved = { sessions: rowsOf("sessions", "id", game), session_scenarios: rowsOf("session_scenarios", "session_id", game), demos: rowsOf("demos", "id", demo) };

    expect((await reset(test)).status).toBe(200);
    for (const socket of [watching, playing]) expect(as(await socket.next(), "error").error).toBe("unknown_session");
    expect(counts(test)).toEqual(NOTHING_LEFT);

    // The copy is put back under the same ids, the prices of two assets swapped. Whatever the server
    // still held of the erased ones (a parsed scenario, a run of the bot) would now be wrong.
    const swapped = (json: unknown): { scenario: Scenario; json: string } => {
      const scenario = JSON.parse(String(json)) as Scenario;
      const apple = scenario.bars.AAPL ?? [];
      scenario.bars.AAPL = scenario.bars["MC.PA"] ?? [];
      scenario.bars["MC.PA"] = apple;
      return { scenario, json: JSON.stringify(scenario) };
    };
    const scenarios = { game: swapped(saved.session_scenarios[0]?.scenario_json), demo: swapped(saved.demos[0]?.scenario_json) };
    const restore = (table: string, row: Record<string, unknown> | undefined, changes: Record<string, string> = {}): void => {
      const values = { ...row, ...changes };
      const columns = Object.keys(values);
      test.db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(...(Object.values(values) as Array<string | number | null>));
    };
    restore("sessions", saved.sessions[0]);
    restore("session_scenarios", saved.session_scenarios[0], { scenario_json: scenarios.game.json });
    restore("demos", saved.demos[0], { scenario_json: scenarios.demo.json });

    const after = { demo: await open(demo, watching), game: await open(game, playing) };

    // The prices shown are the ones now stored, and the bot has played on them.
    for (const [which, view] of Object.entries(after)) {
      const previous = before[which as "demo" | "game"];
      expect(view.day).toBe(previous.day);
      expect(view.bars.AAPL).toEqual(previous.bars["MC.PA"]);
      expect(view.bars["MC.PA"]).toEqual(previous.bars.AAPL);
      expect(view.bars.AAPL).not.toEqual(previous.bars.AAPL);
    }
    expect(after.game.opponentEquityByDay).toEqual(runBot(scenarios.game.scenario, "aggressive", after.game.day).state.equityByDay);
    expect(after.game.opponentEquityByDay).not.toEqual(before.game.opponentEquityByDay);
    const shown = decideBot(scenarios.demo.scenario, runBot(scenarios.demo.scenario, "aggressive", after.demo.day)).run;
    expect(after.demo.equityByDay).toEqual(shown.state.equityByDay);
    expect(after.demo.cards).toEqual(shown.cards);
    expect(after.demo.equityByDay).not.toEqual(before.demo.equityByDay);
  });
});
