/**
 * The only door to the network for market data.
 *
 * Calls run one at a time, with a minimum delay between two of them. HTTP 429, 5xx and network
 * failures are retried with an exponential backoff that is capped; after the last retry the call
 * rejects with an HttpQueueError. Any other answer (including 4xx) is handed back to the caller,
 * which knows what it means for its source.
 *
 * The answer comes from the address that was asked, or not at all: a redirect is never followed
 * (`fetch` then fails, which counts as a network failure). A body is read up to a size limit and no
 * further: beyond it the download is dropped and the call rejects at once, without a retry.
 *
 * Requests carry a generic User-Agent and nothing else: no cookie, no identifier of the user or project.
 */

/** Largest response body read, in bytes (8 MiB). Twenty-five years of daily bars weigh under 1 MiB. */
export const MAX_BODY_BYTES = 8 * 1024 * 1024;

/** The part of a byte stream reader the queue uses. */
export interface BodyReaderLike {
  read(): Promise<{ done: boolean; value?: Uint8Array }>;
  cancel(reason?: unknown): Promise<void>;
}

export interface FetchResponseLike {
  status: number;
  headers: { get(name: string): string | null };
  /** The body as a stream of bytes, already decompressed; null when the response has none. */
  body: { getReader(): BodyReaderLike } | null;
}

/** The subset of `fetch` the queue needs, so tests can pass a fake. */
export type FetchLike = (
  url: string,
  init?: { headers?: Record<string, string>; signal?: AbortSignal; redirect?: "error" },
) => Promise<FetchResponseLike>;

export interface HttpQueueOptions {
  fetch?: FetchLike;
  /** Minimum time between the starts of two network calls, retries included. Default 500 ms. */
  minSpacingMs?: number;
  /** Retries after the first attempt. Default 4. */
  maxRetries?: number;
  /** Delay before the first retry; doubles on each further retry. Default 1000 ms. */
  backoffBaseMs?: number;
  /** Upper bound of a retry delay. Default 30 000 ms. */
  backoffCapMs?: number;
  /** A call that takes longer counts as a network failure. Default 20 000 ms. */
  timeoutMs?: number;
  /** Largest response body read, in bytes. Default MAX_BODY_BYTES. */
  maxBodyBytes?: number;
  headers?: Record<string, string>;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
}

export interface HttpResult {
  status: number;
  body: string;
}

export interface HttpQueue {
  get(url: string): Promise<HttpResult>;
}

export type HttpQueueErrorKind =
  /** The server kept answering 429 or 5xx. */
  | "http"
  /** No usable answer at all. A redirect is one of these: it is refused, not followed. */
  | "network"
  /** The body went past the size limit. Never retried: the next answer would be as large. */
  | "body_too_large";

export class HttpQueueError extends Error {
  readonly kind: HttpQueueErrorKind;
  readonly url: string;
  /** Number of network calls made, the first one included. */
  readonly attempts: number;
  /** Last HTTP status, when kind is "http" or "body_too_large". */
  readonly status: number | undefined;

  constructor(kind: HttpQueueErrorKind, url: string, attempts: number, status: number | undefined, cause: unknown) {
    const reason = kind === "http" ? `HTTP ${status}` : kind === "network" ? `network error (${describe(cause)})` : describe(cause);
    super(`GET ${url} failed after ${attempts} attempt${attempts > 1 ? "s" : ""}: ${reason}`, { cause });
    this.name = "HttpQueueError";
    this.kind = kind;
    this.url = url;
    this.attempts = attempts;
    this.status = status;
  }
}

export const DEFAULT_HEADERS: Readonly<Record<string, string>> = {
  "User-Agent": "Mozilla/5.0",
  Accept: "application/json",
};

/** A failure worth another try. */
type Failure = { kind: "http"; status: number; retryAfterMs: number | undefined } | { kind: "network"; cause: unknown };

/** Thrown while reading a body, as soon as it is known to be longer than the limit. */
class BodyTooLargeError extends Error {
  readonly status: number;

  constructor(status: number, maxBytes: number) {
    super(`response body larger than ${maxBytes} bytes`);
    this.name = "BodyTooLargeError";
    this.status = status;
  }
}

/** Stops a download that is of no use. Whatever the stream answers, the body is not read. */
async function drop(reader: BodyReaderLike): Promise<void> {
  try {
    await reader.cancel();
  } catch {
    // Already closed or errored: there is nothing left to stop.
  }
}

/**
 * Reads a body as text, counting its bytes as they arrive. Past `maxBytes` the download is dropped
 * and a BodyTooLargeError is thrown: the size announced by the server is not trusted, and what was
 * received so far is never decoded.
 */
async function readBody(response: FetchResponseLike, maxBytes: number): Promise<string> {
  if (response.body === null) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value === undefined) continue;
    received += value.byteLength;
    if (received > maxBytes) {
      await drop(reader);
      throw new BodyTooLargeError(response.status, maxBytes);
    }
    chunks.push(value);
  }
  // Decoded like `Response.text()`: UTF-8, a leading byte order mark dropped.
  return new TextDecoder().decode(Buffer.concat(chunks, received));
}

export function createHttpQueue(options: HttpQueueOptions = {}): HttpQueue {
  const doFetch: FetchLike = options.fetch ?? ((url, init) => fetch(url, init));
  const minSpacingMs = options.minSpacingMs ?? 500;
  const maxRetries = options.maxRetries ?? 4;
  const backoffBaseMs = options.backoffBaseMs ?? 1000;
  const backoffCapMs = options.backoffCapMs ?? 30_000;
  const timeoutMs = options.timeoutMs ?? 20_000;
  const maxBodyBytes = options.maxBodyBytes ?? MAX_BODY_BYTES;
  const headers = { ...(options.headers ?? DEFAULT_HEADERS) };
  const now = options.now ?? (() => Date.now());
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));

  let lastCallAt: number | undefined;
  let tail: Promise<unknown> = Promise.resolve();

  /** One network call. Throws a BodyTooLargeError, which no retry would fix; returns every other failure. */
  async function attempt(url: string): Promise<HttpResult | Failure> {
    if (lastCallAt !== undefined) {
      const wait = lastCallAt + minSpacingMs - now();
      if (wait > 0) await sleep(wait);
    }
    lastCallAt = now();
    try {
      // The signal also covers the body: a download that stalls is cut like a call that never answers.
      const response = await doFetch(url, { headers, signal: AbortSignal.timeout(timeoutMs), redirect: "error" });
      if (response.status === 429 || response.status >= 500) {
        // Its body would not be used: it is not downloaded.
        if (response.body !== null) await drop(response.body.getReader());
        const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
        return { kind: "http", status: response.status, retryAfterMs };
      }
      return { status: response.status, body: await readBody(response, maxBodyBytes) };
    } catch (cause) {
      if (cause instanceof BodyTooLargeError) throw cause;
      return { kind: "network", cause };
    }
  }

  async function run(url: string): Promise<HttpResult> {
    let failure: Failure | undefined;
    for (let call = 0; call <= maxRetries; call++) {
      if (failure) {
        const backoff = backoffBaseMs * 2 ** (call - 1);
        const asked = failure.kind === "http" ? (failure.retryAfterMs ?? 0) : 0;
        await sleep(Math.min(backoffCapMs, Math.max(backoff, asked)));
      }
      let outcome: HttpResult | Failure;
      try {
        outcome = await attempt(url);
      } catch (cause) {
        if (cause instanceof BodyTooLargeError) throw new HttpQueueError("body_too_large", url, call + 1, cause.status, cause);
        throw cause;
      }
      if (!("kind" in outcome)) return outcome;
      failure = outcome;
    }
    const attempts = maxRetries + 1;
    if (failure?.kind === "http") throw new HttpQueueError("http", url, attempts, failure.status, undefined);
    throw new HttpQueueError("network", url, attempts, undefined, failure?.cause);
  }

  return {
    get(url: string): Promise<HttpResult> {
      const result = tail.then(() => run(url));
      // The next call waits for this one, whether it succeeded or not.
      tail = result.catch(() => undefined);
      return result;
    },
  };
}

/** `Retry-After` given in seconds. The HTTP-date form is ignored: the plain backoff applies. */
function parseRetryAfter(value: string | null): number | undefined {
  if (value === null) return undefined;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds >= 0 ? seconds * 1000 : undefined;
}

function describe(cause: unknown): string {
  if (cause instanceof Error) {
    const inner = cause.cause instanceof Error ? `: ${cause.cause.message}` : "";
    return `${cause.message}${inner}`;
  }
  return String(cause);
}
