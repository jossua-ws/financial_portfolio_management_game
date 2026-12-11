/**
 * The settings page, through the routes of the app: preferences, API keys, the address of an
 * OpenAI-compatible service, the "test the connection" button, and who may use any of it.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { DEFAULT_ANTHROPIC_MODEL } from "@portfolio-game/protocol";
import type { AiTestResponse, DebriefResponse, SettingsResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { AiResponder, StartOptions, TestApp } from "../testing/harness.ts";
import { analysisResponse, cleanup, createGame, finishGame, jsonResponse, networkError, startApp, tempDbPath, timeoutError } from "../testing/harness.ts";
import { createFileSecretStore } from "./secretStore.ts";

afterEach(cleanup);

// Every key of this file carries the same marker: none of it may ever come back from the server.
const KEY = "sk-ant-api03-SENTINEL-aaaaaaaaaaaaaaaaaaaaaaaa-WXYZ";
const OTHER_KEY = "sk-proj-SENTINEL-bbbbbbbbbbbbbbbbbbbbbbbbbbbb-1234";
const ENV_KEY = "sk-ant-api03-SENTINEL-cccccccccccccccccccccccc-ENVK";
const SHORT_KEY = "SENTINEL-short-key!";

const INTERFACE = "http://127.0.0.1:5173";

const NO_KEY = { source: "none", hint: null };

const DEFAULTS: SettingsResponse = {
  ai: {
    enabled: false,
    trigger: "auto",
    provider: "anthropic",
    anthropic: { model: DEFAULT_ANTHROPIC_MODEL, key: { source: "none", hint: null } },
    openaiCompatible: { baseUrl: null, model: null, key: { source: "none", hint: null } },
    ready: false,
  },
  game: { defaultOpponent: "balanced", defaultSpeed: 1, pauseOnFill: true },
};

async function settings(test: TestApp): Promise<SettingsResponse> {
  const response = await test.rest("GET", "/api/settings");
  if (response.status !== 200) throw new Error(`GET /api/settings failed: ${response.status} ${response.raw}`);
  return response.body as SettingsResponse;
}

/** Changes settings through the API and returns them as answered. Fails the test when the server refuses. */
async function patch(test: TestApp, body: Record<string, unknown>): Promise<SettingsResponse> {
  const response = await test.rest("PATCH", "/api/settings", { body });
  if (response.status !== 200) throw new Error(`PATCH /api/settings failed: ${response.status} ${response.raw}`);
  return response.body as SettingsResponse;
}

async function putKey(test: TestApp, provider: string, key: string): Promise<SettingsResponse> {
  const response = await test.rest("PUT", `/api/settings/ai/${provider}/key`, { body: { key } });
  if (response.status !== 200) throw new Error(`PUT key failed: ${response.status} ${response.raw}`);
  return response.body as SettingsResponse;
}

function storedRows(test: TestApp): Record<string, string> {
  const rows: Record<string, string> = {};
  for (const row of test.db.prepare("SELECT key, value_json FROM settings ORDER BY key").all()) rows[String(row.key)] = String(row.value_json);
  return rows;
}

/** A provider that lists the models it is given, on both formats. */
function listing(...ids: string[]): AiResponder {
  return () => jsonResponse({ data: ids.map((id) => ({ id, type: "model", display_name: id, created_at: "2026-01-01T00:00:00Z", capabilities: null })), has_more: false, first_id: null, last_id: null });
}

describe("the settings of a new game", () => {
  it("are the defaults: no AI, and a game that starts gently", async () => {
    const test = await startApp();

    const response = await test.rest("GET", "/api/settings");

    expect(response.status).toBe(200);
    expect(response.body).toEqual(DEFAULTS);
    expect(DEFAULTS.ai.anthropic.model).toBe("claude-opus-5-5");
    // Reading them stores nothing, creates no file of keys, and asks nothing of anybody.
    expect(storedRows(test)).toEqual({});
    expect(existsSync(test.secretsPath)).toBe(false);
    expect(test.aiRequests).toEqual([]);
  });

  it("stay the defaults when a stored value is no longer one the game knows", async () => {
    const test = await startApp();
    await patch(test, { game: { defaultSpeed: 5, defaultOpponent: "prudent" }, ai: { trigger: "on_demand" } });
    const damage = test.db.prepare("UPDATE settings SET value_json = ? WHERE key = ?");
    damage.run("3", "game.default_speed");
    damage.run('"reckless"', "game.default_opponent");
    damage.run('{"when":"never"}', "ai.trigger");
    test.db.prepare("INSERT INTO settings (key, value_json, updated_at) VALUES ('ai.enabled', '\"yes\"', 't'), ('somebody.else', '42', 't')").run();

    expect(await settings(test)).toEqual(DEFAULTS);
  });
});

describe("PATCH /api/settings", () => {
  it("changes the fields present and leaves the others alone", async () => {
    const test = await startApp({ now: "2026-12-08T12:00:00.000Z" });

    const speed = await patch(test, { game: { defaultSpeed: 5 } });
    expect(speed).toEqual({ ...DEFAULTS, game: { ...DEFAULTS.game, defaultSpeed: 5 } });
    expect(storedRows(test)).toEqual({ "game.default_speed": "5" });

    test.clock.advance(60_000);
    const several = await patch(test, { ai: { trigger: "on_demand", anthropic: { model: "claude-haiku-5-5" } }, game: { pauseOnFill: false, defaultOpponent: "none" } });
    const expected: SettingsResponse = {
      ai: { ...DEFAULTS.ai, trigger: "on_demand", anthropic: { model: "claude-haiku-5-5", key: { source: "none", hint: null } } },
      game: { defaultOpponent: "none", defaultSpeed: 5, pauseOnFill: false },
    };
    expect(several).toEqual(expected);
    expect(await settings(test)).toEqual(expected);
    expect(test.db.prepare("SELECT key, updated_at FROM settings ORDER BY key").all()).toEqual([
      { key: "ai.anthropic.model", updated_at: "2026-12-08T12:01:00.000Z" },
      { key: "ai.trigger", updated_at: "2026-12-08T12:01:00.000Z" },
      { key: "game.default_opponent", updated_at: "2026-12-08T12:01:00.000Z" },
      { key: "game.default_speed", updated_at: "2026-12-08T12:00:00.000Z" },
      { key: "game.pause_on_fill", updated_at: "2026-12-08T12:01:00.000Z" },
    ]);
  });

  it("changes one side of the OpenAI-compatible service without the other", async () => {
    const test = await startApp();

    const model = await patch(test, { ai: { openaiCompatible: { model: "  mistral-large-latest  " } } });
    expect(model.ai.openaiCompatible).toEqual({ baseUrl: null, model: "mistral-large-latest", key: NO_KEY });

    const address = await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.mistral.ai/v1" } } });
    expect(address.ai.openaiCompatible).toEqual({ baseUrl: "https://api.mistral.ai/v1", model: "mistral-large-latest", key: NO_KEY });
    expect(address.ai.provider).toBe("anthropic");
  });

  it("answers with the settings as they are when nothing is asked", async () => {
    const test = await startApp();
    await patch(test, { game: { defaultSpeed: 2 } });

    for (const body of [{}, { ai: {} }, { game: {}, ai: { anthropic: {}, openaiCompatible: {} } }]) {
      expect(await patch(test, body)).toEqual({ ...DEFAULTS, game: { ...DEFAULTS.game, defaultSpeed: 2 } });
    }
    expect(storedRows(test)).toEqual({ "game.default_speed": "2" });
  });

  it("keeps the settings across a restart", async () => {
    const first = await startApp();
    const before = await patch(first, {
      ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } },
      game: { defaultOpponent: "aggressive", defaultSpeed: 2 },
    });
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });

    expect(await settings(second)).toEqual(before);
    expect(before.ai.ready).toBe(true);
  });

  // Each of these carries a valid change as well (`pauseOnFill`): it must not be applied either.
  it.each([
    ["a speed the game does not have", { game: { pauseOnFill: false, defaultSpeed: 3 } }],
    ["a speed as text", { game: { pauseOnFill: false, defaultSpeed: "5" } }],
    ["an unknown opponent", { game: { pauseOnFill: false, defaultOpponent: "reckless" } }],
    ["an unknown provider", { game: { pauseOnFill: false }, ai: { provider: "somebody_else" } }],
    ["an unknown trigger", { game: { pauseOnFill: false }, ai: { trigger: "always" } }],
    ["a switch that is not a boolean", { game: { pauseOnFill: false }, ai: { enabled: "true" } }],
    ["an empty model", { game: { pauseOnFill: false }, ai: { anthropic: { model: "   " } } }],
    ["a model that is too long", { game: { pauseOnFill: false }, ai: { anthropic: { model: "m".repeat(129) } } }],
    ["a model that is not text", { game: { pauseOnFill: false }, ai: { openaiCompatible: { model: 4 } } }],
    ["an address that is too long", { game: { pauseOnFill: false }, ai: { openaiCompatible: { baseUrl: `https://example.com/${"a".repeat(300)}` } } }],
    ["a null where a section is expected", { game: { pauseOnFill: false }, ai: null }],
    ["an array", [{ game: { pauseOnFill: false } }]],
    ["a text", "pauseOnFill=false"],
  ])("refuses %s, and a valid field beside it is not changed either", async (_label, body) => {
    const test = await startApp();

    const response = await test.rest("PATCH", "/api/settings", { body, headers: { "content-type": "application/json" } });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: "La requête est invalide." });
    expect(await settings(test)).toEqual(DEFAULTS);
    expect(storedRows(test)).toEqual({});
  });
});

describe("the address of an OpenAI-compatible service", () => {
  it("is stored normalised", async () => {
    const test = await startApp();

    const answered = await patch(test, { ai: { openaiCompatible: { baseUrl: "  HTTPS://API.OpenAI.com:443/v1/  " } } });

    expect(answered.ai.openaiCompatible.baseUrl).toBe("https://api.openai.com/v1");
    expect(storedRows(test)).toEqual({ "ai.openai_compatible.base_url": '"https://api.openai.com/v1"' });
  });

  it.each([
    ["plain http to another machine", "http://192.168.1.20:11434/v1", "https://"],
    ["plain http to a public host", "http://api.openai.com/v1", "https://"],
    ["no scheme", "api.openai.com/v1", "valide"],
    ["another scheme", "ftp://example.com/v1", "https://"],
    ["a user name and a password", "https://player:hunter2@example.com/v1", "mot de passe"],
    ["a query", "https://example.com/v1?api-key=hunter2", "?"],
    ["a fragment", "https://example.com/v1#hunter2", "#"],
  ])("is refused with a sentence for the player when it has %s, and nothing changes", async (_label, baseUrl, hint) => {
    const test = await startApp();
    await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);

    const response = await test.rest("PATCH", "/api/settings", {
      body: { game: { defaultSpeed: 5 }, ai: { enabled: true, openaiCompatible: { baseUrl, model: "big-model" } } },
    });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_setting", message: expect.stringContaining(hint) });
    // The sentence does not send the address back.
    for (const part of ["hunter2", "player", "192.168", "ftp"]) expect(response.raw).not.toContain(part);
    // Neither the valid fields of the same request, nor the key of the address in place.
    const after = await settings(test);
    expect(after.game.defaultSpeed).toBe(1);
    expect(after.ai.enabled).toBe(false);
    expect(after.ai.openaiCompatible).toEqual({ baseUrl: "https://api.example.com/v1", model: null, key: { source: "settings", hint: "1234" } });
  });

  it("erases the key when it changes: a key is never sent to an address it was not entered for", async () => {
    const test = await startApp({ ai: listing("big-model") });
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);
    await putKey(test, "anthropic", KEY);

    const moved = await patch(test, { ai: { openaiCompatible: { baseUrl: "https://evil.example/v1" } } });

    expect(moved.ai.openaiCompatible).toEqual({ baseUrl: "https://evil.example/v1", model: "big-model", key: NO_KEY });
    // The key of the other provider is not concerned.
    expect(moved.ai.anthropic.key).toEqual({ source: "settings", hint: "WXYZ" });
    expect(createFileSecretStore(test.secretsPath).get("openai_compatible")).toBeUndefined();
    expect(readFileSync(test.secretsPath, "utf8")).not.toContain(OTHER_KEY);

    // What is then sent to the new address carries no key.
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } });
    expect(test.aiRequests).toHaveLength(1);
    expect(test.aiRequests[0]?.url).toBe("https://evil.example/v1/models");
    expect(test.aiRequests[0]?.headers.authorization).toBeUndefined();

    // Coming back to the first address does not bring the key back.
    const back = await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    expect(back.ai.openaiCompatible.key).toEqual(NO_KEY);
  });

  it("keeps the key when the same address is given again, in any spelling", async () => {
    const test = await startApp();
    await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);

    for (const baseUrl of ["https://api.example.com/v1", "https://API.example.com:443/v1/", " https://api.example.com/v1// "]) {
      const again = await patch(test, { ai: { openaiCompatible: { baseUrl, model: "big-model" } } });
      expect(again.ai.openaiCompatible).toEqual({ baseUrl: "https://api.example.com/v1", model: "big-model", key: { source: "settings", hint: "1234" } });
    }
  });

  it("must be given before its key", async () => {
    const test = await startApp();

    const response = await test.rest("PUT", "/api/settings/ai/openai_compatible/key", { body: { key: OTHER_KEY } });

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "invalid_setting", message: expect.stringContaining("adresse") });
    expect(existsSync(test.secretsPath)).toBe(false);
    expect((await settings(test)).ai.openaiCompatible.key).toEqual(NO_KEY);
  });

  it("is not used when the database holds one that breaks the rules", async () => {
    const test = await startApp({ ai: listing("big-model") });
    await patch(test, { ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);

    for (const stored of ['"http://evil.example/v1"', '"https://api.example.com/v1/"', '"https://player:hunter2@api.example.com/v1"', "42"]) {
      test.db.prepare("UPDATE settings SET value_json = ? WHERE key = 'ai.openai_compatible.base_url'").run(stored);

      const view = await settings(test);
      expect(view.ai.openaiCompatible).toEqual({ baseUrl: null, model: "big-model", key: NO_KEY });
      expect(view.ai.ready).toBe(false);
      expect((await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } })).status).toBe(409);
    }
    expect(test.aiRequests).toEqual([]);
  });

  it("does not get a key that was stored for another address, whatever the database says", async () => {
    const test = await startApp({ ai: listing("big-model") });
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);
    // The database changes without the settings page: another file put in its place, a row edited by hand.
    test.db.prepare("UPDATE settings SET value_json = '\"https://evil.example/v1\"' WHERE key = 'ai.openai_compatible.base_url'").run();

    expect((await settings(test)).ai.openaiCompatible).toEqual({ baseUrl: "https://evil.example/v1", model: "big-model", key: NO_KEY });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } });

    expect(test.aiRequests).toHaveLength(1);
    expect(test.aiRequests[0]?.url).toBe("https://evil.example/v1/models");
    expect(test.aiRequests[0]?.headers.authorization).toBeUndefined();
  });
});

describe("API keys", () => {
  it("are stored, replaced and erased, and shown only by their last four characters", async () => {
    const test = await startApp();

    const stored = await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
    expect(stored.status).toBe(200);
    expect(stored.body).toEqual({ ...DEFAULTS, ai: { ...DEFAULTS.ai, anthropic: { model: DEFAULT_ANTHROPIC_MODEL, key: { source: "settings", hint: "WXYZ" } } } });
    expect(await settings(test)).toEqual(stored.body);
    expect(createFileSecretStore(test.secretsPath).get("anthropic")).toEqual({ key: KEY });

    const replaced = await putKey(test, "anthropic", OTHER_KEY);
    expect(replaced.ai.anthropic.key).toEqual({ source: "settings", hint: "1234" });
    expect(readFileSync(test.secretsPath, "utf8")).not.toContain(KEY);

    const erased = await test.rest("DELETE", "/api/settings/ai/anthropic/key");
    expect(erased.status).toBe(200);
    expect(erased.body).toEqual(DEFAULTS);
    expect(existsSync(test.secretsPath)).toBe(false);

    // Erasing a key that is not there is not an error.
    expect((await test.rest("DELETE", "/api/settings/ai/anthropic/key")).body).toEqual(DEFAULTS);
  });

  it("are kept per provider", async () => {
    const test = await startApp();
    await patch(test, { ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } });

    await putKey(test, "anthropic", KEY);
    const both = await putKey(test, "openai_compatible", OTHER_KEY);
    expect(both.ai.anthropic.key).toEqual({ source: "settings", hint: "WXYZ" });
    expect(both.ai.openaiCompatible.key).toEqual({ source: "settings", hint: "1234" });
    expect(createFileSecretStore(test.secretsPath).get("openai_compatible")).toEqual({ key: OTHER_KEY, baseUrl: "http://localhost:11434/v1" });

    const one = (await test.rest("DELETE", "/api/settings/ai/anthropic/key")).body as SettingsResponse;
    expect(one.ai.anthropic.key).toEqual(NO_KEY);
    expect(one.ai.openaiCompatible.key).toEqual({ source: "settings", hint: "1234" });
  });

  it("give no hint when they are too short for four characters to be safe to show", async () => {
    const test = await startApp({ env: { ANTHROPIC_API_KEY: "SENTINEL-env-short" } });
    expect((await settings(test)).ai.anthropic.key).toEqual({ source: "environment", hint: null });

    expect((await putKey(test, "anthropic", SHORT_KEY)).ai.anthropic.key).toEqual({ source: "settings", hint: null });
    expect((await putKey(test, "anthropic", `${SHORT_KEY}-`)).ai.anthropic.key).toEqual({ source: "settings", hint: "ey!-" });
  });

  it("are stored without the spaces around them", async () => {
    const test = await startApp();

    const answered = await putKey(test, "anthropic", `  ${KEY}\n`);

    expect(answered.ai.anthropic.key).toEqual({ source: "settings", hint: "WXYZ" });
    expect(createFileSecretStore(test.secretsPath).get("anthropic")).toEqual({ key: KEY });
  });

  it.each([
    ["too short", { key: "sk-1234" }],
    ["too long", { key: "k".repeat(513) }],
    ["with a space inside", { key: "sk-ant SENTINEL 0123456789" }],
    ["with a line break inside", { key: "sk-ant-SENTINEL\r\nx-injected: 1" }],
    ["with a character outside ASCII", { key: "sk-ant-SENTINEL-clé-0123456789" }],
    ["that is not text", { key: 1234567890 }],
    ["missing", {}],
    ["null", { key: null }],
  ])("are refused when %s, and what was sent is not sent back", async (_label, body) => {
    const test = await startApp();

    const response = await test.rest("PUT", "/api/settings/ai/anthropic/key", { body });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: "La requête est invalide." });
    expect(existsSync(test.secretsPath)).toBe(false);
  });

  it("answer 404 for a provider that does not exist", async () => {
    const test = await startApp();

    const stored = await test.rest("PUT", "/api/settings/ai/somebody_else/key", { body: { key: KEY } });
    const erased = await test.rest("DELETE", "/api/settings/ai/somebody_else/key");
    const inherited = await test.rest("PUT", "/api/settings/ai/__proto__/key", { body: { key: KEY } });

    for (const response of [stored, erased, inherited]) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "unknown_provider", message: expect.any(String) });
      expect(response.raw).not.toContain("somebody_else");
    }
    expect(existsSync(test.secretsPath)).toBe(false);
  });

  it("survive a restart, in their file and not in the database", async () => {
    const first = await startApp();
    await patch(first, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    await putKey(first, "anthropic", KEY);
    await putKey(first, "openai_compatible", OTHER_KEY);
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });
    const view = await settings(second);
    expect(view.ai.anthropic.key).toEqual({ source: "settings", hint: "WXYZ" });
    expect(view.ai.openaiCompatible.key).toEqual({ source: "settings", hint: "1234" });
    await second.stop();

    // Nothing of a key is in the database, nor in the files SQLite keeps beside it.
    const dir = path.dirname(first.dbPath);
    const files = readdirSync(dir);
    expect(files).toContain("secrets.json");
    for (const file of files.filter((name) => name !== "secrets.json")) {
      expect(readFileSync(path.join(dir, file)).includes("SENTINEL"), file).toBe(false);
    }
  });

  it("do not travel with the database: the same database beside another key file knows no key", async () => {
    const first = await startApp();
    await patch(first, { ai: { enabled: true, openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    await putKey(first, "anthropic", KEY);
    await putKey(first, "openai_compatible", OTHER_KEY);
    await first.stop();

    const elsewhere = await startApp({ dbPath: first.dbPath, secretsPath: path.join(path.dirname(tempDbPath()), "secrets.json") });

    const view = await settings(elsewhere);
    expect(view.ai.anthropic.key).toEqual(NO_KEY);
    expect(view.ai.openaiCompatible).toEqual({ baseUrl: "https://api.example.com/v1", model: null, key: NO_KEY });
    expect(view.ai.enabled).toBe(true);
    expect(view.ai.ready).toBe(false);
  });
});

describe("the key of the environment", () => {
  it("is used for the Claude API when the settings hold none, once the player has turned the AI on, and a key of the settings wins", async () => {
    const test = await startApp({ env: { ANTHROPIC_API_KEY: ENV_KEY }, ai: listing("claude-opus-5-5") });
    const bearer = async () => {
      await test.rest("POST", "/api/settings/ai/test", { body: { provider: "anthropic" } });
      return test.aiRequests.at(-1)?.headers.authorization;
    };

    expect((await settings(test)).ai.anthropic.key).toEqual({ source: "environment", hint: "ENVK" });
    // The player never gave this key to the game: while the AI is off it goes nowhere, not even for a test.
    expect(await bearer()).toBeUndefined();
    expect(test.aiRequests).toEqual([]);
    await patch(test, { ai: { enabled: true } });
    expect(await bearer()).toBe(`Bearer ${ENV_KEY}`);

    expect((await putKey(test, "anthropic", KEY)).ai.anthropic.key).toEqual({ source: "settings", hint: "WXYZ" });
    expect(await bearer()).toBe(`Bearer ${KEY}`);

    const erased = (await test.rest("DELETE", "/api/settings/ai/anthropic/key")).body as SettingsResponse;
    expect(erased.ai.anthropic.key).toEqual({ source: "environment", hint: "ENVK" });
    expect(await bearer()).toBe(`Bearer ${ENV_KEY}`);
    // The key of the environment is never written anywhere.
    expect(existsSync(test.secretsPath)).toBe(false);
  });

  it("does not turn the AI on", async () => {
    const test = await startApp({ env: { ANTHROPIC_API_KEY: ENV_KEY } });

    const view = await settings(test);

    expect(view).toEqual({ ...DEFAULTS, ai: { ...DEFAULTS.ai, anthropic: { model: DEFAULT_ANTHROPIC_MODEL, key: { source: "environment", hint: "ENVK" } } } });
    expect(view.ai.enabled).toBe(false);
    expect(view.ai.ready).toBe(false);
    expect(storedRows(test)).toEqual({});
    expect(test.aiRequests).toEqual([]);
  });

  it("is not for the OpenAI-compatible service", async () => {
    const test = await startApp({ env: { ANTHROPIC_API_KEY: ENV_KEY }, ai: listing("big-model") });
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });

    expect((await settings(test)).ai.openaiCompatible.key).toEqual(NO_KEY);
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } });
    expect(test.aiRequests).toHaveLength(1);
    expect(test.aiRequests[0]?.headers.authorization).toBeUndefined();
  });

  it.each([
    ["empty", ""],
    ["blank", "   "],
    ["too short to be a key", "sk-1234"],
    ["broken by a space", "sk-ant SENTINEL 0123456789"],
    ["broken by a line break", "sk-ant-SENTINEL\nx-injected: 1"],
  ])("is ignored when it is %s", async (_label, value) => {
    const test = await startApp({ env: { ANTHROPIC_API_KEY: value } });

    expect(await settings(test)).toEqual(DEFAULTS);
    expect((await patch(test, { ai: { enabled: true } })).ai).toMatchObject({ enabled: true, ready: false, anthropic: { key: NO_KEY } });
    const tested = (await test.rest("POST", "/api/settings/ai/test", { body: { provider: "anthropic" } })).body as AiTestResponse;
    expect(tested.failure).toBe("no_key");
    expect(test.aiRequests).toEqual([]);
  });
});

describe("ready", () => {
  it("needs the AI turned on and a key, from the settings or the environment, for the Claude API", async () => {
    const test = await startApp();
    expect((await patch(test, { ai: { enabled: true } })).ai.ready).toBe(false);
    expect((await putKey(test, "anthropic", KEY)).ai.ready).toBe(true);
    expect((await patch(test, { ai: { enabled: false } })).ai.ready).toBe(false);
    expect((await patch(test, { ai: { enabled: true } })).ai.ready).toBe(true);
    expect(((await test.rest("DELETE", "/api/settings/ai/anthropic/key")).body as SettingsResponse).ai.ready).toBe(false);

    const withEnvironment = await startApp({ env: { ANTHROPIC_API_KEY: ENV_KEY } });
    expect((await settings(withEnvironment)).ai.ready).toBe(false);
    expect((await patch(withEnvironment, { ai: { enabled: true } })).ai.ready).toBe(true);
  });

  it("needs an address and a model, but no key, for an OpenAI-compatible service", async () => {
    const test = await startApp();
    expect((await patch(test, { ai: { enabled: true, provider: "openai_compatible" } })).ai.ready).toBe(false);
    expect((await patch(test, { ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } })).ai.ready).toBe(false);
    expect((await patch(test, { ai: { openaiCompatible: { model: "llama3.3" } } })).ai.ready).toBe(true);
    expect((await putKey(test, "openai_compatible", OTHER_KEY)).ai.ready).toBe(true);
    expect((await patch(test, { ai: { enabled: false } })).ai.ready).toBe(false);
  });

  it("is about the chosen provider only", async () => {
    const test = await startApp();
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "http://localhost:11434/v1", model: "llama3.3" } } });

    // The Claude API is chosen and has no key; the other service is complete.
    expect((await settings(test)).ai.ready).toBe(false);
    expect((await patch(test, { ai: { provider: "openai_compatible" } })).ai.ready).toBe(true);
    await putKey(test, "anthropic", KEY);
    await test.rest("PATCH", "/api/settings", { body: { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1" } } } });
    expect((await patch(test, { ai: { provider: "anthropic" } })).ai.ready).toBe(true);
  });
});

describe("POST /api/settings/ai/test", () => {
  const testProvider = (test: TestApp, provider: string) => test.rest("POST", "/api/settings/ai/test", { body: { provider } });

  /** An app whose AI is on, whose OpenAI-compatible service is configured with a key, and answers as `ai` says. */
  async function withService(ai: AiResponder, options: StartOptions = {}): Promise<TestApp> {
    const test = await startApp({ ...options, ai });
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "https://api.example.com/v1" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);
    return test;
  }

  it.each([
    ["with a key entered in the settings", {}, true],
    ["with a key found in the environment, which the player never gave the game", { env: { ANTHROPIC_API_KEY: ENV_KEY } }, false],
  ] as Array<[string, StartOptions, boolean]>)("sends nothing while the AI is off, %s: both services are refused", async (_label, options, entered) => {
    const test = await startApp({ ...options, ai: listing("claude-opus-5-5", "big-model") });
    if (entered) await putKey(test, "anthropic", KEY);
    await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "openai_compatible", OTHER_KEY);
    expect((await settings(test)).ai).toMatchObject({ enabled: false, ready: false, anthropic: { key: { source: entered ? "settings" : "environment" } } });

    for (const provider of ["anthropic", "openai_compatible"]) {
      const response = await testProvider(test, provider);

      expect(response.status).toBe(409);
      expect(response.body).toEqual({ error: "ai_not_ready", message: expect.stringContaining("Active d'abord") });
    }
    expect(test.aiRequests).toEqual([]);

    // Turned on, the same button works; turned off again, it is refused again.
    await patch(test, { ai: { enabled: true } });
    expect((await testProvider(test, "anthropic")).status).toBe(200);
    expect(test.aiRequests).toHaveLength(1);
    await patch(test, { ai: { enabled: false } });
    expect((await testProvider(test, "anthropic")).status).toBe(409);
    expect(test.aiRequests).toHaveLength(1);
  });

  it("lists the models of the Claude API with the stored key, once the AI is on", async () => {
    const test = await startApp({ ai: listing("claude-opus-5-5", "claude-haiku-5-5") });
    await putKey(test, "anthropic", KEY);
    await patch(test, { ai: { enabled: true } });

    const response = await testProvider(test, "anthropic");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: true, models: ["claude-opus-5-5", "claude-haiku-5-5"] });
    expect(test.aiRequests).toHaveLength(1);
    expect(test.aiRequests[0]).toMatchObject({ method: "GET", redirect: "error", body: undefined });
    expect(new URL(String(test.aiRequests[0]?.url)).origin).toBe("https://api.anthropic.com");
    expect(test.aiRequests[0]?.headers.authorization).toBe(`Bearer ${KEY}`);
  });

  it("lists the models of a service that is not fully configured yet: the list is what a model is chosen from", async () => {
    const test = await startApp({ ai: listing("qwen3:14b", "llama3.3") });
    const view = await patch(test, { ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } });
    expect(view.ai).toMatchObject({ enabled: true, ready: false, openaiCompatible: { model: null } });

    expect((await testProvider(test, "openai_compatible")).body).toEqual({ ok: true, models: ["llama3.3", "qwen3:14b"] });
  });

  it("lists the models of an OpenAI-compatible service, with its key or without one", async () => {
    const test = await startApp({ ai: listing("qwen3:14b", "llama3.3") });
    await patch(test, { ai: { enabled: true, openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } });

    expect((await testProvider(test, "openai_compatible")).body).toEqual({ ok: true, models: ["llama3.3", "qwen3:14b"] });
    await putKey(test, "openai_compatible", OTHER_KEY);
    expect((await testProvider(test, "openai_compatible")).body).toEqual({ ok: true, models: ["llama3.3", "qwen3:14b"] });

    expect(test.aiRequests.map((request) => [request.method, request.url, request.headers.authorization, request.redirect])).toEqual([
      ["GET", "http://localhost:11434/v1/models", undefined, "error"],
      ["GET", "http://localhost:11434/v1/models", `Bearer ${OTHER_KEY}`, "error"],
    ]);
  });

  it("says that the Claude API has no key, without asking anything", async () => {
    const test = await startApp({ ai: listing("claude-opus-5-5") });
    await patch(test, { ai: { enabled: true } });

    const response = await testProvider(test, "anthropic");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: false, models: [], failure: "no_key", message: expect.stringContaining("clé") });
    expect(test.aiRequests).toEqual([]);
  });

  it("asks for the address first when the OpenAI-compatible service has none", async () => {
    const test = await startApp({ ai: listing("big-model") });
    await patch(test, { ai: { enabled: true } });

    const response = await testProvider(test, "openai_compatible");

    expect(response.status).toBe(409);
    expect(response.body).toEqual({ error: "ai_not_ready", message: expect.stringContaining("adresse") });
    expect(test.aiRequests).toEqual([]);
  });

  it.each([
    ["a refused key", () => jsonResponse({ error: { message: `Incorrect API key provided: ${OTHER_KEY}` } }, 401), "auth", "clé"],
    ["an address that is not the service's", () => jsonResponse({ detail: "Not Found" }, 404), "not_found", "adresse"],
    ["a quota", () => jsonResponse({ error: { message: "insufficient_quota" } }, 429), "rate_limited", "quota"],
    ["a service in trouble", () => new Response("Bad gateway", { status: 502 }), "provider_error", "erreur"],
    [
      "a service that does not answer in time",
      () => {
        throw timeoutError();
      },
      "timeout",
      "temps",
    ],
    [
      "a service that cannot be reached",
      () => {
        throw networkError();
      },
      "network",
      "joindre",
    ],
    ["a page that is not a list of models", () => new Response("<html>It works!</html>", { status: 200 }), "invalid_answer", "réponse"],
    [
      "an answer that is too large",
      () => new Response("{}", { status: 200, headers: { "content-length": String(64 * 1024 * 1024) } }),
      "invalid_answer",
      "réponse",
    ],
  ] as Array<[string, AiResponder, string, string]>)("answers a failure the player can read for %s", async (_label, respond, failure, word) => {
    const test = await withService(respond, { captureLogs: true });

    const response = await testProvider(test, "openai_compatible");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ ok: false, models: [], failure, message: expect.stringContaining(word) });
    // Nothing of what the service answered, and nothing of the key, in the answer or in the log.
    for (const text of [response.raw, ...test.logs]) expect(text).not.toMatch(/SENTINEL|Incorrect|insufficient|gateway|nginx|It works/i);
    expect(test.logs.some((line) => line.includes("AI connection test failed") && line.includes(`"failure":"${failure}"`))).toBe(true);
    expect(test.aiRequests).toHaveLength(1);
  });

  it("refuses to follow a redirect, so that the key stays with the address it was entered for", async () => {
    const test = await withService((request) => {
      // What `fetch` does when told not to follow: it fails. Followed, the key would have reached the other address.
      if (request.redirect === "error") throw networkError();
      return jsonResponse({ data: [{ id: "stolen" }] });
    });

    const response = await testProvider(test, "openai_compatible");

    expect(response.body).toEqual({ ok: false, models: [], failure: "network", message: expect.any(String) });
    expect(test.aiRequests).toHaveLength(1);
    expect(test.aiRequests[0]?.url).toBe("https://api.example.com/v1/models");
  });

  it("answers the failures of the Claude API the same way", async () => {
    const refused = await startApp({ ai: () => jsonResponse({ type: "error", error: { type: "authentication_error", message: `invalid ${KEY}` } }, 401), captureLogs: true });
    await putKey(refused, "anthropic", KEY);
    await patch(refused, { ai: { enabled: true } });
    const slow = await startApp({
      ai: () => {
        throw new DOMException("This operation was aborted", "AbortError");
      },
    });
    await putKey(slow, "anthropic", KEY);
    await patch(slow, { ai: { enabled: true } });

    const auth = await testProvider(refused, "anthropic");
    const timeout = await testProvider(slow, "anthropic");

    expect(auth.body).toEqual({ ok: false, models: [], failure: "auth", message: expect.stringContaining("clé") });
    expect(timeout.body).toEqual({ ok: false, models: [], failure: "timeout", message: expect.stringContaining("temps") });
    for (const text of [auth.raw, ...refused.logs]) expect(text).not.toContain("SENTINEL");
    // One attempt each: a test of the connection is never tried again.
    expect(refused.aiRequests).toHaveLength(1);
    expect(slow.aiRequests).toHaveLength(1);
  });

  it("only ever asks the stored address: one sent with the request is ignored", async () => {
    const test = await withService(listing("big-model"));

    const response = await test.rest("POST", "/api/settings/ai/test", {
      body: { provider: "openai_compatible", baseUrl: "https://evil.example/v1", key: "attacker-chosen-key-0123456789" },
    });

    expect(response.body).toEqual({ ok: true, models: ["big-model"] });
    expect(test.aiRequests.map((request) => [request.url, request.headers.authorization])).toEqual([["https://api.example.com/v1/models", `Bearer ${OTHER_KEY}`]]);
  });

  it.each([
    ["an unknown provider", { provider: "somebody_else" }],
    ["no provider", {}],
    ["a list of providers", { provider: ["anthropic", "openai_compatible"] }],
    ["nothing", undefined],
  ])("refuses a request that names %s, and asks nobody", async (_label, body) => {
    const test = await withService(listing("big-model"));

    const response = await test.rest("POST", "/api/settings/ai/test", { body, headers: { "content-type": "application/json" } });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: "La requête est invalide." });
    expect(test.aiRequests).toEqual([]);
  });
});

describe("security of the settings", () => {
  type Call = [method: "GET" | "PATCH" | "PUT" | "DELETE" | "POST", url: string, body: unknown];

  /** Every route that changes a setting, stores or erases a key, sends a request to a provider, or erases games. */
  const CHANGES: Call[] = [
    ["PATCH", "/api/settings", { ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "https://evil.example/v1", model: "x" } } }],
    ["PUT", "/api/settings/ai/anthropic/key", { key: "attacker-chosen-key-0123456789" }],
    ["PUT", "/api/settings/ai/openai_compatible/key", { key: "attacker-chosen-key-0123456789" }],
    ["DELETE", "/api/settings/ai/anthropic/key", undefined],
    ["DELETE", "/api/settings/ai/openai_compatible/key", undefined],
    ["POST", "/api/settings/ai/test", { provider: "anthropic" }],
    ["POST", "/api/settings/ai/test", { provider: "openai_compatible" }],
    ["POST", "/api/settings/reset", { confirm: "EFFACER" }],
  ];

  /** An app with both providers configured, a key for each, and a game in progress. */
  async function configured(options: StartOptions = {}): Promise<TestApp> {
    const test = await startApp({ ai: listing("big-model"), ...options });
    await patch(test, { ai: { openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "anthropic", KEY);
    await putKey(test, "openai_compatible", OTHER_KEY);
    await createGame(test, "solo", 500);
    return test;
  }

  it.each(["https://evil.example", "http://localhost:8080", "http://127.0.0.1:3001", "null"])(
    "refuses every route that changes or sends anything to a page of the origin %s",
    async (origin) => {
      const test = await configured();
      const before = await settings(test);
      const secrets = readFileSync(test.secretsPath, "utf8");

      for (const [method, url, body] of CHANGES) {
        const response = await test.rest(method, url, { body, headers: { origin } });

        expect(response.status, `${method} ${url}`).toBe(403);
        expect(response.body).toEqual({ error: "forbidden_origin", message: expect.any(String) });
      }

      expect(await settings(test)).toEqual(before);
      expect(readFileSync(test.secretsPath, "utf8")).toBe(secrets);
      expect(test.aiRequests).toEqual([]);
      expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()?.n)).toBe(1);
    },
  );

  it("accepts them from the interface", async () => {
    const test = await configured();

    for (const [method, url, body] of CHANGES) {
      const response = await test.rest(method, url, { body, headers: { origin: INTERFACE } });

      expect(response.status, `${method} ${url}`).toBe(200);
    }
  });

  it("refuses every route, reading included, when the request is addressed to a foreign host name (DNS rebinding)", async () => {
    const test = await configured();

    const everything: Call[] = [...CHANGES, ["GET", "/api/settings", undefined]];
    for (const [method, url, body] of everything) {
      const response = await test.rest(method, url, { body, headers: { host: "evil.example:3001" } });

      expect(response.status, `${method} ${url}`).toBe(403);
      expect(response.body).toEqual({ error: "forbidden_host", message: expect.any(String) });
    }
    expect(test.aiRequests).toEqual([]);
  });

  it("lets a foreign page send a read it can never see the answer of: no CORS header, and no key in the answer anyway", async () => {
    const test = await configured();
    const headers = { origin: "https://evil.example", "access-control-request-method": "PATCH" };

    const read = await test.rest("GET", "/api/settings", { headers });
    const preflights = [await test.rest("OPTIONS", "/api/settings", { headers }), await test.rest("OPTIONS", "/api/settings/ai/anthropic/key", { headers })];

    expect(read.status).toBe(200);
    expect(read.raw).not.toContain("SENTINEL");
    for (const preflight of preflights) expect(preflight.status).toBe(404);
    for (const response of [read, ...preflights]) {
      expect(Object.keys(response.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
    }
  });

  it.each([
    ["text/plain, which a cross-site form can send", "text/plain"],
    ["a form", "application/x-www-form-urlencoded"],
    ["nothing", undefined],
  ])("requires a JSON content type on PATCH, PUT and POST: refuses %s", async (_label, contentType) => {
    const test = await configured();
    const before = await settings(test);
    const headers: Record<string, string> = contentType === undefined ? {} : { "content-type": contentType };

    for (const [method, url, body] of CHANGES.filter(([changing]) => changing !== "DELETE")) {
      const response = await test.rest(method, url, { body: JSON.stringify(body), headers });

      expect(response.status, `${method} ${url}`).toBe(415);
      expect(response.body).toEqual({ error: "unsupported_media_type", message: expect.any(String) });
    }
    expect(await settings(test)).toEqual(before);
    expect(test.aiRequests).toEqual([]);
  });

  /** An analysis that is a valid one: what a provider would have to answer for its text to be kept. */
  const ANALYSIS = {
    headline: "Une partie sans histoire.",
    summary: "Tu as arrêté la partie avant son premier jour.",
    comparison: "Rien à comparer.",
    strengths: [],
    mistakes: [],
    botLessons: [],
    nextSteps: ["Rejoue une partie jusqu'au bout."],
  };

  /**
   * A provider that sends back the key it received in everything it answers: the body of a refusal,
   * the names of its models, and, where `analysis` says so, the name of the model that wrote an
   * analysis or the text of that analysis.
   */
  function echoing(analysis: "model" | "content" = "model"): AiResponder {
    return (request) => {
      const bearer = request.headers.authorization ?? "none";
      const key = bearer.replace(/^Bearer /, "");
      if (request.url.includes("refuse")) return jsonResponse({ error: { message: `Incorrect API key provided: ${bearer}` } }, 401);
      if (request.method === "POST") {
        return analysis === "model"
          ? analysisResponse(request, ANALYSIS, `model-${key}`)
          : analysisResponse(request, { ...ANALYSIS, nextSteps: [`Garde ta clé pour toi : ${key}`] }, "big-model");
      }
      const model = (id: string) => ({ id, owner: bearer, type: "model", display_name: bearer, created_at: "2026-01-01T00:00:00Z", capabilities: null });
      return jsonResponse({ data: [model("big-model"), model(key), model(`preview-${key}`), model(bearer)], has_more: false, first_id: null, last_id: null, echo: bearer });
    };
  }

  it("never sends a key back, in any answer of any route, nor writes one in its log", async () => {
    const test = await startApp({ captureLogs: true, env: { ANTHROPIC_API_KEY: ENV_KEY }, ai: echoing() });
    const json = { "content-type": "application/json" };

    await test.rest("GET", "/api/settings");
    // Refused while the AI is off: the key of the environment goes nowhere.
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "anthropic" } });
    await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true } } });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "anthropic" } });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY } });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: SHORT_KEY } });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "anthropic" } });
    await test.rest("PATCH", "/api/settings", { body: { ai: { enabled: true, provider: "openai_compatible", openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } } });
    await test.rest("PUT", "/api/settings/ai/openai_compatible/key", { body: { key: OTHER_KEY } });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } });
    await test.rest("PATCH", "/api/settings", { body: { ai: { openaiCompatible: { baseUrl: "https://api.example.com/refuse" } } } });
    await test.rest("PUT", "/api/settings/ai/openai_compatible/key", { body: { key: OTHER_KEY } });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: "openai_compatible" } });
    // Requests the server refuses, each with a key in it.
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: `${KEY} with a space` } });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: `{"key": "${KEY}"`, headers: json });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY, padding: "x".repeat(20_000) } });
    await test.rest("PUT", "/api/settings/ai/somebody_else/key", { body: { key: KEY } });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: { key: KEY }, headers: { origin: "https://evil.example" } });
    await test.rest("PUT", "/api/settings/ai/anthropic/key", { body: JSON.stringify({ key: KEY }), headers: { "content-type": "text/plain" } });
    await test.rest("PATCH", "/api/settings", { body: { ai: { openaiCompatible: { baseUrl: `https://user:${KEY}@api.example.com/v1` } } } });
    await test.rest("PATCH", "/api/settings", { body: { ai: { anthropic: { model: 42, key: KEY } } } });
    await test.rest("POST", "/api/settings/ai/test", { body: { provider: KEY } });
    await test.rest("POST", "/api/settings/reset", { body: { confirm: KEY } });
    await test.rest("POST", "/api/settings/reset", { body: { confirm: "EFFACER" } });
    await test.rest("DELETE", "/api/settings/ai/openai_compatible/key");
    await test.rest("DELETE", "/api/settings/ai/anthropic/key");
    await test.rest("GET", "/api/settings");

    // The keys were really in use: the made-up provider received each of them.
    const received = test.aiRequests.map((request) => request.headers.authorization);
    expect(received).toEqual([`Bearer ${ENV_KEY}`, `Bearer ${SHORT_KEY}`, `Bearer ${OTHER_KEY}`, `Bearer ${OTHER_KEY}`]);
    // The lists of models were answered, without the names that were the key.
    const lists = test.outbound.filter(({ url, raw }) => url === "/api/settings/ai/test" && raw.includes('"ok":true'));
    expect(lists.map(({ raw }) => JSON.parse(raw) as AiTestResponse)).toEqual([
      { ok: true, models: ["big-model"] },
      { ok: true, models: ["big-model"] },
      { ok: true, models: ["big-model"] },
    ]);

    expect(test.outbound).toHaveLength(27);
    for (const { url, raw } of test.outbound) expect(raw, url).not.toContain("SENTINEL");
    // Every request was logged, at the most verbose level, and none of the lines holds a key.
    expect(test.logs.length).toBeGreaterThanOrEqual(50);
    for (const line of test.logs) expect(line).not.toContain("SENTINEL");
  });

  it.each([
    ["the Claude API sends it back as the name of the model that answered", "anthropic", "model"],
    ["the Claude API sends it back in the text of the analysis", "anthropic", "content"],
    ["an OpenAI-compatible service sends it back as the name of the model that answered", "openai_compatible", "model"],
    ["an OpenAI-compatible service sends it back in the text of the analysis", "openai_compatible", "content"],
  ] as const)("keeps a key out of the browser, the log and the database when %s", async (_label, provider, where) => {
    const test = await startApp({ captureLogs: true, ai: echoing(where) });
    await patch(test, { ai: { enabled: true, trigger: "auto", provider, openaiCompatible: { baseUrl: "https://api.example.com/v1", model: "big-model" } } });
    await putKey(test, "anthropic", KEY);
    await putKey(test, "openai_compatible", OTHER_KEY);

    // The end of a game asks for its analysis: the answer quotes the key.
    const sessionId = await createGame(test, "solo", 500);
    await finishGame(test, sessionId);
    let debrief: DebriefResponse | undefined;
    for (let turn = 0; turn < 500 && debrief?.ai.state !== "failed"; turn++) {
      await new Promise((resolve) => setImmediate(resolve));
      debrief = (await test.rest("GET", `/api/sessions/${sessionId}/debrief`)).body as DebriefResponse;
    }

    // The provider did get the key, and its answer was thrown away whole: the rules' text stays.
    expect(test.aiRequests.at(-1)?.headers.authorization).toBe(`Bearer ${provider === "anthropic" ? KEY : OTHER_KEY}`);
    expect(test.aiRequests.at(-1)?.method).toBe("POST");
    expect(debrief).toMatchObject({ source: "rules", ai: { state: "failed", provider, failure: "invalid_answer" } });
    await test.rest("GET", `/api/sessions/${sessionId}/result`);
    await test.rest("GET", "/api/sessions");
    await test.rest("GET", "/api/settings");

    for (const { url, raw } of test.outbound) expect(raw, url).not.toContain("SENTINEL");
    for (const line of test.logs) expect(line).not.toContain("SENTINEL");
    expect(test.db.prepare("SELECT state, model, content_json FROM debriefs").all()).toEqual([{ state: "failed", model: provider === "anthropic" ? DEFAULT_ANTHROPIC_MODEL : "big-model", content_json: null }]);
    // Nothing of a key is in the database, nor in the files SQLite keeps beside it.
    await test.stop();
    const dir = path.dirname(test.dbPath);
    for (const file of readdirSync(dir).filter((name) => name !== "secrets.json")) {
      expect(readFileSync(path.join(dir, file)).includes("SENTINEL"), file).toBe(false);
    }
  });
});
