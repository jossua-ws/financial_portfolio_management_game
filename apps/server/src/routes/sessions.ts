import { CreateSessionBody } from "@portfolio-game/protocol";
import type {
  CreateSessionResponse,
  DiscardSessionResponse,
  SessionResultResponse,
  SessionsResponse,
  SessionSummary,
} from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { isIsoDate } from "../data/dates.ts";
import { FAILURES } from "../http/errors.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { WalletService } from "../wallet/service.ts";

interface SessionParams {
  Params: { id: string };
}

/**
 * The body of a new game, or undefined when it is not a valid one. The protocol's schema checks the
 * shape of a start date; this adds that it is a day of the calendar: "2015-02-30" has the right shape,
 * and date arithmetic would quietly turn it into the 2nd of March.
 */
function parseNewGame(body: unknown): CreateSessionBody | undefined {
  const parsed = CreateSessionBody.safeParse(body);
  if (!parsed.success) return undefined;
  if (parsed.data.kind === "custom" && !isIsoDate(parsed.data.start)) return undefined;
  return parsed.data;
}

export function registerSessionRoutes(app: FastifyInstance, manager: SessionManager, wallet: WalletService): void {
  app.post("/api/sessions", async (request, reply): Promise<CreateSessionResponse> => {
    const body = parseNewGame(request.body);
    if (!body) throw FAILURES.invalidBody();
    const created = await manager.create(body);
    reply.code(201);
    return created;
  });

  app.get("/api/sessions", async (): Promise<SessionsResponse> => ({ sessions: manager.list() }));

  /** The summary only: the full view of a game is the `snapshot` of the WebSocket. */
  app.get<SessionParams>("/api/sessions/:id", async (request): Promise<SessionSummary> => manager.summary(request.params.id));

  /**
   * Stops an active game and erases it. The request has no body. The erasure and the refund are one
   * transaction; the wallet is read right after it, before anything else can run.
   */
  app.delete<SessionParams>("/api/sessions/:id", async (request): Promise<DiscardSessionResponse> => {
    const { refundedEur } = manager.discard(request.params.id);
    return { refundedEur, wallet: wallet.view() };
  });

  app.get<SessionParams>(
    "/api/sessions/:id/result",
    async (request): Promise<SessionResultResponse> => manager.result(request.params.id),
  );
}
