import { CreateSessionBody } from "@portfolio-game/protocol";
import type { CreateSessionResponse, SessionResultResponse, SessionsResponse, SessionSummary } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { FAILURES } from "../http/errors.ts";
import type { SessionManager } from "../sessions/manager.ts";

interface SessionParams {
  Params: { id: string };
}

export function registerSessionRoutes(app: FastifyInstance, manager: SessionManager): void {
  app.post("/api/sessions", async (request, reply): Promise<CreateSessionResponse> => {
    const body = CreateSessionBody.safeParse(request.body);
    if (!body.success) throw FAILURES.invalidBody();
    const created = await manager.create(body.data);
    reply.code(201);
    return created;
  });

  app.get("/api/sessions", async (): Promise<SessionsResponse> => ({ sessions: manager.list() }));

  /** The summary only: the full view of a game is the `snapshot` of the WebSocket. */
  app.get<SessionParams>("/api/sessions/:id", async (request): Promise<SessionSummary> => manager.summary(request.params.id));

  app.get<SessionParams>(
    "/api/sessions/:id/result",
    async (request): Promise<SessionResultResponse> => manager.result(request.params.id),
  );
}
