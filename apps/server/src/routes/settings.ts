import { AI_PROVIDERS, AiKeyBody, AiTestBody, ResetBody, SettingsPatchBody } from "@portfolio-game/protocol";
import type { AiProvider, AiTestResponse, ResetResponse, SettingsResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { AiService } from "../ai/service.ts";
import { ApiFailure, FAILURES } from "../http/errors.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { SettingsService } from "../settings/service.ts";
import type { WalletService } from "../wallet/service.ts";

interface ProviderParams {
  Params: { provider: string };
}

export interface SettingsRouteDeps {
  settings: SettingsService;
  ai: AiService;
  manager: SessionManager;
  wallet: WalletService;
}

function providerOf(name: string): AiProvider {
  const provider = AI_PROVIDERS.find((known) => known === name);
  if (!provider) throw new ApiFailure(404, "unknown_provider", "Ce service d'IA n'existe pas.");
  return provider;
}

/**
 * The settings page. Every route that changes a setting answers with the settings as they then are.
 * An API key only ever comes in: no answer of these routes carries one.
 */
export function registerSettingsRoutes(app: FastifyInstance, { settings, ai, manager, wallet }: SettingsRouteDeps): void {
  app.get("/api/settings", async (): Promise<SettingsResponse> => settings.view());

  /** Only the fields present change. */
  app.patch("/api/settings", async (request): Promise<SettingsResponse> => {
    const body = SettingsPatchBody.safeParse(request.body);
    if (!body.success) throw FAILURES.invalidBody();
    return settings.patch(body.data);
  });

  /** Stores the key of a provider. It is not checked with the provider: nothing is sent anywhere here. */
  app.put<ProviderParams>("/api/settings/ai/:provider/key", async (request): Promise<SettingsResponse> => {
    const provider = providerOf(request.params.provider);
    const body = AiKeyBody.safeParse(request.body);
    if (!body.success) throw FAILURES.invalidBody();
    return settings.setKey(provider, body.data.key);
  });

  /** The request has no body. */
  app.delete<ProviderParams>("/api/settings/ai/:provider/key", async (request): Promise<SettingsResponse> =>
    settings.deleteKey(providerOf(request.params.provider)),
  );

  /**
   * Asks the provider for its models: the one request these routes send, only when the player asks,
   * and only once the AI is on (409 `ai_not_ready` before that: see ai/service.ts).
   */
  app.post("/api/settings/ai/test", async (request): Promise<AiTestResponse> => {
    const body = AiTestBody.safeParse(request.body);
    if (!body.success) throw FAILURES.invalidBody();
    const result = await ai.test(body.data.provider);
    // The code of the failure and nothing else: what the provider answered stays in the client.
    if (!result.ok) request.log.info({ provider: body.data.provider, failure: result.failure }, "AI connection test failed");
    return result;
  });

  /**
   * Erases every game and the wallet; prices and settings are kept. The erasure is one transaction;
   * the wallet is read right after it, before anything else can run.
   */
  app.post("/api/settings/reset", async (request): Promise<ResetResponse> => {
    if (!ResetBody.safeParse(request.body).success) throw FAILURES.invalidBody();
    manager.eraseAll();
    return { wallet: wallet.view() };
  });
}
