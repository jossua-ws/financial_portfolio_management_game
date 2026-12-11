import type { DemosResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { DemoPeriod } from "../sessions/demos.ts";
import { demoPeriodView } from "../sessions/demos.ts";

export function registerDemoRoutes(app: FastifyInstance, demos: readonly DemoPeriod[]): void {
  // Built at start-up: a demonstration naming an unknown instrument stops the server instead of a request.
  const response: DemosResponse = { demos: demos.map(demoPeriodView) };

  /** The periods of the commented demonstration. One is started with POST /api/sessions, kind "demo". */
  app.get("/api/demos", async () => response);
}
