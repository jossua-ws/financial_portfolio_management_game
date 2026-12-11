/**
 * The player's settings: who writes the end-of-game analysis, and how a game starts.
 *
 * The preferences live in the database (one row each, a default when there is none). The API keys
 * live apart, in the secret store, and are write-only: `view` tells where the key in use comes from
 * and its last characters, never the key. Only `ai()` hands keys out, to the AI clients of this server.
 *
 * Nothing here turns the AI on. It is off until the player says otherwise, and a key found in the
 * environment changes nothing to that.
 */
import { AI_PROVIDERS, AI_TRIGGERS, AiKeyBody, DEFAULT_ANTHROPIC_MODEL, OPPONENTS } from "@portfolio-game/protocol";
import type { AiKeyView, AiProvider, AiTrigger, GameSpeed, Opponent, SettingsPatchBody, SettingsResponse } from "@portfolio-game/protocol";
import { z } from "zod";
import { parseBaseUrl } from "../ai/baseUrl.ts";
import { Secret } from "../ai/client.ts";
import type { Db } from "../db/db.ts";
import { withTransaction } from "../db/db.ts";
import type { SettingsRepo } from "../db/repos/settingsRepo.ts";
import { ApiFailure } from "../http/errors.ts";
import type { SecretStore } from "./secretStore.ts";

/** The environment variables the settings read. Injected: nothing here looks at `process.env`. */
export interface SettingsEnv {
  /** A key for the Claude API, used when none was entered in the settings. */
  ANTHROPIC_API_KEY?: string | undefined;
}

/**
 * A key shorter than this gets no hint: its last four characters would be too large a share of it.
 * The keys of the known providers are all longer.
 */
export const HINT_MIN_KEY_LENGTH = 20;

/** What the AI clients are built from. It holds the keys: it is never sent nor logged as is. */
export interface AiSettings {
  enabled: boolean;
  trigger: AiTrigger;
  provider: AiProvider;
  /** As in `SettingsResponse`: enabled, and the chosen provider fully configured. */
  ready: boolean;
  anthropic: { model: string; apiKey: Secret | undefined };
  openaiCompatible: { baseUrl: string | null; model: string | null; apiKey: Secret | undefined };
}

export interface SettingsService {
  view(): SettingsResponse;
  /** Changes the fields present and returns the settings as they then are. Throws an ApiFailure when a value is refused; nothing is changed then. */
  patch(body: SettingsPatchBody): SettingsResponse;
  /** Stores the key of a provider, replacing the previous one. Throws an ApiFailure when it cannot be stored yet. */
  setKey(provider: AiProvider, key: string): SettingsResponse;
  /** Erases the key entered in the settings. A key found in the environment is then used again. */
  deleteKey(provider: AiProvider): SettingsResponse;
  /** For the AI clients only. */
  ai(): AiSettings;
  /**
   * Calls `listener` after every change made through this service: a patch, a key stored, a key
   * erased. It is told nothing of the change: it reads the settings as they then are. For what holds
   * on to earlier settings (a request to a provider in flight) and must let go of them.
   */
  onChange(listener: () => void): void;
}

export interface SettingsServiceDeps {
  db: Db;
  repo: SettingsRepo;
  secrets: SecretStore;
  env: SettingsEnv;
  now: () => Date;
}

/** The preferences as stored: one row of the `settings` table each. */
interface Stored {
  aiEnabled: boolean;
  aiTrigger: AiTrigger;
  aiProvider: AiProvider;
  anthropicModel: string;
  openaiBaseUrl: string | null;
  openaiModel: string | null;
  defaultOpponent: Opponent;
  defaultSpeed: GameSpeed;
  pauseOnFill: boolean;
}

const modelName = z.string().min(1).max(128);

/** The row of each preference, what it may hold, and what it is worth before the player touches it. */
const SETTINGS: { [K in keyof Stored]: { key: string; schema: z.ZodType<Stored[K]>; fallback: Stored[K] } } = {
  aiEnabled: { key: "ai.enabled", schema: z.boolean(), fallback: false },
  aiTrigger: { key: "ai.trigger", schema: z.enum(AI_TRIGGERS), fallback: "auto" },
  aiProvider: { key: "ai.provider", schema: z.enum(AI_PROVIDERS), fallback: "anthropic" },
  anthropicModel: { key: "ai.anthropic.model", schema: modelName, fallback: DEFAULT_ANTHROPIC_MODEL },
  openaiBaseUrl: { key: "ai.openai_compatible.base_url", schema: z.string().nullable(), fallback: null },
  openaiModel: { key: "ai.openai_compatible.model", schema: modelName.nullable(), fallback: null },
  defaultOpponent: { key: "game.default_opponent", schema: z.enum(OPPONENTS), fallback: "balanced" },
  defaultSpeed: { key: "game.default_speed", schema: z.union([z.literal(1), z.literal(2), z.literal(5)]), fallback: 1 },
  pauseOnFill: { key: "game.pause_on_fill", schema: z.boolean(), fallback: true },
};

function invalidSetting(message: string, statusCode = 400): ApiFailure {
  return new ApiFailure(statusCode, "invalid_setting", message);
}

/** A key as the settings accept one, or undefined: a malformed key could not even be put in a header. */
function usableKey(value: string | undefined): string | undefined {
  const key = AiKeyBody.shape.key.safeParse(value);
  return key.success ? key.data : undefined;
}

function keyView(source: "settings" | "environment", key: string): AiKeyView {
  return { source, hint: key.length >= HINT_MIN_KEY_LENGTH ? key.slice(-4) : null };
}

const NO_KEY: AiKeyView = { source: "none", hint: null };

export function createSettingsService({ db, repo, secrets, env, now }: SettingsServiceDeps): SettingsService {
  const listeners: Array<() => void> = [];

  /** Tells the listeners that the settings may have changed. A listener that fails changes nothing to them. */
  function changed(): void {
    for (const listener of listeners) {
      try {
        listener();
      } catch {
        // What is stored is stored: the player's change must not look as if it had failed.
      }
    }
  }

  function read(): Stored {
    const rows = repo.all();
    /** The stored value when there is one and it is still valid, the default otherwise. */
    function value<K extends keyof Stored>(name: K): Stored[K] {
      const { key, schema, fallback } = SETTINGS[name];
      const json = rows.get(key);
      if (json === undefined) return fallback;
      try {
        const parsed = schema.safeParse(JSON.parse(json));
        return parsed.success ? parsed.data : fallback;
      } catch {
        return fallback;
      }
    }
    const baseUrl = value("openaiBaseUrl");
    // The database may come from elsewhere: an address is only used in the exact form the rules produce.
    const checked = baseUrl === null ? undefined : parseBaseUrl(baseUrl);
    return {
      aiEnabled: value("aiEnabled"),
      aiTrigger: value("aiTrigger"),
      aiProvider: value("aiProvider"),
      anthropicModel: value("anthropicModel"),
      openaiBaseUrl: checked?.ok && checked.baseUrl === baseUrl ? baseUrl : null,
      openaiModel: value("openaiModel"),
      defaultOpponent: value("defaultOpponent"),
      defaultSpeed: value("defaultSpeed"),
      pauseOnFill: value("pauseOnFill"),
    };
  }

  function write<K extends keyof Stored>(name: K, value: Stored[K], at: string): void {
    repo.set(SETTINGS[name].key, JSON.stringify(value), at);
  }

  /** The key in use for the Claude API: the one of the settings, else the one of the environment. */
  function anthropicKey(): { view: AiKeyView; key: string | undefined } {
    const entered = secrets.get("anthropic")?.key;
    if (entered !== undefined) return { view: keyView("settings", entered), key: entered };
    const inherited = usableKey(env.ANTHROPIC_API_KEY);
    if (inherited !== undefined) return { view: keyView("environment", inherited), key: inherited };
    return { view: NO_KEY, key: undefined };
  }

  /**
   * The key of the OpenAI-compatible service, if it was entered for the address in use. A key kept
   * for another address is as good as absent: the settings and the key file are two stores, and one
   * can change without the other (a database copied from elsewhere, two servers sharing a key file).
   */
  function openaiKey(baseUrl: string | null): { view: AiKeyView; key: string | undefined } {
    const entered = secrets.get("openai_compatible");
    if (entered === undefined || baseUrl === null || entered.baseUrl !== baseUrl) return { view: NO_KEY, key: undefined };
    return { view: keyView("settings", entered.key), key: entered.key };
  }

  function isReady(stored: Stored, hasAnthropicKey: boolean): boolean {
    if (!stored.aiEnabled) return false;
    // The key of an OpenAI-compatible service is optional: a local model needs none.
    return stored.aiProvider === "anthropic" ? hasAnthropicKey : stored.openaiBaseUrl !== null && stored.openaiModel !== null;
  }

  function view(): SettingsResponse {
    const stored = read();
    const anthropic = anthropicKey();
    return {
      ai: {
        enabled: stored.aiEnabled,
        trigger: stored.aiTrigger,
        provider: stored.aiProvider,
        anthropic: { model: stored.anthropicModel, key: anthropic.view },
        openaiCompatible: { baseUrl: stored.openaiBaseUrl, model: stored.openaiModel, key: openaiKey(stored.openaiBaseUrl).view },
        ready: isReady(stored, anthropic.key !== undefined),
      },
      game: {
        defaultOpponent: stored.defaultOpponent,
        defaultSpeed: stored.defaultSpeed,
        pauseOnFill: stored.pauseOnFill,
      },
    };
  }

  return {
    view,

    patch({ ai, game }) {
      // Everything is checked before anything is written.
      let baseUrl: string | undefined;
      if (ai?.openaiCompatible?.baseUrl !== undefined) {
        const checked = parseBaseUrl(ai.openaiCompatible.baseUrl);
        if (!checked.ok) throw invalidSetting(checked.message);
        baseUrl = checked.baseUrl;
      }
      try {
        // A key is never sent to an address it was not entered for: it goes before the address changes,
        // so that a failure in between leaves no key rather than a key for the wrong address.
        if (baseUrl !== undefined && baseUrl !== read().openaiBaseUrl) secrets.delete("openai_compatible");

        const at = now().toISOString();
        withTransaction(db, () => {
          if (ai?.enabled !== undefined) write("aiEnabled", ai.enabled, at);
          if (ai?.trigger !== undefined) write("aiTrigger", ai.trigger, at);
          if (ai?.provider !== undefined) write("aiProvider", ai.provider, at);
          if (ai?.anthropic?.model !== undefined) write("anthropicModel", ai.anthropic.model, at);
          if (baseUrl !== undefined) write("openaiBaseUrl", baseUrl, at);
          if (ai?.openaiCompatible?.model !== undefined) write("openaiModel", ai.openaiCompatible.model, at);
          if (game?.defaultOpponent !== undefined) write("defaultOpponent", game.defaultOpponent, at);
          if (game?.defaultSpeed !== undefined) write("defaultSpeed", game.defaultSpeed, at);
          if (game?.pauseOnFill !== undefined) write("pauseOnFill", game.pauseOnFill, at);
        });
      } finally {
        // Told even when the change stopped half-way: the key may be gone while the address stayed.
        changed();
      }
      return view();
    },

    setKey(provider, key) {
      const baseUrl = provider === "anthropic" ? undefined : read().openaiBaseUrl;
      if (baseUrl === null) {
        throw invalidSetting("Indique d'abord l'adresse du service : la clé est enregistrée pour cette adresse, et pour elle seule.", 409);
      }
      try {
        secrets.set(provider, baseUrl === undefined ? { key } : { key, baseUrl });
      } finally {
        changed();
      }
      return view();
    },

    deleteKey(provider) {
      try {
        secrets.delete(provider);
      } finally {
        changed();
      }
      return view();
    },

    onChange(listener) {
      listeners.push(listener);
    },

    ai() {
      const stored = read();
      const anthropic = anthropicKey();
      const openai = openaiKey(stored.openaiBaseUrl);
      return {
        enabled: stored.aiEnabled,
        trigger: stored.aiTrigger,
        provider: stored.aiProvider,
        ready: isReady(stored, anthropic.key !== undefined),
        anthropic: { model: stored.anthropicModel, apiKey: anthropic.key === undefined ? undefined : new Secret(anthropic.key) },
        openaiCompatible: {
          baseUrl: stored.openaiBaseUrl,
          model: stored.openaiModel,
          apiKey: openai.key === undefined ? undefined : new Secret(openai.key),
        },
      };
    },
  };
}
