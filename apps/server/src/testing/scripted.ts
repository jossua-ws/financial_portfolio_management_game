/**
 * Whole games played over the WebSocket by a script, for the tests of the result and of the debrief:
 * a player who makes the classic mistakes, and one who plays by the book. Not imported by production code.
 */
import type { Scenario } from "@portfolio-game/engine";
import type { DebriefResponse, ServerMessage, SessionResultResponse } from "@portfolio-game/protocol";
import type { TestApp, TestSocket } from "./harness.ts";
import { cmdId, createGameFrom } from "./harness.ts";

type Tick = Extract<ServerMessage, { t: "tick" }>;

/** A game in progress, driven day by day. */
export interface ScriptedGame {
  test: TestApp;
  sessionId: string;
  scenario: Scenario;
  socket: TestSocket;
  /** Index of the day the game is on. */
  day(): number;
  /** Places an order after the close of the current day; fails the test when it is refused. */
  place(order: Record<string, unknown>): Promise<void>;
  /** Moves the clock to the given day index, 30 days at a time. Stops early when the game ends. */
  advanceTo(day: number): Promise<void>;
  /** Ends the game where it stands. */
  finish(): Promise<void>;
  /** Plays to the last day of the period. */
  playOut(): Promise<void>;
  result(): Promise<SessionResultResponse>;
  debrief(): Promise<DebriefResponse>;
}

/** Three months on three assets: the period the scripted games are played on. */
export function scriptedGame(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return { kind: "custom", start: "2021-03-01", months: 3, instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"], stakeEur: 10_000, ...overrides };
}

export async function startScripted(test: TestApp, body: Record<string, unknown> = scriptedGame()): Promise<ScriptedGame> {
  const sessionId = await createGameFrom(test, body);
  const scenario = test.loader.scenarios.at(-1);
  if (!scenario) throw new Error("no scenario was loaded");
  const socket = await test.connect();
  const hello = await socket.ask({ t: "hello", sessionId });
  if (hello.t !== "snapshot") throw new Error(`The game did not open: ${JSON.stringify(hello).slice(0, 200)}`);
  let day = hello.view.day;
  let status = hello.view.status;

  async function tick(message: Record<string, unknown>): Promise<Tick> {
    const answer = await socket.ask(message);
    if (answer.t !== "tick") throw new Error(`Expected a tick, received ${JSON.stringify(answer).slice(0, 200)}`);
    day = answer.day;
    status = answer.status;
    return answer;
  }

  const game: ScriptedGame = {
    test,
    sessionId,
    scenario,
    socket,
    day: () => day,
    async place(order) {
      const answer = await socket.ask({ t: "place", cmdId: cmdId("place"), order });
      if (answer.t !== "ack" || answer.rejected !== undefined) throw new Error(`Order refused: ${JSON.stringify(answer).slice(0, 300)}`);
    },
    async advanceTo(target) {
      while (status === "active" && day < target) await tick({ t: "advance", cmdId: cmdId("advance"), days: Math.min(30, target - day) });
    },
    async finish() {
      if (status === "active") await tick({ t: "finish", cmdId: cmdId("finish") });
    },
    async playOut() {
      await game.advanceTo(scenario.days.length - 1);
    },
    async result() {
      const response = await test.rest("GET", `/api/sessions/${sessionId}/result`);
      if (response.status !== 200) throw new Error(`No result: ${response.status} ${response.raw}`);
      return response.body as SessionResultResponse;
    },
    async debrief() {
      const response = await test.rest("GET", `/api/sessions/${sessionId}/debrief`);
      if (response.status !== 200) throw new Error(`No debrief: ${response.status} ${response.raw}`);
      return response.body as DebriefResponse;
    },
  };
  return game;
}

/** The close of an instrument on a day, or on the last day before it that has one. */
export function closeOn(scenario: Scenario, instrumentId: string, day: number): number {
  for (let index = day; index >= 0; index--) {
    const bar = scenario.bars[instrumentId]?.[index];
    if (bar) return bar.c;
  }
  throw new Error(`${instrumentId} has no bar at or before day ${day}`);
}

/**
 * The steepest fall of an instrument inside the game: the day of its highest close in the first
 * part of the period, and the day of its lowest close in the weeks that follow.
 */
export function steepestFall(scenario: Scenario): { instrumentId: string; peak: number; trough: number; dropPct: number } {
  let best: { instrumentId: string; peak: number; trough: number; dropPct: number } | undefined;
  for (const { id } of scenario.instruments) {
    const series = scenario.bars[id] ?? [];
    for (let peak = scenario.startIndex + 2; peak < scenario.startIndex + 45; peak++) {
      const top = series[peak];
      if (!top) continue;
      for (let trough = peak + 5; trough < Math.min(peak + 30, series.length - 25); trough++) {
        const bottom = series[trough];
        if (!bottom) continue;
        const dropPct = (1 - bottom.c / top.c) * 100;
        if (!best || dropPct > best.dropPct) best = { instrumentId: id, peak, trough, dropPct };
      }
    }
  }
  if (!best) throw new Error("no fall found in this scenario");
  return best;
}

/**
 * A player who makes the classic mistakes, against a bot: everything on one asset at its highest,
 * no stop-loss, sold at the bottom of the fall, then a burst of round trips.
 */
export async function playWithMistakes(test: TestApp, opponent = "balanced"): Promise<ScriptedGame> {
  const game = await startScripted(test, scriptedGame({ opponent }));
  const { scenario } = game;
  const fall = steepestFall(scenario);

  // Bought the day the close is the highest (the order fills at the next open), with nearly the whole stake.
  await game.advanceTo(fall.peak);
  await game.place({ instrumentId: fall.instrumentId, side: "buy", type: "market", amountEur: 9_500 });
  // Held without protection all the way down, and sold at the lowest.
  await game.advanceTo(fall.trough);
  const held = (await game.socket.ask({ t: "hello", sessionId: game.sessionId })) as Extract<ServerMessage, { t: "snapshot" }>;
  const position = held.view.account.positions.find((candidate) => candidate.instrumentId === fall.instrumentId);
  if (!position) throw new Error("the position was not opened");
  await game.place({ instrumentId: fall.instrumentId, side: "sell", type: "market", qty: position.qty });
  await game.advanceTo(fall.trough + 2);
  // Then in and out of Bitcoin, which trades every day, four days in a row.
  for (let round = 0; round < 4; round++) {
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 3_000 });
    await game.advanceTo(game.day() + 1);
    const now = (await game.socket.ask({ t: "hello", sessionId: game.sessionId })) as Extract<ServerMessage, { t: "snapshot" }>;
    const bitcoin = now.view.account.positions.find((candidate) => candidate.instrumentId === "BTCUSDT");
    if (!bitcoin) throw new Error("the Bitcoin position was not opened");
    await game.place({ instrumentId: "BTCUSDT", side: "sell", type: "market", qty: bitcoin.qty });
    await game.advanceTo(game.day() + 1);
  }
  await game.playOut();
  return game;
}

/**
 * A player who plays by the book, alone: the three assets in equal parts on the first day, each with
 * a stop-loss far enough to survive the swings, held to the end.
 */
export async function playByTheBook(test: TestApp): Promise<ScriptedGame> {
  const game = await startScripted(test, scriptedGame());
  const { scenario } = game;
  const eve = scenario.startIndex - 1;
  for (const { id } of scenario.instruments) {
    await game.place({ instrumentId: id, side: "buy", type: "market", amountEur: 3_200, stopLoss: closeOn(scenario, id, eve) * 0.55 });
  }
  await game.playOut();
  return game;
}
