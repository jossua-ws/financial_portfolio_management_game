/**
 * Any service that speaks the OpenAI chat completions format, at a base address the player gives:
 * OpenAI, Mistral, a model running on this machine... Plain `fetch`, two calls:
 * `POST {base}/chat/completions` and `GET {base}/models`.
 *
 * The address is the player's, so nothing it answers is trusted: a redirect is an error (the key is
 * never carried to another address), every call has a deadline, an answer is read up to a size and no
 * further, and only what the schema allows leaves this module. Nothing is logged, and the body of an
 * error is not even read.
 */
import type { AiFailure } from "@portfolio-game/protocol";
import { z } from "zod";
import { parseBaseUrl } from "./baseUrl.ts";
import type { AiClient, AnalyseRequest, AnalyseResult, ModelListResult, Secret } from "./client.ts";
import { ANALYSE_DEADLINE_MS, deadline, failed, isAbort, LIST_MODELS_DEADLINE_MS, MAX_LISTED_MODELS, settledBy } from "./client.ts";

/** An analysis is a few kilobytes of JSON, even with the reasoning some services add to it. */
const MAX_COMPLETION_BYTES = 1024 * 1024;
/** Some services list hundreds of models, with a description of each. */
const MAX_MODEL_LIST_BYTES = 4 * 1024 * 1024;

/** The longest model name kept, as in the settings. */
const MAX_MODEL_NAME_LENGTH = 128;

export interface OpenAiCompatibleClientOptions {
  /** As `parseBaseUrl` returns it. Anything else is refused: the client throws when it is built. */
  baseUrl: string;
  /** Optional: a local service needs none. No `Authorization` header is sent without one. */
  apiKey: Secret | undefined;
  /** Null until the player has chosen one: `analyse` then answers "not_found" and nothing is sent. */
  model: string | null;
  fetch: typeof fetch;
  /** Defaults to ANALYSE_DEADLINE_MS, for the whole analysis, its second attempt included. */
  analyseTimeoutMs?: number;
  /** Defaults to LIST_MODELS_DEADLINE_MS. */
  listModelsTimeoutMs?: number;
  maxCompletionBytes?: number;
  maxModelListBytes?: number;
}

/** What is read of a chat completion. Everything else in the answer is ignored. */
const ChatCompletion = z.object({
  model: z.string().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        message: z.object({ content: z.string().nullish(), refusal: z.string().nullish() }),
      }),
    )
    .min(1),
});

const ModelEntries = z.array(z.object({ id: z.string() }));
/** `{ data: [{ id }] }` as OpenAI answers; a few services answer with the bare array. */
const ModelList = z.union([z.object({ data: ModelEntries }).transform((list) => list.data), ModelEntries]);

type ResponseFormat =
  | { type: "json_schema"; json_schema: { name: string; strict: true; schema: unknown } }
  | { type: "json_object" };

/** A body read to its end, or `too_large` when it is bigger than allowed. */
type Body = { text: string } | "too_large";

/** An answer with a success status and its body, the status of a refusal, or why there was no answer at all. */
type Exchange = { status: number; body?: Body } | { failure: AiFailure };

function failureOfStatus(status: number): AiFailure {
  if (status === 401 || status === 403) return "auth";
  if (status === 404) return "not_found";
  // A payment problem is told like a quota: nothing more will be answered until the account is topped up.
  if (status === 429 || status === 402) return "rate_limited";
  if (status === 408 || status === 504) return "timeout";
  return "provider_error";
}

/**
 * Why `fetch`, or the reading of a body, threw: the deadline passed or the caller gave up, which is
 * told the same way, or the service could not be reached. The error is not looked into further: it
 * can quote the address.
 */
function failureOfThrown(error: unknown): AiFailure {
  return isAbort(error) ? "timeout" : "network";
}

async function readBody(response: Response, maxBytes: number): Promise<Body> {
  // An honest service says how much it sends; the count below holds for the others.
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel().catch(() => undefined);
    return "too_large";
  }
  if (!response.body) return { text: "" };
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0;
  let text = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > maxBytes) {
      await reader.cancel().catch(() => undefined);
      return "too_large";
    }
    text += decoder.decode(value, { stream: true });
  }
  return { text: text + decoder.decode() };
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The name the format requires: letters, digits, "_" and "-", 64 at most. */
function formatName(schemaName: string): string {
  return schemaName.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 64) || "answer";
}

/** The JSON Schema of the answer, without the `$schema` line that strict validators do not expect. */
function jsonSchemaOf(schema: z.ZodType): Record<string, unknown> {
  const { $schema: _dialect, ...jsonSchema } = z.toJSONSchema(schema);
  return jsonSchema;
}

/** The instructions of the second attempt: plain JSON mode knows nothing of the schema unless told. */
function withSchema(system: string, jsonSchema: unknown): string {
  return `${system}\n\nAnswer with a single JSON object and nothing else. It must be valid against this JSON Schema:\n${JSON.stringify(jsonSchema)}`;
}

export function createOpenAiCompatibleClient(options: OpenAiCompatibleClientOptions): AiClient {
  const { apiKey, model } = options;
  const checked = parseBaseUrl(options.baseUrl);
  if (!checked.ok || checked.baseUrl !== options.baseUrl) throw new Error("The base address of the AI service was not checked before use");
  const baseUrl = checked.baseUrl;
  const analyseTimeoutMs = options.analyseTimeoutMs ?? ANALYSE_DEADLINE_MS;
  const listModelsTimeoutMs = options.listModelsTimeoutMs ?? LIST_MODELS_DEADLINE_MS;
  const maxCompletionBytes = options.maxCompletionBytes ?? MAX_COMPLETION_BYTES;
  const maxModelListBytes = options.maxModelListBytes ?? MAX_MODEL_LIST_BYTES;

  async function exchange(path: string, signal: AbortSignal, maxBytes: number, body?: unknown): Promise<Exchange> {
    // Given up before it starts (the deadline passed, the caller gave up): nothing is sent.
    if (signal.aborted) return { failure: "timeout" };
    const headers: Record<string, string> = { accept: "application/json" };
    if (body !== undefined) headers["content-type"] = "application/json";
    if (apiKey !== undefined) headers.authorization = `Bearer ${apiKey.reveal()}`;
    const answered = async (): Promise<Exchange> => {
      const response = await options.fetch(`${baseUrl}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        // Never followed: the key would travel to an address the player did not give.
        redirect: "error",
        signal,
      });
      if (!response.ok) {
        // The body of an error can quote the request: it is dropped unread.
        await response.body?.cancel().catch(() => undefined);
        return { status: response.status };
      }
      return { status: response.status, body: await readBody(response, maxBytes) };
    };
    try {
      // The signal is given to `fetch`, and the wait is bounded here as well: a `fetch` that does not
      // stop when told to, or a body that never ends, must not hold the call past its deadline.
      return await settledBy(answered(), signal);
    } catch (error) {
      return { failure: signal.aborted ? "timeout" : failureOfThrown(error) };
    }
  }

  async function analyse<T>(model: string, { system, user, schema, schemaName, signal }: AnalyseRequest<T>): Promise<AnalyseResult<T>> {
    const jsonSchema = jsonSchemaOf(schema);
    // One deadline for the whole analysis, its second attempt included.
    const until = deadline(analyseTimeoutMs, signal);
    const complete = (instructions: string, responseFormat: ResponseFormat) =>
      exchange("/chat/completions", until, maxCompletionBytes, {
        model,
        messages: [
          { role: "system", content: instructions },
          { role: "user", content: user },
        ],
        response_format: responseFormat,
      });

    let answer = await complete(system, { type: "json_schema", json_schema: { name: formatName(schemaName), strict: true, schema: jsonSchema } });
    // A service that cannot constrain its output to this schema refuses the request. It is asked
    // again for plain JSON, the schema in its instructions; the answer is validated below either way.
    if ("status" in answer && (answer.status === 400 || answer.status === 422)) {
      answer = await complete(withSchema(system, jsonSchema), { type: "json_object" });
    }

    if ("failure" in answer) return failed(answer.failure);
    if (answer.body === undefined) return failed(failureOfStatus(answer.status));
    if (answer.body === "too_large") return failed("invalid_answer");
    const completion = ChatCompletion.safeParse(parseJson(answer.body.text));
    const choice = completion.data?.choices[0];
    if (!completion.success || !choice) return failed("invalid_answer");
    if (choice.message.refusal || choice.finish_reason === "content_filter") return failed("refused");
    // Cut before its end: what there is of the answer is not the JSON that was asked for.
    if (choice.finish_reason === "length" || !choice.message.content) return failed("invalid_answer");
    const value = schema.safeParse(parseJson(choice.message.content));
    if (!value.success) return failed("invalid_answer");
    const answeredBy = completion.data.model;
    // A service that sends the key back, in the name of its model or in the text it wrote, gives
    // nothing that can be stored or shown: the answer is thrown away whole.
    if (apiKey?.isQuotedIn(answeredBy) || apiKey?.isQuotedIn(value.data)) return failed("invalid_answer");
    return { ok: true, value: value.data, model: answeredBy && answeredBy.length <= MAX_MODEL_NAME_LENGTH ? answeredBy : model };
  }

  return {
    async analyse<T>(request: AnalyseRequest<T>): Promise<AnalyseResult<T>> {
      if (model === null) return failed("not_found");
      try {
        return await analyse(model, request);
      } catch {
        // Only a schema that JSON Schema cannot express, or that cannot validate, ends here: a
        // mistake of the caller, but a client never throws.
        return failed("provider_error");
      }
    },

    async listModels(signal?: AbortSignal): Promise<ModelListResult> {
      const answer = await exchange("/models", deadline(listModelsTimeoutMs, signal), maxModelListBytes);
      if ("failure" in answer) return failed(answer.failure);
      if (answer.body === undefined) return failed(failureOfStatus(answer.status));
      if (answer.body === "too_large") return failed("invalid_answer");
      const list = ModelList.safeParse(parseJson(answer.body.text));
      if (!list.success) return failed("invalid_answer");
      const names = list.data
        .map((entry) => entry.id.trim())
        // A name that holds the key is no name of a model: it never reaches the settings page.
        .filter((id) => id !== "" && id.length <= MAX_MODEL_NAME_LENGTH && !apiKey?.isQuotedIn(id));
      return { ok: true, models: [...new Set(names)].sort().slice(0, MAX_LISTED_MODELS) };
    },
  };
}
