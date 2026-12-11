import type { DebriefResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { DebriefService } from "../debrief/service.ts";

interface SessionParams {
  Params: { id: string };
}

export function registerDebriefRoutes(app: FastifyInstance, debrief: DebriefService): void {
  /**
   * The analysis of a finished game: the text written by rules, or the one an AI wrote when there is
   * one, and where the AI's stands. Reading it never sends anything anywhere.
   */
  app.get<SessionParams>("/api/sessions/:id/debrief", async (request): Promise<DebriefResponse> => debrief.view(request.params.id));

  /**
   * Asks the AI for the analysis, or asks again after a failure. Answers at once, with the state
   * "pending": the interface then reads the address above until the state changes. 202 when a
   * request left for the provider, 200 when there was nothing to start (one is already in flight,
   * or the analysis is already written). The request carries an empty JSON object.
   */
  app.post<SessionParams>("/api/sessions/:id/debrief/ai", async (request, reply): Promise<DebriefResponse> => {
    const { response, started } = debrief.request(request.params.id);
    if (started) reply.code(202);
    return response;
  });
}
