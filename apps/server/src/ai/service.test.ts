/**
 * The door every feature goes through before asking an AI anything: nothing leaves for a provider
 * until the player has turned the AI on and configured the provider they chose.
 */
import { inspect } from "node:util";
import type { AiFailure, SettingsPatchBody } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import type { Db } from "../db/db.ts";
import { openDb } from "../db/db.ts";
import { createSettingsRepo } from "../db/repos/settingsRepo.ts";
import { createMemorySecretStore } from "../settings/secretStore.ts";
import type { SettingsEnv } from "../settings/service.ts";
import { createSettingsService } from "../settings/service.ts";
import type { AiResponder } from "../testing/harness.ts";
import { fakeFetch, jsonResponse } from "../testing/harness.ts";
import { AI_FAILURE_MESSAGES, Secret } from "./client.ts";
import { createAiService } from "./service.ts";

const KEY = "sk-ant-api03-SENTINEL-aaaaaaaaaaaaaaaaaaaaaaaa-WXYZ";
const OTHER_KEY = "sk-proj-SENTINEL-bbbbbbbbbbbbbbbbbbbbbbbbbbbb-1234";

const Verdict = z.object({ verdict: z.string() });
const ASK = { system: "Tu es un coach.", user: "Voici la partie.", schema: Verdict, schemaName: "verdict" };

const open: Db[] = [];
afterEach(() => {
  for (const db of open.splice(0)) db.close();
});

/** Both formats at once: a message of the Claude API, or a chat completion, depending on the address asked. */
const answering: AiResponder = (request) =>
  request.url.startsWith("https://api.anthropic.com/")
    ? jsonResponse({
        id: "msg_01",
        type: "message",
        role: "assistant",
        model: "claude-opus-5-5",
        content: [{ type: "text", text: '{"verdict":"Bien joué."}' }],
        stop_reason: "end_turn",
        stop_sequence: null,
        stop_details: null,
        usage: { input_tokens: 10, output_tokens: 10 },
      })
    : jsonResponse({ model: "llama3.3", choices: [{ finish_reason: "stop", message: { role: "assistant", content: '{"verdict":"Bien joué."}' } }] });

function setUp(env: SettingsEnv = {}) {
  const db = openDb({ path: ":memory:" });
  open.push(db);
  const settings = createSettingsService({ db, repo: createSettingsRepo(db), secrets: createMemorySecretStore(), env, now: () => new Date("2026-12-08T12:00:00.000Z") });
  const provider = fakeFetch(answering);
  const ai = createAiService({ settings, fetch: provider.fetch });
  const patch = (body: SettingsPatchBody) => settings.patch(body);
  return { settings, ai, patch, requests: provider.requests };
}

describe("client()", () => {
  it("gives nothing by default, and nothing while the AI is off, whatever is configured", () => {
    const { ai, settings, patch, requests } = setUp({ ANTHROPIC_API_KEY: KEY });
    expect(ai.client()).toBeUndefined();

    settings.setKey("anthropic", KEY);
    patch({ ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } });
    expect(ai.client()).toBeUndefined();
    patch({ ai: { provider: "openai_compatible" } });
    expect(ai.client()).toBeUndefined();

    expect(requests).toEqual([]);
  });

  it("gives nothing while the AI is on but the chosen provider is not complete", () => {
    const { ai, patch, settings } = setUp();

    patch({ ai: { enabled: true } });
    expect(ai.client()).toBeUndefined();

    patch({ ai: { provider: "openai_compatible" } });
    expect(ai.client()).toBeUndefined();
    patch({ ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } });
    expect(ai.client()).toBeUndefined();
    patch({ ai: { openaiCompatible: { model: "llama3.3" } } });
    expect(ai.client()).toBeDefined();

    // Back to the Claude API, which has no key: the other service being complete does not count.
    patch({ ai: { provider: "anthropic" } });
    expect(ai.client()).toBeUndefined();
    settings.setKey("anthropic", KEY);
    expect(ai.client()).toBeDefined();
  });

  it("asks the Claude API with the key and the model of the settings, once the player has turned the AI on", async () => {
    const { ai, patch, settings, requests } = setUp();
    settings.setKey("anthropic", KEY);
    patch({ ai: { enabled: true, anthropic: { model: "claude-haiku-5-5" } } });

    const result = await ai.client()?.analyse(ASK);

    expect(result).toEqual({ ok: true, value: { verdict: "Bien joué." }, model: "claude-opus-5-5" });
    expect(requests).toHaveLength(1);
    expect(new URL(String(requests[0]?.url)).origin).toBe("https://api.anthropic.com");
    expect(requests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(requests[0]?.body).toMatchObject({ model: "claude-haiku-5-5", output_config: { effort: "medium" } });
  });

  it("asks the OpenAI-compatible service at its address, with its key when it has one", async () => {
    const { ai, patch, settings, requests } = setUp({ ANTHROPIC_API_KEY: KEY });
    patch({ ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } });

    expect(await ai.client()?.analyse(ASK)).toEqual({ ok: true, value: { verdict: "Bien joué." }, model: "llama3.3" });
    settings.setKey("openai_compatible", OTHER_KEY);
    expect((await ai.client()?.analyse(ASK))?.ok).toBe(true);

    expect(requests.map((request) => [request.url, request.headers.authorization])).toEqual([
      // The key of the Claude API, found in the environment, is not for this service.
      ["http://localhost:11434/v1/chat/completions", undefined],
      ["http://localhost:11434/v1/chat/completions", `Bearer ${OTHER_KEY}`],
    ]);
    expect(requests[0]?.body).toMatchObject({ model: "llama3.3" });
  });

  it("follows the settings: turned off again, it gives nothing any more", async () => {
    const { ai, patch, settings, requests } = setUp();
    settings.setKey("anthropic", KEY);
    patch({ ai: { enabled: true } });
    expect((await ai.client()?.analyse(ASK))?.ok).toBe(true);

    patch({ ai: { enabled: false } });
    expect(ai.client()).toBeUndefined();
    patch({ ai: { enabled: true } });
    settings.deleteKey("anthropic");
    expect(ai.client()).toBeUndefined();

    expect(requests).toHaveLength(1);
  });
});

describe("what the AI layer shows of a key", () => {
  it("is a placeholder, however the key is printed or serialised", () => {
    const secret = new Secret(KEY);
    const holder = { apiKey: secret, nested: [{ apiKey: secret }] };

    expect(secret.reveal()).toBe(KEY);
    for (const text of [JSON.stringify(holder), String(secret), `${secret}`, inspect(holder, { depth: 5, showHidden: true }), inspect(secret), Object.keys(secret).join()]) {
      expect(text).not.toContain("SENTINEL");
    }
    expect(JSON.stringify(holder)).toBe('{"apiKey":"[secret]","nested":[{"apiKey":"[secret]"}]}');
  });

  it("is a placeholder in the settings the clients are built from", () => {
    const { settings, patch } = setUp({ ANTHROPIC_API_KEY: KEY });
    patch({ ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    settings.setKey("openai_compatible", OTHER_KEY);

    const config = settings.ai();

    expect(config.anthropic.apiKey?.reveal()).toBe(KEY);
    expect(config.openaiCompatible.apiKey?.reveal()).toBe(OTHER_KEY);
    expect(JSON.stringify(config)).not.toContain("SENTINEL");
    expect(inspect(config, { depth: 5 })).not.toContain("SENTINEL");
  });
});

describe("the sentences of a failure", () => {
  it("exist for every failure, in French, and are whole sentences", () => {
    const failures: AiFailure[] = ["no_key", "auth", "not_found", "rate_limited", "network", "timeout", "refused", "invalid_answer", "provider_error"];

    expect(Object.keys(AI_FAILURE_MESSAGES).sort()).toEqual([...failures].sort());
    for (const failure of failures) expect(AI_FAILURE_MESSAGES[failure]).toMatch(/^(Le service|La réponse|Aucune clé|Impossible) .+\.$/);
    expect(new Set(Object.values(AI_FAILURE_MESSAGES)).size).toBe(failures.length);
  });
});
