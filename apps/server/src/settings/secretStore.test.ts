import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createFileSecretStore, createMemorySecretStore, STALE_TEMP_FILE_MS } from "./secretStore.ts";

const KEY = "sk-ant-test-0123456789abcdef";
const OTHER_KEY = "sk-other-test-fedcba9876543210";

const tempDirs: string[] = [];

/** A file path in a fresh folder of the system's temporary directory; the file does not exist yet. */
function tempFile(...segments: string[]): string {
  const dir = mkdtempSync(path.join(tmpdir(), "portfolio-game-secrets-"));
  tempDirs.push(dir);
  return path.join(dir, ...segments, "secrets.json");
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe.each([
  ["in memory", () => createMemorySecretStore()],
  ["in a file", () => createFileSecretStore(tempFile())],
])("a secret store %s", (_label, create) => {
  it("holds nothing at first", () => {
    const store = create();

    expect(store.get("anthropic")).toBeUndefined();
    expect(store.get("openai_compatible")).toBeUndefined();
  });

  it("stores a key for each provider, replaces it and erases it, one provider at a time", () => {
    const store = create();

    store.set("anthropic", { key: KEY });
    store.set("openai_compatible", { key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });
    expect(store.get("anthropic")).toEqual({ key: KEY });
    expect(store.get("openai_compatible")).toEqual({ key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });

    store.set("anthropic", { key: OTHER_KEY });
    expect(store.get("anthropic")).toEqual({ key: OTHER_KEY });
    expect(store.get("openai_compatible")).toEqual({ key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });

    store.delete("openai_compatible");
    expect(store.get("openai_compatible")).toBeUndefined();
    expect(store.get("anthropic")).toEqual({ key: OTHER_KEY });

    store.delete("anthropic");
    store.delete("anthropic");
    expect(store.get("anthropic")).toBeUndefined();
  });
});

describe("the file of the secret store", () => {
  it("does not exist until a key is stored, and is removed with the last key", () => {
    const file = tempFile();
    const store = createFileSecretStore(file);

    store.get("anthropic");
    store.delete("anthropic");
    expect(existsSync(file)).toBe(false);

    store.set("anthropic", { key: KEY });
    expect(existsSync(file)).toBe(true);
    store.set("openai_compatible", { key: OTHER_KEY, baseUrl: "http://localhost:11434/v1" });
    store.delete("anthropic");
    expect(existsSync(file)).toBe(true);

    store.delete("openai_compatible");
    expect(existsSync(file)).toBe(false);
  });

  it("creates its folder, writes readable JSON, and leaves no temporary file behind", () => {
    const file = tempFile("nested (dir)", "deeper");
    const store = createFileSecretStore(file);

    store.set("anthropic", { key: KEY });
    store.set("openai_compatible", { key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });
    store.set("anthropic", { key: OTHER_KEY });

    expect(JSON.parse(readFileSync(file, "utf8"))).toEqual({
      version: 1,
      keys: { anthropic: { key: OTHER_KEY }, openai_compatible: { key: OTHER_KEY, baseUrl: "https://api.example.com/v1" } },
    });
    expect(readdirSync(path.dirname(file))).toEqual(["secrets.json"]);
  });

  it.skipIf(process.platform === "win32")("is readable and writable by its owner alone", () => {
    const file = tempFile();
    const store = createFileSecretStore(file);

    store.set("anthropic", { key: KEY });
    store.set("anthropic", { key: OTHER_KEY });

    expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it("is read at every use: another store on the same file sees every change", () => {
    const file = tempFile();
    const first = createFileSecretStore(file);
    const second = createFileSecretStore(file);

    first.set("anthropic", { key: KEY });
    expect(second.get("anthropic")).toEqual({ key: KEY });

    second.set("openai_compatible", { key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });
    expect(first.get("anthropic")).toEqual({ key: KEY });
    expect(first.get("openai_compatible")?.key).toBe(OTHER_KEY);

    second.delete("anthropic");
    expect(first.get("anthropic")).toBeUndefined();
  });

  it.each([
    ["is not JSON", "{ not json"],
    ["is empty", ""],
    ["is another JSON document", JSON.stringify(["anthropic", KEY])],
    ["has another version", JSON.stringify({ version: 2, keys: { anthropic: { key: KEY } } })],
    ["has no keys", JSON.stringify({ version: 1 })],
  ])("holds nothing when the file %s, and can be written again", (_label, content) => {
    const file = tempFile();
    writeFileSync(file, content);
    const store = createFileSecretStore(file);

    expect(store.get("anthropic")).toBeUndefined();
    store.delete("anthropic");
    expect(readFileSync(file, "utf8")).toBe(content);

    store.set("anthropic", { key: KEY });
    expect(store.get("anthropic")).toEqual({ key: KEY });
  });

  it("ignores an entry that is not a key, and a provider it does not know, without losing the others", () => {
    const file = tempFile();
    writeFileSync(
      file,
      JSON.stringify({
        version: 1,
        keys: {
          anthropic: { key: "short" },
          openai_compatible: { key: OTHER_KEY, baseUrl: "https://api.example.com/v1" },
          somebody_else: { key: KEY },
        },
      }),
    );
    const store = createFileSecretStore(file);

    expect(store.get("anthropic")).toBeUndefined();
    expect(store.get("openai_compatible")).toEqual({ key: OTHER_KEY, baseUrl: "https://api.example.com/v1" });
  });

  describe("what an interrupted write left behind", () => {
    const LEFT = ".secrets.json.3f0c2f5e-8d1a-4b7c-9e2f-0a1b2c3d4e5f.tmp";
    const OTHER_LEFT = ".secrets.json.00000000-0000-4000-8000-000000000000.tmp";

    /** A key file with one key, and beside it what a process killed between the write and the rename leaves. */
    function crashed(...leftovers: string[]): { file: string; dir: string } {
      const file = tempFile();
      const dir = path.dirname(file);
      createFileSecretStore(file).set("anthropic", { key: KEY });
      for (const name of leftovers) writeFileSync(path.join(dir, name), JSON.stringify({ version: 1, keys: { anthropic: { key: OTHER_KEY } } }));
      return { file, dir };
    }

    /** The clock of a store created `ms` after the newest file of the folder was written. */
    function later(dir: string, ms: number): () => number {
      const newest = Math.max(...readdirSync(dir).map((name) => statSync(path.join(dir, name)).mtimeMs));
      return () => newest + ms;
    }

    it("is removed when the store is next created: the keys it holds do not stay on the disk", () => {
      const { file, dir } = crashed(LEFT, OTHER_LEFT);
      expect(readdirSync(dir).sort()).toEqual([OTHER_LEFT, LEFT, "secrets.json"].sort());

      const store = createFileSecretStore(file, { now: later(dir, STALE_TEMP_FILE_MS) });

      expect(readdirSync(dir)).toEqual(["secrets.json"]);
      // The key file itself is not touched.
      expect(store.get("anthropic")).toEqual({ key: KEY });
    });

    it("is left alone while it is young enough to be the write in progress of another server", () => {
      const { file, dir } = crashed(LEFT);

      createFileSecretStore(file, { now: later(dir, STALE_TEMP_FILE_MS - 1) });
      expect(readdirSync(dir).sort()).toEqual([LEFT, "secrets.json"].sort());

      createFileSecretStore(file, { now: later(dir, STALE_TEMP_FILE_MS) });
      expect(readdirSync(dir)).toEqual(["secrets.json"]);
    });

    it("is removed even when no key file is left, and nothing else of the folder is", () => {
      const others = ["app.db", "secrets.json.bak", ".secrets.json.tmp", ".secrets.json.not-an-id.tmp", ".other.json.3f0c2f5e-8d1a-4b7c-9e2f-0a1b2c3d4e5f.tmp", `${LEFT}.keep`];
      const { file, dir } = crashed(LEFT, ...others);
      mkdirSync(path.join(dir, OTHER_LEFT));
      rmSync(file);

      const store = createFileSecretStore(file, { now: later(dir, 3_600_000) });

      // Only the files this store writes go: the database lives in the same folder.
      expect(readdirSync(dir).sort()).toEqual([...others, OTHER_LEFT].sort());
      expect(store.get("anthropic")).toBeUndefined();
      store.set("anthropic", { key: KEY });
      expect(store.get("anthropic")).toEqual({ key: KEY });
    });

    it("stops nothing when the folder does not exist yet, or cannot be read", () => {
      const missing = tempFile("not", "created", "yet");
      expect(createFileSecretStore(missing).get("anthropic")).toBeUndefined();
      expect(existsSync(path.dirname(missing))).toBe(false);

      // What should be the folder of the key file is a file: nothing can be listed in it.
      const occupied = path.join(path.dirname(tempFile()), "occupied");
      writeFileSync(occupied, "x");
      expect(createFileSecretStore(path.join(occupied, "secrets.json")).get("anthropic")).toBeUndefined();
      expect(readFileSync(occupied, "utf8")).toBe("x");
    });

    it("uses the clock of the machine by default: a leftover of long ago goes, a file written just now stays", () => {
      const { file, dir } = crashed(LEFT, OTHER_LEFT);
      const longAgo = new Date("2020-01-01T00:00:00Z");
      utimesSync(path.join(dir, LEFT), longAgo, longAgo);

      createFileSecretStore(file);

      expect(readdirSync(dir).sort()).toEqual([OTHER_LEFT, "secrets.json"].sort());
    });
  });

  it("holds nothing when its path is a folder, and fails to store without leaving anything behind", () => {
    const occupied = path.dirname(tempFile("secrets.json"));
    mkdirSync(occupied);
    const store = createFileSecretStore(occupied);

    expect(store.get("anthropic")).toBeUndefined();
    let thrown: unknown;
    try {
      store.set("anthropic", { key: KEY });
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(Error);
    // What went wrong names the file, never what was to be written in it.
    expect(String(thrown)).not.toContain(KEY);
    expect(readdirSync(occupied)).toEqual([]);
    expect(readdirSync(path.dirname(occupied))).toEqual(["secrets.json"]);
  });
});
