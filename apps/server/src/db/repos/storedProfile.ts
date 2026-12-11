/**
 * A bot's parameters as they are frozen with a game or a demonstration (the engine's `BotProfile`).
 * The bot's play is recomputed from them at every restart, so what comes back from the database is
 * checked before it drives anything: a file copied from elsewhere, or edited by hand, must not make
 * the strategy loop on a period of a million bars.
 */
import type { BotProfile } from "@portfolio-game/engine";
import { BOT_PROFILES as BOT_PROFILE_IDS } from "@portfolio-game/protocol";
import { z } from "zod";

/** Longest look-back accepted, in bars: beyond the warm-up history no indicator has a value anyway. */
const MAX_PERIOD_BARS = 400;

const period = z.number().int().min(1).max(MAX_PERIOD_BARS);
const share = z.number().min(0).max(1);

const StoredBotProfile: z.ZodType<BotProfile> = z.object({
  id: z.enum(BOT_PROFILE_IDS),
  fastPeriod: period,
  slowPeriod: period,
  rsiPeriod: period,
  rsiMax: z.number().min(0).max(100),
  atrPeriod: period,
  stopAtrMultiple: z.number().positive().max(100),
  trailingStop: z.boolean(),
  takeProfitAtrMultiple: z.number().positive().max(100).nullable(),
  riskPerTrade: share,
  maxPositionWeight: share,
  cashReserve: share,
  cooldownBars: z.number().int().min(0).max(MAX_PERIOD_BARS),
});

/** The profile a column holds, or null when it holds none, or something that is not one. */
export function parseStoredProfile(json: unknown): BotProfile | null {
  if (typeof json !== "string") return null;
  try {
    const parsed = StoredBotProfile.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

const StoredProfileName = z.object({ id: z.enum(BOT_PROFILE_IDS) });

/**
 * The id of the profile a column holds, whether or not its parameters can still drive a bot; null
 * when the column holds none, or no id the game knows. Enough to name a bot whose play is over and
 * was stored: nothing is computed from an id.
 */
export function parseStoredProfileId(json: unknown): BotProfile["id"] | null {
  if (typeof json !== "string") return null;
  try {
    const parsed = StoredProfileName.safeParse(JSON.parse(json));
    return parsed.success ? parsed.data.id : null;
  } catch {
    return null;
  }
}
