/**
 * The authority invariant: nothing that leaves the server about a game shows a day the player has
 * not reached. Whole games are played over the real HTTP and WebSocket layers; every payload sent
 * on the way is audited, as text and as a tree, against the day an independent copy of the engine
 * says the player is on.
 */
import type { Command, Scenario, SessionState } from "@portfolio-game/engine";
import { applyCommand, createSession } from "@portfolio-game/engine";
import { ClientMessage } from "@portfolio-game/protocol";
import type { ServerMessage, SessionResultResponse, SessionSummary } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { Outbound, TestApp, TestSocket } from "../testing/harness.ts";
import { cleanup, cmdId, createGame, startApp } from "../testing/harness.ts";

afterEach(cleanup);

/** Static lists that exist outside any game: their length says nothing about a game's calendar. */
const CATALOGUE: ReadonlySet<string> = new Set(["/api/universe", "/api/presets"]);

function walk(value: unknown, path: string, visit: (value: unknown, path: string) => void): void {
  visit(value, path);
  if (Array.isArray(value)) value.forEach((item, index) => walk(item, `${path}[${index}]`, visit));
  else if (typeof value === "object" && value !== null) {
    for (const [key, item] of Object.entries(value)) walk(item, `${path}.${key}`, visit);
  }
}

/** Every price and fixing of the scenario from day index `from` to `to` (exclusive). */
function numbersOf(scenario: Scenario, from: number, to: number): Set<number> {
  const numbers = new Set<number>();
  for (const series of Object.values(scenario.bars)) {
    for (const bar of series.slice(from, to)) {
      if (bar) for (const price of [bar.o, bar.h, bar.l, bar.c]) numbers.add(price);
    }
  }
  for (const fixing of scenario.fx.USD.slice(from, to)) numbers.add(fixing);
  return numbers;
}

/**
 * Everything one payload reveals beyond `day`, the last day the player may see. Empty when it is clean.
 *
 * - no label of a later day anywhere in the text;
 * - no price and no FX fixing of a later day anywhere in the tree (a fixing carried over a weekend
 *   is the same number on both sides: only the numbers that exist solely in the future count);
 * - no array longer than the number of visible days.
 */
function leaks(payload: Outbound, scenario: Scenario, day: number): string[] {
  const problems: string[] = [];
  const visibleDays = day + 1;

  for (const label of scenario.days.slice(visibleDays)) {
    if (payload.raw.includes(label)) problems.push(`${payload.url}: label of the future day ${label}`);
  }
  if (payload.raw === "") return problems;

  let body: unknown;
  try {
    body = JSON.parse(payload.raw);
  } catch {
    return [...problems, `${payload.url}: the payload is not JSON`];
  }

  const seen = numbersOf(scenario, 0, visibleDays);
  const hidden = new Set([...numbersOf(scenario, visibleDays, scenario.days.length)].filter((number) => !seen.has(number)));
  walk(body, "$", (value, path) => {
    if (typeof value === "number" && hidden.has(value)) problems.push(`${payload.url}: price or fixing of a future day at ${path}`);
    if (Array.isArray(value) && value.length > visibleDays && !CATALOGUE.has(payload.url)) {
      problems.push(`${payload.url}: array of ${value.length} at ${path} while ${visibleDays} days are visible`);
    }
  });
  return problems;
}

type Json = Record<string, unknown>;

function toCommand(message: Exclude<ClientMessage, { t: "hello" }>): Command {
  switch (message.t) {
    case "place":
      return { type: "place", order: message.order };
    case "cancel":
      return { type: "cancel", orderId: message.orderId };
    case "advance":
      return { type: "advance", days: message.days };
    case "finish":
      return { type: "finish" };
  }
}

/** A game played over the wire, mirrored by a local copy of the engine that knows which day it is. */
interface AuditedGame {
  test: TestApp;
  sessionId: string;
  scenario: Scenario;
  /** The state the server must be in, computed here from the same scenario and the same commands. */
  mirror(): SessionState;
  /** Number of payloads audited so far. */
  audited(): number;
  /** Sends a frame, mirrors the command when it is one, audits everything received since the last call. */
  send(message: Json | string): Promise<ServerMessage>;
  rest(url: string): Promise<unknown>;
}

async function startAuditedGame(presetId: string, stakeEur: number): Promise<AuditedGame> {
  const test = await startApp();
  const sessionId = await createGame(test, presetId, stakeEur);
  const loaded = test.loader.scenarios[0];
  if (!loaded) throw new Error("no scenario was loaded");
  const scenario: Scenario = loaded;
  const socket: TestSocket = await test.connect();

  let state = createSession(scenario);
  let audited = 0;
  const applied = new Set<string>();

  function audit(): void {
    const payloads = test.outbound.splice(0);
    audited += payloads.length;
    expect(payloads.flatMap((payload) => leaks(payload, scenario, state.day))).toEqual([]);
  }
  // The answer to the creation itself.
  audit();

  return {
    test,
    sessionId,
    scenario,
    mirror: () => state,
    audited: () => audited,
    async send(message) {
      const answer = await socket.ask(message);
      // The mirror follows the contract, not the server: a valid command counts once, anything else never.
      const parsed = typeof message === "string" ? undefined : ClientMessage.safeParse(message);
      if (parsed?.success && parsed.data.t !== "hello" && !applied.has(parsed.data.cmdId)) {
        applied.add(parsed.data.cmdId);
        state = applyCommand(scenario, state, toCommand(parsed.data)).state;
      }
      // Audited against the day reached after the command: a tick may show that day, and no later one.
      audit();
      return answer;
    },
    async rest(url) {
      const response = await test.rest("GET", url);
      audit();
      return response.body;
    },
  };
}

/** The read-only addresses a client may poll at any time during a game. */
async function pollEverything(game: AuditedGame): Promise<void> {
  for (const url of ["/api/health", "/api/universe", "/api/wallet", "/api/sessions", `/api/sessions/${game.sessionId}`, `/api/sessions/${game.sessionId}/result`]) {
    await game.rest(url);
  }
}

/** The snapshot must show exactly the visible range: not a day more, and not a day less. */
function expectExactSnapshot(game: AuditedGame, message: ServerMessage): void {
  if (message.t !== "snapshot") throw new Error(`Expected a snapshot, received ${message.t}`);
  const { scenario } = game;
  const state = game.mirror();
  const visible = state.day + 1;
  const { view } = message;
  expect(view.day).toBe(state.day);
  expect(view.days).toEqual(scenario.days.slice(0, visible));
  expect(view.fxUsd).toEqual(scenario.fx.USD.slice(0, visible));
  expect(Object.keys(view.bars).sort()).toEqual(scenario.instruments.map((instrument) => instrument.id).sort());
  for (const [id, series] of Object.entries(view.bars)) expect(series).toEqual(scenario.bars[id]?.slice(0, visible));
  expect(view.equityByDay).toEqual(state.equityByDay);
  expect(view.equityByDay).toHaveLength(state.day - scenario.startIndex + 2);
  expect(view.fills).toEqual(state.account.fills);
  for (const fill of view.fills) expect(fill.day).toBeLessThanOrEqual(state.day);
  expect(view.totalDays).toBe(scenario.days.length - scenario.startIndex);
}

/** A tick must show exactly the days between the day before the command and the day after it. */
function expectExactTick(game: AuditedGame, message: ServerMessage, previousDay: number): void {
  if (message.t !== "tick") throw new Error(`Expected a tick, received ${message.t}`);
  const { scenario } = game;
  const state = game.mirror();
  expect(message.day).toBe(state.day);
  expect(message.status).toBe(state.status);
  expect(message.newDays).toEqual(scenario.days.slice(previousDay + 1, state.day + 1));
  expect(message.newFxUsd).toEqual(scenario.fx.USD.slice(previousDay + 1, state.day + 1));
  for (const [id, series] of Object.entries(message.newBars)) expect(series).toEqual(scenario.bars[id]?.slice(previousDay + 1, state.day + 1));
  expect(message.newEquity).toEqual(state.equityByDay.slice(state.equityByDay.length - (state.day - previousDay)));
  for (const fill of message.newFills) expect(fill.day).toBeLessThanOrEqual(state.day);
}

async function advance(game: AuditedGame, days: number): Promise<ServerMessage> {
  const previousDay = game.mirror().day;
  const tick = await game.send({ t: "advance", cmdId: cmdId("advance"), days });
  expectExactTick(game, tick, previousDay);
  return tick;
}

function lastClose(scenario: Scenario, instrumentId: string, day: number): number {
  for (let index = day; index >= 0; index--) {
    const bar = scenario.bars[instrumentId]?.[index];
    if (bar) return bar.c;
  }
  throw new Error(`${instrumentId} has no bar at or before day ${day}`);
}

describe("the auditor itself", () => {
  it("flags a future day label, a future price, a future fixing and an over-long array, and nothing else", async () => {
    const game = await startAuditedGame("trio", 1_000);
    const { scenario } = game;
    const day = game.mirror().day;
    const payload = (body: unknown): Outbound => ({ channel: "ws", url: "/ws", raw: JSON.stringify(body) });
    const tomorrow = day + 1;

    expect(leaks(payload({ days: scenario.days.slice(0, day + 1), fx: scenario.fx.USD.slice(0, day + 1), bar: scenario.bars.BTCUSDT?.[day] }), scenario, day)).toEqual([]);
    expect(leaks(payload({ note: `see you on ${scenario.days[tomorrow]}` }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ deep: [{ price: scenario.bars.BTCUSDT?.[tomorrow]?.o }] }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ fixing: scenario.fx.USD[tomorrow] }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ points: Array.from({ length: day + 2 }, () => 0) }), scenario, day)).toHaveLength(1);
    // The last day of the game is as secret as tomorrow.
    expect(leaks(payload({ last: scenario.days.at(-1), close: scenario.bars.BTCUSDT?.at(-1)?.c }), scenario, day)).toHaveLength(2);
  });
});

describe("no payload goes beyond the current day", () => {
  it("during a game played to its last day", async () => {
    const game = await startAuditedGame("trio", 5_000);
    const { scenario, sessionId } = game;
    const start = scenario.startIndex - 1;
    expect(scenario.days.length - 1 - start).toBe(26);

    await pollEverything(game);
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));

    // Orders of every kind: market, bracket, limit, stop; one cancelled, one refused.
    const apple = lastClose(scenario, "AAPL", start);
    await game.send({
      t: "place",
      cmdId: cmdId(),
      order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 1_500, stopLoss: apple * 0.97, takeProfit: apple * 1.03 },
    });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", qty: 4 } });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_000 } });
    await advance(game, 1);
    expect(game.mirror().account.fills.length).toBe(3);

    const limit = await game.send({
      t: "place",
      cmdId: cmdId(),
      order: { instrumentId: "MC.PA", side: "sell", type: "limit", qty: 1, limitPrice: lastClose(scenario, "MC.PA", game.mirror().day) * 1.5 },
    });
    if (limit.t !== "ack") throw new Error("the limit order was not acknowledged");
    const limitId = limit.events.flatMap((event) => (event.type === "order_placed" ? [event.order.id] : []))[0];
    await game.send({ t: "cancel", cmdId: cmdId(), orderId: limitId ?? "" });
    await game.send({
      t: "place",
      cmdId: cmdId(),
      order: { instrumentId: "BTCUSDT", side: "sell", type: "stop", qty: 0.001, stopPrice: lastClose(scenario, "BTCUSDT", game.mirror().day) * 0.99 },
    });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "sell", type: "market", qty: 1_000_000 } });

    const repeated = { t: "advance", cmdId: cmdId("repeat"), days: 3 };
    const before = game.mirror().day;
    expectExactTick(game, await game.send(repeated), before);
    // A repeat, a second hello, garbage: none of them may show more than the current day either.
    expectExactSnapshot(game, await game.send(repeated));
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    expect((await game.send("not json")).t).toBe("error");
    expect((await game.send({ t: "advance", cmdId: "short", days: 30 })).t).toBe("error");
    await pollEverything(game);

    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "sell", type: "market", qty: 2 } });
    await advance(game, 7);
    await pollEverything(game);
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));

    while (game.mirror().status === "active") await advance(game, 2);

    expect(game.mirror().day).toBe(scenario.days.length - 1);
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    await pollEverything(game);
    expect((await game.send({ t: "advance", cmdId: cmdId(), days: 1 })).t).toBe("error");
    // Enough was sent for the audit to mean something.
    expect(game.audited()).toBeGreaterThan(50);
    expect(game.mirror().account.fills.length).toBeGreaterThanOrEqual(4);
  });

  it("after a game abandoned half-way: the days that were never played stay hidden for good", async () => {
    const game = await startAuditedGame("trio", 5_000);
    const { scenario, sessionId } = game;

    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 } });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_000 } });
    await advance(game, 9);
    const stoppedOn = game.mirror().day;
    const finish = { t: "finish", cmdId: cmdId("finish") };
    expectExactTick(game, await game.send(finish), stoppedOn);

    expect(game.mirror()).toMatchObject({ status: "finished", day: stoppedOn });
    expect(scenario.days.length - 1 - stoppedOn).toBe(17);
    expectExactSnapshot(game, await game.send(finish));
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    await pollEverything(game);

    const summary = (await game.rest(`/api/sessions/${sessionId}`)) as SessionSummary;
    expect(summary).toMatchObject({ status: "finished", daysPlayed: 9, totalDays: 26 });
    const result = (await game.rest(`/api/sessions/${sessionId}/result`)) as SessionResultResponse;
    expect(result.equityByDay).toEqual(game.mirror().equityByDay);
    expect(result.equityByDay).toHaveLength(10);
    expect(result.fills).toEqual(game.mirror().account.fills);

    // A new game on the same period starts from scratch: the previous one taught the server nothing to say.
    const second = await createGame(game.test, "trio", 1_000);
    const socket = await game.test.connect();
    const fresh = await socket.ask({ t: "hello", sessionId: second });
    if (fresh.t !== "snapshot") throw new Error("the second game did not open");
    expect(fresh.view.days).toEqual(scenario.days.slice(0, scenario.startIndex));
    const start = scenario.startIndex - 1;
    expect(game.test.outbound.splice(0).flatMap((payload) => leaks(payload, scenario, start))).toEqual([]);
  });
});
