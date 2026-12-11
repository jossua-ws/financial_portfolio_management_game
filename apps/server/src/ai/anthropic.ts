/**
 * The Claude API, through the official SDK.
 *
 * The SDK looks for what it is not given in the environment of the process and in the player's home
 * folder: an API key or a token, another base address, a log level that prints requests. Everything
 * it lets a caller give is therefore given here, explicitly: the key of the settings and nothing
 * else, the address of the Claude API, no logging, no tracing. And without a key no SDK client is
 * built at all.
 *
 * One thing it reads whatever it is given: ANTHROPIC_CUSTOM_HEADERS. The headers that variable
 * lists are merged into every request after the SDK's own, the authorization included. On a machine
 * where it holds the credential of a gateway, that credential would leave for the Claude API, and an
 * `Authorization` listed there would replace the player's key while the settings page shows the
 * player's. No option turns this off, so the `fetch` handed to the SDK is wrapped (`onlyOurHeaders`):
 * of the headers of a request, only those this client means to send leave, by name, and the
 * authorization is always the key of the settings.
 */
import Anthropic from "@anthropic-ai/sdk";
import { betaZodOutputFormat } from "@anthropic-ai/sdk/helpers/beta/zod";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import type { AiFailure } from "@portfolio-game/protocol";
import type { AiClient, AnalyseRequest, AnalyseResult, ModelListResult, Secret } from "./client.ts";
import {
  ANALYSE_DEADLINE_MS,
  DEFAULT_MAX_OUTPUT_TOKENS,
  deadline,
  failed,
  isAbort,
  LIST_MODELS_DEADLINE_MS,
  MAX_LISTED_MODELS,
  settledBy,
} from "./client.ts";

/** The only address the key of the settings is ever sent to. ANTHROPIC_BASE_URL is deliberately not read. */
const ANTHROPIC_BASE_URL = "https://api.anthropic.com";

/**
 * Lets the API hand a request its safety classifiers declined to the model Anthropic recommends for
 * that case, inside the same call, instead of answering with a refusal (beta). The answer names the
 * model that wrote it. On a model that has no such fallback the request simply runs as usual.
 */
const REFUSAL_FALLBACK_BETA = "server-side-fallback-2026-07-01";

/**
 * How many times the SDK sends an analysis again after a failure that a second try can cure (a rate
 * limit, an overload, a network error), always within the deadline of the whole call.
 */
const ANALYSE_MAX_RETRIES = 1;

export interface AnthropicClientOptions {
  /** Undefined when no key is known: every call then answers "no_key" and nothing is sent. */
  apiKey: Secret | undefined;
  model: string;
  fetch: typeof fetch;
  /** Defaults to ANALYSE_DEADLINE_MS. */
  analyseTimeoutMs?: number;
  analyseMaxRetries?: number;
  /** Defaults to LIST_MODELS_DEADLINE_MS. */
  listModelsTimeoutMs?: number;
}

/** What the player is told about an error. Its text is never read: it can quote the request. */
function failureOf(error: unknown): AiFailure {
  if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError) return "auth";
  if (error instanceof Anthropic.NotFoundError) return "not_found";
  // A payment problem is told like a quota: nothing more will be answered until the account is topped up.
  if (error instanceof Anthropic.RateLimitError || error instanceof Anthropic.PaymentRequiredError) return "rate_limited";
  if (error instanceof Anthropic.RequestTimeoutError || error instanceof Anthropic.GatewayTimeoutError) return "timeout";
  // Before APIConnectionError, which it extends. An aborted call is told like a call that took too long.
  if (error instanceof Anthropic.APIConnectionTimeoutError || error instanceof Anthropic.APIUserAbortError) return "timeout";
  if (error instanceof Anthropic.APIConnectionError) return "network";
  if (error instanceof Anthropic.APIError) return "provider_error";
  // Not an error of the API: the SDK could not read the answer as the JSON the schema describes.
  if (error instanceof Anthropic.AnthropicError) return "invalid_answer";
  // The deadline of the whole call, which passed while the SDK was waiting to try again.
  if (isAbort(error)) return "timeout";
  return "provider_error";
}

/**
 * The headers of a request to the Claude API that are let through, in lower case: what the SDK
 * writes to describe the request and itself. None of them carries a credential.
 */
const SENT_HEADERS: ReadonlySet<string> = new Set(["accept", "content-type", "user-agent", "anthropic-version", "anthropic-beta"]);
/** The SDK's own telemetry of the call (language, version, retry count, timeout): let through as well. */
const SENT_HEADER_PREFIX = "x-stainless-";

/**
 * A `fetch` for the SDK that sends, of the headers it is given, those of the list above and no
 * other, and always authenticates with `apiKey`, the way this version of the SDK sends an API key:
 * as a bearer token. Whatever else the SDK was made to add (see the top of this file) stays here.
 */
function onlyOurHeaders(send: typeof fetch, apiKey: Secret): typeof fetch {
  return (input, init) => {
    const given = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
    const headers = new Headers();
    given.forEach((value, name) => {
      if (SENT_HEADERS.has(name) || name.startsWith(SENT_HEADER_PREFIX)) headers.set(name, value);
    });
    headers.set("authorization", `Bearer ${apiKey.reveal()}`);
    return send(input, { ...init, headers });
  };
}

/** What is read of an answer, the same on the beta endpoint and on the stable one. */
interface Answer<T> {
  stop_reason: string | null;
  parsed_output: T | null;
  model: string;
}

/** True unless the provider says this model cannot do what `analyse` asks of it. */
function canWriteAnalysis(model: Anthropic.ModelInfo): boolean {
  const capabilities = model.capabilities;
  if (!capabilities) return true;
  return capabilities.structured_outputs.supported && capabilities.effort.medium.supported;
}

export function createAnthropicClient(options: AnthropicClientOptions): AiClient {
  const { apiKey, model } = options;
  const analyseTimeoutMs = options.analyseTimeoutMs ?? ANALYSE_DEADLINE_MS;
  const analyseMaxRetries = options.analyseMaxRetries ?? ANALYSE_MAX_RETRIES;
  const listModelsTimeoutMs = options.listModelsTimeoutMs ?? LIST_MODELS_DEADLINE_MS;

  const sdk =
    apiKey === undefined
      ? undefined
      : new Anthropic({
          apiKey: apiKey.reveal(),
          baseURL: ANTHROPIC_BASE_URL,
          fetch: onlyOurHeaders(options.fetch, apiKey),
          // Never followed: the key goes to the Claude API and nowhere else.
          fetchOptions: { redirect: "error" },
          logLevel: "off",
          openTelemetry: false,
        });

  return {
    async analyse<T>({ system, user, schema, maxOutputTokens, signal }: AnalyseRequest<T>): Promise<AnalyseResult<T>> {
      if (!sdk) return failed("no_key");
      // One deadline for the attempts and the waits between them; the SDK's own timeout is per attempt.
      const until = deadline(analyseTimeoutMs, signal);
      const requestOptions = { timeout: analyseTimeoutMs, maxRetries: analyseMaxRetries, signal: until };
      const question = {
        model,
        max_tokens: maxOutputTokens ?? DEFAULT_MAX_OUTPUT_TOKENS,
        system,
        messages: [{ role: "user" as const, content: user }],
      };
      // The effort is set, not left to the default of each model: an analysis costs the same kind of thinking everywhere.
      const effort = "medium" as const;
      try {
        let message: Answer<T>;
        try {
          message = await settledBy(
            sdk.beta.messages.parse(
              { ...question, output_config: { effort, format: betaZodOutputFormat(schema) }, betas: [REFUSAL_FALLBACK_BETA], fallbacks: "default" },
              requestOptions,
            ),
            until,
          );
        } catch (error) {
          if (!(error instanceof Anthropic.BadRequestError)) throw error;
          // The refusal fallback is a beta: an account that does not have it, or the day its name
          // changes, the API refuses the whole request. The same question is asked without it, on
          // the stable endpoint, so that an analysis never depends on a beta. Not when the call was
          // given up in the meantime: nothing more is sent for it.
          until.throwIfAborted();
          message = await settledBy(sdk.messages.parse({ ...question, output_config: { effort, format: zodOutputFormat(schema) } }, requestOptions), until);
        }
        // A refusal is an ordinary answer without content: the stop reason is read before anything else.
        if (message.stop_reason === "refusal") return failed("refused");
        // Cut before its end: what there is of the answer is not the JSON that was asked for.
        if (message.stop_reason === "max_tokens" || message.stop_reason === "model_context_window_exceeded") return failed("invalid_answer");
        if (message.parsed_output === null) return failed("invalid_answer");
        // An answer that holds the key, in the name of its model or in what it wrote, is thrown away
        // whole: nothing of it may be stored or shown. The same rule as for any other provider.
        if (apiKey?.isQuotedIn(message.model) || apiKey?.isQuotedIn(message.parsed_output)) return failed("invalid_answer");
        return { ok: true, value: message.parsed_output, model: message.model };
      } catch (error) {
        return failed(failureOf(error));
      }
    },

    async listModels(signal?: AbortSignal): Promise<ModelListResult> {
      if (!sdk) return failed("no_key");
      const until = deadline(listModelsTimeoutMs, signal);
      const everyPage = async (): Promise<string[]> => {
        const models: string[] = [];
        // The page object fetches the following pages by itself. Never tried again: a test of the connection fails fast.
        for await (const info of sdk.models.list({ limit: 100 }, { timeout: listModelsTimeoutMs, maxRetries: 0, signal: until })) {
          // A name that holds the key is no name of a model: it never reaches the settings page.
          if (canWriteAnalysis(info) && !apiKey?.isQuotedIn(info.id)) models.push(info.id);
          if (models.length >= MAX_LISTED_MODELS) break;
        }
        return models;
      };
      try {
        return { ok: true, models: await settledBy(everyPage(), until) };
      } catch (error) {
        return failed(failureOf(error));
      }
    },
  };
}
