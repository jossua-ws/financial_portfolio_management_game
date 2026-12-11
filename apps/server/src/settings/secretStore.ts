/**
 * Where the API keys of the AI providers are kept: one small JSON file on the player's machine,
 * outside the database. The database gets copied (trials, backups) and can be shared; the keys must
 * not travel with it.
 *
 * The file is read at every use, so two servers sharing it never work from a stale copy, and it is
 * replaced in one step (written beside, then renamed): a crash never leaves half a file. What a crash
 * can leave is the file written beside, with the keys in it: those are removed when the store is next
 * created. The file is created readable by its owner alone where the system has such permissions (not
 * on Windows, where the file gets the access rules of its folder). It only exists while it holds a key.
 *
 * A key is written here and read by the AI clients; no route ever sends one back.
 */
import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, mkdirSync, openSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeSync } from "node:fs";
import path from "node:path";
import { AI_PROVIDERS, AiKeyBody } from "@portfolio-game/protocol";
import type { AiProvider } from "@portfolio-game/protocol";
import { z } from "zod";

export interface StoredKey {
  key: string;
  /**
   * For an OpenAI-compatible service: the base address the key was entered for. The key is only ever
   * used with that address, whatever the settings say later (see settings/service.ts).
   */
  baseUrl?: string;
}

export interface SecretStore {
  get(provider: AiProvider): StoredKey | undefined;
  set(provider: AiProvider, entry: StoredKey): void;
  delete(provider: AiProvider): void;
}

type Keys = Partial<Record<AiProvider, StoredKey>>;

/** A store that forgets everything when the process ends: for tests, and for an app given no file. */
export function createMemorySecretStore(): SecretStore {
  const keys: Keys = {};
  return {
    get: (provider) => keys[provider],
    set(provider, entry) {
      keys[provider] = { ...entry };
    },
    delete(provider) {
      delete keys[provider];
    },
  };
}

const FILE_VERSION = 1;

const StoredKeySchema = z.object({ key: AiKeyBody.shape.key, baseUrl: z.string().min(1).max(300).optional() });
const FileSchema = z.object({ version: z.literal(FILE_VERSION), keys: z.record(z.string(), z.unknown()) });

/**
 * What the file holds. A file that is missing, unreadable or not what this module wrote holds
 * nothing: the game works without any key, so a damaged file must never stop it.
 */
function readKeys(filePath: string): Keys {
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(filePath, "utf8"));
  } catch {
    return {};
  }
  const file = FileSchema.safeParse(json);
  if (!file.success) return {};
  const keys: Keys = {};
  for (const provider of AI_PROVIDERS) {
    const entry = StoredKeySchema.safeParse(file.data.keys[provider]);
    if (!entry.success) continue;
    keys[provider] = entry.data.baseUrl === undefined ? { key: entry.data.key } : { key: entry.data.key, baseUrl: entry.data.baseUrl };
  }
  return keys;
}

/** What the name of a temporary file ends with, after the name of the key file, a dot and an id. */
const TEMP_SUFFIX = ".tmp";
/** The id in the name of a temporary file: what `randomUUID` gives. */
const TEMP_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

/** What the names of the temporary files of `filePath` begin with: hidden files beside it, named after it. */
function tempPrefix(filePath: string): string {
  return `.${path.basename(filePath)}.`;
}

/** How old a temporary file must be to be one that a write left behind, in milliseconds. A write lasts a few of them. */
export const STALE_TEMP_FILE_MS = 10_000;

/**
 * Removes the temporary files earlier writes of `filePath` left behind. A process killed between the
 * write and the rename leaves one, and it holds the keys in full, under a name nothing ever reads
 * again. A file younger than ten seconds is left alone: it may be the write in progress of another
 * server that shares the key file. Never fails: the game works without any of this.
 */
function removeStaleTempFiles(filePath: string, now: number): void {
  const dir = path.dirname(filePath);
  const prefix = tempPrefix(filePath);
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    // No folder yet: nothing was ever written.
    return;
  }
  for (const name of names) {
    // `.secrets.json.<uuid>.tmp` and nothing else of the folder: the database lives beside the keys.
    if (!name.startsWith(prefix) || !name.endsWith(TEMP_SUFFIX)) continue;
    if (!TEMP_ID.test(name.slice(prefix.length, -TEMP_SUFFIX.length))) continue;
    try {
      const file = path.join(dir, name);
      if (now - statSync(file).mtimeMs >= STALE_TEMP_FILE_MS) rmSync(file, { force: true });
    } catch {
      // Gone already, or not ours to remove: the next start will try again.
    }
  }
}

function writeKeys(filePath: string, keys: Keys): void {
  if (Object.keys(keys).length === 0) {
    rmSync(filePath, { force: true });
    return;
  }
  const dir = path.dirname(filePath);
  mkdirSync(dir, { recursive: true });
  // Written beside the file, then renamed over it: the file is always whole, the old one or the new one.
  const temp = path.join(dir, `${tempPrefix(filePath)}${randomUUID()}${TEMP_SUFFIX}`);
  try {
    // "wx": never through a file that already exists. 0o600: the owner alone, from the first byte.
    const fd = openSync(temp, "wx", 0o600);
    try {
      writeSync(fd, `${JSON.stringify({ version: FILE_VERSION, keys }, null, 2)}\n`);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(temp, filePath);
  } catch (error) {
    rmSync(temp, { force: true });
    throw error;
  }
}

export interface FileSecretStoreOptions {
  /** Epoch milliseconds, to tell how old a leftover temporary file is. Defaults to the clock of the machine. */
  now?: () => number;
}

/**
 * The store of the real server. `filePath` is absolute; its folder is created when the first key is
 * saved. Creating the store removes what interrupted writes left beside the file (see
 * `removeStaleTempFiles`): it is created once, when the server starts.
 */
export function createFileSecretStore(filePath: string, options: FileSecretStoreOptions = {}): SecretStore {
  removeStaleTempFiles(filePath, (options.now ?? Date.now)());
  return {
    get: (provider) => readKeys(filePath)[provider],
    set(provider, entry) {
      writeKeys(filePath, { ...readKeys(filePath), [provider]: { ...entry } });
    },
    delete(provider) {
      const keys = readKeys(filePath);
      if (!(provider in keys)) return;
      delete keys[provider];
      writeKeys(filePath, keys);
    },
  };
}
