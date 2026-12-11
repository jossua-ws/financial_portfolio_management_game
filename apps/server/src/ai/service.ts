/**
 * The AI of the settings, ready to use. This is the one place that decides whether a request may
 * leave for a provider, and none does while the AI is off (the default):
 *
 * - `client()` is what a feature calls before asking for an analysis. It gives nothing while the AI
 *   is off or its provider is not fully configured, so the caller writes its analysis by rules and
 *   nothing is sent.
 * - `test()` answers the "test the connection" button. It only lists models, which costs nothing,
 *   and works as soon as the AI is on, before the provider is fully configured: the list is what the
 *   player chooses a model from. While the AI is off it is refused like everything else: the key it
 *   would send may be one the player never gave the game (a key found in the environment).
 */
import type { AiProvider, AiTestResponse } from "@portfolio-game/protocol";
import { ApiFailure } from "../http/errors.ts";
import type { AiSettings, SettingsService } from "../settings/service.ts";
import { createAnthropicClient } from "./anthropic.ts";
import type { AiClient } from "./client.ts";
import { AI_FAILURE_MESSAGES } from "./client.ts";
import { createOpenAiCompatibleClient } from "./openaiCompatible.ts";

export interface AiService {
  /**
   * The client of the provider chosen in the settings, or undefined when no analysis may be asked
   * for: the AI is off, or `ready` is false in the settings. Read at every call: the settings can
   * change between two games.
   */
  client(): AiClient | undefined;
  /**
   * Lists the models of a provider with the stored configuration. A failure of the provider is an
   * answer (`ok: false`), not an error. Throws an ApiFailure, and sends nothing, while the AI is off,
   * and when there is not even an address to ask.
   */
  test(provider: AiProvider): Promise<AiTestResponse>;
}

export interface AiServiceDeps {
  settings: SettingsService;
  /** How the providers are reached. Injected, so that tests run without network. */
  fetch: typeof fetch;
}

export function createAiService({ settings, fetch }: AiServiceDeps): AiService {
  /** The client of a provider as it is configured, or undefined when it has no address to call. */
  function build(provider: AiProvider, config: AiSettings): AiClient | undefined {
    if (provider === "anthropic") return createAnthropicClient({ apiKey: config.anthropic.apiKey, model: config.anthropic.model, fetch });
    const { baseUrl, model, apiKey } = config.openaiCompatible;
    return baseUrl === null ? undefined : createOpenAiCompatibleClient({ baseUrl, apiKey, model, fetch });
  }

  return {
    client() {
      const config = settings.ai();
      return config.ready ? build(config.provider, config) : undefined;
    },

    async test(provider) {
      const config = settings.ai();
      if (!config.enabled) {
        throw new ApiFailure(409, "ai_not_ready", "Active d'abord l'analyse par IA dans les réglages : tant qu'elle est désactivée, rien n'est envoyé à un service.");
      }
      const client = build(provider, config);
      if (!client) throw new ApiFailure(409, "ai_not_ready", "Indique d'abord l'adresse du service, puis relance le test.");
      const result = await client.listModels();
      if (result.ok) return { ok: true, models: result.models };
      return { ok: false, models: [], failure: result.failure, message: AI_FAILURE_MESSAGES[result.failure] };
    },
  };
}
