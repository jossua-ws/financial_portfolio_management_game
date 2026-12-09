import type { UniverseInstrumentView, UniverseResponse } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { AvailabilityReader } from "../data/availability.ts";
import { toEngineInstrument, UNIVERSE } from "../data/universe.ts";
import { marketNotLoaded } from "../sessions/newGame.ts";

export function registerUniverseRoutes(app: FastifyInstance, availability: AvailabilityReader): void {
  /**
   * What a custom game can be built from, as the cached history stands. These are the very dates a
   * new game is checked against: a start the interface offers from them is one the server accepts.
   * An instrument whose history is not in the cache is left out; with none at all, the answer is 503.
   */
  app.get("/api/universe", async (): Promise<UniverseResponse> => {
    const { playableFrom, earliestStart, latestEnd } = availability();
    if (earliestStart === undefined) throw marketNotLoaded();
    const instruments: UniverseInstrumentView[] = [];
    for (const instrument of UNIVERSE) {
      const from = playableFrom.get(instrument.id);
      // Provider details (symbol, time zone) stay on the server.
      if (from !== undefined) instruments.push({ ...toEngineInstrument(instrument), playableFrom: from });
    }
    return { instruments, earliestStart, latestEnd };
  });
}
