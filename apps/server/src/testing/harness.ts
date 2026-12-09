/**
 * Test helpers for the server: an app on a throwaway database with an injected clock, a REST helper
 * over `app.inject`, and a small client for the WebSocket. Not imported by production code.
 *
 * The app comes in two flavours, neither of which touches the network:
 * - by default, an injected scenario loader that builds small scenarios on made-up bars for whatever
 *   it is asked, next to an injected description of what can be played;
 * - with `market`, the real loader over a real bar cache, fed by providers that serve made-up
 *   histories from memory: what can be played is then read from that cache, as in production.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { DatedBar, Scenario } from "@portfolio-game/engine";
import { buildScenario } from "@portfolio-game/engine";
import type { ServerMessage } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../app.ts";
import type { MarketAvailability } from "../data/availability.ts";
import type { BarCache, ScenarioRequest } from "../data/barCache.ts";
import { createBarCache, loadScenario } from "../data/barCache.ts";
import { addDays } from "../data/dates.ts";
import type { DailyBar, MarketDataProvider, ProviderId } from "../data/provider.ts";
import { findInstrument, toEngineInstrument, UNIVERSE } from "../data/universe.ts";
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

/* -------------------------------------------------------------------------------------- what can be played */

/** The first date each kind of asset can be played from, as told to the app next to the made-up loader. */
const TEST_PLAYABLE_FROM: Record<string, string> = {
  GOOGL: "2005-08-16",
  TSLA: "2011-06-24",
  META: "2013-05-20",
  BTCUSDT: "2018-04-24",
  ETHUSDT: "2018-04-24",
  BNBUSDT: "2018-07-14",
  XRPUSDT: "2019-01-09",
  SOLUSDT: "2021-04-18",
};

/**
 * What can be played, for an app whose loader makes scenarios up: every instrument of the universe,
 * the older stocks from 2005-01-03, until 2026-12-07 (the eve of the default clock).
 * `playableFrom` replaces or adds dates; an instrument given as `null` is left out, as when the
 * cache holds no history for it.
 */
export function testAvailability(playableFrom: Record<string, string | null> = {}, latestEnd = "2026-12-07"): MarketAvailability {
  const dates = new Map<string, string>();
  for (const { id } of UNIVERSE) {
    const date = id in playableFrom ? playableFrom[id] : (TEST_PLAYABLE_FROM[id] ?? "2005-01-03");
    if (typeof date === "string") dates.set(id, date);
  }
  let earliestStart: string | undefined;
  for (const date of dates.values()) if (earliestStart === undefined || date < earliestStart) earliestStart = date;
  return { playableFrom: dates, earliestStart, latestEnd };
}

/** A source of "random" numbers that repeats the given ones in order, for draws a test can predict. */
export function fixedRandom(...numbers: number[]): () => number {
  let next = 0;
  return () => numbers[next++ % numbers.length] ?? 0;
}

/* ------------------------------------------------------------------------------------- a made-up market */

/** The clock of an app started with `market`, and the last day whose prices are final at that instant. */
export const MARKET_NOW = "2010-03-10T12:00:00.000Z";
export const MARKET_LAST_DAY = "2010-03-09";

/** The days of August 2008 on which Yahoo published no EUR/USD fixing: the 1st to the 25th, except the 8th. */
function isInFxHole(date: string): boolean {
  return date >= "2008-08-01" && date <= "2008-08-25" && date !== "2008-08-08";
}

function withVolume(bars: readonly DatedBar[]): DailyBar[] {
  return bars.map((bar) => ({ ...bar, volume: 1_000 }));
}

/**
 * Made-up histories up to MARKET_LAST_DAY, keyed by series id:
 * - MC.PA, AAPL and MSFT trade on weekdays from 2003-01-01, before the EUR/USD history begins;
 * - AIR.PA is listed on 2006-06-01;
 * - BTCUSDT trades every day from 2008-01-01;
 * - EUR/USD has a fixing on weekdays from 2003-12-01, with the hole of August 2008.
 */
export function madeUpHistories(): Record<string, DailyBar[]> {
  const stock = (id: string, from: string) => withVolume(walk(id, datesBetween(from, MARKET_LAST_DAY).filter((date) => !isWeekend(date))));
  const fixingDates = datesBetween("2003-12-01", MARKET_LAST_DAY).filter((date) => !isWeekend(date) && !isInFxHole(date));
  return {
    "MC.PA": stock("MC.PA", "2003-01-01"),
    AAPL: stock("AAPL", "2003-01-01"),
    MSFT: stock("MSFT", "2003-01-01"),
    "AIR.PA": stock("AIR.PA", "2006-06-01"),
    BTCUSDT: withVolume(walk("BTCUSDT", datesBetween("2008-01-01", MARKET_LAST_DAY))),
    // USD per 1 EUR, as Yahoo quotes it: a different rate every day, so that a carried fixing can be told apart.
    "EURUSD=X": fixingDates.map((date, index) => {
      const rate = 1.2 + 0.0001 * index;
      return { date, o: rate, h: rate + 0.002, l: rate - 0.002, c: rate, volume: 0 };
    }),
  };
}

export interface ProviderCall {
  provider: ProviderId;
  symbol: string;
  from: string;
  to: string;
}

export interface MarketOptions {
  /** Last day already in the cache when the app starts; what comes after is fetched on demand. Defaults to MARKET_LAST_DAY. */
  cachedUntil?: string;
  /** Histories by series id. Defaults to `madeUpHistories()`. A series without one has nothing to serve. */
  histories?: Record<string, DailyBar[]>;
}

export interface TestMarket {
  cache: BarCache;
  histories: Record<string, DailyBar[]>;
  /** Every call made to a provider since the app started (the initial filling of the cache is left out). */
  calls: ProviderCall[];
  /** Makes every call to a provider fail with this error, like a machine that is offline; undefined ends it. */
  failWith(error: Error | undefined): void;
}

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
  /**
   * The scenario loader: what it was asked and what it returned. `failWith` makes the made-up loader
   * fail, for good or for its next `times` calls; with `market`, the loader is the real one and it is
   * the providers that are made to fail.
   */
  loader: { requests: ScenarioRequest[]; scenarios: Scenario[]; failWith(error: Error | undefined, times?: number): void };
  /** Present when the app was started with `market`: the bar cache and the providers behind the real loader. */
  market?: TestMarket;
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
  /** Start of the injected clock. Defaults to 2026-12-08 at noon UTC, or to MARKET_NOW with `market`. */
  now?: string;
  /** What `ALLOWED_ORIGINS` would give. Defaults to the app's own default: the Vite development server. */
  allowedOrigins?: readonly string[];
  /** What can be played, next to the made-up loader. Defaults to `testAvailability()`. Not used with `market`. */
  availability?: MarketAvailability;
  /** The source of the quick game's draws. Defaults to one that always answers 0. */
  random?: () => number;
  /** Runs the real loader over a bar cache fed by made-up providers, instead of the made-up loader. */
  market?: MarketOptions | true;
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

  let nowMs = Date.parse(options.now ?? (options.market ? MARKET_NOW : "2026-12-08T12:00:00.000Z"));
  const clock = {
    now: () => new Date(nowMs),
    advance(ms: number) {
      nowMs += ms;
    },
  };

  let failure: Error | undefined;
  let failuresLeft = 0;
  const requests: ScenarioRequest[] = [];
  const scenarios: Scenario[] = [];
  const loader = {
    requests,
    scenarios,
    failWith(error: Error | undefined, times = Number.POSITIVE_INFINITY) {
      failure = error;
      failuresLeft = times;
    },
  };

  const market = options.market ? await openMarket(db, () => nowMs, options.market === true ? {} : options.market) : undefined;

  const app = await buildApp({
    db,
    now: clock.now,
    presets: options.presets ?? TEST_PRESETS,
    allowedOrigins: options.allowedOrigins,
    // With a market, what can be played is read from its cache, as in production.
    availability: market ? undefined : () => options.availability ?? testAvailability(),
    random: options.random ?? (() => 0),
    async loadScenario(request) {
      requests.push(request);
      let scenario: Scenario;
      if (market) {
        scenario = await loadScenario(market.cache, request);
      } else {
        // Like the real loader, the answer comes later: other requests get to run in between.
        await Promise.resolve();
        if (failure && failuresLeft > 0) {
          failuresLeft -= 1;
          throw failure;
        }
        scenario = syntheticScenario(request, options.scenario);
      }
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
    market,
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

/** A bar cache on `db`, behind providers that serve the histories from memory, filled up to `cachedUntil`. */
async function openMarket(db: Db, now: () => number, options: MarketOptions): Promise<TestMarket> {
  const histories = options.histories ?? madeUpHistories();
  const calls: ProviderCall[] = [];
  let failure: Error | undefined;

  const provider = (id: ProviderId): MarketDataProvider => ({
    id,
    async getDailyBars(symbol, from, to) {
      calls.push({ provider: id, symbol, from, to });
      if (failure) throw failure;
      return (histories[symbol] ?? []).filter((bar) => bar.date >= from && bar.date <= to);
    },
  });
  const cache = createBarCache({ db, providers: { yahoo: provider("yahoo"), binance: provider("binance") }, now });

  // What `npm run data:prefetch` does, up to the day the test wants the cache to stop at.
  for (const id of Object.keys(histories)) await cache.getDailyBars(id, "1999-01-01", options.cachedUntil ?? MARKET_LAST_DAY);
  calls.length = 0;

  return {
    cache,
    histories,
    calls,
    failWith(error) {
      failure = error;
    },
  };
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
export async function createGameFrom(test: TestApp, body: Record<string, unknown>): Promise<string> {
  const response = await test.rest("POST", "/api/sessions", { body });
  if (response.status !== 201) throw new Error(`Game creation failed: ${response.status} ${response.raw}`);
  return (response.body as { sessionId: string }).sessionId;
}

/** Creates a game on a preset through the API and returns its id. */
export function createGame(test: TestApp, presetId = "trio", stakeEur = 1_000): Promise<string> {
  return createGameFrom(test, { kind: "preset", presetId, stakeEur });
}

/** Ends a game where it stands, over a WebSocket of its own. */
export async function finishGame(test: TestApp, sessionId: string): Promise<void> {
  const socket = await test.connect();
  await socket.ask({ t: "hello", sessionId });
  const answer = await socket.ask({ t: "finish", cmdId: cmdId("finish") });
  if (answer.t !== "tick" || answer.status !== "finished") throw new Error(`Finish failed: ${JSON.stringify(answer)}`);
  await socket.close();
}
