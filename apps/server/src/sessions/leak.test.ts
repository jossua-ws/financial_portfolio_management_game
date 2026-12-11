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
import type { BotProfileId, BotRun, Command, Scenario, SessionState } from "@portfolio-game/engine";
import { applyCommand, createBotRun, createSession, decideBot, runBuyAndHold, settledCards, stepBot } from "@portfolio-game/engine";
import { ClientMessage } from "@portfolio-game/protocol";
import type {
  DebriefResponse,
  DemosResponse,
  DiscardSessionResponse,
  ServerMessage,
  SessionResultResponse,
  SessionsResponse,
  SessionSummary,
  UniverseResponse,
} from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { Outbound, StartOptions, TestApp, TestSocket } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, cmdId, createGame, createGameFrom, fixedRandom, startApp } from "../testing/harness.ts";
import { formatFrenchDate } from "./period.ts";

afterEach(cleanup);

/** Static lists that exist outside any game: their length says nothing about a game's calendar. */
const CATALOGUE: ReadonlySet<string> = new Set(["/api/universe", "/api/presets", "/api/demos"]);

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
  } else if (url === "/api/demos") {
    // The period of a demonstration is told in the catalogue, before it starts.
    const demos = (body as Partial<DemosResponse> | null)?.demos;
    if (Array.isArray(demos)) demos.forEach((_demo, index) => summaryAt(`$.demos[${index}]`));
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
  for (const url of [
    "/api/health",
    "/api/universe",
    "/api/demos",
    "/api/wallet",
    "/api/sessions",
    `/api/sessions/${game.sessionId}`,
    `/api/sessions/${game.sessionId}/result`,
    `/api/sessions/${game.sessionId}/debrief`,
  ]) {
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

/* ------------------------------------------------------------------------------------------------ the bot */

/**
 * The same invariant for the bot that plays beside the player, or in a demonstration. The scenario
 * is not all there is to hide any more: the bot's books are computed on the server, day by day, and
 * most of them must stay there.
 *
 * - In a game in progress, the only thing that may leave about the opponent is its equity at the
 *   close of each day the player has reached: no card, no order, no fill, no position, no cash.
 * - In a demonstration the bot's books are the show, up to the day shown and not a day further.
 * - The result of a finished game reveals the opponent's play up to the day the game ended on.
 *
 * The audit is on figures. The bot's whole game is played here, by the engine, and every number its
 * books ever hold is collected: sizes, quantities, fees, cash, stop levels, indicator values. A
 * payload that carries one of them, where it has no right to be, is a leak, wherever it sits in the
 * tree and whatever the field is called. Whole numbers are left out (a period, a day, the stake say
 * nothing), and so is everything the payload may rightly hold on that day.
 */

/** Every number a value holds, at any depth. */
function numbersIn(value: unknown): Set<number> {
  const numbers = new Set<number>();
  walk(value, "$", (item) => {
    if (typeof item === "number") numbers.add(item);
  });
  return numbers;
}

/** Everything a bot's books hold on one day: its account, its cards, the orders it sent. */
function bookNumbers(run: BotRun): Set<number> {
  return numbersIn({ account: run.state.account, cards: run.cards, commands: run.commands });
}

interface BotTrace {
  /** The run on each day, before and after the decisions it takes on that day's close. */
  byDay: Map<number, { run: BotRun; decided: BotRun }>;
  /** The run on the last day of the scenario. */
  whole: BotRun;
  /** Every number its books hold on any day of the whole game. */
  everything: Set<number>;
}

/** Plays a bot over the whole scenario, keeping its books of every day. */
function traceBot(scenario: Scenario, profile: BotProfileId): BotTrace {
  const byDay = new Map<number, { run: BotRun; decided: BotRun }>();
  const everything = new Set<number>();
  let run = createBotRun(scenario, profile);
  for (;;) {
    const decided = decideBot(scenario, run).run;
    byDay.set(run.state.day, { run, decided });
    for (const number of bookNumbers(decided)) everything.add(number);
    if (decided.state.status !== "active") break;
    run = stepBot(scenario, decided).run;
  }
  for (const point of run.state.equityByDay) everything.add(point);
  return { byDay, whole: run, everything };
}

/** The numbers of `payload` that are in `secret` and not in `allowed`. Whole numbers tell nothing and are skipped. */
function secretNumbers(payload: Outbound, secret: ReadonlySet<number>, allowed: ReadonlySet<number>): string[] {
  if (payload.raw === "") return [];
  let body: unknown;
  try {
    body = JSON.parse(payload.raw);
  } catch {
    return [];
  }
  const problems: string[] = [];
  walk(body, "$", (value, path) => {
    if (typeof value === "number" && !Number.isInteger(value) && secret.has(value) && !allowed.has(value)) {
      problems.push(`${payload.url}: a figure of the bot's books (${value}) at ${path}`);
    }
  });
  return problems;
}

/** The fields only a card has. None of them may appear, even empty, where cards are not shown. */
const CARD_FIELDS = ["importance", "referencePrice", "invalidation", "confidence", "orderIds", "limitedBy", "riskEur", "weightPct"];

/**
 * What a payload of a game in progress reveals of the opponent beyond its curve. `visible` is the
 * number of equity points the player's own curve has.
 */
function opponentLeaks(payload: Outbound, visible: number): string[] {
  const problems: string[] = [];
  for (const field of CARD_FIELDS) if (payload.raw.includes(`"${field}"`)) problems.push(`${payload.url}: the field "${field}" of a card`);
  let body: unknown;
  try {
    body = payload.raw === "" ? undefined : JSON.parse(payload.raw);
  } catch {
    return problems;
  }
  walk(body, "$", (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const node = value as Record<string, unknown>;
    for (const key of ["cards", "newCards"]) if (key in node && node[key] !== null) problems.push(`${payload.url}: cards at ${path}.${key}`);
    if ("bot" in node && node.bot !== null && JSON.stringify(Object.keys(node.bot as object)) !== '["profile"]') problems.push(`${payload.url}: more than the bot's name at ${path}.bot`);
    if ("opponent" in node && typeof node.opponent === "object" && node.opponent !== null) problems.push(`${payload.url}: the opponent's play at ${path}.opponent`);
    for (const key of ["opponentEquityByDay", "newOpponentEquity"]) {
      const curve = node[key];
      if (Array.isArray(curve) && curve.length > visible) problems.push(`${payload.url}: ${curve.length} points of the opponent's curve at ${path}.${key}, ${visible} days are played`);
    }
  });
  return problems;
}

/** The dated things a payload holds beyond `day`: a card, a fill, an order, an event. */
function datedAfter(payload: Outbound, day: number): string[] {
  const problems: string[] = [];
  let body: unknown;
  try {
    body = payload.raw === "" ? undefined : JSON.parse(payload.raw);
  } catch {
    return problems;
  }
  walk(body, "$", (value, path) => {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return;
    const node = value as Record<string, unknown>;
    // Cards, fills and day events carry `day`; orders carry `createdDay`. The view's own `day` is the current one.
    for (const key of ["day", "createdDay"]) {
      const dated = node[key];
      if (typeof dated === "number" && dated > day) problems.push(`${payload.url}: something dated day ${dated} at ${path}.${key}, the day shown is ${day}`);
    }
  });
  return problems;
}

function marketNumbers(scenario: Scenario, day: number): Set<number> {
  const numbers = numbersOf(scenario, 0, day + 1);
  numbers.add(scenario.feeRate);
  return numbers;
}

function union(...sets: ReadonlySet<number>[]): Set<number> {
  const all = new Set<number>();
  for (const set of sets) for (const number of set) all.add(number);
  return all;
}

const botGame = (opponent: BotProfileId): Json => ({ kind: "custom", start: "2021-03-01", months: 3, instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"], stakeEur: 10_000, opponent });

describe("the opponent's books stay on the server while the game is played", () => {
  it("the auditor flags a card, an order, a fill, a position, the cash and a future point of the bot, and not its curve so far", async () => {
    const game = await startAuditedGame(botGame("aggressive"), { scenario: BOT_MARKET });
    const { scenario } = game;
    const trace = traceBot(scenario, "aggressive");
    const day = scenario.startIndex - 1 + 20;
    const shown = trace.byDay.get(day)?.run;
    if (!shown) throw new Error("the bot has no books on that day");
    const allowed = union(marketNumbers(scenario, day), new Set(shown.state.equityByDay));
    const audit = (body: unknown): string[] => {
      const payload: Outbound = { channel: "ws", url: "/ws", raw: JSON.stringify(body) };
      return [...secretNumbers(payload, trace.everything, allowed), ...opponentLeaks(payload, shown.state.equityByDay.length)];
    };

    // This market makes the bot trade: there is something to hide.
    expect(shown.cards.length).toBeGreaterThan(2);
    expect(shown.state.account.fills.length).toBeGreaterThan(1);
    expect(Object.keys(shown.state.account.positions).length).toBeGreaterThan(0);

    expect(audit({ bot: { profile: "aggressive" }, opponentEquityByDay: shown.state.equityByDay, cards: null })).toEqual([]);
    expect(audit({ notes: [shown.cards[0]] }).length).toBeGreaterThan(0);
    expect(audit({ anything: shown.state.account.orders[0] }).length).toBeGreaterThan(0);
    expect(audit({ anything: shown.state.account.fills[0] }).length).toBeGreaterThan(0);
    expect(audit({ held: Object.values(shown.state.account.positions)[0] }).length).toBeGreaterThan(0);
    expect(audit({ x: shown.state.account.cashEur })).toHaveLength(1);
    expect(audit({ x: trace.whole.state.equityByDay[shown.state.equityByDay.length] })).toHaveLength(1);
    expect(audit({ opponentEquityByDay: trace.whole.state.equityByDay.slice(0, shown.state.equityByDay.length + 1) }).length).toBeGreaterThanOrEqual(2);
    expect(audit({ cards: [] })).toHaveLength(1);
    expect(audit({ bot: { profile: "aggressive", cashEur: 1 } })).toHaveLength(1);
    expect(audit({ opponent: { profile: "aggressive" } })).toHaveLength(1);
  });

  it.each(["balanced", "aggressive"] as const)("against the %s bot: nothing but its curve, and never a point later than the current day", async (profile) => {
    const game = await startAuditedGame(botGame(profile), { scenario: BOT_MARKET });
    const { scenario, sessionId, test } = game;
    const trace = traceBot(scenario, profile);
    let audited = 0;

    /** Audits what was sent since the last call against the bot's books, on the day the player is on. */
    function auditOpponent(payloads: Outbound[]): void {
      const state = game.mirror();
      const curve = trace.byDay.get(state.day)?.run.state.equityByDay ?? [];
      // What the payloads may rightly hold: the market so far, the player's own books, the bot's curve so far.
      const allowed = union(marketNumbers(scenario, state.day), numbersIn(state), new Set(curve));
      audited += payloads.length;
      expect(payloads.flatMap((payload) => [...secretNumbers(payload, trace.everything, allowed), ...opponentLeaks(payload, state.equityByDay.length)])).toEqual([]);
    }
    // `game` audits the calendar and empties the list: the payloads are kept aside for the second audit.
    const kept: Outbound[] = [];
    const push = test.outbound.push.bind(test.outbound);
    test.outbound.push = (...payloads: Outbound[]) => {
      kept.push(...payloads);
      return push(...payloads);
    };
    const step = async (send: () => Promise<unknown>): Promise<void> => {
      await send();
      auditOpponent(kept.splice(0));
    };
    const poll = async (): Promise<void> => {
      for (const url of ["/api/wallet", "/api/demos", "/api/settings", "/api/sessions", `/api/sessions/${sessionId}`, `/api/sessions/${sessionId}/result`, `/api/sessions/${sessionId}/debrief`]) {
        await step(() => game.rest(url));
      }
    };

    await poll();
    await step(async () => expectExactSnapshot(game, await game.send({ t: "hello", sessionId })));
    // The player's own orders, on amounts the bot never uses.
    await step(() => game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 1_234.56 } }));
    await step(() => game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 777.77 } }));

    // Day by day at first, as the interface plays, then in longer strides.
    for (let index = 0; index < 12; index++) await step(() => advance(game, 1));
    await poll();
    await step(async () => expectExactSnapshot(game, await game.send({ t: "hello", sessionId })));
    const repeated = { t: "advance", cmdId: cmdId("repeat"), days: 9 };
    await step(() => game.send(repeated));
    await step(async () => expectExactSnapshot(game, await game.send(repeated)));
    await step(() => game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: 0.0123 } }));
    await step(() => advance(game, 17));
    await poll();
    await step(() => game.send("not json"));

    // The bot has been busy all along, and none of it showed.
    const reached = game.mirror().day;
    const books = trace.byDay.get(reached)?.run;
    expect(books?.cards.length).toBeGreaterThan(3);
    expect(books?.state.account.fills.length).toBeGreaterThan(2);
    expect(scenario.days.length - 1 - reached).toBeGreaterThan(30);
    expect(audited).toBeGreaterThan(40);

    // Another connection, which has seen nothing so far, is told no more.
    const again = await test.connect();
    await step(() => again.ask({ t: "hello", sessionId }));
    expect(game.mirror().day).toBe(reached);

    // To the last day of the period: every tick on the way, the last one included, carries the curve
    // of the days it reveals and nothing else of the bot.
    const before = audited;
    while (game.mirror().status === "active") await step(() => advance(game, 30));
    const last = scenario.days.length - 1;
    expect(game.mirror().day).toBe(last);
    expect(audited).toBeGreaterThan(before + 1);
    // The game is over. Opened again, it still shows the curve alone, now whole: the rest of the
    // bot's play is for the result to tell.
    await step(async () => expectExactSnapshot(game, await game.send({ t: "hello", sessionId })));
    await step(() => again.ask({ t: "hello", sessionId }));
    await step(() => game.rest(`/api/sessions/${sessionId}`));
    await step(() => game.rest("/api/sessions"));

    // The result reveals the bot's whole play, as the engine computes it, and it is the same game.
    const result = (await game.rest(`/api/sessions/${sessionId}/result`)) as SessionResultResponse;
    kept.splice(0);
    expect(trace.whole.state.status).toBe("finished");
    expect(result.opponent?.equityByDay).toEqual(trace.whole.state.equityByDay);
    expect(result.opponent?.cards).toEqual(settledCards(trace.whole));
    expect(result.opponent?.fills).toEqual(trace.whole.state.account.fills);
    expect(result.equityByDay).toEqual(game.mirror().equityByDay);

    // After a restart nothing of the bot's play is in memory: its curve is computed again for the
    // snapshot, to the last day, and comes out the same, with nothing else beside it.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const reopened = await restarted.connect();
    const snapshot = await reopened.ask({ t: "hello", sessionId });
    if (snapshot.t !== "snapshot") throw new Error(`Expected a snapshot, received ${snapshot.t}`);
    expect(snapshot.view).toMatchObject({ status: "finished", day: last, bot: { profile }, cards: null });
    expect(snapshot.view.opponentEquityByDay).toEqual(trace.whole.state.equityByDay);
    const state = game.mirror();
    const allowed = union(marketNumbers(scenario, last), numbersIn(state), new Set(trace.whole.state.equityByDay));
    const payloads = restarted.outbound.splice(0);
    expect(payloads).toHaveLength(1);
    expect(payloads.flatMap((payload) => [...leaks(payload, scenario, last), ...secretNumbers(payload, trace.everything, allowed), ...opponentLeaks(payload, state.equityByDay.length)])).toEqual([]);
  });
});

describe("a demonstration shows the bot's books up to the day shown, and nothing dated after it", () => {
  it.each(["balanced", "aggressive"] as const)("with the %s bot, from the first day to the last", async (profile) => {
    const test = await startApp({ scenario: BOT_MARKET });
    const sessionId = await createGameFrom(test, { kind: "demo", demoId: "vagues", profile });
    const loaded = test.loader.scenarios[0];
    if (!loaded) throw new Error("no scenario was loaded");
    const scenario: Scenario = loaded;
    const trace = traceBot(scenario, profile);
    const socket = await test.connect();
    let day = scenario.startIndex - 1;
    let audited = 0;

    function audit(): void {
      const shown = trace.byDay.get(day)?.decided;
      if (!shown) throw new Error(`the bot has no books on day ${day}`);
      // What may be shown on that day: the market so far, and the bot's books as they stand.
      const allowed = union(marketNumbers(scenario, day), bookNumbers(shown), new Set(shown.state.equityByDay));
      const payloads = test.outbound.splice(0);
      audited += payloads.length;
      expect(
        payloads.flatMap((payload) => [...leaks(payload, scenario, day), ...secretNumbers(payload, trace.everything, allowed), ...datedAfter(payload, day)]),
      ).toEqual([]);
    }
    const poll = async (): Promise<void> => {
      for (const url of ["/api/demos", "/api/wallet", "/api/sessions", `/api/sessions/${sessionId}`, `/api/sessions/${sessionId}/result`, `/api/sessions/${sessionId}/debrief`]) {
        await test.rest("GET", url);
      }
      audit();
    };

    // The answer to the creation, then the first snapshot.
    audit();
    const hello = await socket.ask({ t: "hello", sessionId });
    audit();
    if (hello.t !== "snapshot") throw new Error("the demonstration did not open");
    await poll();

    let status = "active";
    let strides = 0;
    while (status === "active") {
      // One day, then as far as the clock goes: both must stop on the day they say they stopped on.
      const answer = await socket.ask({ t: "advance", cmdId: cmdId("advance"), days: strides % 2 === 0 ? 1 : 30 });
      if (answer.t !== "tick") throw new Error(`Expected a tick, received ${answer.t}`);
      expect(answer.newDays).toEqual(scenario.days.slice(day + 1, answer.day + 1));
      day = answer.day;
      status = answer.status;
      audit();
      strides += 1;
      if (strides % 5 === 0) {
        await poll();
        const snapshot = await socket.ask({ t: "hello", sessionId });
        audit();
        if (snapshot.t !== "snapshot") throw new Error("the demonstration did not reopen");
        const decided = trace.byDay.get(day)?.decided;
        if (!decided) throw new Error(`the bot has no books on day ${day}`);
        // Every card so far while the bot plays; once it is over, the cards of what took place.
        expect(snapshot.view.cards).toEqual(snapshot.view.status === "finished" ? settledCards(decided) : decided.cards);
      }
    }

    expect(day).toBe(scenario.days.length - 1);
    expect(trace.whole.cards.length).toBeGreaterThan(4);
    // Enough was sent for the audit to mean something.
    expect(audited).toBeGreaterThan(30);
  });

  it("the auditor flags a card, a fill and a point of the days to come", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    await createGameFrom(test, { kind: "demo", demoId: "vagues", profile: "aggressive" });
    const scenario = test.loader.scenarios[0];
    if (!scenario) throw new Error("no scenario was loaded");
    const trace = traceBot(scenario, "aggressive");
    const day = scenario.startIndex - 1 + 10;
    const shown = trace.byDay.get(day)?.decided;
    if (!shown) throw new Error("the bot has no books on that day");
    const allowed = union(marketNumbers(scenario, day), bookNumbers(shown), new Set(shown.state.equityByDay));
    const audit = (body: unknown): string[] => {
      const payload: Outbound = { channel: "ws", url: "/ws", raw: JSON.stringify(body) };
      return [...secretNumbers(payload, trace.everything, allowed), ...datedAfter(payload, day)];
    };
    const laterCard = trace.whole.cards.find((card) => card.day > day);
    const laterFill = trace.whole.state.account.fills.find((fill) => fill.day > day);

    expect(audit({ cards: shown.cards, account: shown.state.account, equityByDay: shown.state.equityByDay })).toEqual([]);
    expect(audit({ cards: [laterCard] }).length).toBeGreaterThan(1);
    expect(audit({ fills: [laterFill] }).length).toBeGreaterThan(1);
    expect(audit({ equityByDay: trace.whole.state.equityByDay.slice(0, shown.state.equityByDay.length + 1) })).toHaveLength(1);
  });
});

describe("the result of a game ended early reveals nothing after the day it ended on", () => {
  it("neither of the market, nor of the bot, nor of the benchmark, in the result and in the analysis", async () => {
    const game = await startAuditedGame(botGame("aggressive"), { scenario: BOT_MARKET });
    const { scenario, sessionId, test } = game;
    const trace = traceBot(scenario, "aggressive");

    await game.send({ t: "hello", sessionId });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 4_321.09 } });
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_222.22 } });
    await advance(game, 30);
    await game.send({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: 0.0123 } });
    await advance(game, 12);
    const endedOn = game.mirror().day;
    expectExactTick(game, await game.send({ t: "finish", cmdId: cmdId("finish") }), endedOn);
    expect(scenario.days.length - 1 - endedOn).toBeGreaterThan(30);
    test.outbound.splice(0);

    // What the end of the game may reveal: the bot's books on that day, its curve and the benchmark's up to it.
    const books = trace.byDay.get(endedOn)?.run;
    if (!books) throw new Error("the bot has no books on that day");
    const wholeHold = runBuyAndHold(scenario).equityByDay;
    const hold = runBuyAndHold(scenario, endedOn).equityByDay;
    const secret = union(trace.everything, new Set(wholeHold));
    const allowed = union(marketNumbers(scenario, endedOn), numbersIn(game.mirror()), bookNumbers(books), new Set(books.state.equityByDay), new Set(hold));
    // The dates of the days that were never played, as the analysis would write them.
    const unplayed = scenario.days.slice(endedOn + 1).map(formatFrenchDate);
    const problemsOf = (payloads: Outbound[]): string[] =>
      payloads.flatMap((payload) => [
        ...leaks(payload, scenario, endedOn),
        ...secretNumbers(payload, secret, allowed),
        ...datedAfter(payload, endedOn),
        ...(payload.url.endsWith("/debrief") ? unplayed.filter((date) => payload.raw.includes(date)).map((date) => `${payload.url}: the date of a day that was never played (${date})`) : []),
      ]);

    const result = (await test.rest("GET", `/api/sessions/${sessionId}/result`)).body as SessionResultResponse;
    const debrief = (await test.rest("GET", `/api/sessions/${sessionId}/debrief`)).body as DebriefResponse;
    await test.rest("GET", `/api/sessions/${sessionId}`);
    await test.rest("GET", "/api/sessions");
    const socket = await test.connect();
    await socket.ask({ t: "hello", sessionId });
    const payloads = test.outbound.splice(0);
    expect(payloads).toHaveLength(5);
    expect(problemsOf(payloads)).toEqual([]);

    // There was something to cut: the bot went on trading after that day, and the result does not say so.
    expect(result.days).toEqual(scenario.days.slice(0, endedOn + 1));
    // Its cards are those of what took place: a decision whose order the end of the game cancelled is not one.
    expect(result.opponent?.cards).toEqual(settledCards({ state: applyCommand(scenario, books.state, { type: "finish" }).state, cards: books.cards }));
    expect(result.opponent?.fills).toEqual(books.state.account.fills);
    expect(result.opponent?.equityByDay).toEqual(books.state.equityByDay);
    expect(result.benchmark?.equityByDay).toEqual(hold);
    expect(trace.whole.cards.length).toBeGreaterThan(books.cards.length);
    expect(trace.whole.state.account.fills.length).toBeGreaterThan(books.state.account.fills.length);
    expect(debrief.source).toBe("rules");
    expect(debrief.content.botLessons.length).toBeGreaterThan(0);
    // The auditor would have seen the rest: the bot's whole play, or the date of the next day, in these very payloads.
    const whole: Outbound = { channel: "rest", url: `/api/sessions/${sessionId}/result`, raw: JSON.stringify({ ...result, opponent: { ...result.opponent, cards: trace.whole.cards } }) };
    expect(problemsOf([whole]).length).toBeGreaterThan(0);
    const dated: Outbound = { channel: "rest", url: `/api/sessions/${sessionId}/debrief`, raw: JSON.stringify({ ...debrief, note: `Le ${unplayed[0]}, le bot a vendu.` }) };
    expect(problemsOf([dated])).toHaveLength(1);

    // The same after a restart, when the bot's play is no longer in memory.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    expect((await restarted.rest("GET", `/api/sessions/${sessionId}/result`)).body).toEqual(result);
    expect((await restarted.rest("GET", `/api/sessions/${sessionId}/debrief`)).body).toEqual(debrief);
    expect(problemsOf(restarted.outbound.splice(0))).toEqual([]);

    // The result and the analysis were stored: reading them computed nothing. A connection that opens
    // the game does make the server play the bot again, for the curve of the snapshot: it is played
    // to the day the game ended on, not to the last day of the scenario it is frozen with.
    const reopened = await restarted.connect();
    const snapshot = await reopened.ask({ t: "hello", sessionId });
    if (snapshot.t !== "snapshot") throw new Error(`Expected a snapshot, received ${snapshot.t}`);
    expect(snapshot.view).toMatchObject({ status: "finished", day: endedOn, bot: { profile: "aggressive" }, cards: null });
    expect(snapshot.view.opponentEquityByDay).toEqual(books.state.equityByDay);
    expect(snapshot.view.days).toEqual(scenario.days.slice(0, endedOn + 1));
    await restarted.rest("GET", `/api/sessions/${sessionId}`);
    await restarted.rest("GET", "/api/sessions");
    const recomputed = restarted.outbound.splice(0);
    expect(recomputed).toHaveLength(3);
    expect(problemsOf(recomputed)).toEqual([]);
    expect(recomputed.flatMap((payload) => opponentLeaks(payload, books.state.equityByDay.length))).toEqual([]);
    // The auditor would have seen a curve played one day too far.
    const tooFar: Outbound = { channel: "ws", url: "/ws", raw: JSON.stringify({ ...snapshot, view: { ...snapshot.view, opponentEquityByDay: trace.whole.state.equityByDay.slice(0, books.state.equityByDay.length + 1) } }) };
    expect(problemsOf([tooFar])).toHaveLength(1);
    expect(opponentLeaks(tooFar, books.state.equityByDay.length)).toHaveLength(1);
  });
});
