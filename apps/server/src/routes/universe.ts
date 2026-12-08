import type { UniverseResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import { toEngineInstrument, UNIVERSE } from "../data/universe.ts";

export function registerUniverseRoutes(app: FastifyInstance): void {
  // Provider details (symbol, time zone) stay on the server.
  const response: UniverseResponse = { instruments: UNIVERSE.map(toEngineInstrument) };

  app.get("/api/universe", async () => response);
}
