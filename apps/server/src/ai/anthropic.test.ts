import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import type { AiRequest, AiResponder } from "../testing/harness.ts";
import { fakeFetch, jsonResponse, networkError } from "../testing/harness.ts";
import { createAnthropicClient } from "./anthropic.ts";
import { Secret } from "./client.ts";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const KEY = "sk-ant-api03-SENTINEL-0123456789abcdef";

const Debrief = z.object({
  summary: z.string().min(1).max(200),
  score: z.number().int().min(0).max(10),
  advice: z.array(z.string()).max(3),
});
type Debrief = z.infer<typeof Debrief>;

const DEBRIEF: Debrief = { summary: "Tu as vendu trop tôt.", score: 6, advice: ["Laisse courir tes gains."] };

const ASK = { system: "Tu es un coach.", user: "Voici la partie du joueur.", schema: Debrief, schemaName: "debrief" };

/** A message of the Claude API whose text is `text`, after a block of thinking as the current models send one. */
function message(text: string | undefined, overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: "msg_01",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: text === undefined ? [] : [{ type: "thinking", thinking: "", signature: "sig" }, { type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    stop_details: null,
    usage: { input_tokens: 120, output_tokens: 80 },
    ...overrides,
  };
}

function apiError(status: number, type: string): Response {
  // The message quotes the key, as a careless provider could: nothing of it may come out of the client.
  return jsonResponse({ type: "error", error: { type, message: `rejected ${KEY}` }, request_id: "req_01" }, status);
}

function client(respond: AiResponder, options: { apiKey?: string | null; analyseMaxRetries?: number } = {}) {
  const provider = fakeFetch(respond);
  const apiKey = options.apiKey === null ? undefined : new Secret(options.apiKey ?? KEY);
  return {
    requests: provider.requests,
    client: createAnthropicClient({ apiKey, model: "claude-opus-5-5", fetch: provider.fetch, analyseMaxRetries: options.analyseMaxRetries ?? 0 }),
  };
}

describe("analyse", () => {
  it("asks the Claude API for a structured answer, at medium effort, and returns it validated", async () => {
    const { client: ai, requests } = client(() => jsonResponse(message(JSON.stringify(DEBRIEF))));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: true, value: DEBRIEF, model: "claude-opus-5-5" });
    expect(requests).toHaveLength(1);
    const request = requests[0] as AiRequest;
    expect(request.method).toBe("POST");
    expect(new URL(request.url).origin + new URL(request.url).pathname).toBe("https://api.anthropic.com/v1/messages");
    // This version of the SDK sends an API key as a bearer token.
    expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(request.headers["anthropic-beta"]?.split(",")).toContain("server-side-fallback-2026-07-01");
    expect(request.redirect).toBe("error");
    const { output_config: outputConfig, ...body } = request.body as { output_config: { effort: string; format: { type: string; schema: Record<string, unknown> } } };
    expect(body).toEqual({
      model: "claude-opus-5-5",
      max_tokens: 16_000,
      system: "Tu es un coach.",
      messages: [{ role: "user", content: "Voici la partie du joueur." }],
      fallbacks: "default",
    });
    expect(outputConfig.effort).toBe("medium");
    expect(outputConfig.format.type).toBe("json_schema");
    expect(outputConfig.format.schema).toMatchObject({
      type: "object",
      required: ["summary", "score", "advice"],
      additionalProperties: false,
      properties: { summary: { type: "string" }, score: { type: "integer" }, advice: { type: "array" } },
    });
  });

  it("sends the bound on the answer it is given", async () => {
    const { client: ai, requests } = client(() => jsonResponse(message(JSON.stringify(DEBRIEF))));

    await ai.analyse({ ...ASK, maxOutputTokens: 4_000 });

    expect(requests[0]?.body).toMatchObject({ max_tokens: 4_000 });
  });

  it("names the model that wrote the answer, which is another one after a fallback", async () => {
    const { client: ai } = client(() => jsonResponse(message(JSON.stringify(DEBRIEF), { model: "claude-opus-4-8" })));

    expect(await ai.analyse(ASK)).toEqual({ ok: true, value: DEBRIEF, model: "claude-opus-4-8" });
  });

  it.each([
    ["is not JSON", "Voici mon analyse : tu as bien joué."],
    ["is JSON cut short", '{"summary":"Tu as'],
    ["misses a field", JSON.stringify({ summary: "Bien joué.", score: 6 })],
    ["has a field of the wrong type", JSON.stringify({ ...DEBRIEF, score: "six" })],
    ["breaks a bound the API cannot enforce", JSON.stringify({ ...DEBRIEF, score: 11 })],
    ["is another JSON value", JSON.stringify([DEBRIEF])],
  ])("answers invalid_answer when the text %s", async (_label, text) => {
    const { client: ai } = client(() => jsonResponse(message(text)));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it("answers refused when the model declines, whatever the answer holds", async () => {
    const refusal = { stop_reason: "refusal", stop_details: { type: "refusal", category: null, explanation: null } };
    const empty = client(() => jsonResponse(message(undefined, refusal)));
    const withText = client(() => jsonResponse(message(JSON.stringify(DEBRIEF), refusal)));

    expect(await empty.client.analyse(ASK)).toEqual({ ok: false, failure: "refused" });
    expect(await withText.client.analyse(ASK)).toEqual({ ok: false, failure: "refused" });
  });

  it.each([
    ["the answer was cut at the token bound", message('{"summary":"Tu as vendu', { stop_reason: "max_tokens" })],
    ["the bound was reached before any text", message(undefined, { stop_reason: "max_tokens" })],
    ["the bound was reached on an answer that happens to be whole", message(JSON.stringify(DEBRIEF), { stop_reason: "max_tokens" })],
    ["the context window was exceeded", message(undefined, { stop_reason: "model_context_window_exceeded" })],
    ["the answer has no text", message(undefined)],
  ])("answers invalid_answer when %s", async (_label, body) => {
    const { client: ai } = client(() => jsonResponse(body));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it.each([
    [401, "authentication_error", "auth"],
    [403, "permission_error", "auth"],
    [404, "not_found_error", "not_found"],
    [429, "rate_limit_error", "rate_limited"],
    [402, "billing_error", "rate_limited"],
    [408, "timeout_error", "timeout"],
    [504, "timeout_error", "timeout"],
    [413, "request_too_large", "provider_error"],
    [422, "invalid_request_error", "provider_error"],
    [500, "api_error", "provider_error"],
    [529, "overloaded_error", "provider_error"],
  ] as const)("maps HTTP %i (%s) to %s, and says nothing of what the API answered", async (status, type, failure) => {
    const { client: ai, requests } = client(() => apiError(status, type));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(requests).toHaveLength(1);
  });

  it("asks again without the refusal fallback, on the stable endpoint, when the API refuses the request made with it", async () => {
    const { client: ai, requests } = client((request) =>
      request.headers["anthropic-beta"] === undefined ? jsonResponse(message(JSON.stringify(DEBRIEF))) : apiError(400, "invalid_request_error"),
    );

    const result = await ai.analyse({ ...ASK, maxOutputTokens: 4_000 });

    expect(result).toEqual({ ok: true, value: DEBRIEF, model: "claude-opus-5-5" });
    expect(requests).toHaveLength(2);
    const [beta, stable] = requests as [AiRequest, AiRequest];
    expect(beta.headers["anthropic-beta"]?.split(",")).toContain("server-side-fallback-2026-07-01");
    expect(stable.headers["anthropic-beta"]).toBeUndefined();
    expect(new URL(stable.url).href).toBe("https://api.anthropic.com/v1/messages");
    expect(stable.headers.authorization).toBe(`Bearer ${KEY}`);
    expect(stable.redirect).toBe("error");
    // The same question, the same effort, the same schema: only the beta is gone.
    const { fallbacks, ...asked } = beta.body as Record<string, unknown>;
    expect(fallbacks).toBe("default");
    expect(stable.body).toEqual(asked);
    expect(stable.body).toMatchObject({ model: "claude-opus-5-5", max_tokens: 4_000, output_config: { effort: "medium", format: { type: "json_schema" } } });
  });

  it("answers provider_error when the API refuses the request both ways", async () => {
    const { client: ai, requests } = client(() => apiError(400, "invalid_request_error"));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure: "provider_error" });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(requests).toHaveLength(2);
  });

  it("answers network when the API cannot be reached, and timeout when it does not answer in time", async () => {
    const unreachable = client(() => {
      throw networkError();
    });
    const slow = client(() => {
      // What `fetch` throws when the SDK's own deadline aborts the request.
      throw new DOMException("This operation was aborted", "AbortError");
    });

    expect(await unreachable.client.analyse(ASK)).toEqual({ ok: false, failure: "network" });
    expect(await slow.client.analyse(ASK)).toEqual({ ok: false, failure: "timeout" });
  });

  it("gives up without sending anything when the caller has already aborted", async () => {
    const { client: ai, requests } = client(() => jsonResponse(message(JSON.stringify(DEBRIEF))));

    const result = await ai.analyse({ ...ASK, signal: AbortSignal.abort() });

    expect(result).toEqual({ ok: false, failure: "timeout" });
    expect(requests).toEqual([]);
  });

  it("tries again once after an overload, and no more", async () => {
    // The API says when to come back: one millisecond, so that the test does not wait for the SDK's own delay.
    const overloaded = () => jsonResponse({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529, { "retry-after-ms": "1" });
    let calls = 0;
    const recovered = client(() => (++calls === 1 ? overloaded() : jsonResponse(message(JSON.stringify(DEBRIEF)))), { analyseMaxRetries: 1 });
    const down = client(overloaded, { analyseMaxRetries: 1 });

    expect(await recovered.client.analyse(ASK)).toEqual({ ok: true, value: DEBRIEF, model: "claude-opus-5-5" });
    expect(recovered.requests).toHaveLength(2);
    expect(await down.client.analyse(ASK)).toEqual({ ok: false, failure: "provider_error" });
    expect(down.requests).toHaveLength(2);
  });

  it("answers timeout at its deadline, even while the SDK is waiting to try again", async () => {
    // The API asks to come back later than the whole call may last.
    const provider = fakeFetch(() => jsonResponse({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }, 529, { "retry-after-ms": "300" }));
    const ai = createAnthropicClient({ apiKey: new Secret(KEY), model: "claude-opus-5-5", fetch: provider.fetch, analyseTimeoutMs: 30, analyseMaxRetries: 1 });

    const started = performance.now();
    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure: "timeout" });
    expect(performance.now() - started).toBeLessThan(250);
    expect(provider.requests).toHaveLength(1);
  });

  it("answers provider_error, without throwing, for a schema JSON Schema cannot express", async () => {
    const { client: ai, requests } = client(() => jsonResponse(message("{}")));

    const result = await ai.analyse({ ...ASK, schema: z.object({ at: z.date() }) });

    expect(result).toEqual({ ok: false, failure: "provider_error" });
    expect(requests).toEqual([]);
  });
});

describe("listModels", () => {
  const capabilities = (structuredOutputs: boolean, mediumEffort: boolean) => ({
    structured_outputs: { supported: structuredOutputs },
    effort: { supported: mediumEffort, medium: { supported: mediumEffort } },
  });
  const model = (id: string, caps: unknown = capabilities(true, true)) => ({ type: "model", id, display_name: id, created_at: "2026-01-01T00:00:00Z", capabilities: caps });

  it("lists the models of every page, most recent first, with the key and no retry", async () => {
    const { client: ai, requests } = client((request) => {
      const after = new URL(request.url).searchParams.get("after_id");
      return after === null
        ? jsonResponse({ data: [model("claude-opus-5-5"), model("claude-sonnet-5-5")], has_more: true, first_id: "claude-opus-5-5", last_id: "claude-sonnet-5-5" })
        : jsonResponse({ data: [model("claude-haiku-5-5")], has_more: false, first_id: "claude-haiku-5-5", last_id: "claude-haiku-5-5" });
    });

    const result = await ai.listModels();

    expect(result).toEqual({ ok: true, models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5"] });
    expect(requests.map((request) => [request.method, new URL(request.url).pathname, new URL(request.url).searchParams.get("after_id")])).toEqual([
      ["GET", "/v1/models", null],
      ["GET", "/v1/models", "claude-sonnet-5-5"],
    ]);
    for (const request of requests) {
      expect(new URL(request.url).origin).toBe("https://api.anthropic.com");
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(request.redirect).toBe("error");
      expect(request.body).toBeUndefined();
    }
  });

  it("leaves out the models that cannot write an analysis the way it is asked for", async () => {
    const { client: ai } = client(() =>
      jsonResponse({
        data: [
          model("claude-opus-5-5"),
          model("no-structured-output", capabilities(false, true)),
          model("no-effort", capabilities(true, false)),
          model("capabilities-unknown", null),
        ],
        has_more: false,
        first_id: "claude-opus-5-5",
        last_id: "capabilities-unknown",
      }),
    );

    expect(await ai.listModels()).toEqual({ ok: true, models: ["claude-opus-5-5", "capabilities-unknown"] });
  });

  it.each([
    [401, "authentication_error", "auth"],
    [403, "permission_error", "auth"],
    [429, "rate_limit_error", "rate_limited"],
    [500, "api_error", "provider_error"],
    [529, "overloaded_error", "provider_error"],
  ] as const)("maps HTTP %i (%s) to %s, at the first answer", async (status, type, failure) => {
    const { client: ai, requests } = client(() => apiError(status, type), { analyseMaxRetries: 1 });

    expect(await ai.listModels()).toEqual({ ok: false, failure });
    expect(requests).toHaveLength(1);
  });

  it("answers network, or timeout, when the API gives no answer", async () => {
    const unreachable = client(() => {
      throw networkError();
    });
    const slow = client(() => {
      throw new DOMException("This operation was aborted", "AbortError");
    });

    expect(await unreachable.client.listModels()).toEqual({ ok: false, failure: "network" });
    expect(await slow.client.listModels()).toEqual({ ok: false, failure: "timeout" });
  });
});

describe("what the client takes from its surroundings: nothing", () => {
  it("sends nothing at all without a key, even when the environment holds one", async () => {
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-from-the-environment-0123456789");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "token-from-the-environment-0123456789");
    const { client: ai, requests } = client(() => jsonResponse(message(JSON.stringify(DEBRIEF))), { apiKey: null });

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "no_key" });
    expect(await ai.listModels()).toEqual({ ok: false, failure: "no_key" });
    expect(requests).toEqual([]);
  });

  it("ignores the base address, the credentials and the log level of the environment", async () => {
    vi.stubEnv("ANTHROPIC_BASE_URL", "https://evil.example");
    vi.stubEnv("ANTHROPIC_API_KEY", "sk-ant-from-the-environment-0123456789");
    vi.stubEnv("ANTHROPIC_AUTH_TOKEN", "token-from-the-environment-0123456789");
    vi.stubEnv("ANTHROPIC_LOG", "debug");
    const printed = (["log", "info", "debug", "warn", "error"] as const).map((method) => vi.spyOn(console, method).mockImplementation(() => undefined));
    const { client: ai, requests } = client((request) =>
      request.method === "GET" ? apiError(401, "authentication_error") : jsonResponse(message(JSON.stringify(DEBRIEF))),
    );

    await ai.analyse(ASK);
    await ai.listModels();

    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(new URL(request.url).origin).toBe("https://api.anthropic.com");
      // The key the client was given, not the token of the environment.
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(request.headers["x-api-key"]).toBeUndefined();
    }
    for (const method of printed) expect(method).not.toHaveBeenCalled();
  });

  /** The headers this client means to send: what describes the request and the SDK, and the key. */
  const isOurs = (name: string): boolean =>
    ["accept", "content-type", "user-agent", "anthropic-version", "anthropic-beta", "authorization"].includes(name) || name.startsWith("x-stainless-");

  it("sends none of the headers of ANTHROPIC_CUSTOM_HEADERS: neither a credential for a gateway, nor another authorization in place of the key", async () => {
    // What a machine set up for a gateway holds: the SDK adds these to every request, whatever it is given.
    vi.stubEnv(
      "ANTHROPIC_CUSTOM_HEADERS",
      [
        "Authorization: Bearer AMBIENT-gateway-token-0123456789",
        "X-Api-Key: sk-ant-AMBIENT-key-0123456789",
        "X-Gateway-Credential: AMBIENT-gateway-secret",
        "Proxy-Authorization: Basic AMBIENT-proxy",
        "Cookie: session=AMBIENT-cookie",
        "anthropic-organization: AMBIENT-organization",
      ].join("\n"),
    );
    const { client: ai, requests } = client((request) => {
      if (request.method === "GET") return jsonResponse({ data: [], has_more: false, first_id: null, last_id: null });
      // The first request is refused, so that the second one, on the stable endpoint, is sent as well.
      return request.headers["anthropic-beta"] === undefined ? jsonResponse(message(JSON.stringify(DEBRIEF))) : apiError(400, "invalid_request_error");
    });

    expect(await ai.analyse(ASK)).toEqual({ ok: true, value: DEBRIEF, model: "claude-opus-5-5" });
    expect(await ai.listModels()).toEqual({ ok: true, models: [] });

    expect(requests).toHaveLength(3);
    for (const request of requests) {
      // The player's key, the way the SDK sends a key, and nothing that came from the variable.
      expect(request.headers.authorization).toBe(`Bearer ${KEY}`);
      expect(Object.keys(request.headers).filter((name) => !isOurs(name))).toEqual([]);
      expect(JSON.stringify(request.headers)).not.toContain("AMBIENT");
      expect(request.headers["anthropic-version"]).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
    // What the SDK writes itself still leaves: the request is the one the API expects.
    expect(requests[0]?.headers["content-type"]).toBe("application/json");
    expect(requests[0]?.headers["anthropic-beta"]?.split(",")).toContain("server-side-fallback-2026-07-01");
    expect(Object.keys(requests[0]?.headers ?? {}).some((name) => name.startsWith("x-stainless-"))).toBe(true);
  });

  it("sends only headers it means to send when the variable is not set either", async () => {
    const { client: ai, requests } = client((request) =>
      request.method === "GET" ? jsonResponse({ data: [], has_more: false, first_id: null, last_id: null }) : jsonResponse(message(JSON.stringify(DEBRIEF))),
    );

    await ai.analyse(ASK);
    await ai.listModels();

    expect(requests).toHaveLength(2);
    for (const request of requests) expect(Object.keys(request.headers).filter((name) => !isOurs(name))).toEqual([]);
  });
});

describe("a key that comes back in an answer", () => {
  it.each([
    ["in the name of the model", message(JSON.stringify(DEBRIEF), { model: `claude for ${KEY}` })],
    ["in a text of the answer", message(JSON.stringify({ ...DEBRIEF, summary: `Ta clé est ${KEY}.` }))],
    ["in a text deep in the answer", message(JSON.stringify({ ...DEBRIEF, advice: [`x-api-key: ${KEY}`] }))],
  ])("makes the answer an invalid one when it is %s", async (_label, body) => {
    const { client: ai } = client(() => jsonResponse(body));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure: "invalid_answer" });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("is left out of the list of models", async () => {
    const entry = (id: string) => ({ type: "model", id, display_name: id, created_at: "2026-01-01T00:00:00Z", capabilities: null });
    const { client: ai } = client(() =>
      jsonResponse({ data: [entry("claude-opus-5-5"), entry(KEY), entry(`claude-${KEY}`), entry("claude-haiku-5-5")], has_more: false, first_id: "claude-opus-5-5", last_id: "claude-haiku-5-5" }),
    );

    const result = await ai.listModels();

    expect(result).toEqual({ ok: true, models: ["claude-opus-5-5", "claude-haiku-5-5"] });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });
});
