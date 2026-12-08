/**
 * Test helpers: recorded provider responses and a fake `fetch`.
 *
 * The JSON files in this folder are real answers of Yahoo Finance and Binance, recorded on 2026-12-08
 * with narrow date ranges so they stay small. The chart and klines answers are stored byte for byte;
 * the three short error bodies (not-found, before-first-trade, invalid-symbol) were copied by hand.
 * Tests that need a damaged payload alter a copy in memory, never the files.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { FetchLike, FetchResponseLike } from "../queue.ts";

const here = path.dirname(fileURLToPath(import.meta.url));

export function fixtureText(name: string): string {
  return readFileSync(path.join(here, name), "utf8");
}

export function fixtureJson(name: string): unknown {
  return JSON.parse(fixtureText(name));
}

/** A body served as a stream of chunks, which remembers how much of it was read and whether it was dropped. */
export interface FakeBody {
  body: NonNullable<FetchResponseLike["body"]>;
  /** Chunks handed to the reader so far. */
  chunksRead(): number;
  /** True once the reader has cancelled the stream: nothing more will be asked of it. */
  cancelled(): boolean;
}

/** A body made of the chunks `next` returns, until it returns undefined. Nothing is produced before it is read. */
export function streamedBody(next: (index: number) => Uint8Array | undefined): FakeBody {
  let read = 0;
  let cancelled = false;
  return {
    chunksRead: () => read,
    cancelled: () => cancelled,
    body: {
      getReader: () => ({
        async read() {
          const value = cancelled ? undefined : next(read);
          if (value === undefined) return { done: true };
          read += 1;
          return { done: false, value };
        },
        async cancel() {
          cancelled = true;
        },
      }),
    },
  };
}

/** A response whose body is `body` in UTF-8, delivered in pieces of 1 KiB like a real one. */
export function response(status: number, body: string, headers: Record<string, string> = {}): FetchResponseLike {
  const bytes = new TextEncoder().encode(body);
  const chunkBytes = 1024;
  return {
    status,
    headers: { get: (name) => headers[name.toLowerCase()] ?? null },
    body: streamedBody((index) => (index * chunkBytes < bytes.length ? bytes.subarray(index * chunkBytes, (index + 1) * chunkBytes) : undefined)).body,
  };
}

/** What `fetch` was called with, besides the URL. */
type FetchInit = NonNullable<Parameters<FetchLike>[1]>;

export interface FakeFetch {
  fetch: FetchLike;
  /** Every URL requested so far, in order. */
  urls: string[];
  /** The headers sent with each request. */
  headers: (Record<string, string> | undefined)[];
  /** The redirect mode asked with each request. */
  redirects: FetchInit["redirect"][];
}

/** A `fetch` that answers from `handler` and remembers what it was asked. */
export function fakeFetch(handler: (url: URL, call: number) => FetchResponseLike | Promise<FetchResponseLike>): FakeFetch {
  const urls: string[] = [];
  const headers: (Record<string, string> | undefined)[] = [];
  const redirects: FetchInit["redirect"][] = [];
  return {
    urls,
    headers,
    redirects,
    fetch: async (url, init) => {
      urls.push(url);
      headers.push(init?.headers);
      redirects.push(init?.redirect);
      return handler(new URL(url), urls.length - 1);
    },
  };
}
