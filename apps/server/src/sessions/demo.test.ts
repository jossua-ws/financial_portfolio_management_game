/**
 * The commented demonstration: the bot plays a fixed period, the player watches, and the clock stops
 * on each decision worth reading. It is not a game: no stake, no wallet, no place in the list.
 */
import type { BotRun, DecisionCard, Scenario } from "@portfolio-game/engine";
import { applyCommand, BOT_PROFILES, createBotRun, decideBot, runBot, settledCards, stepBot } from "@portfolio-game/engine";
import { RESET_CONFIRMATION } from "@portfolio-game/protocol";
import type { DemosResponse, ServerMessage, SessionsResponse, SessionSummary, SessionView, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { addMonths } from "./period.ts";
import { DEMO_REMEMBERED_COMMANDS } from "./demoGames.ts";
import { DEMO_STAKE_EUR, demoPeriodView, DEMOS } from "./demos.ts";
import { PRESETS } from "./presets.ts";
import type { TestApp, TestSocket } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, cmdId, createGame, createGameFrom, finishGame, startApp, TEST_DEMOS } from "../testing/harness.ts";

afterEach(cleanup);

type Tick = Extract<ServerMessage, { t: "tick" }>;

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

const demo = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({ kind: "demo", demoId: "vagues", profile: "balanced", ...overrides });

interface Watched {
  test: TestApp;
  sessionId: string;
  scenario: Scenario;
  socket: TestSocket;
  view: SessionView;
}

async function watch(body: Record<string, unknown> = demo(), running?: TestApp): Promise<Watched> {
  const test = running ?? (await startApp({ scenario: BOT_MARKET }));
  const sessionId = await createGameFrom(test, body);
  const scenario = test.loader.scenarios.at(-1);
  if (!scenario) throw new Error("no scenario was loaded");
  const socket = await test.connect();
  const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
  return { test, sessionId, scenario, socket, view };
}

async function advance(socket: TestSocket, days: number): Promise<Tick> {
  return as(await socket.ask({ t: "advance", cmdId: cmdId("advance"), days }), "tick");
}

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

async function sessions(test: TestApp): Promise<SessionSummary[]> {
  return ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions;
}

/** What the demonstration must show on `day`: the engine's own run, its decisions of that day taken. */
function shownOn(scenario: Scenario, profile: keyof typeof BOT_PROFILES, day: number): BotRun {
  return decideBot(scenario, runBot(scenario, profile, day)).run;
}

const isMajor = (card: DecisionCard): boolean => card.importance === "major";

describe("the catalogue of demonstrations", () => {
  it("lists the periods that can be watched", async () => {
    const test = await startApp();

    const response = await test.rest("GET", "/api/demos");

    expect(response.status).toBe(200);
    const { demos } = response.body as DemosResponse;
    expect(demos.map((entry) => entry.id)).toEqual(["vagues", "ete"]);
    expect(demos[0]).toEqual({
      id: "vagues",
      title: "Démonstration de test",
      description: "Trois actifs sur trois mois.",
      instruments: [
        { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
        { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
        { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
      ],
      start: "2021-03-01",
      end: "2021-05-28",
    });
  });

  it("ships two periods of about three months on three known instruments, apart from the periods proposed as games", () => {
    expect(DEMOS).toHaveLength(2);
    expect(new Set(DEMOS.map((entry) => entry.id)).size).toBe(2);
    for (const entry of DEMOS) {
      const view = demoPeriodView(entry);
      expect(view.instruments).toHaveLength(3);
      expect(view.title.length).toBeLessThanOrEqual(40);
      expect(view.description.length).toBeGreaterThan(40);
      // Between two and a half and three and a half months.
      expect(entry.end > addMonths(entry.start, 2)).toBe(true);
      expect(entry.end < addMonths(entry.start, 4)).toBe(true);
      // Watching a demonstration must not give away a game the player can stake on.
      for (const preset of PRESETS) expect(entry.end < preset.start || entry.start > preset.end).toBe(true);
    }
  });
});

describe("starting a demonstration", () => {
  it("stakes nothing, touches no wallet, and is not a game: not listed, not in progress", async () => {
    const { test, sessionId, view } = await watch();

    expect(test.loader.requests).toEqual([
      { id: "vagues", instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"], start: "2021-03-01", end: "2021-05-28", feeRate: 0.001, startingCashEur: DEMO_STAKE_EUR },
    ]);
    expect(view).toMatchObject({ sessionId, kind: "demo", status: "active", bot: { profile: "balanced" }, stakeEur: 10_000, opponentEquityByDay: null });
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);
    expect(await sessions(test)).toEqual([]);
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n)).toBe(0);

    // Nothing is locked: the wallet can be topped up and a game started beside it.
    expect((await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 100 } })).status).toBe(200);
    const game = await createGame(test, "trio", 10_100);
    expect((await sessions(test)).map((session) => session.sessionId)).toEqual([game]);
    expect(await wallet(test)).toMatchObject({ balanceEur: 0, committedEur: 10_100, canTopUp: false });
  });

  it("can be started while a game is in progress, and leaves that game alone", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await createGame(test, "trio", 4_000);
    const before = await wallet(test);

    const { sessionId, socket } = await watch(demo({ profile: "aggressive" }), test);
    await advance(socket, 10);

    expect(await wallet(test)).toEqual(before);
    expect((await sessions(test)).map((session) => [session.sessionId, session.status])).toEqual([[game, "active"]]);
    // Both can be followed, each on its own connection.
    const other = await test.connect();
    expect(as(await other.ask({ t: "hello", sessionId: game }), "snapshot").view).toMatchObject({ kind: "preset", status: "active", equityByDay: [4_000] });
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view.kind).toBe("demo");
    await finishGame(test, game);
    expect((await sessions(test)).map((session) => session.status)).toEqual(["finished"]);
  });

  it.each([
    ["an unknown period", demo({ demoId: "nope" }), 404, "unknown_demo"],
    ["an unknown bot", demo({ profile: "reckless" }), 400, "invalid_body"],
    ["no bot", demo({ profile: undefined }), 400, "invalid_body"],
    ["the bot \"none\"", demo({ profile: "none" }), 400, "invalid_body"],
    ["no period", demo({ demoId: undefined }), 400, "invalid_body"],
  ])("refuses %s", async (_label, body, status, error) => {
    const test = await startApp({ scenario: BOT_MARKET });

    const response = await test.rest("POST", "/api/sessions", { body });

    expect(response.status).toBe(status);
    expect(response.body).toEqual({ error, message: expect.any(String) });
    expect(test.loader.requests).toEqual([]);
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM demos").get()?.n)).toBe(0);
  });

  it("answers 503 when the prices of its period cannot be loaded, and keeps the previous demonstration", async () => {
    const { test, sessionId } = await watch();
    test.loader.failWith(new Error("getaddrinfo ENOTFOUND query1.finance.yahoo.com"));

    const response = await test.rest("POST", "/api/sessions", { body: demo({ demoId: "ete" }) });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("connexion") });
    expect(response.raw).not.toContain("yahoo");
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).status).toBe(200);
  });

  it("replaces the previous one, and tells the connection that was showing it", async () => {
    const { test, sessionId: first, socket } = await watch();
    await advance(socket, 5);

    const second = await createGameFrom(test, demo({ demoId: "ete", profile: "prudent" }));

    expect(second).not.toBe(first);
    expect(await socket.next()).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "error").error).toBe("unknown_session");
    expect((await test.rest("GET", `/api/sessions/${first}`)).status).toBe(404);
    expect(test.db.prepare("SELECT id, demo_id FROM demos").all()).toEqual([{ id: second, demo_id: "ete" }]);
    expect(as(await socket.ask({ t: "hello", sessionId: second }), "snapshot").view).toMatchObject({ kind: "demo", bot: { profile: "prudent" }, title: "Autre démonstration de test" });
  });
});

describe("watching a demonstration", () => {
  it("opens on the eve of the first day, with the bot's first decisions already taken", async () => {
    const { scenario, view } = await watch(demo({ profile: "aggressive" }));
    const day = scenario.startIndex - 1;
    const run = shownOn(scenario, "aggressive", day);

    expect(view.day).toBe(day);
    expect(view.days).toEqual(scenario.days.slice(0, scenario.startIndex));
    expect(view.totalDays).toBe(scenario.days.length - scenario.startIndex);
    expect(view.title).toBe("Démonstration de test");
    expect(view.shortTitle).toBe("Démonstration de test");
    expect(view.equityByDay).toEqual([10_000]);
    // The books are the bot's: its cards, its orders waiting for tomorrow's open, nothing executed yet.
    expect(view.cards).toEqual(run.cards);
    expect(view.cards?.length).toBeGreaterThan(0);
    for (const card of view.cards ?? []) expect(card).toMatchObject({ kind: "decision", day, action: "buy" });
    expect(view.account.openOrders).toEqual(run.state.account.orders);
    expect(view.account.openOrders.length).toBeGreaterThan(0);
    expect(view.fills).toEqual([]);
    expect(view.account).toMatchObject({ cashEur: 10_000, equityEur: 10_000, positions: [] });
  });

  it("moves one day at a time: yesterday's orders are executed, then the bot decides on the new close", async () => {
    const { scenario, socket, view } = await watch(demo({ profile: "aggressive" }));
    const before = shownOn(scenario, "aggressive", view.day);

    const tick = await advance(socket, 1);

    const after = shownOn(scenario, "aggressive", view.day + 1);
    expect(tick).toMatchObject({ status: "active", day: view.day + 1, newOpponentEquity: null });
    expect(tick.newDays).toEqual([scenario.days[view.day + 1]]);
    expect(tick.newEquity).toEqual(after.state.equityByDay.slice(-1));
    expect(tick.newFills).toEqual(after.state.account.fills.slice(before.state.account.fills.length));
    expect(tick.newFills.length).toBeGreaterThan(0);
    expect(tick.newCards).toEqual(after.cards.slice(before.cards.length));
    expect(tick.account.positions.length).toBeGreaterThan(0);
    expect(tick.account.cashEur).toBeLessThan(10_000);
    expect(tick.events.some((event) => event.type === "fill")).toBe(true);
    for (const [id, series] of Object.entries(tick.newBars)) expect(series).toEqual(scenario.bars[id]?.slice(view.day + 1, view.day + 2));
  });

  it("stops the clock on the first day that brings a major card, however many days were asked for", async () => {
    const { sessionId, scenario, socket, view } = await watch();
    // The engine's own account of the days on which something worth reading happens.
    let run = decideBot(scenario, createBotRun(scenario, "balanced")).run;
    const majorDays: number[] = [];
    while (run.state.status === "active") {
      const moved = stepBot(scenario, run);
      const decided = decideBot(scenario, moved.run);
      run = decided.run;
      if ([...moved.cards, ...decided.cards].some(isMajor)) majorDays.push(run.state.day);
    }
    expect(majorDays.length).toBeGreaterThanOrEqual(4);

    let day = view.day;
    const stops: number[] = [];
    let cards = [...(view.cards ?? [])];
    let status = "active";
    while (status === "active") {
      const tick = await advance(socket, 30);
      const moved = tick.day - day;
      // Never past a day that brings a major card, and never short of the 30 days without one.
      expect(tick.newDays).toHaveLength(moved);
      expect(tick.newEquity).toHaveLength(moved);
      expect(tick.pause).toBe((tick.newCards ?? []).some(isMajor));
      if (tick.pause) {
        stops.push(tick.day);
        // The cards to read are those of the day the clock stopped on; nothing major came before it.
        expect((tick.newCards ?? []).filter(isMajor).every((card) => card.day === tick.day)).toBe(true);
      } else if (tick.status === "active") expect(moved).toBe(30);
      cards = [...cards, ...(tick.newCards ?? [])];
      day = tick.day;
      status = tick.status;
    }

    expect(stops).toEqual(majorDays);
    expect(day).toBe(scenario.days.length - 1);
    // Everything the bot said, in order, and nothing twice.
    const whole = runBot(scenario, "balanced");
    expect(cards).toEqual(whole.cards);
    const last = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(last).toMatchObject({ status: "finished", day: scenario.days.length - 1 });
    // Over, it shows the cards of what took place (see "the end of a demonstration").
    expect(last.cards).toEqual(settledCards(whole));
    expect(last.equityByDay).toEqual(whole.state.equityByDay);
    expect(last.fills).toEqual(whole.state.account.fills);
    expect(last.account.openOrders).toEqual([]);
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "error").error).toBe("session_finished");
  });

  it("does not stop for a card of housekeeping: a stop that follows the price up is read later", async () => {
    const { scenario, socket } = await watch();
    const whole = runBot(scenario, "balanced");
    const minor = whole.cards.find((card) => !isMajor(card) && !whole.cards.some((other) => isMajor(other) && other.day === card.day));
    if (!minor) throw new Error("on this market the balanced bot has no day with only a minor card");
    expect(minor.action).toBe("move_stop");

    let tick = await advance(socket, 1);
    while (tick.day < minor.day) tick = await advance(socket, 1);

    expect(tick.day).toBe(minor.day);
    expect(tick.newCards).toContainEqual(minor);
    expect(tick.pause).toBe(false);
  });

  it.each([
    ["an order", { t: "place", order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 500 } }],
    ["a cancellation", { t: "cancel", orderId: "o1" }],
  ])("takes no command but the clock's: %s is refused and changes nothing", async (_label, command) => {
    const { sessionId, socket, view } = await watch(demo({ profile: "aggressive" }));
    const id = cmdId();

    const answer = await socket.ask({ ...command, cmdId: id });

    expect(answer).toEqual({ t: "error", cmdId: id, error: "invalid_message", message: expect.stringContaining("démonstration") });
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(view);
  });

  it("applies a command once: sent again, it is answered with the snapshot", async () => {
    const { sessionId, socket } = await watch(demo({ profile: "aggressive" }));
    const command = { t: "advance", cmdId: cmdId("repeat"), days: 1 };

    const tick = as(await socket.ask(command), "tick");
    const repeated = as(await socket.ask(command), "snapshot");

    expect(repeated.view.day).toBe(tick.day);
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(repeated.view);
    expect((await advance(socket, 1)).day).toBe(tick.day + 1);
  });

  it("applies a command once even when it comes back after others: the clock does not move a third time", async () => {
    const { test, sessionId, socket, view } = await watch(demo({ profile: "aggressive" }));
    const first = { t: "advance", cmdId: cmdId("first"), days: 1 };
    const second = { t: "advance", cmdId: cmdId("second"), days: 1 };

    expect(as(await socket.ask(first), "tick").day).toBe(view.day + 1);
    expect(as(await socket.ask(second), "tick").day).toBe(view.day + 2);
    // The answer to the first one was lost: the client sends it again, after the second went through.
    const repeated = as(await socket.ask(first), "snapshot");

    expect(repeated.view.day).toBe(view.day + 2);
    expect(as(await socket.ask(second), "snapshot").view).toEqual(repeated.view);
    expect(as(await socket.ask(first), "snapshot").view).toEqual(repeated.view);
    expect(JSON.parse(String(test.db.prepare("SELECT recent_cmd_ids FROM demos").get()?.recent_cmd_ids))).toEqual([first.cmdId, second.cmdId]);

    // The same after a restart, from another connection: what was applied is stored with the demonstration.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    as(await again.ask({ t: "hello", sessionId }), "snapshot");
    expect(as(await again.ask(first), "snapshot").view).toEqual(repeated.view);
    expect((await advance(again, 1)).day).toBe(view.day + 3);

    // A `finish` sent again after it ended the demonstration is not an error either, even after a refused command.
    const finish = { t: "finish", cmdId: cmdId("finish") };
    as(await again.ask(finish), "tick");
    expect(as(await again.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "error").error).toBe("session_finished");
    expect(as(await again.ask(finish), "snapshot").view.status).toBe("finished");
    expect(as(await again.ask(second), "snapshot").view.status).toBe("finished");
  });

  it("remembers its last 32 commands, and no more", async () => {
    expect(DEMO_REMEMBERED_COMMANDS).toBe(32);
    const { test, socket, view } = await watch(demo({ profile: "prudent" }));
    const oldest = { t: "advance", cmdId: cmdId("oldest"), days: 1 };
    const next = { t: "advance", cmdId: cmdId("next"), days: 1 };
    as(await socket.ask(oldest), "tick");
    as(await socket.ask(next), "tick");
    for (let command = 0; command < 30; command++) await advance(socket, 1);
    const stored = (): string[] => JSON.parse(String(test.db.prepare("SELECT recent_cmd_ids FROM demos").get()?.recent_cmd_ids)) as string[];

    // 32 commands were applied: all of them are remembered, the oldest included.
    expect(stored()).toHaveLength(32);
    expect(as(await socket.ask(oldest), "snapshot").view.day).toBe(view.day + 32);

    // One more pushes the oldest out: the list does not grow with the length of the demonstration.
    await advance(socket, 1);
    expect(stored()).toHaveLength(32);
    expect(stored()[0]).toBe(next.cmdId);
    expect(as(await socket.ask(next), "snapshot").view.day).toBe(view.day + 33);
  });

  it("shows the same thing after a reload and after a restart: only the day is stored", async () => {
    const { test, sessionId, scenario, socket } = await watch(demo({ profile: "aggressive" }));
    await advance(socket, 30);
    const tick = await advance(socket, 5);
    const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    const run = shownOn(scenario, "aggressive", tick.day);
    expect(view.cards).toEqual(run.cards);
    expect(view.equityByDay).toEqual(run.state.equityByDay);
    expect(view.account.openOrders).toEqual(run.state.account.orders.filter((order) => order.status === "open"));

    const reloaded = await test.connect();
    expect(as(await reloaded.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(view);

    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    expect(as(await again.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(view);
    // Not a game after the restart either.
    expect(await sessions(restarted)).toEqual([]);
    expect(await wallet(restarted)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect((await advance(again, 1)).day).toBe(tick.day + 1);
  });

  it("plays with the parameters frozen when it was started", async () => {
    const { test, sessionId, scenario, socket } = await watch();
    expect(JSON.parse(String(test.db.prepare("SELECT profile_json FROM demos").get()?.profile_json))).toEqual(BOT_PROFILES.balanced);
    // Far enough for the bot to have bought and been stopped out a few times.
    for (let day = scenario.startIndex; day < scenario.startIndex + 45; day++) await advance(socket, 1);
    const formerly = { ...BOT_PROFILES.balanced, riskPerTrade: 0.004, maxPositionWeight: 0.12 };
    test.db.prepare("UPDATE demos SET profile_json = ?").run(JSON.stringify(formerly));
    await test.stop();

    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    const { view } = as(await again.ask({ t: "hello", sessionId }), "snapshot");

    expect(view.equityByDay).toEqual(decideBot(scenario, runBot(scenario, formerly, view.day)).run.state.equityByDay);
    expect(view.equityByDay).not.toEqual(shownOn(scenario, "balanced", view.day).state.equityByDay);
  });
});

describe("the end of a demonstration", () => {
  it("can be ended by the player: the bot's pending orders are cancelled and nothing is paid to anyone", async () => {
    const { test, sessionId, socket } = await watch(demo({ profile: "aggressive" }));
    const tick = await advance(socket, 3);

    const finish = { t: "finish", cmdId: cmdId("finish") };
    const ended = as(await socket.ask(finish), "tick");

    expect(ended).toMatchObject({ status: "finished", day: tick.day, newDays: [], newEquity: [], pause: false });
    expect(ended.account.openOrders).toEqual([]);
    expect(ended.events.at(-1)).toMatchObject({ type: "finished" });
    // Ended, it can still be read; it takes no further command.
    const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    expect(view).toMatchObject({ status: "finished", day: tick.day });
    expect(view.account.openOrders).toEqual([]);
    expect(as(await socket.ask(finish), "snapshot").view).toEqual(view);
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "error").error).toBe("session_finished");
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM results").get()?.n)).toBe(0);

    // The same after a restart.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    expect(as(await again.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(view);
  });

  it("shows, once ended, the cards of what took place: a decision the end cancelled is gone, what was executed stays", async () => {
    // Ended on its very first evening: the bot had decided its first purchases, and none was executed.
    const early = await watch(demo({ profile: "aggressive" }));
    expect(early.view.cards?.length).toBeGreaterThan(0);
    for (const card of early.view.cards ?? []) expect(card).toMatchObject({ kind: "decision", action: "buy" });

    const ended = as(await early.socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    const nothing = as(await early.socket.ask({ t: "hello", sessionId: early.sessionId }), "snapshot").view;

    // The end adds no card, and says which orders it cancelled; the demonstration, read again, tells of no purchase.
    expect(ended.newCards).toEqual([]);
    expect(ended.events.filter((event) => event.type === "order_cancelled").length).toBeGreaterThan(0);
    expect(nothing).toMatchObject({ status: "finished", cards: [], fills: [] });
    expect(nothing.account).toMatchObject({ cashEur: 10_000, positions: [], openOrders: [] });

    // Ended later, on an evening the bot decided something: what it had done until then stays, that decision goes.
    const { sessionId, scenario, socket } = await watch(demo({ profile: "aggressive" }), early.test);
    let tick = await advance(socket, 30);
    const decidedSomething = (): boolean => (tick.newCards ?? []).some((card) => card.kind === "decision" && card.day === tick.day && (card.action === "buy" || card.action === "sell"));
    while (tick.status === "active" && (tick.day < scenario.startIndex + 10 || !decidedSomething())) tick = await advance(socket, 30);
    expect(tick.status).toBe("active");
    const shown = shownOn(scenario, "aggressive", tick.day);
    const before = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(before.cards).toEqual(shown.cards);

    as(await socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    const after = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;

    const finished = applyCommand(scenario, shown.state, { type: "finish" }).state;
    const took = settledCards({ state: finished, cards: shown.cards });
    expect(after.cards).toEqual(took);
    expect(took.length).toBeLessThan(shown.cards.length);
    expect(took.length).toBeGreaterThan(0);
    // Every card that is gone is a decision of that last evening; every fill has kept its card.
    for (const card of shown.cards.filter((candidate) => !took.includes(candidate))) expect(card).toMatchObject({ kind: "decision", day: tick.day });
    expect(after.fills).toEqual(shown.state.account.fills);
    expect(after.fills.length).toBeGreaterThan(0);
    // The same after a restart.
    await early.test.stop();
    const restarted = await startApp({ dbPath: early.test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    expect(as(await again.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(after);
  });

  it("has a summary, and neither a result nor an analysis", async () => {
    const { test, sessionId, scenario, socket } = await watch(demo({ profile: "aggressive" }));
    const tick = await advance(socket, 4);

    const summary = (await test.rest("GET", `/api/sessions/${sessionId}`)).body as SessionSummary;
    expect(summary).toEqual({
      sessionId,
      kind: "demo",
      presetId: null,
      title: "Démonstration de test",
      start: "2021-03-01",
      end: "2021-05-28",
      instruments: scenario.instruments,
      status: "active",
      stakeEur: 10_000,
      daysPlayed: 4,
      totalDays: scenario.days.length - scenario.startIndex,
      equityEur: tick.account.equityEur,
      returnPct: (tick.account.equityEur / 10_000 - 1) * 100,
      opponent: "none",
      opponentReturnPct: null,
      createdAt: expect.any(String),
      finishedAt: null,
    });

    for (const url of [`/api/sessions/${sessionId}/result`, `/api/sessions/${sessionId}/debrief`]) {
      const response = await test.rest("GET", url);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "not_found", message: expect.stringContaining("démonstration") });
    }
    const asked = await test.rest("POST", `/api/sessions/${sessionId}/debrief/ai`, { body: {} });
    expect(asked.status).toBe(404);
    expect(test.aiRequests).toEqual([]);
  });

  it("is deleted on request, at any status, with nothing to give back", async () => {
    const { test, sessionId, socket } = await watch();
    await advance(socket, 2);
    as(await socket.ask({ t: "finish", cmdId: cmdId() }), "tick");
    const before = await wallet(test);

    const response = await test.rest("DELETE", `/api/sessions/${sessionId}`);

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ refundedEur: 0, wallet: before });
    expect(await socket.next()).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    expect(as(await socket.ask({ t: "hello", sessionId }), "error").error).toBe("unknown_session");
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM demos").get()?.n)).toBe(0);
    expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(404);
  });

  it("goes with the rest when everything is erased", async () => {
    const { test, sessionId, socket } = await watch();
    await advance(socket, 2);

    const response = await test.rest("POST", "/api/settings/reset", { body: { confirm: RESET_CONFIRMATION } });

    expect(response.status).toBe(200);
    expect(await socket.next()).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM demos").get()?.n)).toBe(0);
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).status).toBe(404);
    // And a new one starts from scratch.
    const next = await watch(demo(), test);
    expect(next.view.day).toBe(next.scenario.startIndex - 1);
  });

  it("is only reachable by the interface, like every request that changes something", async () => {
    const test = await startApp({ scenario: BOT_MARKET });

    const foreign = await test.rest("POST", "/api/sessions", { body: demo(), headers: { origin: "https://evil.example" } });
    const form = await test.rest("POST", "/api/sessions", { body: JSON.stringify(demo()), headers: { "content-type": "text/plain" } });

    expect(foreign.status).toBe(403);
    expect(form.status).toBe(415);
    expect(test.loader.requests).toEqual([]);
    expect(TEST_DEMOS.map((entry) => entry.id)).toContain("vagues");
  });
});
