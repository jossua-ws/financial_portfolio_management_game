import { describe, expect, it } from "vitest";
import { parseBaseUrl } from "./baseUrl.ts";

describe("parseBaseUrl", () => {
  it.each([
    ["https://api.openai.com/v1", "https://api.openai.com/v1"],
    ["https://api.mistral.ai/v1", "https://api.mistral.ai/v1"],
    ["  https://api.openai.com/v1  ", "https://api.openai.com/v1"],
    ["https://api.openai.com/v1/", "https://api.openai.com/v1"],
    ["https://api.openai.com/v1///", "https://api.openai.com/v1"],
    ["HTTPS://API.OpenAI.com:443/v1", "https://api.openai.com/v1"],
    ["https://example.com", "https://example.com"],
    ["https://example.com:8443/openai/deployments/a/", "https://example.com:8443/openai/deployments/a"],
    ["https://example.com/a/../v1", "https://example.com/v1"],
    // Over https the player may point at any host, a private one included: the key is theirs to send.
    ["https://192.168.1.20/v1", "https://192.168.1.20/v1"],
  ])("accepts %s and stores it normalised", (input, baseUrl) => {
    expect(parseBaseUrl(input)).toEqual({ ok: true, baseUrl });
  });

  it.each([
    ["http://localhost:11434/v1", "http://localhost:11434/v1"],
    ["http://LOCALHOST:11434/v1/", "http://localhost:11434/v1"],
    ["http://127.0.0.1:1234/v1", "http://127.0.0.1:1234/v1"],
    ["http://127.8.9.10/v1", "http://127.8.9.10/v1"],
    // Other spellings of the loopback address, as the URL parser reads them.
    ["http://127.1:8080/v1", "http://127.0.0.1:8080/v1"],
    ["http://2130706433/v1", "http://127.0.0.1/v1"],
    ["http://[::1]:11434/v1", "http://[::1]:11434/v1"],
    ["http://localhost", "http://localhost"],
  ])("accepts plain http on this machine: %s", (input, baseUrl) => {
    expect(parseBaseUrl(input)).toEqual({ ok: true, baseUrl });
  });

  it.each([
    ["another machine of the local network", "http://192.168.1.20:11434/v1"],
    ["a public host", "http://api.openai.com/v1"],
    ["a name that only starts like the loopback address", "http://127.0.0.1.evil.example/v1"],
    ["a name that only starts with localhost", "http://localhost.evil.example/v1"],
    ["a subdomain of localhost", "http://api.localhost/v1"],
    ["every address at once", "http://0.0.0.0:11434/v1"],
    ["an IPv4 address mapped in IPv6", "http://[::ffff:127.0.0.1]/v1"],
  ])("refuses plain http to %s", (_label, input) => {
    const parsed = parseBaseUrl(input);

    expect(parsed).toEqual({ ok: false, message: expect.stringContaining("https://") });
  });

  it.each([
    ["no scheme", "api.openai.com/v1"],
    ["nothing", "   "],
    ["a word", "ollama"],
    ["a path", "/v1"],
    ["another scheme", "ftp://example.com/v1"],
    ["a file", "file:///C:/secrets.json"],
    ["a script", "javascript:alert(1)"],
    ["a WebSocket", "wss://example.com/v1"],
    ["a user name", "https://player@example.com/v1"],
    ["a password", "https://player:hunter2@example.com/v1"],
    ["an empty user name", "https://:hunter2@example.com/v1"],
    ["a query", "https://example.com/v1?api-version=2024-10-21"],
    ["an empty query", "https://example.com/v1?"],
    ["a fragment", "https://example.com/v1#models"],
    ["an empty fragment", "https://example.com/v1#"],
  ])("refuses an address with %s, in a sentence that does not quote it", (_label, input) => {
    const parsed = parseBaseUrl(input);

    expect(parsed.ok).toBe(false);
    if (parsed.ok) return;
    expect(parsed.message).toMatch(/^(Cette adresse|L'adresse) .+\.$/);
    for (const part of ["hunter2", "player", "api-version", "secrets", "alert", "ollama"]) expect(parsed.message).not.toContain(part);
  });

  it("gives back an address it has normalised unchanged", () => {
    for (const input of ["https://API.openai.com/v1/", "http://127.1:8080/v1//", "https://example.com/a b/"]) {
      const first = parseBaseUrl(input);
      if (!first.ok) throw new Error(`refused: ${input}`);

      expect(parseBaseUrl(first.baseUrl)).toEqual(first);
    }
  });
});
