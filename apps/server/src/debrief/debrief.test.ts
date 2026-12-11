/**
 * The analysis of a finished game over HTTP: the text written by rules, always there, and the text
 * an AI may write in its place when the player has turned it on. No request ever reaches a network:
 * the provider is played by the test, and every request the app tries to send is on record.
 */
import { DebriefContent } from "@portfolio-game/protocol";
import type { DebriefResponse, SessionResultResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { AiRequest, AiResponder, StartOptions, TestApp } from "../testing/harness.ts";
import { analysisResponse, BOT_MARKET, cleanup, cmdId, createGame, finishGame, jsonResponse, startApp } from "../testing/harness.ts";
import type { ScriptedGame } from "../testing/scripted.ts";
import { scriptedGame, startScripted } from "../testing/scripted.ts";
import { DEBRIEF_SYSTEM_PROMPT, promptFacts } from "./prompt.ts";
import { writeRulesDebrief } from "./rules.ts";

afterEach(cleanup);

const KEY = "sk-ant-api03-SENTINEL-aaaaaaaaaaaaaaaaaaaaaaaa-WXYZ";

/** What the model answers in these tests: an analysis the rules could never have written. */
const WRITTEN: DebriefContent = {
  headline: "Une partie prudente qui a payé face au bot Équilibré.",
  summary: "Tu as acheté Bitcoin le premier jour et tu l'as gardé un mois, sans y toucher.",
  comparison: "Le bot a fait un peu moins bien que toi sur ces jours-là.",
  strengths: [{ title: "Tu as gardé ton calme", detail: "Aucune vente dans la baisse du milieu de période." }],
  mistakes: [{ title: "Pas de stop-loss", detail: "Ta position Bitcoin n'avait aucune protection.", lesson: "Place un stop-loss dès l'achat." }],
  botLessons: [{ title: "Il coupe vite", detail: "Le bot a vendu dès que sa moyenne courte est passée sous la longue." }],
  nextSteps: ["Ajoute un stop-loss à chaque achat."],
};

const answering: AiResponder = (request) => analysisResponse(request, WRITTEN);

/** Lets what is in flight run until `condition` holds. Fails after a bounded number of turns of the loop. */
async function until(condition: () => boolean | Promise<boolean>): Promise<void> {
  for (let turn = 0; turn < 500; turn++) {
    if (await condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the condition never came true");
}

async function debriefOf(test: TestApp, sessionId: string): Promise<DebriefResponse> {
  const response = await test.rest("GET", `/api/sessions/${sessionId}/debrief`);
  if (response.status !== 200) throw new Error(`No debrief: ${response.status} ${response.raw}`);
  return response.body as DebriefResponse;
}

function ask(test: TestApp, sessionId: string) {
  return test.rest("POST", `/api/sessions/${sessionId}/debrief/ai`, { body: {} });
}

/** Reads the debrief until the AI's request has settled, one way or the other. */
async function settled(test: TestApp, sessionId: string): Promise<DebriefResponse> {
  let last: DebriefResponse | undefined;
  await until(async () => {
    last = await debriefOf(test, sessionId);
    return last.ai.state !== "pending";
  });
  if (!last) throw new Error("no debrief was read");
  return last;
}

/** Turns the AI on with a key for the Claude API. */
async function turnOn(test: TestApp, trigger: "auto" | "on_demand"): Promise<void> {
  expect((await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } })).status).toBe(200);
  expect((await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true, trigger } } })).status).toBe(200);
}

/** A short game against the balanced bot, with one purchase, played for a month and ended there. */
async function playShort(test: TestApp): Promise<ScriptedGame> {
  const game = await startScripted(test, scriptedGame({ opponent: "balanced" }));
  await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 3_000 });
  await game.advanceTo(game.scenario.startIndex + 29);
  await game.finish();
  return game;
}

function start(options: StartOptions = {}): Promise<TestApp> {
  return startApp({ scenario: BOT_MARKET, ...options });
}

describe("the analysis written by rules", () => {
  it("is there for every finished game, at once, and is the analysis while the AI is off", async () => {
    const test = await start();
    const game = await playShort(test);

    const response = await test.rest("GET", `/api/sessions/${game.sessionId}/debrief`);

    expect(response.status).toBe(200);
    const debrief = response.body as DebriefResponse;
    expect(debrief).toEqual({
      sessionId: game.sessionId,
      source: "rules",
      content: writeRulesDebrief(await game.result()),
      ai: { state: "off", provider: null, model: null, failure: null, message: null },
    });
    expect(DebriefContent.safeParse(debrief.content).success).toBe(true);
    expect(debrief.content.botLessons.length).toBeGreaterThan(0);
    // Nothing was stored for it, and nothing was sent anywhere.
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM debriefs").get()?.n)).toBe(0);
    expect(test.aiRequests).toEqual([]);
  });

  it("is refused for a game that is still being played, and for a game that does not exist", async () => {
    const test = await start();
    const sessionId = await createGame(test, "trio", 1_000);

    for (const send of [() => test.rest("GET", `/api/sessions/${sessionId}/debrief`), () => ask(test, sessionId)]) {
      const active = await send();
      expect(active.status).toBe(409);
      expect(active.body).toEqual({ error: "session_not_finished", message: expect.stringContaining("en cours") });
    }
    for (const send of [() => test.rest("GET", "/api/sessions/nope/debrief"), () => ask(test, "nope")]) {
      const unknown = await send();
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual({ error: "unknown_session", message: expect.any(String) });
    }
    expect(test.aiRequests).toEqual([]);
  });

  it("serves a game finished before this milestone like any other", async () => {
    const test = await start();
    const game = await playShort(test);
    const before = await debriefOf(test, game.sessionId);
    test.db.prepare("UPDATE results SET details_json = NULL").run();
    test.db.prepare("UPDATE sessions SET opponent_json = NULL, opponent_return_pct = NULL").run();

    const legacy = await debriefOf(test, game.sessionId);

    expect(legacy.source).toBe("rules");
    expect(legacy.content.summary).toBe(before.content.summary);
    expect(legacy.content.botLessons).toEqual([]);
  });
});

describe("no request leaves while the AI is off", () => {
  /** Ends two games, one to its last day and one early, and reads everything that could trigger a request. */
  async function playAndRead(test: TestApp): Promise<string[]> {
    const ids: string[] = [];
    const whole = await startScripted(test, scriptedGame({ opponent: "aggressive", months: 1 }));
    await whole.place({ instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_000 });
    await whole.playOut();
    ids.push(whole.sessionId);
    ids.push((await playShort(test)).sessionId);
    const solo = await createGame(test, "solo", 500);
    await finishGame(test, solo);
    ids.push(solo);
    for (const id of ids) {
      expect((await debriefOf(test, id)).ai).toEqual({ state: "off", provider: null, model: null, failure: null, message: null });
      await test.rest("GET", `/api/sessions/${id}/result`);
    }
    // Whatever was deferred to a later turn of the loop has had its chance to run.
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));
    return ids;
  }

  it.each([
    ["by default: nothing is configured", {}, async () => undefined],
    ["with a key in the environment of the server", { env: { ANTHROPIC_API_KEY: KEY } }, async () => undefined],
    [
      "with a key entered, a service configured and the trigger on \"auto\", but the AI not turned on",
      { env: { ANTHROPIC_API_KEY: KEY } },
      async (test: TestApp) => {
        await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
        await test.rest("PATCH", "/api/settings", { body: { ai: { trigger: "auto", openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } } });
      },
    ],
    [
      "turned on then off again",
      {},
      async (test: TestApp) => {
        await turnOn(test, "auto");
        await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: false } } });
      },
    ],
    [
      "turned on without a key: the provider is not fully configured",
      {},
      async (test: TestApp) => {
        await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true, trigger: "auto" } } });
      },
    ],
    [
      "turned on for a service that has no model yet",
      {},
      async (test: TestApp) => {
        await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true, trigger: "auto", provider: "openai_compatible", openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } } });
      },
    ],
  ])("%s", async (_label, options, configure) => {
    // A provider that would answer: if a request left, it would be recorded and the analysis written.
    const test = await start({ ...options, ai: answering });
    await configure(test);

    const ids = await playAndRead(test);

    expect(test.aiRequests).toEqual([]);
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM debriefs").get()?.n)).toBe(0);
    // Asking by hand is refused too, and sends nothing either.
    for (const id of ids) {
      const refused = await ask(test, id);
      expect(refused.status).toBe(409);
      expect(refused.body).toEqual({ error: "ai_not_ready", message: expect.stringContaining("réglages") });
    }
    expect(test.aiRequests).toEqual([]);
    for (const id of ids) expect((await debriefOf(test, id)).source).toBe("rules");
  });
});

describe("the AI's analysis, asked for when the game ends", () => {
  it("starts with the end of the game without holding it up, then replaces the rules' text", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const test = await start({
      ai: async (request) => {
        await held;
        return analysisResponse(request, WRITTEN, "claude-opus-5-5");
      },
    });
    await turnOn(test, "auto");

    // The game ends and its last answer arrives while the provider has not said a word.
    const game = await playShort(test);
    await until(() => test.aiRequests.length === 1);
    const pending = await debriefOf(test, game.sessionId);
    expect(pending).toMatchObject({
      source: "rules",
      content: writeRulesDebrief(await game.result()),
      ai: { state: "pending", provider: "anthropic", model: "claude-opus-5-5", failure: null, message: null },
    });
    // The result is served meanwhile, and reading does not ask again.
    expect((await test.rest("GET", `/api/sessions/${game.sessionId}/result`)).status).toBe(200);
    await debriefOf(test, game.sessionId);
    expect(test.aiRequests).toHaveLength(1);

    release();
    const done = await settled(test, game.sessionId);

    expect(done).toEqual({ sessionId: game.sessionId, source: "ai", content: WRITTEN, ai: { state: "done", provider: "anthropic", model: "claude-opus-5-5", failure: null, message: null } });
    expect(test.aiRequests).toHaveLength(1);
    expect(test.db.prepare("SELECT state, provider, model FROM debriefs").all()).toEqual([{ state: "done", provider: "anthropic", model: "claude-opus-5-5" }]);
  });

  it("is kept with the game: after a restart it is served without asking anyone", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "auto");
    const game = await playShort(test);
    const done = await settled(test, game.sessionId);
    expect(done.source).toBe("ai");
    await test.stop();

    // The provider is unreachable now, and the AI has been turned off: what was written stays.
    const restarted = await start({ dbPath: test.dbPath });
    await restarted.rest("PATCH", "/api/settings", { body: { ai: { enabled: false } } });

    expect(await debriefOf(restarted, game.sessionId)).toEqual(done);
    expect((await ask(restarted, game.sessionId)).body).toEqual(done);
    expect(restarted.aiRequests).toEqual([]);
  });

  it("asks once per game, for the games that end and not for the others", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "auto");
    const first = await playShort(test);
    await settled(test, first.sessionId);
    const erased = await createGame(test, "trio", 1_000);
    await test.rest("DELETE", `/api/sessions/${erased}`);
    const second = await playShort(test);
    await settled(test, second.sessionId);

    expect(test.aiRequests).toHaveLength(2);
    expect((await debriefOf(test, first.sessionId)).source).toBe("ai");
    expect((await debriefOf(test, second.sessionId)).source).toBe("ai");
  });

  it("does not ask for a game that had to be voided", async () => {
    const test = await startApp({
      ai: answering,
      scenario: {
        afterBuild: (scenario) => {
          const bar = scenario.bars["MC.PA"]?.[9];
          if (bar) bar.c = bar.h = 1e308;
        },
      },
    });
    await turnOn(test, "auto");
    const sessionId = await createGame(test, "solo", 1_000);
    const socket = await test.connect();
    await socket.ask({ t: "hello", sessionId });
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", qty: 5 } });
    expect((await socket.ask({ t: "advance", cmdId: cmdId(), days: 5 })).t).toBe("snapshot");

    const debrief = await debriefOf(test, sessionId);

    expect(((await test.rest("GET", `/api/sessions/${sessionId}/result`)).body as SessionResultResponse).voided).toBe(true);
    expect(debrief).toMatchObject({ source: "rules", ai: { state: "off" } });
    expect(debrief.content.headline).toContain("Partie annulée");
    const refused = await ask(test, sessionId);
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "ai_not_ready", message: expect.stringContaining("annulée") });
    expect(test.aiRequests).toEqual([]);
  });
});

describe("the AI's analysis, asked for by the player", () => {
  it("waits for the request: nothing is sent when the game ends, the page offers it", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "on_demand");

    const game = await playShort(test);
    for (let turn = 0; turn < 20; turn++) await new Promise((resolve) => setImmediate(resolve));

    expect(test.aiRequests).toEqual([]);
    expect(await debriefOf(test, game.sessionId)).toMatchObject({ source: "rules", ai: { state: "idle", provider: null, model: null, failure: null, message: null } });
    expect(test.aiRequests).toEqual([]);
  });

  it("answers at once that the analysis is being written, then serves it", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const test = await start({
      ai: async (request) => {
        await held;
        return analysisResponse(request, WRITTEN);
      },
    });
    await turnOn(test, "on_demand");
    const game = await playShort(test);

    const asked = await ask(test, game.sessionId);

    expect(asked.status).toBe(202);
    expect(asked.body).toMatchObject({ sessionId: game.sessionId, source: "rules", ai: { state: "pending", provider: "anthropic", model: "claude-opus-5-5" } });
    await until(() => test.aiRequests.length === 1);

    // One request at a time for a game: asking again while it is being written starts nothing.
    for (let again = 0; again < 3; again++) {
      const repeated = await ask(test, game.sessionId);
      expect(repeated.status).toBe(200);
      expect(repeated.body).toMatchObject({ source: "rules", ai: { state: "pending" } });
    }
    expect(test.aiRequests).toHaveLength(1);

    release();
    expect(await settled(test, game.sessionId)).toMatchObject({ source: "ai", content: WRITTEN, ai: { state: "done" } });
    // Written: asking again serves it, and costs nothing.
    const after = await ask(test, game.sessionId);
    expect(after.status).toBe(200);
    expect(after.body).toMatchObject({ source: "ai", content: WRITTEN });
    expect(test.aiRequests).toHaveLength(1);
  });

  it("goes to the service chosen in the settings, with the shape a strict mode accepts", async () => {
    const test = await start({ ai: (request) => analysisResponse(request, { ...WRITTEN, botLessons: [] }, "mistral-large") });
    await test.rest("PATCH", "/api/settings", {
      body: { ai: { enabled: true, trigger: "on_demand", provider: "openai_compatible", openaiCompatible: { baseUrl: "https://api.mistral.example/v1", model: "mistral-large" } } },
    });
    const game = await playShort(test);

    expect((await ask(test, game.sessionId)).status).toBe(202);
    const done = await settled(test, game.sessionId);

    expect(done).toMatchObject({ source: "ai", ai: { state: "done", provider: "openai_compatible", model: "mistral-large" } });
    expect(test.aiRequests).toHaveLength(1);
    const request = test.aiRequests[0] as AiRequest;
    expect(request.url).toBe("https://api.mistral.example/v1/chat/completions");
    const body = request.body as { model: string; messages: Array<{ role: string; content: string }>; response_format: { type: string; json_schema: { name: string; strict: boolean; schema: unknown } } };
    expect(body.model).toBe("mistral-large");
    expect(body.messages.map((message) => message.role)).toEqual(["system", "user"]);
    expect(body.messages[0]?.content).toBe(DEBRIEF_SYSTEM_PROMPT);
    // Accepted at the first attempt: the schema holds no bound a strict mode refuses.
    expect(body.response_format).toMatchObject({ type: "json_schema", json_schema: { name: "debrief", strict: true } });
    const schema = JSON.stringify(body.response_format.json_schema.schema);
    for (const keyword of ["minLength", "maxLength", "minItems", "maxItems"]) expect(schema).not.toContain(keyword);
  });
});

describe("what the provider is sent", () => {
  it("is the instructions and the facts of the game, up to the day it ended on, and nothing else", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "on_demand");
    const game = await playShort(test);
    const result = await game.result();

    await ask(test, game.sessionId);
    await settled(test, game.sessionId);

    const request = test.aiRequests[0] as AiRequest;
    expect(new URL(request.url).origin).toBe("https://api.anthropic.com");
    const body = request.body as { model: string; system: string; messages: Array<{ role: string; content: string }>; output_config: { format: { schema: unknown } } };
    expect(body.model).toBe("claude-opus-5-5");
    expect(body.system).toBe(DEBRIEF_SYSTEM_PROMPT);
    expect(body.messages).toHaveLength(1);
    const user = body.messages[0]?.content ?? "";
    const facts = JSON.parse(/<faits>\n([\s\S]+)\n<\/faits>$/.exec(user)?.[1] ?? "null") as Record<string, any>;
    expect(facts).toEqual(promptFacts(result));

    // The facts are the game's: its period, its figures, the bot's, the benchmark's, the findings, the orders.
    expect(facts.game).toMatchObject({ periodStart: "2021-03-01", periodEnd: "2021-05-31", lastDayPlayed: "2021-03-30", daysPlayed: 30, totalDays: 92, endedBeforeTheEndOfThePeriod: true, stakeEur: 10_000 });
    expect(facts.player.returnPct).toBeCloseTo(result.metrics.totalReturnPct, 2);
    expect(facts.bot.returnPct).toBeCloseTo(result.opponent?.metrics.totalReturnPct ?? 0, 2);
    expect(facts.buyAndHold.returnPct).toBeCloseTo(result.benchmark?.totalReturnPct ?? 0, 2);
    expect(facts.playerExecutions).toHaveLength(1);
    expect(facts.bot.cards.length).toBe(result.opponent?.cards.length);
    expect(facts.findings.map((finding: { code: string }) => finding.code)).toEqual(result.findings.map((finding) => finding.code));

    // Nothing later than the day the game ended on: no date of the days that were not played, the
    // end of the period apart, which the player knew from the start.
    const dates = user.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
    expect(dates.length).toBeGreaterThan(5);
    for (const date of dates) expect(date <= "2021-03-30" || date === "2021-05-31").toBe(true);
    // Every price quoted is a price of a day that was played: an open for an execution, a close for a card.
    const played = new Set<number>();
    for (const series of Object.values(game.scenario.bars)) {
      for (const bar of series.slice(0, game.scenario.startIndex + 30)) if (bar) for (const price of [bar.o, bar.c]) played.add(Math.round(price * 100) / 100);
    }
    const quoted: number[] = [...facts.playerExecutions, ...facts.bot.cards.filter((entry: { result?: unknown }) => entry.result === undefined)].map((entry: { price: number }) => entry.price);
    expect(quoted.length).toBeGreaterThan(1);
    expect(quoted.filter((price) => !played.has(price))).toEqual([]);
    // Nothing of the server either: no key, no identifier, no path.
    for (const internal of [KEY, game.sessionId, "app.db", "secrets"]) expect(JSON.stringify(request.body)).not.toContain(internal);
  });
});

describe("when the provider gives nothing usable", () => {
  it.each([
    ["refuses the key", () => jsonResponse({ type: "error", error: { type: "authentication_error", message: `invalid x-api-key ${KEY}` } }, 401), "auth"],
    [
      "declines to write",
      () => jsonResponse({ id: "msg_01", type: "message", role: "assistant", model: "claude-opus-5-5", content: [], stop_reason: "refusal", stop_sequence: null, stop_details: null, usage: { input_tokens: 1, output_tokens: 0 } }),
      "refused",
    ],
    ["answers something that is not the analysis asked for", (request: AiRequest) => analysisResponse(request, { verdict: "Bien joué." }), "invalid_answer"],
    ["answers prose instead of JSON", (request: AiRequest) => analysisResponse(request, "Voici mon analyse : tu as bien joué."), "invalid_answer"],
    ["answers an analysis with nothing to try next", (request: AiRequest) => analysisResponse(request, { ...WRITTEN, nextSteps: [] }), "invalid_answer"],
  ] as const)("the rules' text stays when it %s, and the player can ask again", async (_label, respond, failure) => {
    let failing = true;
    const test = await start({ ai: (request) => (failing ? respond(request) : analysisResponse(request, WRITTEN)), captureLogs: true });
    await turnOn(test, "auto");
    const game = await playShort(test);

    const failed = await settled(test, game.sessionId);

    expect(failed).toMatchObject({
      source: "rules",
      content: writeRulesDebrief(await game.result()),
      ai: { state: "failed", provider: "anthropic", model: "claude-opus-5-5", failure, message: expect.any(String) },
    });
    expect(failed.ai.message?.length).toBeGreaterThan(20);
    // What the provider said stays in the client: neither the answer nor the log quotes it.
    expect(JSON.stringify(failed)).not.toContain("x-api-key");
    for (const line of test.logs) {
      expect(line).not.toContain(KEY);
      expect(line).not.toContain("x-api-key");
    }
    expect(test.logs.some((line) => line.includes(`"failure":"${failure}"`))).toBe(true);
    const sent = test.aiRequests.length;

    // Reading it again does not try again; asking does.
    await debriefOf(test, game.sessionId);
    expect(test.aiRequests).toHaveLength(sent);
    failing = false;
    const retried = await ask(test, game.sessionId);
    expect(retried.status).toBe(202);
    expect(retried.body).toMatchObject({ source: "rules", ai: { state: "pending", failure: null, message: null } });
    expect(await settled(test, game.sessionId)).toMatchObject({ source: "ai", content: WRITTEN, ai: { state: "done", failure: null } });
    expect(test.aiRequests.length).toBeGreaterThan(sent);
  });

  it("mends an answer that is only a little out of bounds, rather than throwing away what was paid for", async () => {
    const wordy = { ...WRITTEN, headline: `${"Très ".repeat(60)}bien.`, strengths: Array.from({ length: 5 }, (_unused, index) => ({ title: `Point ${index + 1}`, detail: "Bien joué." })) };
    const test = await start({ ai: (request) => analysisResponse(request, wordy) });
    await turnOn(test, "auto");
    const game = await playShort(test);

    const done = await settled(test, game.sessionId);

    expect(done.source).toBe("ai");
    expect(DebriefContent.safeParse(done.content).success).toBe(true);
    expect(done.content.headline.length).toBeLessThanOrEqual(200);
    expect(done.content.headline.endsWith("…")).toBe(true);
    expect(done.content.strengths.map((point) => point.title)).toEqual(["Point 1", "Point 2", "Point 3"]);
    expect(done.content.mistakes).toEqual(WRITTEN.mistakes);
  });

  it("stores the name of the model that answered cleaned like the text: on one line, without control characters, bounded", async () => {
    const test = await start({ ai: (request) => analysisResponse(request, WRITTEN, `claude\u0000-opus\u001b[31m\r\n  <b>5</b>\u0085 ${"x".repeat(200)}`) });
    await turnOn(test, "auto");
    const game = await playShort(test);

    const done = await settled(test, game.sessionId);

    expect(done.source).toBe("ai");
    const model = done.ai.model ?? "";
    expect(model.startsWith("claude -opus [31m <b>5</b> xxx")).toBe(true);
    expect(model).toHaveLength(128);
    expect(model).not.toMatch(/[\u0000-\u001f\u007f-\u009f]/);
    expect(test.db.prepare("SELECT model FROM debriefs").get()?.model).toBe(model);

    // A name of which nothing is left: the model that was asked is the one that is named.
    const blank = await start({ ai: (request) => analysisResponse(request, WRITTEN, "\u0000\n\t ") });
    await turnOn(blank, "auto");
    const other = await playShort(blank);
    expect((await settled(blank, other.sessionId)).ai).toMatchObject({ state: "done", model: "claude-opus-5-5" });
  });

  it("says nothing of a bot the game did not have, whatever the model wrote", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "on_demand");
    const game = await startScripted(test, scriptedGame());
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 3_000 });
    await game.advanceTo(game.scenario.startIndex + 9);
    await game.finish();

    await ask(test, game.sessionId);
    const done = await settled(test, game.sessionId);

    expect(done.source).toBe("ai");
    expect(done.content.botLessons).toEqual([]);
    expect(done.content.headline).toBe(WRITTEN.headline);
  });

  it("does not trust what is stored any more than what is received", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "auto");
    const game = await playShort(test);
    await settled(test, game.sessionId);

    // The file was edited by hand: the stored analysis is no longer one.
    test.db.prepare("UPDATE debriefs SET content_json = ?").run(JSON.stringify({ ...WRITTEN, headline: "x".repeat(5_000), script: "<script>alert(1)</script>" }));
    const broken = await debriefOf(test, game.sessionId);

    expect(broken).toMatchObject({ source: "rules", ai: { state: "failed", failure: "invalid_answer" } });
    expect(JSON.stringify(broken)).not.toContain("script");
    // It can be asked for again.
    expect((await ask(test, game.sessionId)).status).toBe(202);
    expect((await settled(test, game.sessionId)).content).toEqual(WRITTEN);
  });
});

describe("a request the server did not see the end of", () => {
  it("is given up when the server stops, and offered again after the restart", async () => {
    const never = new Promise<Response>(() => undefined);
    const test = await start({ ai: () => never });
    await turnOn(test, "auto");
    const game = await playShort(test);
    expect((await debriefOf(test, game.sessionId)).ai.state).toBe("pending");

    // Stopping does not wait for a provider that will never answer.
    await test.stop();

    const restarted = await start({ dbPath: test.dbPath, ai: answering });
    const after = await debriefOf(restarted, game.sessionId);
    expect(after).toMatchObject({ source: "rules", ai: { state: "failed", provider: "anthropic", failure: "timeout", message: expect.stringContaining("Réessaie") } });
    expect(restarted.aiRequests).toEqual([]);
    expect((await ask(restarted, game.sessionId)).status).toBe(202);
    expect((await settled(restarted, game.sessionId)).source).toBe("ai");
  });

  it("does not stay pending for ever when the server was killed before it could record anything", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "on_demand");
    const game = await playShort(test);
    await test.stop();
    // What a process killed in the middle of a request leaves behind.
    const killed = await start({ dbPath: test.dbPath, ai: answering });
    killed.db
      .prepare("INSERT INTO debriefs (session_id, state, provider, model, requested_at, updated_at) VALUES (?, 'pending', 'anthropic', 'claude-opus-5-5', ?, ?)")
      .run(game.sessionId, "2026-12-08T12:00:00.000Z", "2026-12-08T12:00:00.000Z");

    // Found by a process that is not working on it: read as a failure, even without a restart.
    expect(await debriefOf(killed, game.sessionId)).toMatchObject({ source: "rules", ai: { state: "failed", failure: "timeout" } });
    expect(killed.db.prepare("SELECT state, failure FROM debriefs").all()).toEqual([{ state: "failed", failure: "timeout" }]);

    // And swept when the server starts.
    killed.db.prepare("UPDATE debriefs SET state = 'pending', failure = NULL").run();
    await killed.stop();
    const restarted = await start({ dbPath: test.dbPath, ai: answering });
    expect(restarted.db.prepare("SELECT state, failure FROM debriefs").all()).toEqual([{ state: "failed", failure: "timeout" }]);
    expect(restarted.aiRequests).toEqual([]);
  });

  it("leaves nothing behind when its game is erased while it is being written", async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const signals: Array<AbortSignal | undefined> = [];
    const test = await start({
      ai: async (request) => {
        signals.push(request.signal);
        await held;
        return analysisResponse(request, WRITTEN);
      },
    });
    await turnOn(test, "auto");
    const game = await playShort(test);
    expect((await debriefOf(test, game.sessionId)).ai.state).toBe("pending");

    expect((await test.rest("POST", "/api/settings/reset", { body: { confirm: "EFFACER" } })).status).toBe(200);
    release();
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));

    // The request was given up, and its late answer found no game to be stored with.
    expect(signals[0]?.aborted).toBe(true);
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM debriefs").get()?.n)).toBe(0);
    expect((await test.rest("GET", `/api/sessions/${game.sessionId}/debrief`)).status).toBe(404);
  });
});

describe("a request in flight when the settings change", () => {
  /** A provider whose answers wait until the test lets them go, and which takes no notice of an aborted request. */
  function holding(respond: AiResponder = answering) {
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const signals: Array<AbortSignal | undefined> = [];
    const ai: AiResponder = async (request) => {
      signals.push(request.signal);
      await held;
      return respond(request);
    };
    return { ai, signals, release: () => release() };
  }

  /** Lets everything that was waiting on the provider run to its end. */
  async function drained(): Promise<void> {
    for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
  }

  const patch = (test: TestApp, body: Record<string, unknown>) => test.rest("PATCH", "/api/settings", { body });

  it.each([
    ["turns the AI off", (test: TestApp) => patch(test, { ai: { enabled: false } }), "off"],
    ["erases the key", (test: TestApp) => test.rest("DELETE", "/api/settings/ai/anthropic/key"), "off"],
    ["replaces the key", (test: TestApp) => test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: `${KEY}-other` } }), "failed"],
    ["chooses another model", (test: TestApp) => patch(test, { ai: { anthropic: { model: "claude-haiku-5-5" } } }), "failed"],
    [
      "chooses another provider",
      (test: TestApp) => patch(test, { ai: { provider: "openai_compatible", openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } }),
      "failed",
    ],
  ] as const)("is given up when the player %s: its late answer is not kept", async (_label, change, state) => {
    const provider = holding();
    const test = await start({ ai: provider.ai });
    await turnOn(test, "auto");
    const game = await playShort(test);
    await until(() => test.aiRequests.length === 1);
    expect((await debriefOf(test, game.sessionId)).ai.state).toBe("pending");

    expect((await change(test)).status).toBe(200);

    // Given up at once, without waiting for the provider.
    expect(provider.signals[0]?.aborted).toBe(true);
    const after = await settled(test, game.sessionId);
    expect(after).toMatchObject({ source: "rules", content: writeRulesDebrief(await game.result()) });
    expect(after.ai.state).toBe(state);
    // The provider answers at last, with a text that would have been accepted: it is not stored.
    provider.release();
    await drained();
    expect(test.db.prepare("SELECT state, content_json, failure FROM debriefs").all()).toEqual([{ state: "failed", content_json: null, failure: "timeout" }]);
    expect((await debriefOf(test, game.sessionId)).source).toBe("rules");
    expect(test.aiRequests).toHaveLength(1);
    if (state === "failed") {
      // The AI is still on: the failure is shown, and the analysis can be asked for again, with the settings as they now are.
      expect(after.ai).toMatchObject({ failure: "timeout", message: expect.stringContaining("Réessaie") });
      expect((await ask(test, game.sessionId)).status).toBe(202);
      expect((await settled(test, game.sessionId)).source).toBe("ai");
      expect(test.aiRequests).toHaveLength(2);
    } else {
      expect((await ask(test, game.sessionId)).status).toBe(409);
    }
  });

  it.each([
    ["changes the address of the service", (test: TestApp) => patch(test, { ai: { openaiCompatible: { baseUrl: "https://other.example/v1" } } })],
    ["chooses another model of the service", (test: TestApp) => patch(test, { ai: { openaiCompatible: { model: "small-model" } } })],
    ["erases the key of the service", (test: TestApp) => test.rest("DELETE", "/api/settings/ai/openai_compatible/key")],
    ["turns the AI off", (test: TestApp) => patch(test, { ai: { enabled: false } })],
  ] as const)("sends no second attempt once the player %s", async (_label, change) => {
    // A service that refuses the schema: the client would then ask again, in plain JSON mode, and get its analysis.
    const provider = holding((request) => {
      const format = (request.body as { response_format: { type: string } }).response_format.type;
      return format === "json_schema" ? jsonResponse({ error: { message: "unsupported schema" } }, 400) : analysisResponse(request, WRITTEN);
    });
    const test = await start({ ai: provider.ai });
    await patch(test, { ai: { enabled: true, trigger: "auto", provider: "openai_compatible", openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await test.rest("PUT", "/api/settings/ai/openai_compatible/key", { body: { key: KEY } });
    const game = await playShort(test);
    await until(() => test.aiRequests.length === 1);

    expect((await change(test)).status).toBe(200);
    provider.release();
    await drained();

    // The first attempt was refused after the change: nothing more left for the old address, with the old key.
    expect(test.aiRequests).toHaveLength(1);
    expect(test.db.prepare("SELECT state, content_json FROM debriefs").all()).toEqual([{ state: "failed", content_json: null }]);
    expect((await debriefOf(test, game.sessionId)).source).toBe("rules");
  });

  it("goes on when the change is about something else: the game, the trigger, the other provider", async () => {
    const provider = holding();
    const test = await start({ ai: provider.ai });
    await turnOn(test, "auto");
    const game = await playShort(test);
    await until(() => test.aiRequests.length === 1);

    await patch(test, { game: { defaultSpeed: 5, defaultOpponent: "none" } });
    await patch(test, { ai: { trigger: "on_demand" } });
    await patch(test, { ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } });
    await test.rest("PUT", "/api/settings/ai/openai_compatible/key", { body: { key: `${KEY}-local` } });
    // The same key entered again, and the same model chosen again, change nothing either.
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
    await patch(test, { ai: { enabled: true, provider: "anthropic", anthropic: { model: "claude-opus-5-5" } } });

    expect(provider.signals[0]?.aborted).toBe(false);
    provider.release();
    expect(await settled(test, game.sessionId)).toMatchObject({ source: "ai", content: WRITTEN, ai: { state: "done" } });
    expect(test.aiRequests).toHaveLength(1);
  });

  it("gives up only the requests the change concerns", async () => {
    const provider = holding();
    const test = await start({ ai: provider.ai });
    await turnOn(test, "on_demand");
    const first = await playShort(test);
    expect((await ask(test, first.sessionId)).status).toBe(202);
    await until(() => test.aiRequests.length === 1);
    // The player chooses another model: the request in flight is given up; the next one is asked of the new model.
    await patch(test, { ai: { anthropic: { model: "claude-haiku-5-5" } } });
    expect((await settled(test, first.sessionId)).ai).toMatchObject({ state: "failed", model: "claude-opus-5-5" });
    expect((await ask(test, first.sessionId)).status).toBe(202);
    await until(() => test.aiRequests.length === 2);
    expect(provider.signals.map((signal) => signal?.aborted)).toEqual([true, false]);

    // A change that is not about the model leaves the second one alone.
    await patch(test, { game: { pauseOnFill: false } });
    expect(provider.signals[1]?.aborted).toBe(false);
    provider.release();

    expect(await settled(test, first.sessionId)).toMatchObject({ source: "ai", ai: { state: "done" } });
    expect((test.aiRequests[1]?.body as { model: string }).model).toBe("claude-haiku-5-5");
  });
});

describe("what records the end of a request", () => {
  it("never ends as a failure nobody listens to, even when the log itself cannot be written", async () => {
    const unhandled: unknown[] = [];
    const listener = (reason: unknown): void => void unhandled.push(reason);
    process.on("unhandledRejection", listener);
    try {
      let broken = false;
      const test = await start({
        ai: () => jsonResponse({ type: "error", error: { type: "authentication_error", message: "invalid key" } }, 401),
        onLog: (line) => {
          if (broken && line.includes("AI debrief")) throw new Error("the log cannot be written");
        },
      });
      await turnOn(test, "auto");
      broken = true;
      const game = await playShort(test);

      // The failure is recorded for the player whatever became of the line of the log.
      expect((await settled(test, game.sessionId)).ai).toMatchObject({ state: "failed", failure: "auth" });
      for (let turn = 0; turn < 50; turn++) await new Promise((resolve) => setImmediate(resolve));
      expect(test.logs.some((line) => line.includes("AI debrief"))).toBe(false);
      // And the server stops cleanly: nothing is left in flight.
      await test.stop();
    } finally {
      process.off("unhandledRejection", listener);
    }
    expect(unhandled).toEqual([]);
  });
});

describe("asking for the analysis is a request that changes something", () => {
  it("is refused to a foreign page, and to a form", async () => {
    const test = await start({ ai: answering });
    await turnOn(test, "on_demand");
    const game = await playShort(test);
    const url = `/api/sessions/${game.sessionId}/debrief/ai`;

    const foreign = await test.rest("POST", url, { body: {}, headers: { origin: "https://evil.example" } });
    const form = await test.rest("POST", url, { body: "{}", headers: { "content-type": "text/plain" } });
    const bare = await test.rest("POST", url);

    expect(foreign.status).toBe(403);
    expect(form.status).toBe(415);
    expect(bare.status).toBe(415);
    expect(test.aiRequests).toEqual([]);
    expect((await debriefOf(test, game.sessionId)).ai.state).toBe("idle");
    // From the interface, with an empty JSON object.
    const asked = await test.rest("POST", url, { body: {}, headers: { origin: "http://127.0.0.1:5173" } });
    expect(asked.status).toBe(202);
  });
});
