/**
 * npm run data:prefetch -w @portfolio-game/server -- [from] [to] [--refresh]
 *
 * Fills the bar cache (data/app.db) for the whole universe and EUR/USD, one symbol after the other,
 * so that replays work offline. Dates are ISO; the default range is 1999-01-01 to yesterday.
 * Safe to re-run: ranges already fetched are skipped. `--refresh` fetches everything again and
 * overwrites the stored bars (useful after a stock split, which rewrites the adjusted history).
 */
import { openMarketData } from "../data/barCache.ts";
import { addDays, isIsoDate, utcMsToIsoDate } from "../data/dates.ts";
import { ALL_SERIES } from "../data/universe.ts";

const args = process.argv.slice(2);
const flags = args.filter((arg) => arg.startsWith("--"));
const dates = args.filter((arg) => !arg.startsWith("--"));
const refresh = flags.includes("--refresh");
const from = dates[0] ?? "1999-01-01";
const to = dates[1] ?? addDays(utcMsToIsoDate(Date.now()), -1);

if (flags.some((flag) => flag !== "--refresh") || dates.length > 2 || !isIsoDate(from) || !isIsoDate(to) || from > to) {
  console.error("Usage: npm run data:prefetch -w @portfolio-game/server -- [from YYYY-MM-DD] [to YYYY-MM-DD] [--refresh]");
  process.exit(2);
}

const { db, cache } = openMarketData();
console.log(`Prefetching ${ALL_SERIES.length} symbols from ${from} to ${to}${refresh ? " (refresh)" : ""}`);

let failures = 0;
for (const [index, series] of ALL_SERIES.entries()) {
  const label = `[${String(index + 1).padStart(2)}/${ALL_SERIES.length}] ${series.id.padEnd(10)}`;
  try {
    const toFetch = refresh ? 1 : cache.missingRanges(series.id, from, to).length;
    const bars = await cache.getDailyBars(series.id, from, to, { refresh });
    const span = bars.length > 0 ? `${bars[0]?.date} -> ${bars.at(-1)?.date}` : "no bar in this range";
    const source = toFetch === 0 ? "already cached" : `fetched ${toFetch} range${toFetch > 1 ? "s" : ""}`;
    console.log(`${label}${String(bars.length).padStart(5)} bars  ${span}  (${source})`);
  } catch (error) {
    failures++;
    console.log(`${label}FAILED: ${error instanceof Error ? error.message : String(error)}`);
  }
}

db.close();
if (failures > 0) {
  console.log(`${failures} of ${ALL_SERIES.length} symbols failed. Run the command again to retry them.`);
  process.exitCode = 1;
} else {
  console.log("Cache is complete for this range.");
}
