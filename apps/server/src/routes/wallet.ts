import { TopUpBody } from "@portfolio-game/protocol";
import type { WalletResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { FAILURES } from "../http/errors.ts";
import type { WalletService } from "../wallet/service.ts";

export function registerWalletRoutes(app: FastifyInstance, wallet: WalletService): void {
  app.get("/api/wallet", async (): Promise<WalletResponse> => wallet.view());

  /** Answers with the wallet as it is after the top-up. */
  app.post("/api/wallet/topup", async (request): Promise<WalletResponse> => {
    const body = TopUpBody.safeParse(request.body);
    if (!body.success) throw FAILURES.invalidBody();
    return wallet.topUp(body.data.amountEur);
  });
}
