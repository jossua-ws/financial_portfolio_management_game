import { describe, expect, it } from "vitest";
import {
  DEFAULT_ALLOWED_ORIGINS,
  isAllowedOrigin,
  isJsonContentType,
  isLocalHost,
  isLoopbackHttpOrigin,
  parseAllowedOrigins,
} from "./origin.ts";

describe("isLoopbackHttpOrigin", () => {
  it.each([
    "http://127.0.0.1:5173",
    "http://localhost:5173",
    "http://127.0.0.1:3001",
    "http://localhost:3101",
    "http://localhost:65535",
    "http://localhost",
    "http://127.0.0.1",
  ])("accepts %s", (origin) => {
    expect(isLoopbackHttpOrigin(origin)).toBe(true);
  });

  it.each([
    ["another site", "https://evil.example"],
    ["another site on the same port", "http://evil.example:5173"],
    ["a name that starts like a local one", "http://localhost.evil.example"],
    ["a name that starts like the loopback address", "http://127.0.0.1.evil.example:5173"],
    ["a name that ends like a local one", "http://evil-localhost:5173"],
    ["a local name used as a user name", "http://localhost:5173@evil.example"],
    ["https, which this server does not serve", "https://localhost:5173"],
    ["another loopback address", "http://127.0.0.2:5173"],
    ["the IPv6 loopback", "http://[::1]:5173"],
    ["an address of the local network", "http://192.168.1.10:5173"],
    ["the opaque origin of file:// pages and sandboxed frames", "null"],
    ["a path after the origin", "http://localhost:5173/"],
    ["a port that is not a number", "http://localhost:abc"],
    ["an empty port", "http://localhost:"],
    ["a port above 65535", "http://localhost:65536"],
    ["the default port, which a browser never writes", "http://localhost:80"],
    ["a port with a leading zero", "http://localhost:05173"],
    ["upper case, which no browser sends", "HTTP://LOCALHOST:5173"],
    ["two origins", "http://localhost:5173, https://evil.example"],
    ["surrounding spaces", " http://localhost:5173"],
    ["a wildcard", "*"],
    ["an empty value", ""],
  ])("refuses %s", (_label, origin) => {
    expect(isLoopbackHttpOrigin(origin)).toBe(false);
  });
});

describe("isAllowedOrigin", () => {
  it("lets through a request without an Origin header: it does not come from a web page", () => {
    expect(isAllowedOrigin(undefined)).toBe(true);
    expect(isAllowedOrigin(undefined, [])).toBe(true);
  });

  it("allows the Vite development server by default, under both names of the loopback address", () => {
    expect(DEFAULT_ALLOWED_ORIGINS).toEqual(["http://127.0.0.1:5173", "http://localhost:5173"]);
    for (const origin of DEFAULT_ALLOWED_ORIGINS) expect(isAllowedOrigin(origin)).toBe(true);
  });

  it.each([
    ["a foreign site", "https://evil.example"],
    ["this server's own port", "http://127.0.0.1:3001"],
    ["another local port", "http://localhost:8080"],
    ["the port next to the interface's", "http://127.0.0.1:5174"],
    ["a local page on the default port", "http://localhost"],
    ["the interface's port over https", "https://localhost:5173"],
    ["an allowed origin followed by a path", "http://127.0.0.1:5173/"],
    ["an allowed origin in upper case", "HTTP://127.0.0.1:5173"],
    ["an allowed origin as a prefix", "http://127.0.0.1:51730"],
    ["two origins", "http://127.0.0.1:5173, http://localhost:5173"],
    ["the opaque origin", "null"],
    ["an empty value", ""],
  ])("refuses %s as soon as the header is present", (_label, origin) => {
    expect(isAllowedOrigin(origin)).toBe(false);
  });

  it("compares with the list it is given, exactly", () => {
    const allowed = ["http://127.0.0.1:5173", "http://localhost:4173"];

    expect(isAllowedOrigin("http://localhost:4173", allowed)).toBe(true);
    expect(isAllowedOrigin("http://127.0.0.1:5173", allowed)).toBe(true);
    expect(isAllowedOrigin("http://localhost:5173", allowed)).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:4173", allowed)).toBe(false);
    expect(isAllowedOrigin("http://127.0.0.1:5173", [])).toBe(false);
  });
});

describe("parseAllowedOrigins", () => {
  it.each([
    ["is not set", undefined],
    ["is empty", ""],
    ["holds only separators and spaces", " , ,"],
  ])("gives the default origins when ALLOWED_ORIGINS %s", (_label, value) => {
    expect(parseAllowedOrigins(value)).toEqual(["http://127.0.0.1:5173", "http://localhost:5173"]);
  });

  it("adds the listed origins to the default ones, trimmed, without duplicates", () => {
    expect(parseAllowedOrigins(" http://127.0.0.1:4173 ,http://localhost:4173,http://localhost:5173,http://127.0.0.1:4173,")).toEqual([
      "http://127.0.0.1:5173",
      "http://localhost:5173",
      "http://127.0.0.1:4173",
      "http://localhost:4173",
    ]);
  });

  it("returns a new list every time: the default one cannot be changed through it", () => {
    parseAllowedOrigins(undefined).push("https://evil.example");

    expect(parseAllowedOrigins(undefined)).toEqual(["http://127.0.0.1:5173", "http://localhost:5173"]);
  });

  it.each([
    ["a foreign site", "https://evil.example"],
    ["a foreign site among local ones", "http://127.0.0.1:4173,http://evil.example:5173"],
    ["https", "https://localhost:4173"],
    ["a wildcard", "*"],
    ["the opaque origin", "null"],
    ["a host without a scheme", "localhost:4173"],
    ["a trailing slash", "http://localhost:4173/"],
    ["another loopback address", "http://127.0.0.2:4173"],
    ["the IPv6 loopback", "http://[::1]:4173"],
    ["a port above 65535", "http://localhost:99999"],
    ["origins separated by spaces", "http://localhost:4173 http://localhost:4174"],
  ])("refuses %s", (_label, value) => {
    expect(() => parseAllowedOrigins(value)).toThrow("ALLOWED_ORIGINS");
  });
});

describe("isLocalHost", () => {
  it.each(["127.0.0.1:3001", "localhost:3001", "127.0.0.1:5173", "localhost", "127.0.0.1"])("accepts %s", (host) => {
    expect(isLocalHost(host)).toBe(true);
  });

  it.each([
    ["a missing header", undefined],
    ["a foreign name pointed at this machine (DNS rebinding)", "evil.example:3001"],
    ["a name that starts like a local one", "localhost.evil.example:3001"],
    ["another address", "192.168.1.10:3001"],
    ["the IPv6 loopback", "[::1]:3001"],
    ["an empty value", ""],
  ])("refuses %s", (_label, host) => {
    expect(isLocalHost(host)).toBe(false);
  });
});

describe("isJsonContentType", () => {
  it.each(["application/json", "application/json; charset=utf-8", "Application/JSON", "application/json ;charset=utf-8"])(
    "accepts %s",
    (contentType) => {
      expect(isJsonContentType(contentType)).toBe(true);
    },
  );

  it.each([
    ["a missing header", undefined],
    ["the type a cross-site form can send", "text/plain"],
    ["a form", "application/x-www-form-urlencoded"],
    ["a multipart form", "multipart/form-data; boundary=x"],
    ["a type that merely mentions JSON", "text/plain; application/json"],
    ["a longer subtype", "application/jsonp"],
    ["an empty value", ""],
  ])("refuses %s", (_label, contentType) => {
    expect(isJsonContentType(contentType)).toBe(false);
  });
});
