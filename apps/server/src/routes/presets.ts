import type { PresetsResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { ScenarioPreset } from "../sessions/presets.ts";
import { presetView } from "../sessions/presets.ts";

export function registerPresetRoutes(app: FastifyInstance, presets: readonly ScenarioPreset[]): void {
  // Built at start-up: a preset naming an unknown instrument stops the server instead of a request.
  const response: PresetsResponse = { presets: presets.map(presetView) };

  app.get("/api/presets", async () => response);
}
