/**
 * The game server: REST under /api and the WebSocket of a game on /ws.
 * Everything it depends on is injected, so tests run it without network and without a real clock.
 *
 * Security model: the server runs on the player's machine, where any web page open in the browser
 * can send it requests. It answers requests addressed to a local host name, lets only the exact
 * origins of the game's interface change anything or open the WebSocket (see security/origin.ts),
 * sends no CORS header, and validates every inbound payload with the schemas of the protocol.
 */
import { fastifyWebsocket } from "@fastify/websocket";
import { fastify } from "fastify";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createAiService } from "./ai/service.ts";
import type { AvailabilityReader } from "./data/availability.ts";
import { createAvailabilityReader } from "./data/availability.ts";
import type { Db } from "./db/db.ts";
import { createCommandRepo } from "./db/repos/commandRepo.ts";
import { createDebriefRepo } from "./db/repos/debriefRepo.ts";
import { createDemoRepo } from "./db/repos/demoRepo.ts";
import { createResultRepo } from "./db/repos/resultRepo.ts";
import { createSessionRepo } from "./db/repos/sessionRepo.ts";
import { createSettingsRepo } from "./db/repos/settingsRepo.ts";
import { createWalletRepo } from "./db/repos/walletRepo.ts";
import { createDebriefService } from "./debrief/service.ts";
import { ApiFailure, apiError, FAILURES } from "./http/errors.ts";
import { registerDebriefRoutes } from "./routes/debrief.ts";
import { registerDemoRoutes } from "./routes/demos.ts";
import { registerHealthRoutes } from "./routes/health.ts";
import { registerPresetRoutes } from "./routes/presets.ts";
import { registerSessionRoutes } from "./routes/sessions.ts";
import { registerSettingsRoutes } from "./routes/settings.ts";
import { registerUniverseRoutes } from "./routes/universe.ts";
import { registerWalletRoutes } from "./routes/wallet.ts";
import { DEFAULT_ALLOWED_ORIGINS, isAllowedOrigin, isJsonContentType, isLocalHost, isLoopbackHttpOrigin } from "./security/origin.ts";
import type { DemoPeriod } from "./sessions/demos.ts";
import { DEMOS } from "./sessions/demos.ts";
import type { ScenarioLoader, SetTimer } from "./sessions/manager.ts";
import { createSessionManager } from "./sessions/manager.ts";
import type { ScenarioPreset } from "./sessions/presets.ts";
import { PRESETS } from "./sessions/presets.ts";
import type { SecretStore } from "./settings/secretStore.ts";
import { createMemorySecretStore } from "./settings/secretStore.ts";
import type { SettingsEnv } from "./settings/service.ts";
import { createSettingsService } from "./settings/service.ts";
import { createWalletService } from "./wallet/service.ts";
import { MAX_WS_PAYLOAD_BYTES, registerGateway } from "./ws/gateway.ts";

/** Largest request body accepted, in bytes. The POST bodies of the API are a few hundred bytes at most. */
export const MAX_BODY_BYTES = 16 * 1024;

/** Methods that never change anything here. Every other method is treated as state-changing. */
const SAFE_METHODS: ReadonlySet<string> = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * State-changing methods that carry no body here, hence no content type to check. A page cannot send
 * them with a form, and a cross-origin script needs a preflight for them, which gets no CORS header.
 */
const BODILESS_METHODS: ReadonlySet<string> = new Set(["DELETE"]);

export interface AppDeps {
  /** An open database with the migrations applied. The caller closes it, after closing the app. */
  db: Db;
  loadScenario: ScenarioLoader;
  now: () => Date;
  /** Defaults to the sandbox presets of milestone 1. */
  presets?: readonly ScenarioPreset[];
  /** The periods of the commented demonstration. Defaults to the two that ship with the game. */
  demos?: readonly DemoPeriod[];
  /**
   * How the deadline of a scenario load is counted (see `SCENARIO_LOAD_DEADLINE_MS`). Defaults to a
   * timer of the process; tests give one they fire themselves.
   */
  setTimer?: SetTimer;
  /**
   * What custom and quick games can be built from. Defaults to what the bar cache of `db` holds,
   * read with the same clock. It must describe the history `loadScenario` reads from.
   */
  availability?: AvailabilityReader;
  /** The source of the quick game's draws, in [0, 1). Defaults to Math.random. */
  random?: () => number;
  /**
   * Exact origins allowed to change anything and to open the WebSocket (see `parseAllowedOrigins`).
   * Defaults to the Vite development server. Every entry must be an http:// origin of this machine.
   */
  allowedOrigins?: readonly string[];
  /** Request logging on stdout, or to the given stream at the given level. Off by default (tests). */
  logger?: boolean | { level: string; stream: { write(line: string): void } };
  /**
   * Where the API keys of the AI providers are kept, outside the database. Defaults to a store in
   * memory, forgotten when the process ends: the entry point gives the file.
   */
  secrets?: SecretStore;
  /** The environment variables the app may read. Defaults to none: `process.env` is never read from here. */
  env?: SettingsEnv;
  /** How the AI providers are reached. Defaults to the global `fetch`. */
  fetch?: typeof fetch;
}

function statusOf(error: unknown): number | undefined {
  if (typeof error !== "object" || error === null || !("statusCode" in error)) return undefined;
  return typeof error.statusCode === "number" ? error.statusCode : undefined;
}

/** What the client is told about an error: the refusal itself, or a generic one for anything unexpected. */
function toFailure(error: unknown): ApiFailure {
  if (error instanceof ApiFailure) return error;
  // Errors of Fastify itself (unreadable JSON, body too large...): their text may quote the request.
  const status = statusOf(error);
  if (status === 413) return FAILURES.payloadTooLarge();
  if (status === 415) return FAILURES.unsupportedMediaType();
  if (status !== undefined && status >= 400 && status < 500) return FAILURES.invalidBody();
  return FAILURES.internal();
}

/**
 * Answers a request whose address the router could not read (broken percent-encoding, a parameter
 * longer than its limit). Such a request never reaches the hooks nor the error handler of the app:
 * Fastify answers it itself, and its own answer quotes the address. This one says nothing of the request.
 */
function answerFrameworkError(error: unknown, request: FastifyRequest, reply: FastifyReply): void {
  const failure = toFailure(error);
  if (failure.statusCode >= 500) request.log.error(error);
  reply.code(failure.statusCode).send(apiError(failure.code, failure.message));
}

export async function buildApp(deps: AppDeps): Promise<FastifyInstance> {
  const { db, loadScenario, now } = deps;
  const presets = deps.presets ?? PRESETS;
  const allowedOrigins = [...(deps.allowedOrigins ?? DEFAULT_ALLOWED_ORIGINS)];
  for (const origin of allowedOrigins) {
    if (!isLoopbackHttpOrigin(origin)) throw new Error(`"${origin}" cannot be an allowed origin: it is not an http:// origin of this machine`);
  }

  const app = fastify({ logger: deps.logger ?? false, bodyLimit: MAX_BODY_BYTES, frameworkErrors: answerFrameworkError });

  // Registered first: its hook marks upgrade requests (`request.ws`) before the hook below reads it,
  // and routes declared later can be WebSocket routes.
  await app.register(fastifyWebsocket, { options: { maxPayload: MAX_WS_PAYLOAD_BYTES } });

  app.addHook("onRequest", async (request) => {
    if (!isLocalHost(request.headers.host)) throw FAILURES.forbiddenHost();
    const changesState = !SAFE_METHODS.has(request.method);
    if ((changesState || request.ws) && !isAllowedOrigin(request.headers.origin, allowedOrigins)) throw FAILURES.forbiddenOrigin();
    // A cross-site form can post text/plain without a preflight; it cannot post JSON.
    const carriesBody = changesState && !BODILESS_METHODS.has(request.method);
    if (carriesBody && !isJsonContentType(request.headers["content-type"])) throw FAILURES.unsupportedMediaType();
  });

  app.setErrorHandler((error: unknown, request, reply) => {
    const failure = toFailure(error);
    if (failure.statusCode >= 500) request.log.error(failure === error ? (failure.cause ?? failure) : error);
    return reply.code(failure.statusCode).send(apiError(failure.code, failure.message));
  });

  app.setNotFoundHandler((_request, reply) => {
    const failure = FAILURES.notFound();
    return reply.code(failure.statusCode).send(apiError(failure.code, failure.message));
  });

  const availability = deps.availability ?? createAvailabilityReader({ db, now: () => now().getTime() });
  const ledger = createWalletRepo(db);
  const sessions = createSessionRepo(db);
  const wallet = createWalletService({ db, ledger, sessions, now });
  const demos = deps.demos ?? DEMOS;
  const manager = createSessionManager({
    db,
    sessions,
    commands: createCommandRepo(db),
    results: createResultRepo(db),
    ledger,
    demoRepo: createDemoRepo(db),
    loadScenario,
    now,
    presets,
    demos,
    availability,
    random: deps.random ?? Math.random,
    setTimer: deps.setTimer,
    onError: (error, context) => app.log.error(error, context),
  });

  const settings = createSettingsService({
    db,
    repo: createSettingsRepo(db),
    secrets: deps.secrets ?? createMemorySecretStore(),
    env: deps.env ?? {},
    now,
  });
  const ai = createAiService({ settings, fetch: deps.fetch ?? globalThis.fetch });
  const debrief = createDebriefService({
    repo: createDebriefRepo(db),
    manager,
    ai,
    settings,
    now,
    // A code and nothing else: what a provider answered never reaches the log.
    log: ({ error, ...event }, message) => (error === undefined ? app.log.info(event, message) : app.log.error({ ...event, err: error }, message)),
  });
  // Closing the app gives up the analyses being written; the database is closed after it, by the caller.
  app.addHook("onClose", async () => debrief.close());

  wallet.ensureWelcome();

  registerHealthRoutes(app);
  registerUniverseRoutes(app, availability);
  registerPresetRoutes(app, presets);
  registerDemoRoutes(app, demos);
  registerWalletRoutes(app, wallet);
  registerSessionRoutes(app, manager, wallet);
  registerDebriefRoutes(app, debrief);
  registerSettingsRoutes(app, { settings, ai, manager, wallet });
  registerGateway(app, manager);

  return app;
}
