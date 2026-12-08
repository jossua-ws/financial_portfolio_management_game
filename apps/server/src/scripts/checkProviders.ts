/**
 * npm run data:check -w @portfolio-game/server
 *
 * Asks the real services for the last few daily bars of every symbol of the universe and of EUR/USD.
 * Prints one line per symbol and exits with a non-zero code if any of them failed.
 * Does not touch the database.
 */
import type { CachedSeries } from "../data/barCache.ts";
import { createProviders } from "../data/barCache.ts";
import { addDays, utcMsToIsoDate } from "../data/dates.ts";
import type { DailyBar } from "../data/provider.ts";
import { ALL_SERIES } from "../data/universe.ts";

const LOOKBACK_DAYS = 10;

const providers = createProviders();
const to = utcMsToIsoDate(Date.now());
const from = addDays(to, -LOOKBACK_DAYS);

async function check(series: CachedSeries): Promise<DailyBar[]> {
  if (series.provider === "binance") return providers.binance.getDailyBars(series.providerSymbol, from, to);

  const chart = await providers.yahoo.getChart(series.providerSymbol, from, to);
  if (!chart) return [];
  if (chart.currency !== series.quoteCcy) {
    throw new Error(`Yahoo quotes it in ${chart.currency}, the universe expects ${series.quoteCcy}`);
  }
  if (chart.exchangeTz !== series.exchangeTz) {
    throw new Error(`Yahoo places it in ${chart.exchangeTz}, the universe expects ${series.exchangeTz}`);
  }
  return chart.bars;
}

function formatPrice(price: number): string {
  return price.toFixed(price < 10 ? 4 : 2);
}

console.log(`Checking ${ALL_SERIES.length} symbols, finished daily bars from ${from} to ${to}`);

let failures = 0;
for (const series of ALL_SERIES) {
  const label = `${series.provider.padEnd(8)}${series.providerSymbol.padEnd(10)}${series.name.padEnd(20)}`;
  try {
    const bars = await check(series);
    const first = bars[0];
    const last = bars.at(-1);
    if (!first || !last) throw new Error(`no finished bar in the last ${LOOKBACK_DAYS} days`);
    const count = `${bars.length} bars`.padEnd(8);
    // EUR/USD is quoted the other way round from what the engine uses: show both.
    const unit = series.assetClass === "fx" ? `USD per EUR (${formatPrice(1 / last.c)} EUR per USD)` : series.quoteCcy;
    console.log(`OK    ${label}${count}${first.date} -> ${last.date}  last close ${formatPrice(last.c)} ${unit}`);
  } catch (error) {
    failures++;
    console.log(`FAIL  ${label}${error instanceof Error ? error.message : String(error)}`);
  }
}

if (failures > 0) {
  console.log(`${failures} of ${ALL_SERIES.length} symbols failed`);
  process.exitCode = 1;
} else {
  console.log(`All ${ALL_SERIES.length} symbols answered`);
}
