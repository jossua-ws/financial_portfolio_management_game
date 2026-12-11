/**
 * End-to-end check, not part of the application: the server, started for real on a copy of the
 * database, with the real prices, and driven over HTTP and the WebSocket like the interface would.
 *
 * npm run check:live -w @portfolio-game/server -- [output folder]
 *
 * - data/app.db is only read: it is copied with VACUUM INTO through a read-only connection, and the
 *   copy is deleted at the end;
 * - the server listens on 127.0.0.1:3101, with its keys file in the system temp directory and
 *   without ANTHROPIC_API_KEY in its environment;
 * - the "AI provider" is a server of this script, on 127.0.0.1:3102, speaking the OpenAI format:
 *   no request leaves the machine.
 */
import { spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { runBot } from "@portfolio-game/engine";
import type { Scenario } from "@portfolio-game/engine";
import type { DebriefContent, DebriefResponse, DemosResponse, ServerMessage, SessionResultResponse, SessionsResponse, SessionView, WalletResponse } from "@portfolio-game/protocol";
import { DATA_DIR, DB_PATH, REPO_ROOT } from "../paths.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = path.resolve(process.argv[2] ?? mkdtempSync(path.join(tmpdir(), "m2-live-")));
mkdirSync(outDir, { recursive: true });
const PORT = 3101;
const AI_PORT = 3102;
const BASE = `http://127.0.0.1:${PORT}`;
const copyPath = path.join(DATA_DIR, `m2-check-${process.pid}.db`);
const secretsDir = mkdtempSync(path.join(tmpdir(), "m2-secrets-"));
const secretsPath = path.join(secretsDir, "secrets.json");

const checks: string[] = [];
function check(label: string, ok: boolean, detail = ""): void {
  checks.push(`${ok ? "OK  " : "FAIL"} ${label}${detail ? ` — ${detail}` : ""}`);
  console.log(checks.at(-1));
}

function removeCopy(): void {
  for (const suffix of ["", "-wal", "-shm"]) rmSync(`${copyPath}${suffix}`, { force: true });
}

/* ---------------------------------------------------------------------------------------------- the server */

let server: ChildProcess | undefined;

async function startServer(): Promise<void> {
  const env: NodeJS.ProcessEnv = { ...process.env, PORT: String(PORT), DB_PATH: copyPath, SECRETS_PATH: secretsPath, ALLOWED_ORIGINS: "http://127.0.0.1:4173" };
  delete env.ANTHROPIC_API_KEY;
  // Node itself with the tsx loader, not the tsx command: that one runs the server in a child of its
  // own, which would outlive a kill on Windows and keep the port and the database.
  const child = spawn(process.execPath, ["--import", "tsx", path.join(here, "..", "index.ts")], { env, cwd: REPO_ROOT, stdio: ["ignore", "pipe", "pipe"] });
  server = child;
  let log = "";
  child.stdout?.on("data", (chunk: Buffer) => (log += chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => (log += chunk.toString()));
  for (let attempt = 0; attempt < 200; attempt++) {
    try {
      if ((await fetch(`${BASE}/api/health`)).ok) return;
    } catch {
      // Not listening yet.
    }
    if (child.exitCode !== null) throw new Error(`The server stopped:\n${log}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`The server did not start:\n${log}`);
}

async function stopServer(): Promise<void> {
  const child = server;
  if (!child || child.exitCode !== null) return;
  const exited = new Promise((resolve) => child.once("exit", resolve));
  child.kill();
  await exited;
  server = undefined;
}

async function rest<T>(method: string, url: string, body?: unknown): Promise<{ status: number; body: T }> {
  const response = await fetch(`${BASE}${url}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await response.text();
  return { status: response.status, body: (text === "" ? undefined : JSON.parse(text)) as T };
}

interface Socket {
  ask(message: unknown): Promise<ServerMessage>;
  close(): void;
}

function connect(): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${PORT}/ws`);
    const waiters: Array<(message: ServerMessage) => void> = [];
    ws.addEventListener("message", (event) => waiters.shift()?.(JSON.parse(String(event.data)) as ServerMessage));
    ws.addEventListener("open", () =>
      resolve({
        ask: (message) =>
          new Promise((answer) => {
            waiters.push(answer);
            ws.send(JSON.stringify(message));
          }),
        close: () => ws.close(),
      }),
    );
    ws.addEventListener("error", () => reject(new Error("WebSocket failed")));
  });
}

let sequence = 0;
const cmdId = (): string => `live-${String(++sequence).padStart(8, "0")}`;

type Tick = Extract<ServerMessage, { t: "tick" }>;

async function hello(socket: Socket, sessionId: string): Promise<SessionView> {
  const answer = await socket.ask({ t: "hello", sessionId });
  if (answer.t !== "snapshot") throw new Error(`hello: ${JSON.stringify(answer).slice(0, 200)}`);
  return answer.view;
}

async function advance(socket: Socket, days: number): Promise<Tick> {
  const answer = await socket.ask({ t: "advance", cmdId: cmdId(), days });
  if (answer.t !== "tick") throw new Error(`advance: ${JSON.stringify(answer).slice(0, 200)}`);
  return answer;
}

/** Moves a game to the first day on or after `date`; returns the last day reached. */
async function advanceUntil(socket: Socket, view: { days: string[] }, date: string): Promise<string> {
  let today = view.days.at(-1) ?? "";
  while (today < date) {
    const tick = await advance(socket, 1);
    today = tick.newDays.at(-1) ?? today;
    view.days.push(...tick.newDays);
    if (tick.status !== "active") break;
  }
  return today;
}

async function place(socket: Socket, order: Record<string, unknown>): Promise<void> {
  const answer = await socket.ask({ t: "place", cmdId: cmdId(), order });
  if (answer.t !== "ack" || answer.rejected !== undefined) throw new Error(`place: ${JSON.stringify(answer).slice(0, 300)}`);
}

async function playOut(socket: Socket): Promise<void> {
  for (;;) {
    const tick = await advance(socket, 30);
    if (tick.status !== "active") return;
  }
}

/* ------------------------------------------------------------------------------------------ the provider */

const WRITTEN: DebriefContent = {
  headline: "Analyse écrite par le faux service local.",
  summary: "Ce texte vient du service de test qui tourne sur cette machine : il prouve le chemin complet, pas la qualité d'un modèle.",
  comparison: "Rien à comparer : c'est un texte de test.",
  strengths: [],
  mistakes: [],
  botLessons: [],
  nextSteps: ["Vérifier que ce texte remplace bien celui des règles."],
};

const providerRequests: Array<{ url: string; body: any }> = [];
/** While set, the provider keeps its answers to itself: `release` lets them go. */
const slow: { holding: boolean; waiting: Array<() => void>; closedEarly: number } = { holding: false, waiting: [], closedEarly: 0 };
function release(): void {
  slow.holding = false;
  for (const answer of slow.waiting.splice(0)) answer();
}
const provider = createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk: Buffer) => (raw += chunk.toString()));
  request.on("end", () => {
    providerRequests.push({ url: request.url ?? "", body: raw === "" ? undefined : JSON.parse(raw) });
    const answer = (): void => {
      // Too late: the other side has gone.
      if (response.destroyed) return;
      response.setHeader("content-type", "application/json");
      if (request.url === "/v1/models") response.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
      else response.end(JSON.stringify({ model: "fake-model", choices: [{ finish_reason: "stop", message: { role: "assistant", content: JSON.stringify(WRITTEN) } }] }));
    };
    if (!slow.holding) return answer();
    // The game server giving a request up closes its connection before any answer was written.
    response.on("close", () => {
      if (!response.writableEnded) slow.closedEarly += 1;
    });
    slow.waiting.push(answer);
  });
});

/* ------------------------------------------------------------------------------------------------- the run */

function scenarioOf(sessionId: string): Scenario {
  const db = new DatabaseSync(copyPath, { readOnly: true });
  try {
    return JSON.parse(String(db.prepare("SELECT scenario_json FROM session_scenarios WHERE session_id = ?").get(sessionId)?.scenario_json)) as Scenario;
  } finally {
    db.close();
  }
}

async function main(): Promise<void> {
  removeCopy();
  const source = new DatabaseSync(DB_PATH, { readOnly: true });
  try {
    source.exec(`VACUUM INTO '${copyPath.replaceAll("'", "''")}'`);
  } finally {
    source.close();
  }
  await new Promise<void>((resolve) => provider.listen(AI_PORT, "127.0.0.1", resolve));
  await startServer();

  // The migration applied to a database that holds the owner's own games.
  const copy = new DatabaseSync(copyPath, { readOnly: true });
  const migrations = copy.prepare("SELECT version, name FROM schema_migrations ORDER BY version").all();
  const demoColumns = copy.prepare("PRAGMA table_info(demos)").all().map((row) => String(row.name));
  copy.close();
  check("migration 005 applied on the copy", migrations.at(-1)?.name === "bot_demo_debrief", migrations.map((row) => `${row.version}:${row.name}`).join(" "));
  check("its demos table keeps the last commands applied", demoColumns.includes("recent_cmd_ids") && !demoColumns.includes("last_cmd_id"), demoColumns.join(" "));
  const offTest = await rest<{ error?: string }>("POST", "/api/settings/ai/test", { provider: "anthropic" });
  check("the connection test is refused while the AI is off", offTest.status === 409 && offTest.body.error === "ai_not_ready");

  const before = (await rest<SessionsResponse>("GET", "/api/sessions")).body.sessions;
  console.log(`The copy holds ${before.length} game(s): ${before.map((session) => `${session.status}/${session.kind}`).join(", ")}`);
  for (const session of before.filter((candidate) => candidate.status === "finished").slice(0, 3)) {
    const result = await rest<SessionResultResponse>("GET", `/api/sessions/${session.sessionId}/result`);
    const debrief = await rest<DebriefResponse>("GET", `/api/sessions/${session.sessionId}/debrief`);
    check(
      `a game finished before the migration has a full result and a debrief (${session.title})`,
      result.status === 200 && debrief.status === 200 && Array.isArray(result.body.orders) && (result.body.voided === true || result.body.benchmark !== null) && debrief.body.source === "rules" && debrief.body.ai.state === "off",
      `${result.body.findings?.length ?? "?"} finding(s), opponent ${String(result.body.summary?.opponent)}`,
    );
  }
  // An active game of the owner would block a new one: on the copy, and only there, it is erased.
  for (const session of before.filter((candidate) => candidate.status === "active")) await rest("DELETE", `/api/sessions/${session.sessionId}`);
  const walletBefore = (await rest<WalletResponse>("GET", "/api/wallet")).body;
  if (walletBefore.balanceEur < 25_000) await rest("POST", "/api/wallet/topup", { amountEur: 30_000 });

  /* ---- the demonstrations, on the real prices ---- */
  const demos = (await rest<DemosResponse>("GET", "/api/demos")).body.demos;
  check("GET /api/demos lists the two periods", demos.length === 2, demos.map((demo) => `${demo.id} ${demo.start}..${demo.end}`).join(" | "));
  const wallet0 = (await rest<WalletResponse>("GET", "/api/wallet")).body;
  for (const demo of demos) {
    for (const profile of ["prudent", "balanced", "aggressive"]) {
      const created = await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "demo", demoId: demo.id, profile });
      const socket = await connect();
      const view = await hello(socket, created.body.sessionId);
      let cards = [...(view.cards ?? [])];
      let pauses = cards.some((card) => card.importance === "major") ? 1 : 0;
      let status = view.status;
      let days = 0;
      while (status === "active") {
        const tick = await advance(socket, 30);
        cards = [...cards, ...(tick.newCards ?? [])];
        if (tick.pause) pauses += 1;
        status = tick.status;
        days += tick.newDays.length;
      }
      const major = cards.filter((card) => card.importance === "major");
      const byAction: Record<string, number> = {};
      for (const card of cards) byAction[card.action] = (byAction[card.action] ?? 0) + 1;
      check(
        `demo ${demo.id} / ${profile}: ${days} days, ${major.length} major cards, the clock stopped ${pauses} times`,
        created.status === 201 && major.length >= 6 && major.length <= 14 && pauses >= 5,
        JSON.stringify(byAction),
      );
      socket.close();
    }
  }
  // A command that comes back after another one moves the clock once; and a demonstration ended on
  // an evening of decisions shows, read again, no purchase that did not take place.
  {
    const created = await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "demo", demoId: demos[0]?.id, profile: "aggressive" });
    const socket = await connect();
    const opened = await hello(socket, created.body.sessionId);
    const first = { t: "advance", cmdId: cmdId(), days: 1 };
    const second = { t: "advance", cmdId: cmdId(), days: 1 };
    const one = await socket.ask(first);
    const two = await socket.ask(second);
    const again = await socket.ask(first);
    check(
      "a demo command sent again after another one is answered with the snapshot, and moves nothing",
      one.t === "tick" && two.t === "tick" && again.t === "snapshot" && again.view.day === opened.day + 2,
      again.t === "snapshot" ? `day ${again.view.days.at(-1)}` : again.t,
    );
    let tick = await advance(socket, 30);
    while (tick.status === "active" && !(tick.newCards ?? []).some((card) => card.kind === "decision" && card.day === tick.day && card.action !== "move_stop")) tick = await advance(socket, 30);
    const shown = (await hello(socket, created.body.sessionId)).cards ?? [];
    await socket.ask({ t: "finish", cmdId: cmdId() });
    const ended = await hello(socket, created.body.sessionId);
    const traded = (ended.cards ?? []).every((card) => card.kind !== "decision" || card.action === "move_stop" || ended.fills.some((fill) => card.orderIds.includes(fill.orderId)));
    check(
      "a demonstration ended on an evening of decisions shows only the decisions that became trades",
      ended.status === "finished" && traded && (tick.status !== "active" || (ended.cards ?? []).length < shown.length),
      `${shown.length} card(s) before the end, ${ended.cards?.length} after, ${ended.fills.length} fill(s)`,
    );
    socket.close();
  }
  const wallet1 = (await rest<WalletResponse>("GET", "/api/wallet")).body;
  const listed = (await rest<SessionsResponse>("GET", "/api/sessions")).body.sessions;
  check("six demonstrations later: the wallet has not moved and no game was added", wallet1.balanceEur === wallet0.balanceEur && wallet1.canTopUp && listed.every((session) => session.kind !== "demo") && listed.length === before.filter((session) => session.status === "finished").length);

  /* ---- a game lost against the bot, with mistakes: the Covid crash ---- */
  const lost = (await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "preset", presetId: "krach-covid-2020", stakeEur: 10_000, opponent: "balanced" })).body.sessionId;
  let socket = await connect();
  let view = await hello(socket, lost);
  check("a game against the balanced bot starts with both on the stake", view.bot?.profile === "balanced" && view.opponentEquityByDay?.length === 1 && view.cards === null);
  // A demonstration can be watched beside it.
  const beside = await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "demo", demoId: demos[0]?.id, profile: "balanced" });
  check("a demonstration starts beside a game in progress", beside.status === 201);

  // Everything on LVMH near its highest, no stop-loss.
  await advanceUntil(socket, view, "2020-02-18");
  await place(socket, { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 9_500 });
  await advanceUntil(socket, view, "2020-03-02");

  // A restart in the middle of the game: the process is killed, nothing is flushed.
  const midway = await hello(socket, lost);
  socket.close();
  await stopServer();
  await startServer();
  socket = await connect();
  const resumed = await hello(socket, lost);
  const scenario = scenarioOf(lost);
  const engineCurve = runBot(scenario, "balanced", resumed.day).state.equityByDay;
  check(
    "after the server was killed and restarted, the opponent's curve is identical, and is the engine's own",
    JSON.stringify(resumed.opponentEquityByDay) === JSON.stringify(midway.opponentEquityByDay) && JSON.stringify(resumed.opponentEquityByDay) === JSON.stringify(engineCurve),
    `${resumed.opponentEquityByDay?.length} points, day ${resumed.days.at(-1)}`,
  );
  const stored = new DatabaseSync(copyPath, { readOnly: true });
  const opponentJson = String(stored.prepare("SELECT opponent_json FROM sessions WHERE id = ?").get(lost)?.opponent_json);
  stored.close();
  check("the bot's parameters are stored with the game", JSON.parse(opponentJson).id === "balanced" && Object.keys(JSON.parse(opponentJson)).length === 13);
  view = resumed;

  // Sold in the panic of mid-March, then a few round trips on Bitcoin.
  await advanceUntil(socket, view, "2020-03-16");
  const held = (await hello(socket, lost)).account.positions.find((position) => position.instrumentId === "MC.PA");
  if (!held) throw new Error("no LVMH position");
  await place(socket, { instrumentId: "MC.PA", side: "sell", type: "market", qty: held.qty });
  await advanceUntil(socket, view, "2020-03-20");
  for (let round = 0; round < 3; round++) {
    await place(socket, { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 3_000 });
    await advance(socket, 1);
    const bitcoin = (await hello(socket, lost)).account.positions.find((position) => position.instrumentId === "BTCUSDT");
    if (bitcoin) await place(socket, { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: bitcoin.qty });
    await advance(socket, 1);
  }
  const active = await rest("GET", `/api/sessions/${lost}/debrief`);
  check("no debrief while the game is being played", active.status === 409);
  await playOut(socket);
  socket.close();
  const lostResult = (await rest<SessionResultResponse>("GET", `/api/sessions/${lost}/result`)).body;
  const lostDebrief = (await rest<DebriefResponse>("GET", `/api/sessions/${lost}/debrief`)).body;
  check(
    "the game lost against the bot has its result and its debrief by rules",
    lostResult.opponent !== null && lostResult.benchmark !== null && lostDebrief.source === "rules" && lostDebrief.ai.state === "off",
    `player ${lostResult.metrics.totalReturnPct.toFixed(1)}%, bot ${lostResult.opponent?.metrics.totalReturnPct.toFixed(1)}%, hold ${lostResult.benchmark?.totalReturnPct.toFixed(1)}%, findings ${lostResult.findings.map((finding) => finding.code).join(",")}`,
  );
  writeFileSync(path.join(outDir, "debrief-lost-against-bot.json"), JSON.stringify(lostDebrief, null, 2));
  check("no request reached the provider while the AI was off", providerRequests.length === 0);

  /* ---- a game won without opponent: the AI rally ---- */
  const won = (await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "preset", presetId: "rallye-ia-2023", stakeEur: 10_000 })).body.sessionId;
  socket = await connect();
  view = await hello(socket, won);
  check("a game without opponent has no bot", view.bot === null && view.opponentEquityByDay === null);
  for (const instrument of view.instruments) {
    const last = view.bars[instrument.id]?.findLast((bar) => bar !== null);
    if (!last) throw new Error(`no bar for ${instrument.id}`);
    await place(socket, { instrumentId: instrument.id, side: "buy", type: "market", amountEur: 1_900, stopLoss: last.c * 0.75 });
  }
  await playOut(socket);
  socket.close();
  const wonResult = (await rest<SessionResultResponse>("GET", `/api/sessions/${won}/result`)).body;
  const wonDebrief = (await rest<DebriefResponse>("GET", `/api/sessions/${won}/debrief`)).body;
  check(
    "the game won without opponent has its result and its debrief by rules",
    wonResult.opponent === null && wonResult.metrics.totalReturnPct > 0 && wonDebrief.source === "rules" && wonDebrief.content.botLessons.length === 0,
    `player ${wonResult.metrics.totalReturnPct.toFixed(1)}%, hold ${wonResult.benchmark?.totalReturnPct.toFixed(1)}%, findings ${wonResult.findings.map((finding) => finding.code).join(",")}, ${wonResult.finalPositions.length} positions held, ${wonResult.orders.length} orders`,
  );
  writeFileSync(path.join(outDir, "debrief-won-alone.json"), JSON.stringify(wonDebrief, null, 2));

  /* ---- the AI, through a service of this machine ---- */
  const patched = await rest<{ ai: { ready: boolean } }>("PATCH", "/api/settings", {
    ai: { enabled: true, trigger: "on_demand", provider: "openai_compatible", openaiCompatible: { baseUrl: `http://127.0.0.1:${AI_PORT}/v1`, model: "fake-model" } },
  });
  check("the AI is turned on, for the service of this machine", patched.status === 200 && patched.body.ai.ready === true);
  const onTest = await rest<{ ok: boolean; models: string[] }>("POST", "/api/settings/ai/test", { provider: "openai_compatible" });
  check("turned on, the connection test lists the models of the service", onTest.status === 200 && onTest.body.ok === true && onTest.body.models.join() === "fake-model");
  providerRequests.length = 0;
  const idle = (await rest<DebriefResponse>("GET", `/api/sessions/${lost}/debrief`)).body;
  check("turned on with the trigger on demand: offered, nothing sent yet", idle.ai.state === "idle" && providerRequests.length === 0);
  const asked = await rest<DebriefResponse>("POST", `/api/sessions/${lost}/debrief/ai`, {});
  let written = asked.body;
  for (let attempt = 0; attempt < 100 && written.ai.state === "pending"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    written = (await rest<DebriefResponse>("GET", `/api/sessions/${lost}/debrief`)).body;
  }
  check("asked for: 202, then the provider's text replaces the rules'", asked.status === 202 && written.source === "ai" && written.content.headline === WRITTEN.headline && written.ai.model === "fake-model", `${providerRequests.length} request(s) to the provider`);
  const completion = providerRequests.find((request) => request.url === "/v1/chat/completions");
  writeFileSync(path.join(outDir, "prompt-system.txt"), String(completion?.body.messages[0].content));
  writeFileSync(path.join(outDir, "prompt-user.txt"), String(completion?.body.messages[1].content));
  writeFileSync(path.join(outDir, "provider-schema.json"), JSON.stringify(completion?.body.response_format, null, 2));
  check("the provider got the instructions, the facts and a strict schema", completion?.body.response_format.json_schema.strict === true && String(completion?.body.messages[1].content).includes("<faits>"), `user message of ${String(completion?.body.messages[1].content).length} characters`);

  // With the trigger "auto", the end of a game asks by itself.
  await rest("PATCH", "/api/settings", { ai: { trigger: "auto" } });
  // A period that is in the cache: this check must not need a download.
  const quick = (await rest<{ sessionId: string }>("POST", "/api/sessions", { kind: "custom", start: "2019-03-04", months: 1, instrumentIds: ["MSFT", "ETHUSDT"], stakeEur: 1_000, opponent: "aggressive" })).body.sessionId;
  socket = await connect();
  await hello(socket, quick);
  await advance(socket, 20);
  const requestsBefore = providerRequests.length;
  await socket.ask({ t: "finish", cmdId: cmdId() });
  socket.close();
  let auto = (await rest<DebriefResponse>("GET", `/api/sessions/${quick}/debrief`)).body;
  for (let attempt = 0; attempt < 100 && auto.ai.state === "pending"; attempt++) {
    await new Promise((resolve) => setTimeout(resolve, 50));
    auto = (await rest<DebriefResponse>("GET", `/api/sessions/${quick}/debrief`)).body;
  }
  check("with the trigger on auto, ending a game against a bot asks for its analysis", auto.source === "ai" && providerRequests.length === requestsBefore + 1);

  // The player turns the AI off while an analysis is being written: the request is given up at once,
  // and what the provider answers afterwards is not kept.
  await rest("PATCH", "/api/settings", { ai: { trigger: "on_demand" } });
  slow.holding = true;
  const inFlight = await rest<DebriefResponse>("POST", `/api/sessions/${won}/debrief/ai`, {});
  for (let attempt = 0; attempt < 100 && slow.waiting.length === 0; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  const turnedOff = await rest("PATCH", "/api/settings", { ai: { enabled: false } });
  for (let attempt = 0; attempt < 100 && slow.closedEarly === 0; attempt++) await new Promise((resolve) => setTimeout(resolve, 20));
  const sentBefore = providerRequests.length;
  release();
  await new Promise((resolve) => setTimeout(resolve, 300));
  await rest("PATCH", "/api/settings", { ai: { enabled: true } });
  const givenUp = (await rest<DebriefResponse>("GET", `/api/sessions/${won}/debrief`)).body;
  check(
    "an analysis in flight is given up when the AI is turned off: the connection is closed, the late answer is not kept, and it can be asked again",
    inFlight.status === 202 && turnedOff.status === 200 && slow.closedEarly === 1 && providerRequests.length === sentBefore && givenUp.source === "rules" && givenUp.ai.state === "failed",
    `state ${givenUp.ai.state}, failure ${String(givenUp.ai.failure)}, ${slow.closedEarly} connection(s) closed before the answer`,
  );
  const requestsBeforeOff = providerRequests.length;

  // Turned off again: nothing more is sent, what was written stays.
  await rest("PATCH", "/api/settings", { ai: { enabled: false } });
  const kept = (await rest<DebriefResponse>("GET", `/api/sessions/${lost}/debrief`)).body;
  const offAgain = (await rest<DebriefResponse>("GET", `/api/sessions/${won}/debrief`)).body;
  const refused = await rest("POST", `/api/sessions/${won}/debrief/ai`, {});
  check("turned off again: the written analysis stays, the other game offers nothing and refuses", kept.source === "ai" && offAgain.ai.state === "off" && refused.status === 409 && providerRequests.length === requestsBeforeOff);

  writeFileSync(path.join(outDir, "checks.txt"), checks.join("\n"));
}

try {
  await main();
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  await stopServer();
  await new Promise((resolve) => provider.close(resolve));
  removeCopy();
  rmSync(secretsDir, { recursive: true, force: true });
  console.log(`\n${checks.filter((line) => line.startsWith("FAIL")).length} failure(s) out of ${checks.length} checks. Output in ${outDir}`);
}
