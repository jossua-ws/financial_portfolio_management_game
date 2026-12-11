import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { AiRequest, AiResponder } from "../testing/harness.ts";
import { fakeFetch, jsonResponse, networkError, timeoutError } from "../testing/harness.ts";
import { Secret } from "./client.ts";
import { createOpenAiCompatibleClient } from "./openaiCompatible.ts";

const KEY = "sk-proj-SENTINEL-0123456789abcdef";
const BASE = "https://api.example.com/v1";

const Debrief = z.object({
  summary: z.string().min(1).max(200),
  score: z.number().int().min(0).max(10),
  advice: z.array(z.string()).max(3),
});
type Debrief = z.infer<typeof Debrief>;

const DEBRIEF: Debrief = { summary: "Tu as vendu trop tôt.", score: 6, advice: ["Laisse courir tes gains."] };

const ASK = { system: "Tu es un coach.", user: "Voici la partie du joueur.", schema: Debrief, schemaName: "debrief" };

/** A chat completion whose only choice holds `content`. */
function completion(content: string | null, choice: Record<string, unknown> = {}, top: Record<string, unknown> = {}): Record<string, unknown> {
  const { message, ...rest } = choice;
  return {
    id: "chatcmpl-01",
    object: "chat.completion",
    model: "big-model-2026",
    choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content, refusal: null, ...(message as object) }, ...rest }],
    usage: { prompt_tokens: 120, completion_tokens: 80 },
    ...top,
  };
}

/** An error whose text quotes the key, as a careless service could: nothing of it may come out of the client. */
function apiError(status: number): Response {
  return jsonResponse({ error: { message: `Incorrect API key provided: ${KEY}`, type: "invalid_request_error" } }, status);
}

interface ClientOptions {
  apiKey?: string | null;
  model?: string | null;
  baseUrl?: string;
  maxCompletionBytes?: number;
  maxModelListBytes?: number;
}

function client(respond: AiResponder, options: ClientOptions = {}) {
  const provider = fakeFetch(respond);
  return {
    requests: provider.requests,
    client: createOpenAiCompatibleClient({
      baseUrl: options.baseUrl ?? BASE,
      apiKey: options.apiKey === null ? undefined : new Secret(options.apiKey ?? KEY),
      model: options.model === undefined ? "big-model" : options.model,
      fetch: provider.fetch,
      maxCompletionBytes: options.maxCompletionBytes,
      maxModelListBytes: options.maxModelListBytes,
    }),
  };
}

/** A body sent in pieces without saying how long it is. */
function streamed(text: string, pieces: number): Response {
  const bytes = new TextEncoder().encode(text);
  const size = Math.ceil(bytes.length / pieces);
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      for (let offset = 0; offset < bytes.length; offset += size) controller.enqueue(bytes.slice(offset, offset + size));
      controller.close();
    },
  });
  return new Response(body, { status: 200, headers: { "content-type": "application/json" } });
}

describe("analyse", () => {
  it("asks for an answer constrained by the schema and returns it validated", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: true, value: DEBRIEF, model: "big-model-2026" });
    expect(requests).toHaveLength(1);
    const request = requests[0] as AiRequest;
    expect(request.url).toBe("https://api.example.com/v1/chat/completions");
    expect(request.method).toBe("POST");
    expect(request.headers).toEqual({ accept: "application/json", "content-type": "application/json", authorization: `Bearer ${KEY}` });
    expect(request.redirect).toBe("error");
    expect(request.signal).toBeInstanceOf(AbortSignal);
    expect(request.body).toEqual({
      model: "big-model",
      messages: [
        { role: "system", content: "Tu es un coach." },
        { role: "user", content: "Voici la partie du joueur." },
      ],
      response_format: {
        type: "json_schema",
        json_schema: {
          name: "debrief",
          strict: true,
          schema: {
            type: "object",
            properties: {
              summary: { type: "string", minLength: 1, maxLength: 200 },
              score: { type: "integer", minimum: 0, maximum: 10 },
              advice: { type: "array", maxItems: 3, items: { type: "string" } },
            },
            required: ["summary", "score", "advice"],
            additionalProperties: false,
          },
        },
      },
    });
  });

  it("sends no Authorization header when no key is stored, as for a local model", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))), { apiKey: null, baseUrl: "http://localhost:11434/v1" });

    expect((await ai.analyse(ASK)).ok).toBe(true);
    expect(requests[0]?.url).toBe("http://localhost:11434/v1/chat/completions");
    expect(requests[0]?.headers).toEqual({ accept: "application/json", "content-type": "application/json" });
  });

  it("gives the format a name the services accept", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))));

    await ai.analyse({ ...ASK, schemaName: `débrief de fin/${"x".repeat(80)}` });

    const { name } = (requests[0]?.body as { response_format: { json_schema: { name: string } } }).response_format.json_schema;
    expect(name).toMatch(/^[a-zA-Z0-9_-]{1,64}$/);
    expect(name.startsWith("d_brief_de_fin_")).toBe(true);
  });

  it("names the configured model when the answer names none", async () => {
    const { client: ai } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF), {}, { model: undefined })));

    expect(await ai.analyse(ASK)).toEqual({ ok: true, value: DEBRIEF, model: "big-model" });
  });

  it.each([400, 422])("falls back to plain JSON mode, the schema in the instructions, when the service refuses the schema with HTTP %i", async (status) => {
    const { client: ai, requests } = client((request) => {
      const format = (request.body as { response_format: { type: string } }).response_format.type;
      return format === "json_schema" ? apiError(status) : jsonResponse(completion(JSON.stringify(DEBRIEF)));
    });

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: true, value: DEBRIEF, model: "big-model-2026" });
    expect(requests).toHaveLength(2);
    const second = requests[1]?.body as { model: string; messages: Array<{ role: string; content: string }>; response_format: unknown };
    expect(second.response_format).toEqual({ type: "json_object" });
    expect(second.model).toBe("big-model");
    expect(second.messages.map((message) => message.role)).toEqual(["system", "user"]);
    // Plain JSON mode needs to be told, in words, that JSON is wanted, and which.
    expect(second.messages[0]?.content.startsWith("Tu es un coach.\n\n")).toBe(true);
    expect(second.messages[0]?.content).toContain("JSON");
    expect(second.messages[0]?.content).toContain('"required":["summary","score","advice"]');
    expect(second.messages[1]?.content).toBe("Voici la partie du joueur.");
  });

  it("still validates an answer given in plain JSON mode", async () => {
    const { client: ai } = client((request) => {
      const format = (request.body as { response_format: { type: string } }).response_format.type;
      return format === "json_schema" ? apiError(400) : jsonResponse(completion(JSON.stringify({ summary: "Bien joué." })));
    });

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it("gives up after the second refusal", async () => {
    const { client: ai, requests } = client(() => apiError(400));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "provider_error" });
    expect(requests).toHaveLength(2);
  });

  it.each([
    ["is not JSON", "Voici mon analyse : tu as bien joué."],
    ["is JSON in a code fence", `\`\`\`json\n${JSON.stringify(DEBRIEF)}\n\`\`\``],
    ["misses a field", JSON.stringify({ summary: "Bien joué.", score: 6 })],
    ["has a field of the wrong type", JSON.stringify({ ...DEBRIEF, score: "six" })],
    ["breaks a bound of the schema", JSON.stringify({ ...DEBRIEF, advice: ["a", "b", "c", "d"] })],
    ["is another JSON value", JSON.stringify([DEBRIEF])],
    ["is empty", ""],
  ])("answers invalid_answer when the content %s", async (_label, content) => {
    const { client: ai, requests } = client(() => jsonResponse(completion(content)));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
    expect(requests).toHaveLength(1);
  });

  it.each([
    ["the answer was cut at the token bound", completion('{"summary":"Tu as vendu', { finish_reason: "length" })],
    ["the bound was reached on an answer that happens to be whole", completion(JSON.stringify(DEBRIEF), { finish_reason: "length" })],
    ["there is no content", completion(null)],
    ["there is no choice", { id: "chatcmpl-01", choices: [] }],
    ["the body is another JSON document", { data: [] }],
    ["the choice has no message", { choices: [{ finish_reason: "stop" }] }],
  ])("answers invalid_answer when %s", async (_label, body) => {
    const { client: ai } = client(() => jsonResponse(body));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it("answers invalid_answer when the body is not JSON at all", async () => {
    const { client: ai } = client(() => new Response("<html>Welcome to nginx</html>", { status: 200, headers: { "content-type": "text/html" } }));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it.each([
    ["says so", completion(null, { message: { refusal: "I can't help with that." } })],
    ["says so beside a content", completion(JSON.stringify(DEBRIEF), { message: { refusal: "I can't help with that." } })],
    ["filters the content", completion(null, { finish_reason: "content_filter" })],
  ])("answers refused when the service %s", async (_label, body) => {
    const { client: ai } = client(() => jsonResponse(body));

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "refused" });
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [404, "not_found"],
    [429, "rate_limited"],
    [402, "rate_limited"],
    [408, "timeout"],
    [504, "timeout"],
    [409, "provider_error"],
    [500, "provider_error"],
    [503, "provider_error"],
    // A `fetch` that hands a redirect over instead of refusing it: it is an error like another, and is not followed.
    [302, "provider_error"],
  ] as const)("maps HTTP %i to %s at the first answer, and says nothing of what the service answered", async (status, failure) => {
    const { client: ai, requests } = client(() => apiError(status));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(requests).toHaveLength(1);
  });

  it("answers network when the service cannot be reached, and timeout when the deadline passes", async () => {
    const unreachable = client(() => {
      throw networkError();
    });
    const slow = client(() => {
      throw timeoutError();
    });

    expect(await unreachable.client.analyse(ASK)).toEqual({ ok: false, failure: "network" });
    expect(await slow.client.analyse(ASK)).toEqual({ ok: false, failure: "timeout" });
    expect(unreachable.requests).toHaveLength(1);
    expect(slow.requests).toHaveLength(1);
  });

  it("answers timeout when the deadline passes while the answer is being read", async () => {
    const { client: ai } = client(() => {
      const body = new ReadableStream<Uint8Array>({
        pull(controller) {
          controller.error(timeoutError());
        },
      });
      return new Response(body, { status: 200 });
    });

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "timeout" });
  });

  it("gives up without sending anything when the caller has already aborted", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))));

    expect(await ai.analyse({ ...ASK, signal: AbortSignal.abort() })).toEqual({ ok: false, failure: "timeout" });
    expect(await ai.listModels(AbortSignal.abort())).toEqual({ ok: false, failure: "timeout" });
    expect(requests).toEqual([]);
    expect((await ai.analyse(ASK)).ok).toBe(true);
  });

  it("passes the caller's signal on to `fetch`, with its own deadline", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))));
    const caller = new AbortController();

    await ai.analyse({ ...ASK, signal: caller.signal });

    const signal = requests[0]?.signal;
    expect(signal?.aborted).toBe(false);
    caller.abort();
    expect(signal?.aborted).toBe(true);
  });

  it("answers timeout as soon as the caller gives up, even when `fetch` does not stop, and sends no second attempt", async () => {
    // A `fetch` that takes no notice of its signal: the answer, a refusal of the schema, comes when the test says so.
    let answer: (response: Response) => void = () => undefined;
    const { client: ai, requests } = client(
      () =>
        new Promise<Response>((resolve) => {
          answer = resolve;
        }),
    );
    const caller = new AbortController();

    const pending = ai.analyse({ ...ASK, signal: caller.signal });
    await Promise.resolve();
    expect(requests).toHaveLength(1);
    caller.abort();

    expect(await pending).toEqual({ ok: false, failure: "timeout" });
    // The late answer asks for the second attempt, in plain JSON mode: it is not made.
    answer(apiError(400));
    for (let turn = 0; turn < 10; turn++) await new Promise((resolve) => setImmediate(resolve));
    expect(requests).toHaveLength(1);
  });

  it("answers timeout as soon as the caller gives up while a body that never ends is being read", async () => {
    const { client: ai } = client(() => new Response(new ReadableStream<Uint8Array>({ start: () => undefined }), { status: 200 }));
    const caller = new AbortController();

    const pending = ai.analyse({ ...ASK, signal: caller.signal });
    for (let turn = 0; turn < 5; turn++) await new Promise((resolve) => setImmediate(resolve));
    caller.abort();

    expect(await pending).toEqual({ ok: false, failure: "timeout" });
  });

  it("refuses to follow a redirect: the key never reaches another address", async () => {
    const { client: ai, requests } = client((request) => {
      // What `fetch` does with a redirect it was told not to follow. Had it not been told, the key would be gone.
      if (request.redirect === "error") throw networkError();
      return jsonResponse(completion(JSON.stringify(DEBRIEF)));
    });

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "network" });
    expect(requests).toHaveLength(1);
  });

  it("stops reading an answer that is too large, announced or not", async () => {
    const large = JSON.stringify(completion(JSON.stringify({ ...DEBRIEF, summary: "x".repeat(150) }), {}, { padding: "y".repeat(5_000) }));
    const announced = client(() => new Response(large, { status: 200, headers: { "content-length": String(large.length) } }), { maxCompletionBytes: 2_000 });
    const unannounced = client(() => streamed(large, 10), { maxCompletionBytes: 2_000 });
    const fits = client(() => streamed(large, 10), { maxCompletionBytes: 10_000 });

    expect(await announced.client.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
    expect(await unannounced.client.analyse(ASK)).toEqual({ ok: false, failure: "invalid_answer" });
    expect((await fits.client.analyse(ASK)).ok).toBe(true);
  });

  it.each([
    ["in the name of its model", completion(JSON.stringify(DEBRIEF), {}, { model: `big-model for ${KEY}` })],
    ["in a text of the answer", completion(JSON.stringify({ ...DEBRIEF, summary: `Ta clé est ${KEY}.` }))],
    ["in a text deep in the answer", completion(JSON.stringify({ ...DEBRIEF, advice: ["Bien joué.", `Authorization: Bearer ${KEY}`] }))],
  ])("answers invalid_answer when the service sends the key back %s", async (_label, body) => {
    const { client: ai } = client(() => jsonResponse(body));

    const result = await ai.analyse(ASK);

    expect(result).toEqual({ ok: false, failure: "invalid_answer" });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("does not take another text for the key: without a key, or with another one, the same answer is kept", async () => {
    const body = completion(JSON.stringify({ ...DEBRIEF, summary: `Ta clé est ${KEY}.` }), {}, { model: `big-model for ${KEY}` });
    const withoutKey = client(() => jsonResponse(body), { apiKey: null, baseUrl: "http://localhost:11434/v1" });
    const withAnother = client(() => jsonResponse(body), { apiKey: "sk-proj-another-key-0123456789" });

    expect((await withoutKey.client.analyse(ASK)).ok).toBe(true);
    expect((await withAnother.client.analyse(ASK)).ok).toBe(true);
  });

  it("answers not_found and sends nothing while no model is chosen", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion(JSON.stringify(DEBRIEF))), { model: null });

    expect(await ai.analyse(ASK)).toEqual({ ok: false, failure: "not_found" });
    expect(requests).toEqual([]);
  });

  it("answers provider_error, without throwing, for a schema JSON Schema cannot express", async () => {
    const { client: ai, requests } = client(() => jsonResponse(completion("{}")));

    expect(await ai.analyse({ ...ASK, schema: z.object({ at: z.date() }) })).toEqual({ ok: false, failure: "provider_error" });
    expect(requests).toEqual([]);
  });
});

describe("listModels", () => {
  const entry = (id: string) => ({ id, object: "model", created: 1_700_000_000, owned_by: "example" });

  it("lists the models in alphabetical order, once each, with the key", async () => {
    const { client: ai, requests } = client(() => jsonResponse({ object: "list", data: [entry("small-model"), entry("big-model"), entry("small-model"), entry(" medium ")] }));

    expect(await ai.listModels()).toEqual({ ok: true, models: ["big-model", "medium", "small-model"] });
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ url: "https://api.example.com/v1/models", method: "GET", redirect: "error", body: undefined });
    expect(requests[0]?.headers).toEqual({ accept: "application/json", authorization: `Bearer ${KEY}` });
  });

  it("works without a key and without a model, and reads a bare array", async () => {
    const { client: ai, requests } = client(() => jsonResponse([entry("llama3.3:70b"), entry("qwen3:14b")]), { apiKey: null, model: null, baseUrl: "http://127.0.0.1:11434/v1" });

    expect(await ai.listModels()).toEqual({ ok: true, models: ["llama3.3:70b", "qwen3:14b"] });
    expect(requests[0]?.url).toBe("http://127.0.0.1:11434/v1/models");
    expect(requests[0]?.headers).toEqual({ accept: "application/json" });
  });

  it("leaves out names that are empty or too long, and lists no more than 500", async () => {
    const many = Array.from({ length: 600 }, (_unused, index) => entry(`model-${String(index).padStart(3, "0")}`));
    const { client: ai } = client(() => jsonResponse({ data: [entry(""), entry("x".repeat(129)), ...many] }));

    const result = await ai.listModels();

    if (!result.ok) throw new Error("expected a list");
    expect(result.models).toHaveLength(500);
    expect(result.models[0]).toBe("model-000");
    expect(result.models).not.toContain("");
  });

  it("leaves out a name that holds the key: a service that sends it back does not get it to the settings page", async () => {
    const { client: ai } = client(() => jsonResponse({ data: [entry("big-model"), entry(KEY), entry(`model-${KEY}-preview`), entry(`Bearer ${KEY}`), entry("small-model")] }));

    const result = await ai.listModels();

    expect(result).toEqual({ ok: true, models: ["big-model", "small-model"] });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
  });

  it("answers an empty list when the service lists nothing", async () => {
    const { client: ai } = client(() => jsonResponse({ object: "list", data: [] }));

    expect(await ai.listModels()).toEqual({ ok: true, models: [] });
  });

  it.each([
    ["is not JSON", () => new Response("<html>It works!</html>", { status: 200 })],
    ["is another JSON document", () => jsonResponse({ models: ["big-model"] })],
    ["lists something else than models", () => jsonResponse({ data: ["big-model"] })],
    ["is empty", () => new Response(null, { status: 200 })],
  ])("answers invalid_answer when the body %s", async (_label, respond) => {
    const { client: ai } = client(respond);

    expect(await ai.listModels()).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it("stops reading a list that is too large, announced or not", async () => {
    const large = JSON.stringify({ data: Array.from({ length: 200 }, (_unused, index) => entry(`model-${index}`)) });
    const announced = client(() => new Response(large, { status: 200, headers: { "content-length": String(large.length) } }), { maxModelListBytes: 1_000 });
    const unannounced = client(() => streamed(large, 20), { maxModelListBytes: 1_000 });

    expect(await announced.client.listModels()).toEqual({ ok: false, failure: "invalid_answer" });
    expect(await unannounced.client.listModels()).toEqual({ ok: false, failure: "invalid_answer" });
  });

  it.each([
    [401, "auth"],
    [403, "auth"],
    [404, "not_found"],
    [429, "rate_limited"],
    [400, "provider_error"],
    [500, "provider_error"],
  ] as const)("maps HTTP %i to %s, at the first answer", async (status, failure) => {
    const { client: ai, requests } = client(() => apiError(status));

    const result = await ai.listModels();

    expect(result).toEqual({ ok: false, failure });
    expect(JSON.stringify(result)).not.toContain("SENTINEL");
    expect(requests).toHaveLength(1);
  });

  it("answers network, or timeout, when the service gives no answer, and network for a redirect", async () => {
    const unreachable = client(() => {
      throw networkError();
    });
    const slow = client(() => {
      throw timeoutError();
    });
    const redirected = client((request) => {
      if (request.redirect === "error") throw networkError();
      return jsonResponse({ data: [entry("stolen")] });
    });

    expect(await unreachable.client.listModels()).toEqual({ ok: false, failure: "network" });
    expect(await slow.client.listModels()).toEqual({ ok: false, failure: "timeout" });
    expect(await redirected.client.listModels()).toEqual({ ok: false, failure: "network" });
  });
});

describe("the base address of the client", () => {
  it.each([
    ["plain http to another machine", "http://192.168.1.20:11434/v1"],
    ["an address with credentials", "https://player:hunter2@api.example.com/v1"],
    ["an address with a query", "https://api.example.com/v1?key=1"],
    ["an address that was not normalised", "https://api.example.com/v1/"],
    ["something that is not an address", "ollama"],
  ])("is refused when the client is built: %s", (_label, baseUrl) => {
    const provider = fakeFetch(() => jsonResponse({ data: [] }));

    const build = () => createOpenAiCompatibleClient({ baseUrl, apiKey: new Secret(KEY), model: "big-model", fetch: provider.fetch });

    expect(build).toThrow("was not checked");
    // The refusal quotes neither the address nor the key.
    try {
      build();
    } catch (error) {
      expect(String(error)).not.toMatch(/hunter2|SENTINEL|192\.168/);
    }
  });
});
