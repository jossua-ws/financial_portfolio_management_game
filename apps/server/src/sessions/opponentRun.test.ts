/**
 * The bot's run beside a game, as the engine sees it: how often the server asks the engine to play,
 * and what becomes of a game when the engine fails to. The engine's two entry points of a run are
 * wrapped for this file: every call is counted, and they can be made to fail like a defect would.
 * What the tests compare against (`runBot`) plays inside the engine and goes through neither.
 */
import type { Scenario } from "@portfolio-game/engine";
import { runBot } from "@portfolio-game/engine";
import type { ServerMessage, SessionResultResponse, SessionSummary, SessionView, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { TestApp, TestSocket } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, cmdId, createGameFrom, startApp } from "../testing/harness.ts";

const engine = vi.hoisted(() => ({ runsCreated: 0, daysStepped: 0, defect: false }));

vi.mock("@portfolio-game/engine", async (importOriginal) => {
  const real = await importOriginal<typeof import("@portfolio-game/engine")>();
  const createBotRun: typeof real.createBotRun = (...args) => {
    if (engine.defect) throw new Error("a defect in the bot's code");
    engine.runsCreated += 1;
    return real.createBotRun(...args);
  };
  const stepBot: typeof real.stepBot = (...args) => {
    if (engine.defect) throw new Error("a defect in the bot's code");
    engine.daysStepped += 1;
    return real.stepBot(...args);
  };
  return { ...real, createBotRun, stepBot };
});

afterEach(async () => {
  engine.defect = false;
  await cleanup();
});

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

const GAME = { kind: "custom", start: "2021-03-01", months: 3, instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"], stakeEur: 10_000, opponent: "balanced" };

interface Played {
  test: TestApp;
  sessionId: string;
  scenario: Scenario;
  socket: TestSocket;
  view: SessionView;
}

async function start(options: Parameters<typeof startApp>[0] = {}): Promise<Played> {
  const test = await startApp({ scenario: BOT_MARKET, ...options });
  const sessionId = await createGameFrom(test, GAME);
  const scenario = test.loader.scenarios[0];
  if (!scenario) throw new Error("no scenario was loaded");
  const socket = await test.connect();
  const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
  return { test, sessionId, scenario, socket, view };
}

async function advance(socket: TestSocket, days: number): Promise<Extract<ServerMessage, { t: "tick" }>> {
  return as(await socket.ask({ t: "advance", cmdId: cmdId("advance"), days }), "tick");
}

/** What the engine was asked since the last call. */
function asked(): { runsCreated: number; daysStepped: number } {
  const counted = { runsCreated: engine.runsCreated, daysStepped: engine.daysStepped };
  engine.runsCreated = 0;
  engine.daysStepped = 0;
  return counted;
}

describe("the bot's run is kept between two commands", () => {
  it("is started once, then stepped one day for each day the player plays, and for nothing else", async () => {
    asked();
    const { test, sessionId, scenario, socket } = await start();
    // Opening the game starts the run, on the eve of the first day: nothing to step yet.
    expect(asked()).toEqual({ runsCreated: 1, daysStepped: 0 });

    // Day by day, as the interface plays: one day of the bot for one day of the player, never the
    // whole game again from its first day.
    for (let day = 1; day <= 40; day++) {
      await advance(socket, 1);
      expect(asked(), `day ${day}`).toEqual({ runsCreated: 0, daysStepped: 1 });
    }
    await advance(socket, 12);
    expect(asked()).toEqual({ runsCreated: 0, daysStepped: 12 });

    // What moves no day asks nothing of the engine: an order, a reload, another connection, a
    // command sent twice, the summary and the list of games.
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 500 } });
    const repeated = { t: "advance", cmdId: cmdId("repeat"), days: 3 };
    as(await socket.ask(repeated), "tick");
    expect(asked()).toEqual({ runsCreated: 0, daysStepped: 3 });
    as(await socket.ask(repeated), "snapshot");
    as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    const other = await test.connect();
    const { view } = as(await other.ask({ t: "hello", sessionId }), "snapshot");
    await test.rest("GET", `/api/sessions/${sessionId}`);
    await test.rest("GET", "/api/sessions");
    expect(asked()).toEqual({ runsCreated: 0, daysStepped: 0 });
    // And what was kept is the right run: the curve is the engine's own, to the day.
    expect(view.opponentEquityByDay).toEqual(runBot(scenario, "balanced", view.day).state.equityByDay);

    // Ending the game reads the run where it stands: the bot does not play a day the player did not.
    as(await socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    const result = (await test.rest("GET", `/api/sessions/${sessionId}/result`)).body as SessionResultResponse;
    expect(asked()).toEqual({ runsCreated: 0, daysStepped: 0 });
    expect(result.opponent?.equityByDay).toEqual(runBot(scenario, "balanced", view.day).state.equityByDay);
  });

  it("is played again from the first day after a restart, once", async () => {
    const { test, sessionId, scenario, socket } = await start();
    await advance(socket, 30);
    const tick = await advance(socket, 7);
    await test.stop();
    asked();

    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    const { view } = as(await again.ask({ t: "hello", sessionId }), "snapshot");

    // Nothing of the run was stored: the 37 days are played again, and only then.
    expect(asked()).toEqual({ runsCreated: 1, daysStepped: 37 });
    expect(view.opponentEquityByDay).toEqual(runBot(scenario, "balanced", tick.day).state.equityByDay);
    as(await again.ask({ t: "hello", sessionId }), "snapshot");
    await advance(again, 1);
    expect(asked()).toEqual({ runsCreated: 0, daysStepped: 1 });
  });
});

describe("a game whose bot cannot be played", () => {
  async function wallet(test: TestApp): Promise<WalletResponse> {
    return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
  }

  it("goes on alone: every command is still answered, the game ends and is paid, and the failure is reported once", async () => {
    const { test, sessionId, socket, view } = await start({ captureLogs: true });
    const first = await advance(socket, 5);
    expect(view.bot).toEqual({ profile: "balanced" });
    expect(first.newOpponentEquity).toHaveLength(5);

    // From now on the bot's code fails on every call.
    engine.defect = true;

    // The clock moves, with the player's own figures and without the opponent's.
    const tick = await advance(socket, 5);
    expect(tick).toMatchObject({ status: "active", day: first.day + 5, newOpponentEquity: null });
    expect(tick.newEquity).toHaveLength(5);
    // Orders are taken, the game can be opened again, here and on another connection.
    const placed = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 } }), "ack");
    expect(placed.rejected).toBeUndefined();
    const reopened = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(reopened).toMatchObject({ status: "active", day: first.day + 5, bot: null, opponentEquityByDay: null });
    const other = await test.connect();
    expect(as(await other.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(reopened);
    const filled = await advance(socket, 3);
    expect(filled.newFills).toHaveLength(1);
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).status).toBe(200);

    // The game ends like any other: its result is stored and the wallet is paid.
    const ended = as(await socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    expect(ended).toMatchObject({ status: "finished", newOpponentEquity: null });
    const result = await test.rest("GET", `/api/sessions/${sessionId}/result`);
    expect(result.status).toBe(200);
    const body = result.body as SessionResultResponse;
    expect(body.opponent).toBeNull();
    expect(body.fills).toHaveLength(1);
    expect(body.benchmark).not.toBeNull();
    // The summary still names the bot the game was started against; it has no return to tell.
    expect(body.summary).toMatchObject({ status: "finished", opponent: "balanced", opponentReturnPct: null });
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).body as SessionSummary).toEqual(body.summary);
    expect((await test.rest("GET", `/api/sessions/${sessionId}/debrief`)).status).toBe(200);
    const paid = await wallet(test);
    expect(paid.committedEur).toBe(0);
    expect(paid.entries[0]).toMatchObject({ kind: "payout", amountEur: body.payoutEur });
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view).toMatchObject({ status: "finished", bot: null, opponentEquityByDay: null });

    // Reported, and not at every one of the commands above.
    const reports = test.logs.filter((line) => line.includes("the opponent's play could not be computed"));
    expect(reports).toHaveLength(1);
    expect(reports[0]).toContain("a defect in the bot's code");
  });

  it("starts alone when the bot fails from its first day, and finds its opponent again once the engine plays", async () => {
    engine.defect = true;
    const { test, sessionId, scenario, socket, view } = await start();

    expect(view).toMatchObject({ status: "active", bot: null, opponentEquityByDay: null });
    const tick = await advance(socket, 10);
    expect(tick.newOpponentEquity).toBeNull();
    expect(tick.newEquity).toHaveLength(10);

    // The defect is gone (a corrected version of the game): the bot plays the days it missed.
    engine.defect = false;
    const mended = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(mended.bot).toEqual({ profile: "balanced" });
    expect(mended.opponentEquityByDay).toEqual(runBot(scenario, "balanced", tick.day).state.equityByDay);
    expect((await wallet(test)).committedEur).toBe(10_000);
  });
});
