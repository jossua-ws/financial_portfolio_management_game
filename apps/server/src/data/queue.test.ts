import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeFetch, response, streamedBody } from "./__fixtures__/load.ts";
import type { FetchLike, FetchResponseLike } from "./queue.ts";
import { createHttpQueue, HttpQueueError, MAX_BODY_BYTES } from "./queue.ts";

const URL_A = "https://example.test/a";
const URL_B = "https://example.test/b";
const URL_C = "https://example.test/c";

/**
 * A network whose n-th call answers with outcomes[n] (the last outcome repeats): an HTTP status,
 * or an Error to throw. Records when each call started on the fake clock.
 */
function network(outcomes: (number | Error)[], durationMs = 0) {
  const startedAt: number[] = [];
  let inFlight = 0;
  let maxInFlight = 0;
  const fake = fakeFetch(async (_url, call) => {
    startedAt.push(Date.now());
    inFlight++;
    maxInFlight = Math.max(maxInFlight, inFlight);
    if (durationMs > 0) await new Promise((resolve) => setTimeout(resolve, durationMs));
    inFlight--;
    const outcome = outcomes[Math.min(call, outcomes.length - 1)];
    if (outcome instanceof Error) throw outcome;
    return response(outcome ?? 200, `{"call":${call}}`);
  });
  return { ...fake, startedAt, maxInFlight: () => maxInFlight };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("spacing", () => {
  it("runs calls one at a time, in order, at least minSpacingMs apart", async () => {
    const net = network([200]);
    const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 500 });

    const all = Promise.all([queue.get(URL_A), queue.get(URL_B), queue.get(URL_C)]);
    await vi.runAllTimersAsync();

    expect((await all).map((result) => result.status)).toEqual([200, 200, 200]);
    expect(net.urls).toEqual([URL_A, URL_B, URL_C]);
    expect(net.startedAt).toEqual([0, 500, 1000]);
  });

  it("never has two calls in flight, even when a call outlasts the spacing", async () => {
    const net = network([200], 800);
    const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 500 });

    const all = Promise.all([queue.get(URL_A), queue.get(URL_B), queue.get(URL_C)]);
    await vi.runAllTimersAsync();
    await all;

    expect(net.startedAt).toEqual([0, 800, 1600]);
    expect(net.maxInFlight()).toBe(1);
  });

  it("waits only for what is left of the spacing", async () => {
    const net = network([200]);
    const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 500 });

    await queue.get(URL_A);
    await vi.advanceTimersByTimeAsync(300);
    const second = queue.get(URL_B);
    await vi.runAllTimersAsync();
    await second;
    await vi.advanceTimersByTimeAsync(2000);
    await queue.get(URL_C);

    expect(net.startedAt).toEqual([0, 500, 2500]);
  });

  it("sends a generic User-Agent and nothing that identifies the user or the project", async () => {
    const net = network([200]);
    await createHttpQueue({ fetch: net.fetch }).get(URL_A);

    expect(net.headers).toEqual([{ "User-Agent": "Mozilla/5.0", Accept: "application/json" }]);
  });
});

describe("retries", () => {
  it("retries HTTP 5xx with a delay that doubles", async () => {
    const net = network([503, 502, 200]);
    const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 100, backoffBaseMs: 1000 });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();

    expect(await result).toEqual({ status: 200, body: '{"call":2}' });
    expect(net.startedAt).toEqual([0, 1000, 3000]);
  });

  it("caps the delay", async () => {
    const net = network([500, 500, 500, 500, 200]);
    const queue = createHttpQueue({ fetch: net.fetch, minSpacingMs: 100, backoffBaseMs: 1000, backoffCapMs: 2500, maxRetries: 4 });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();
    await result;

    expect(net.startedAt).toEqual([0, 1000, 3000, 5500, 8000]);
  });

  it("gives up on HTTP 429 after maxRetries retries, with a typed error", async () => {
    const net = network([429]);
    const queue = createHttpQueue({ fetch: net.fetch, maxRetries: 3 });

    const failure = queue.get(URL_A).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await failure;

    expect(error).toBeInstanceOf(HttpQueueError);
    expect(error).toMatchObject({ kind: "http", status: 429, attempts: 4, url: URL_A });
    expect(net.urls).toHaveLength(4);
  });

  it("retries network errors, then reports them with their cause", async () => {
    const cause = new TypeError("fetch failed");
    const net = network([cause]);
    const queue = createHttpQueue({ fetch: net.fetch, maxRetries: 2 });

    const failure = queue.get(URL_A).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await failure;

    expect(error).toBeInstanceOf(HttpQueueError);
    expect(error).toMatchObject({ kind: "network", status: undefined, attempts: 3, cause });
    expect((error as HttpQueueError).message).toContain("fetch failed");
    expect(net.urls).toHaveLength(3);
  });

  it("recovers when the network comes back", async () => {
    const net = network([new TypeError("fetch failed"), 200]);
    const queue = createHttpQueue({ fetch: net.fetch });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();

    expect((await result).status).toBe(200);
    expect(net.urls).toHaveLength(2);
  });

  it("hands back other 4xx answers without retrying", async () => {
    const net = network([404]);
    const queue = createHttpQueue({ fetch: net.fetch });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();

    expect(await result).toEqual({ status: 404, body: '{"call":0}' });
    expect(net.urls).toHaveLength(1);
  });

  it("waits as long as Retry-After asks, up to the cap", async () => {
    const startedAt: number[] = [];
    const net = fakeFetch((_url, call) => {
      startedAt.push(Date.now());
      if (call === 0) return response(429, "", { "retry-after": "7" });
      if (call === 1) return response(429, "", { "retry-after": "600" });
      return response(200, "ok");
    });
    const queue = createHttpQueue({ fetch: net.fetch, backoffBaseMs: 1000, backoffCapMs: 30_000 });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();
    await result;

    expect(startedAt).toEqual([0, 7000, 37_000]);
  });

  it("keeps serving the next calls after one has failed", async () => {
    const net = network([500, 200]);
    const queue = createHttpQueue({ fetch: net.fetch, maxRetries: 0, minSpacingMs: 500 });

    const first = queue.get(URL_A).catch((error: unknown) => error);
    const second = queue.get(URL_B);
    await vi.runAllTimersAsync();

    expect(await first).toBeInstanceOf(HttpQueueError);
    expect((await second).status).toBe(200);
    expect(net.startedAt).toEqual([0, 500]);
  });

  it("does not download the body of an answer it is going to retry", async () => {
    const unread = streamedBody(() => new Uint8Array(1024));
    const net = fakeFetch((_url, call) =>
      call === 0 ? { status: 503, headers: { get: () => null }, body: unread.body } : response(200, "ok"),
    );
    const queue = createHttpQueue({ fetch: net.fetch });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();

    expect(await result).toEqual({ status: 200, body: "ok" });
    expect(unread.chunksRead()).toBe(0);
    expect(unread.cancelled()).toBe(true);
  });
});

describe("redirects", () => {
  const INTERNAL = "http://169.254.169.254/latest/meta-data";

  /**
   * A network where URL_A answers with a redirect to an internal address. Like the real `fetch`, it
   * follows the redirect unless told to treat it as an error, and it then rejects the way Node 26
   * does: a TypeError "fetch failed" whose cause says "unexpected redirect".
   */
  function redirectingNetwork() {
    const requested: string[] = [];
    const fetch: FetchLike = async (url, init) => {
      requested.push(url);
      if (url !== URL_A) return response(200, "what only this machine should be able to read");
      if (init?.redirect === "error") throw new TypeError("fetch failed", { cause: new Error("unexpected redirect") });
      return fetch(INTERNAL, init);
    };
    return { fetch, requested };
  }

  it("asks for every call, retries included, to fail on a redirect instead of following it", async () => {
    const net = network([503, 200]);
    const queue = createHttpQueue({ fetch: net.fetch });

    const result = queue.get(URL_A);
    await vi.runAllTimersAsync();
    await result;

    expect(net.redirects).toEqual(["error", "error"]);
  });

  it("never requests the address a redirect points to, and reports the refusal with a typed error", async () => {
    const net = redirectingNetwork();
    const queue = createHttpQueue({ fetch: net.fetch, maxRetries: 2 });

    const failure = queue.get(URL_A).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await failure;

    expect(error).toBeInstanceOf(HttpQueueError);
    expect(error).toMatchObject({ kind: "network", status: undefined, attempts: 3, url: URL_A });
    expect((error as HttpQueueError).message).toContain("unexpected redirect");
    expect(net.requested).toEqual([URL_A, URL_A, URL_A]);
  });

  it("serves the calls that do not redirect as before", async () => {
    const net = redirectingNetwork();
    const queue = createHttpQueue({ fetch: net.fetch, maxRetries: 0 });

    const refused = queue.get(URL_A).catch((error: unknown) => error);
    const served = queue.get(URL_B);
    await vi.runAllTimersAsync();

    expect(await refused).toBeInstanceOf(HttpQueueError);
    expect((await served).status).toBe(200);
    expect(net.requested).toEqual([URL_A, URL_B]);
  });
});

describe("body size", () => {
  const MEBIBYTE = 1024 * 1024;

  /** A network whose every answer is a 200 with the given body. */
  function serving(body: FetchResponseLike["body"], headers: Record<string, string> = {}) {
    return fakeFetch(() => ({ status: 200, headers: { get: (name) => headers[name.toLowerCase()] ?? null }, body }));
  }

  it("reads at most 8 MiB by default", () => {
    expect(MAX_BODY_BYTES).toBe(8 * 1024 * 1024);
  });

  it("drops a body that goes past the limit as soon as it does, with a typed error and without a retry", async () => {
    // A body that never ends, one mebibyte at a time, announced as ten bytes.
    const endless = streamedBody(() => new Uint8Array(MEBIBYTE));
    const net = serving(endless.body, { "content-length": "10" });
    const queue = createHttpQueue({ fetch: net.fetch });

    const failure = queue.get(URL_A).catch((error: unknown) => error);
    await vi.runAllTimersAsync();
    const error = await failure;

    expect(error).toBeInstanceOf(HttpQueueError);
    expect(error).toMatchObject({ kind: "body_too_large", status: 200, attempts: 1, url: URL_A });
    expect((error as HttpQueueError).message).toBe(`GET ${URL_A} failed after 1 attempt: response body larger than 8388608 bytes`);
    // The ninth mebibyte is the one too many: nothing is read after it, and the call is not made again.
    expect(endless.chunksRead()).toBe(9);
    expect(endless.cancelled()).toBe(true);
    expect(net.urls).toEqual([URL_A]);
  });

  it("accepts a body of exactly the limit and refuses one byte more", async () => {
    const exact = createHttpQueue({ fetch: fakeFetch(() => response(200, "x".repeat(2048))).fetch, maxBodyBytes: 2048 });
    const over = createHttpQueue({ fetch: fakeFetch(() => response(200, "x".repeat(2049))).fetch, maxBodyBytes: 2048 });

    expect(await exact.get(URL_A)).toEqual({ status: 200, body: "x".repeat(2048) });
    await expect(over.get(URL_A)).rejects.toMatchObject({ kind: "body_too_large", status: 200, attempts: 1 });
  });

  it("counts bytes, not characters", async () => {
    // 700 characters of three bytes each.
    const queue = createHttpQueue({ fetch: fakeFetch(() => response(200, "€".repeat(700))).fetch, maxBodyBytes: 2048 });

    await expect(queue.get(URL_A)).rejects.toMatchObject({ kind: "body_too_large" });
  });

  it("applies the limit to an error answer too: its body is what a provider error is made from", async () => {
    const queue = createHttpQueue({ fetch: fakeFetch(() => response(404, "x".repeat(5000))).fetch, maxBodyBytes: 2048 });

    await expect(queue.get(URL_A)).rejects.toMatchObject({ kind: "body_too_large", status: 404, attempts: 1 });
  });

  it("keeps serving the next calls after an oversized body", async () => {
    const net = fakeFetch((url) => response(200, url.pathname === "/a" ? "x".repeat(5000) : "ok"));
    const queue = createHttpQueue({ fetch: net.fetch, maxBodyBytes: 2048, minSpacingMs: 500 });

    const first = queue.get(URL_A).catch((error: unknown) => error);
    const second = queue.get(URL_B);
    await vi.runAllTimersAsync();

    expect(await first).toMatchObject({ kind: "body_too_large" });
    expect(await second).toEqual({ status: 200, body: "ok" });
  });

  it("puts the pieces of a body back together as the text they encode", async () => {
    // Three bytes per character, pieces of 1 KiB: most pieces end in the middle of a character.
    const text = `{"name":"${"€".repeat(2000)}"}`;
    const withMark = createHttpQueue({ fetch: fakeFetch(() => response(200, `﻿${text}`)).fetch });
    const empty = createHttpQueue({ fetch: serving(null).fetch });

    // A leading byte order mark is dropped, as `Response.text()` does.
    expect(await withMark.get(URL_A)).toEqual({ status: 200, body: text });
    expect(await empty.get(URL_A)).toEqual({ status: 200, body: "" });
  });
});
