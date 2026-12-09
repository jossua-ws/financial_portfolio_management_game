/**
 * The authority invariant: nothing that leaves the server about a game shows a day the player has
 * not reached. Whole games are played over the real HTTP and WebSocket layers; every payload sent
 * on the way is audited, as text and as a tree, against the day an independent copy of the engine
 * says the player is on.
 *
 * One thing about the future is public by design: the period of the game. The player chose it, or
 * was told it, before the first day; a summary states it in `start` and `end`, and the title of a
 * custom or a quick game spells it out. It says when the game ends, never what a price does.
 */
import type { Command, Scenario, SessionState } from "@portfolio-game/engine";
import { applyCommand, createSession } from "@portfolio-game/engine";
import { ClientMessage } from "@portfolio-game/protocol";
import type {
  DiscardSessionResponse,
  ServerMessage,
  SessionResultResponse,
  SessionsResponse,
  SessionSummary,
  UniverseResponse,
} from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { Outbound, StartOptions, TestApp, TestSocket } from "../testing/harness.ts";
import { cleanup, cmdId, createGame, createGameFrom, fixedRandom, startApp } from "../testing/harness.ts";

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
 * The paths at which a payload of this address holds a date that is public by design: the period of
 * a game in a summary, and the dates of the universe, which describe the history every game is cut
 * from (a game drawn at the very end of it ends on `latestEnd`).
 */
function publicDatePaths(url: string, body: unknown): Set<string> {
  const paths = new Set<string>();
  const summaryAt = (path: string): void => {
    paths.add(`${path}.start`);
    paths.add(`${path}.end`);
  };
  if (url === "/api/sessions") {
    const sessions = (body as Partial<SessionsResponse> | null)?.sessions;
    if (Array.isArray(sessions)) sessions.forEach((_summary, index) => summaryAt(`$.sessions[${index}]`));
  } else if (/^\/api\/sessions\/[^/]+$/.test(url)) summaryAt("$");
  else if (/^\/api\/sessions\/[^/]+\/result$/.test(url)) summaryAt("$.summary");
  else if (url === "/api/universe") {
    paths.add("$.earliestStart");
    paths.add("$.latestEnd");
    const instruments = (body as Partial<UniverseResponse> | null)?.instruments;
    if (Array.isArray(instruments)) instruments.forEach((_instrument, index) => paths.add(`$.instruments[${index}].playableFrom`));
  }
  return paths;
}

/**
 * Everything one payload reveals beyond `day`, the last day the player may see. Empty when it is clean.
 *
 * - no label of a later day anywhere, except where a date is public by design (see `publicDatePaths`);
 * - no price and no FX fixing of a later day anywhere in the tree (a fixing carried over a weekend
 *   is the same number on both sides: only the numbers that exist solely in the future count);
 * - no array longer than the number of visible days.
 */
function leaks(payload: Outbound, scenario: Scenario, day: number): string[] {
  const problems: string[] = [];
  const visibleDays = day + 1;
  const future = new Set(scenario.days.slice(visibleDays));
  if (payload.raw === "") return problems;

  let body: unknown;
  try {
    body = JSON.parse(payload.raw);
  } catch {
    // Not a tree: the text itself is searched.
    for (const label of future) if (payload.raw.includes(label)) problems.push(`${payload.url}: label of the future day ${label}`);
    return [...problems, `${payload.url}: the payload is not JSON`];
  }

  const publicPaths = publicDatePaths(payload.url, body);
  const seen = numbersOf(scenario, 0, visibleDays);
  const hidden = new Set([...numbersOf(scenario, visibleDays, scenario.days.length)].filter((number) => !seen.has(number)));
  walk(body, "$", (value, path) => {
    // Keys are searched like values: a label must not hide in the name of a field either.
    const texts = typeof value === "string" ? [value] : typeof value === "object" && value !== null && !Array.isArray(value) ? Object.keys(value) : [];
    for (const text of texts) {
      for (const label of future) {
        if (text.includes(label) && !publicPaths.has(path)) problems.push(`${payload.url}: label of the future day ${label} at ${path}`);
      }
    }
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
  /** The next frame the server sent without being asked, audited like the others. */
  pushed(): Promise<ServerMessage>;
  /** A GET, audited. */
  rest(url: string): Promise<unknown>;
  /** Erases the game through the API, audits the answer, and freezes the mirror on the day reached. */
  erase(): Promise<DiscardSessionResponse>;
}

/** Starts a game of any kind and audits everything from the answer to its creation on. */
async function startAuditedGame(body: Json, options: StartOptions = {}): Promise<AuditedGame> {
  const test = await startApp(options);
  const sessionId = await createGameFrom(test, body);
  const loaded = test.loader.scenarios[0];
  if (!loaded) throw new Error("no scenario was loaded");
  const scenario: Scenario = loaded;
  const socket: TestSocket = await test.connect();

  let state = createSession(scenario);
  let audited = 0;
  let erased = false;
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
      // An erased game takes no command any more: the day reached is the last one for good.
      if (!erased && parsed?.success && parsed.data.t !== "hello" && !applied.has(parsed.data.cmdId)) {
        applied.add(parsed.data.cmdId);
        state = applyCommand(scenario, state, toCommand(parsed.data)).state;
      }
      // Audited against the day reached after the command: a tick may show that day, and no later one.
      audit();
      return answer;
    },
    async pushed() {
      const frame = await socket.next();
      audit();
      return frame;
    },
    async rest(url) {
      const response = await test.rest("GET", url);
      audit();
      return response.body;
    },
    async erase() {
      const response = await test.rest("DELETE", `/api/sessions/${sessionId}`);
      if (response.status !== 200) throw new Error(`Erasure failed: ${response.status} ${response.raw}`);
      erased = true;
      audit();
      return response.body as DiscardSessionResponse;
    },
  };
}

function startAuditedPreset(presetId: string, stakeEur: number): Promise<AuditedGame> {
  return startAuditedGame({ kind: "preset", presetId, stakeEur });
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
    const game = await startAuditedPreset("trio", 1_000);
    const { scenario } = game;
    const day = game.mirror().day;
    const payload = (body: unknown): Outbound => ({ channel: "ws", url: "/ws", raw: JSON.stringify(body) });
    const tomorrow = day + 1;

    expect(leaks(payload({ days: scenario.days.slice(0, day + 1), fx: scenario.fx.USD.slice(0, day + 1), bar: scenario.bars.BTCUSDT?.[day] }), scenario, day)).toEqual([]);
    expect(leaks(payload({ note: `see you on ${scenario.days[tomorrow]}` }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ [`on ${scenario.days[tomorrow]}`]: 1 }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ deep: [{ price: scenario.bars.BTCUSDT?.[tomorrow]?.o }] }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ fixing: scenario.fx.USD[tomorrow] }), scenario, day)).toHaveLength(1);
    expect(leaks(payload({ points: Array.from({ length: day + 2 }, () => 0) }), scenario, day)).toHaveLength(1);
    // The last day of the game is as secret as tomorrow.
    expect(leaks(payload({ last: scenario.days.at(-1), close: scenario.bars.BTCUSDT?.at(-1)?.c }), scenario, day)).toHaveLength(2);
    expect(leaks({ channel: "rest", url: "/api/wallet", raw: `not json, ${scenario.days[tomorrow]}` }, scenario, day)).toHaveLength(2);
  });

  it("lets a summary state the period of its game, there and nowhere else", async () => {
    const game = await startAuditedPreset("trio", 1_000);
    const { scenario } = game;
    const day = game.mirror().day;
    const firstDay = scenario.days[scenario.startIndex];
    const lastDay = scenario.days.at(-1);
    const summary = { sessionId: "s", kind: "custom", start: firstDay, end: lastDay };
    const rest = (url: string, body: unknown): Outbound => ({ channel: "rest", url, raw: JSON.stringify(body) });

    expect(leaks(rest("/api/sessions", { sessions: [summary, summary] }), scenario, day)).toEqual([]);
    expect(leaks(rest("/api/sessions/s", summary), scenario, day)).toEqual([]);
    expect(leaks(rest("/api/sessions/s/result", { summary }), scenario, day)).toEqual([]);

    // The same dates anywhere else are a leak: next to the summary, in another field of it, on another address.
    expect(leaks(rest("/api/sessions", { sessions: [summary], end: lastDay }), scenario, day)).toHaveLength(1);
    expect(leaks(rest("/api/sessions/s", { ...summary, lastBarOn: lastDay }), scenario, day)).toHaveLength(1);
    expect(leaks(rest("/api/sessions/s/result", { summary, days: [firstDay] }), scenario, day)).toHaveLength(1);
    expect(leaks(rest("/api/sessions/s/result", { summary: { ...summary, end: [lastDay] } }), scenario, day)).toHaveLength(1);
    expect(leaks(rest("/api/wallet", summary), scenario, day)).toHaveLength(2);
    expect(leaks({ channel: "ws", url: "/ws", raw: JSON.stringify({ t: "snapshot", view: summary }) }, scenario, day)).toHaveLength(2);
  });
});

describe("no payload goes beyond the current day", () => {
  it("during a game played to its last day", async () => {
    const game = await startAuditedPreset("trio", 5_000);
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
    const game = await startAuditedPreset("trio", 5_000);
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

  it.each([
    [
      "custom",
      { kind: "custom", start: "2019-03-04", months: 1, instrumentIds: ["MSFT", "AIR.PA", "ETHUSDT"], stakeEur: 4_000 },
      { title: "Partie libre · 4 mars 2019 – 3 avr. 2019", start: "2019-03-04", end: "2019-04-03", ids: ["MSFT", "AIR.PA", "ETHUSDT"] },
    ],
    [
      "quick",
      { kind: "quick", stakeEur: 4_000 },
      { title: "Partie rapide · 8 juin 2026 – 7 déc. 2026", start: "2026-06-08", end: "2026-12-07", ids: ["CAP.PA", "AMZN", "SOLUSDT"] },
    ],
  ])("during a %s game: its period is told from the start, its prices day by day", async (kind, body, expected) => {
    // The draws of the quick game: the last possible start, then one asset of each family.
    const game = await startAuditedGame(body, { random: fixedRandom(0.999999, 0.95, 0.35, 0.5) });
    const { scenario, sessionId } = game;
    const [first, second, third] = expected.ids as [string, string, string];
    expect(scenario.instruments.map((instrument) => instrument.id)).toEqual(expected.ids);
    expect(scenario.days[scenario.startIndex]).toBe(expected.start);
    expect(scenario.days.at(-1)).toBe(expected.end);

    // The summary says which period was drawn or chosen, before a single day is played.
    const summary = (await game.rest(`/api/sessions/${sessionId}`)) as SessionSummary;
    expect(summary).toMatchObject({ kind, presetId: null, title: expected.title, start: expected.start, end: expected.end, daysPlayed: 0 });
    expect(summary.instruments.map((instrument) => instrument.id)).toEqual(expected.ids);
    await pollEverything(game);

    const hello = await game.send({ t: "hello", sessionId });
    expectExactSnapshot(game, hello);
    if (hello.t === "snapshot") expect(hello.view.title).toBe(expected.title);

    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: first, side: "buy", type: "market", amountEur: 1_000 } });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: second, side: "buy", type: "market", amountEur: 1_000 } });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: third, side: "buy", type: "market", amountEur: 1_000 } });
    await advance(game, 3);
    await pollEverything(game);
    const repeated = { t: "advance", cmdId: cmdId("repeat"), days: 5 };
    const before = game.mirror().day;
    expectExactTick(game, await game.send(repeated), before);
    expectExactSnapshot(game, await game.send(repeated));
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: third, side: "sell", type: "market", qty: 0.0001 } });
    await advance(game, 9);
    await pollEverything(game);
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    expect(game.mirror().account.fills.length).toBeGreaterThanOrEqual(3);

    // Abandoned well before the end of the period: what was not played stays hidden, the period stays public.
    const stoppedOn = game.mirror().day;
    expect(scenario.days.length - 1 - stoppedOn).toBeGreaterThan(10);
    expectExactTick(game, await game.send({ t: "finish", cmdId: cmdId("finish") }), stoppedOn);
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    await pollEverything(game);
    const result = (await game.rest(`/api/sessions/${sessionId}/result`)) as SessionResultResponse;
    expect(result.summary).toMatchObject({ kind, start: expected.start, end: expected.end, status: "finished", daysPlayed: 17 });
    expect(result.days).toEqual(scenario.days.slice(0, stoppedOn + 1));
    expect(game.audited()).toBeGreaterThan(30);
  });

  it("when a game is erased: what was not played is never told, by the erasure or after it", async () => {
    const game = await startAuditedGame({ kind: "custom", start: "2019-03-04", months: 3, instrumentIds: ["MSFT", "ETHUSDT"], stakeEur: 4_000 });
    const { scenario, sessionId } = game;
    expectExactSnapshot(game, await game.send({ t: "hello", sessionId }));
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "ETHUSDT", side: "buy", type: "market", amountEur: 3_000 } });
    await advance(game, 12);
    const reached = game.mirror().day;
    expect(scenario.days.length - 1 - reached).toBeGreaterThan(60);

    // The answer of the erasure, the notice pushed to the socket, and everything asked afterwards:
    // all of it is audited against the day the game had reached.
    const erased = await game.erase();
    expect(erased.refundedEur).toBe(4_000);
    expect(await game.pushed()).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    await pollEverything(game);
    expect((await game.send({ t: "hello", sessionId })).t).toBe("error");
    expect((await game.send({ t: "advance", cmdId: cmdId(), days: 30 })).t).toBe("error");
    expect((await game.send({ t: "finish", cmdId: cmdId() })).t).toBe("error");
    expect(game.mirror().day).toBe(reached);
    expect(((await game.rest("/api/sessions")) as SessionsResponse).sessions).toEqual([]);
    expect(game.audited()).toBeGreaterThan(15);
  });
});
