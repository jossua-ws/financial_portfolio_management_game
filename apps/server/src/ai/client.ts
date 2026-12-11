/**
 * What the rest of the server knows of an AI provider: one small interface, the same for the Claude
 * API (ai/anthropic.ts) and for any service speaking the OpenAI chat completions format
 * (ai/openaiCompatible.ts).
 *
 * A client never throws and never logs. Whatever goes wrong comes back as an `AiFailure` code: the
 * error of a provider can quote the request, hence the prompt or the key, so nothing of it leaves the
 * client. The sentence shown to the player is the fixed one of `AI_FAILURE_MESSAGES`.
 */
import { inspect } from "node:util";
import type { AiFailure } from "@portfolio-game/protocol";
import type { z } from "zod";

const REDACTED = "[secret]";

/**
 * An API key in memory. It serialises and prints as a placeholder, so that an object holding one can
 * be logged or sent by mistake without giving the key away.
 */
export class Secret {
  readonly #value: string;

  constructor(value: string) {
    this.#value = value;
  }

  /** The key itself: only for the header of the request that needs it. */
  reveal(): string {
    return this.#value;
  }

  /** True when `other` holds the same key. */
  equals(other: Secret | undefined): boolean {
    return other !== undefined && other.#value === this.#value;
  }

  /**
   * True when the key appears in `value`: in a text, or in any text or field name of a tree, at any
   * depth. A provider can send back what it received (a careless error page, a hostile service): what
   * it answers is checked with this before any of it is stored or shown.
   */
  isQuotedIn(value: unknown): boolean {
    const key = this.#value;
    if (key === "") return false;
    const quoted = (item: unknown): boolean => {
      if (typeof item === "string") return item.includes(key);
      if (typeof item !== "object" || item === null) return false;
      return Object.entries(item).some(([name, inner]) => name.includes(key) || quoted(inner));
    };
    return quoted(value);
  }

  toJSON(): string {
    return REDACTED;
  }

  toString(): string {
    return REDACTED;
  }

  [inspect.custom](): string {
    return REDACTED;
  }
}

/** Default bound of an answer, in tokens. On the Claude API the model's thinking counts towards it. */
export const DEFAULT_MAX_OUTPUT_TOKENS = 16_000;

/** The most models a provider's list is read for: beyond this the list is cut. */
export const MAX_LISTED_MODELS = 500;

/**
 * How long `analyse` may take in all, whatever the provider and whatever it tries again in between.
 * Past it the result is the failure "timeout". A model running on the player's machine is slow.
 */
export const ANALYSE_DEADLINE_MS = 120_000;

/** How long `listModels` may take in all. It answers a click on "test the connection": it fails fast. */
export const LIST_MODELS_DEADLINE_MS = 15_000;

/** A signal that aborts when `timeoutMs` have passed, or when the caller's own signal aborts, whichever comes first. */
export function deadline(timeoutMs: number, signal: AbortSignal | undefined): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/** True for what an aborted signal gives as its reason: the deadline passed, or the caller gave up. */
export function isAbort(error: unknown): boolean {
  const name = typeof error === "object" && error !== null && "name" in error ? error.name : undefined;
  return name === "TimeoutError" || name === "AbortError";
}

/**
 * `work`, or a rejection with the reason of `signal` as soon as it aborts, whichever comes first.
 * For work that takes a signal but may not stop at once when it aborts.
 */
export function settledBy<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(signal.reason);
    // Always listened to, so that work abandoned here never ends as an unhandled rejection.
    work.then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
    if (signal.aborted) abort();
    else signal.addEventListener("abort", abort, { once: true });
  });
}

export interface AnalyseRequest<T> {
  /** The instructions: who the model is and what is expected of it. */
  system: string;
  /** The material to analyse. */
  user: string;
  /**
   * The shape of the answer. The provider is asked to follow it and the answer is validated with it,
   * so `value` is always a `T`, bounds such as `.max()` included, even where the provider cannot
   * enforce them. Providers constrain their output most reliably for an object whose fields are all
   * required (use `.nullable()`, not `.optional()`). An OpenAI-compatible service that refuses the
   * schema (OpenAI itself does for an optional field or a bound on the length of a string) is asked
   * again for plain JSON, with the schema in its instructions.
   */
  schema: z.ZodType<T>;
  /** A short name for the answer: letters, digits, "_" and "-", 64 at most. */
  schemaName: string;
  /**
   * Upper bound of the answer, in tokens. Defaults to DEFAULT_MAX_OUTPUT_TOKENS. Sent to the Claude
   * API only: OpenAI-compatible services disagree on the name of this field and refuse the one they
   * do not know, so they apply their own default.
   */
  maxOutputTokens?: number;
  /** Gives up when aborted, before ANALYSE_DEADLINE_MS: the result is then the failure "timeout". */
  signal?: AbortSignal;
}

/** `model` is the model that wrote the answer, as the provider names it: not always the one that was asked. */
export type AnalyseResult<T> = { ok: true; value: T; model: string } | { ok: false; failure: AiFailure };

export type ModelListResult = { ok: true; models: string[] } | { ok: false; failure: AiFailure };

export interface AiClient {
  /**
   * Asks the model of the settings for an answer of the given shape: one question, no conversation.
   * Resolves within ANALYSE_DEADLINE_MS, and never rejects.
   */
  analyse<T>(request: AnalyseRequest<T>): Promise<AnalyseResult<T>>;
  /**
   * The models the provider offers to this key. It costs nothing and proves the key and the address,
   * which is what the "test the connection" button of the settings is for.
   */
  listModels(signal?: AbortSignal): Promise<ModelListResult>;
}

/** What the player reads for each failure: fixed sentences, with nothing of the provider's answer. */
export const AI_FAILURE_MESSAGES: Record<AiFailure, string> = {
  no_key: "Aucune clé d'API n'est enregistrée pour ce service. Ajoute-la dans les réglages.",
  auth: "Le service a refusé la clé d'API. Vérifie-la dans les réglages.",
  not_found: "Le service ne connaît pas ce modèle ou cette adresse. Vérifie-les dans les réglages.",
  rate_limited: "Le service refuse de nouvelles demandes pour le moment : quota atteint ou crédit épuisé. Réessaie plus tard.",
  network: "Impossible de joindre le service. Vérifie ta connexion à Internet et l'adresse du service.",
  timeout: "Le service n'a pas répondu à temps. Réessaie dans un instant.",
  refused: "Le service a refusé de rédiger cette analyse.",
  invalid_answer: "La réponse du service est inutilisable : elle est incomplète ou n'a pas la forme attendue.",
  provider_error: "Le service a répondu par une erreur. Vérifie le modèle choisi, puis réessaie plus tard.",
};

export function failed(failure: AiFailure): { ok: false; failure: AiFailure } {
  return { ok: false, failure };
}
