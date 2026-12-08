/**
 * Test helpers for the server: an app on a throwaway database with an injected clock and an injected
 * scenario loader (synthetic bars, no network), a REST helper over `app.inject`, and a small client
 * for the WebSocket. Not imported by production code.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatedBar, Scenario } from "@portfolio-game/engine";
import { buildScenario } from "@portfolio-game/engine";
import type { ServerMessage } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.ts";
import type { ScenarioRequest } from "../data/barCache.ts";
import { addDays } from "../data/dates.ts";
import { findInstrument, toEngineInstrument } from "../data/universe.ts";
import type { Db } from "../db/db.ts";
import { openDb } from "../db/db.ts";
import type { ScenarioPreset } from "../sessions/presets.ts";

/* ------------------------------------------------------------------------------------- synthetic scenarios */

function isWeekend(date: string): boolean {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 || day === 6;
}

function datesBetween(from: string, to: string): string[] {
  const dates: string[] = [];
  for (let date = from; date <= to; date = addDays(date, 1)) dates.push(date);
  return dates;
}

/** A small deterministic generator in [0, 1). */
function seeded(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
}

/** A random walk with opening gaps: every price of every day is a different number. */
function walk(instrumentId: string, dates: readonly string[]): DatedBar[] {
  let seed = 7;
  for (const char of instrumentId) seed = Math.imul(seed, 31) + char.charCodeAt(0);
  const random = seeded(seed);
  let close = 40 + 160 * random();
  return dates.map((date) => {
    const o = close * (1 + (random() - 0.5) * 0.04);
    const c = o * (1 + (random() - 0.5) * 0.06);
    const h = Math.max(o, c) * (1 + random() * 0.02);
    const l = Math.min(o, c) * (1 - random() * 0.02);
    close = c;
    return { date, o, h, l, c };
  });
}

export interface SyntheticOptions {
  /** Bars every instrument must have before the first playable day. Defaults to 8. */
  warmupBars?: number;
  /** Bars of an instrument on the dates it trades. Defaults to a seeded random walk. */
  bars?: (instrumentId: string, dates: readonly string[]) => DatedBar[];
  /** EUR per 1 USD on a weekday. Defaults to a slowly moving rate around 0.82. */
  fx?: (date: string, index: number) => number;
  /**
   * Changes the scenario once the engine's builder has accepted it. For what the builder refuses
   * today and a scenario frozen earlier may still hold, such as an absurd price.
   */
  afterBuild?: (scenario: Scenario) => void;
}

/**
 * The scenario a game would get for this request, on made-up prices: stocks trade on weekdays,
 * crypto every day, the EUR/USD fixing exists on weekdays. Built with the engine's own builder.
 */
export function syntheticScenario(request: ScenarioRequest, options: SyntheticOptions = {}): Scenario {
  const warmupBars = options.warmupBars ?? 8;
  const historyFrom = addDays(request.start, -(warmupBars * 2 + 10));
  const allDates = datesBetween(historyFrom, request.end);
  const weekdays = allDates.filter((date) => !isWeekend(date));
  const makeBars = options.bars ?? walk;
  const fxAt = options.fx ?? ((_date: string, index: number) => 0.82 + 0.0007 * index + 0.0001 * (index % 3));

  const bars: Record<string, DatedBar[]> = {};
  const instruments = request.instrumentIds.map((id) => {
    const instrument = findInstrument(id);
    if (!instrument) throw new Error(`Unknown instrument ${id}`);
    bars[id] = makeBars(id, instrument.assetClass === "crypto" ? allDates : weekdays);
    return toEngineInstrument(instrument);
  });
  const fxEurPerUsd: Record<string, number> = {};
  weekdays.forEach((date, index) => {
    fxEurPerUsd[date] = fxAt(date, index);
  });

  const scenario = buildScenario({
    id: request.id,
    instruments,
    bars,
    fxEurPerUsd,
    start: request.start,
    end: request.end,
    warmupBars,
    feeRate: request.feeRate,
    startingCashEur: request.startingCashEur,
  });
  options.afterBuild?.(scenario);
  return scenario;
}

/** Presets of the tests. "trio" mixes a US stock, a Paris stock and a crypto; "solo" is one Paris stock. */
export const TEST_PRESETS: readonly ScenarioPreset[] = [
  {
    id: "trio",
    title: "Trio de test",
    description: "Trois actifs sur quatre semaines.",
    instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"],
    start: "2021-01-18",
    end: "2021-02-12",
  },
  {
    id: "solo",
    title: "Solo de test",
    description: "Un seul actif sur cinq jours.",
    instrumentIds: ["MC.PA"],
    start: "2021-01-06",
    end: "2021-01-12",
  },
];

/* --------------------------------------------------------------------------------------------- test client */

export interface RestResponse {
  status: number;
  /** The parsed JSON body, or undefined when the body is empty or not JSON. */
  body: unknown;
  /** The body exactly as sent. */
  raw: string;
  headers: Record<string, unknown>;
}

export interface RestOptions {
  /** A value is JSON-encoded and sent as application/json; a string is sent as is. */
  body?: unknown;
  headers?: Record<string, string>;
}

export interface TestSocket {
  /** Sends an object as JSON, or a string as is. */
  send(message: unknown): void;
  sendBinary(bytes: Uint8Array): void;
  /** The next frame received, parsed. Rejects when the socket closes first. */
  next(): Promise<ServerMessage>;
  /** `send` then `next`. */
  ask(message: unknown): Promise<ServerMessage>;
  /** Resolves with the close code once the socket is closed, by either side. */
  closed: Promise<number>;
  close(): Promise<void>;
}

/** One payload that left the server, exactly as serialised. */
export interface Outbound {
  channel: "rest" | "ws";
  /** The address of a REST request; "/ws" for a WebSocket frame. */
  url: string;
  raw: string;
}

export interface TestApp {
  app: FastifyInstance;
  db: Db;
  dbPath: string;
  /** The injected clock. It only moves when a test moves it. */
  clock: { now(): Date; advance(ms: number): void };
  /** The injected scenario loader: what it was asked, what it returned, and a switch to make it fail. */
  loader: { requests: ScenarioRequest[]; scenarios: Scenario[]; failWith(error: Error | undefined): void };
  /** Every REST body and WebSocket frame sent by the server through this helper, in order. */
  outbound: Outbound[];
  rest(method: "GET" | "POST" | "PUT" | "DELETE" | "OPTIONS", url: string, options?: RestOptions): Promise<RestResponse>;
  /** Opens a WebSocket on /ws (the app starts listening on a free local port the first time). */
  connect(headers?: Record<string, string>): Promise<TestSocket>;
  /** Closes the sockets, the app and the database. The database file is kept for `startApp({ dbPath })`. */
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Reuse a database file (a restart). Defaults to a fresh file in a temporary folder. */
  dbPath?: string;
  presets?: readonly ScenarioPreset[];
  scenario?: SyntheticOptions;
  /** Start of the injected clock. */
  now?: string;
  /** What `ALLOWED_ORIGINS` would give. Defaults to the app's own default: the Vite development server. */
  allowedOrigins?: readonly string[];
}

const tempDirs: string[] = [];
const running: TestApp[] = [];

/** To call from `afterEach`: stops what is still running and deletes the temporary databases. */
export async function cleanup(): Promise<void> {
  for (const test of running.splice(0)) await test.stop();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

export function tempDbPath(): string {
  const dir = mkdtempSync(path.join(tmpdir(), "portfolio-game-server-"));
  tempDirs.push(dir);
  return path.join(dir, "app.db");
}

export async function startApp(options: StartOptions = {}): Promise<TestApp> {
  const dbPath = options.dbPath ?? tempDbPath();
  const db = openDb({ path: dbPath });

  let nowMs = Date.parse(options.now ?? "2026-12-08T12:00:00.000Z");
  const clock = {
    now: () => new Date(nowMs),
    advance(ms: number) {
      nowMs += ms;
    },
  };

  let failure: Error | undefined;
  const requests: ScenarioRequest[] = [];
  const scenarios: Scenario[] = [];
  const loader = {
    requests,
    scenarios,
    failWith(error: Error | undefined) {
      failure = error;
    },
  };

  const app = await buildApp({
    db,
    now: clock.now,
    presets: options.presets ?? TEST_PRESETS,
    allowedOrigins: options.allowedOrigins,
    async loadScenario(request) {
      requests.push(request);
      // Like the real loader, the answer comes later: other requests get to run in between.
      await Promise.resolve();
      if (failure) throw failure;
      const scenario = syntheticScenario(request, options.scenario);
      scenarios.push(scenario);
      return scenario;
    },
  });

  const outbound: Outbound[] = [];
  const sockets: TestSocket[] = [];
  let wsUrl: string | undefined;
  let stopped = false;

  async function connect(headers?: Record<string, string>): Promise<TestSocket> {
    if (wsUrl === undefined) {
      await app.listen({ host: "127.0.0.1", port: 0 });
      const address = app.server.address();
      if (address === null || typeof address === "string") throw new Error("The test server has no port");
      wsUrl = `ws://127.0.0.1:${address.port}/ws`;
    }
    const socket = await openSocket(wsUrl, headers, (raw) => outbound.push({ channel: "ws", url: "/ws", raw }));
    sockets.push(socket);
    return socket;
  }

  const test: TestApp = {
    app,
    db,
    dbPath,
    clock,
    loader,
    outbound,
    connect,
    async rest(method, url, { body, headers = {} } = {}) {
      const payload = body === undefined || typeof body === "string" ? body : JSON.stringify(body);
      const contentType = body === undefined || typeof body === "string" ? {} : { "content-type": "application/json" };
      const response = await app.inject({ method, url, payload, headers: { ...contentType, ...headers } });
      outbound.push({ channel: "rest", url, raw: response.body });
      let parsed: unknown;
      try {
        parsed = response.body === "" ? undefined : JSON.parse(response.body);
      } catch {
        parsed = undefined;
      }
      return { status: response.statusCode, body: parsed, raw: response.body, headers: response.headers };
    },
    async stop() {
      if (stopped) return;
      stopped = true;
      for (const socket of sockets) await socket.close();
      await app.close();
      db.close();
    },
  };
  running.push(test);
  return test;
}

function openSocket(url: string, headers: Record<string, string> | undefined, onFrame: (raw: string) => void): Promise<TestSocket> {
  return new Promise((resolve, reject) => {
    const ws = headers ? new WebSocket(url, { headers }) : new WebSocket(url);
    ws.binaryType = "arraybuffer";
    const frames: string[] = [];
    const waiters: Array<{ resolve: (raw: string) => void; reject: (error: Error) => void }> = [];
    let isClosed = false;

    const closed = new Promise<number>((resolveClosed) => {
      ws.addEventListener("close", (event) => {
        isClosed = true;
        for (const waiter of waiters.splice(0)) waiter.reject(new Error(`WebSocket closed (${event.code})`));
        resolveClosed(event.code);
      });
    });

    ws.addEventListener("message", (event) => {
      const raw = typeof event.data === "string" ? event.data : "<binary frame>";
      onFrame(raw);
      const waiter = waiters.shift();
      if (waiter) waiter.resolve(raw);
      else frames.push(raw);
    });

    const socket: TestSocket = {
      closed,
      send(message) {
        ws.send(typeof message === "string" ? message : JSON.stringify(message));
      },
      sendBinary(bytes) {
        ws.send(bytes);
      },
      async next() {
        const raw =
          frames.shift() ??
          (await new Promise<string>((resolveFrame, rejectFrame) => {
            if (isClosed) rejectFrame(new Error("WebSocket closed"));
            else waiters.push({ resolve: resolveFrame, reject: rejectFrame });
          }));
        return JSON.parse(raw) as ServerMessage;
      },
      ask(message) {
        socket.send(message);
        return socket.next();
      },
      async close() {
        if (!isClosed) ws.close();
        await closed;
      },
    };

    ws.addEventListener("open", () => resolve(socket));
    // Before `open`: the handshake was refused. After it, `close` tells the story.
    ws.addEventListener("error", () => reject(new Error("WebSocket handshake failed")));
  });
}

/* ------------------------------------------------------------------------------------------------- shortcuts */

/** A command id of valid length, unique within a test file. */
let commandSeq = 0;
export function cmdId(label = "cmd"): string {
  commandSeq += 1;
  return `${label}-${String(commandSeq).padStart(8, "0")}`;
}

/** Creates a game through the API and returns its id. Fails the test when the server refuses. */
export async function createGame(test: TestApp, presetId = "trio", stakeEur = 1_000): Promise<string> {
  const response = await test.rest("POST", "/api/sessions", { body: { presetId, stakeEur } });
  if (response.status !== 201) throw new Error(`Game creation failed: ${response.status} ${response.raw}`);
  return (response.body as { sessionId: string }).sessionId;
}

/** Ends a game where it stands, over a WebSocket of its own. */
export async function finishGame(test: TestApp, sessionId: string): Promise<void> {
  const socket = await test.connect();
  await socket.ask({ t: "hello", sessionId });
  const answer = await socket.ask({ t: "finish", cmdId: cmdId("finish") });
  if (answer.t !== "tick" || answer.status !== "finished") throw new Error(`Finish failed: ${JSON.stringify(answer)}`);
  await socket.close();
}
