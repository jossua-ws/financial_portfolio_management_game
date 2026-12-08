/**
 * The tradable universe of the game (docs/plan-v1.md, "Choix par défaut") and the EUR/USD series
 * used to value USD assets in euros. Instrument ids are the provider symbols.
 */
import type { AssetClass, Currency, Instrument } from "@portfolio-game/engine";
import type { DailyBar, ProviderId } from "./provider.ts";

/** Anything the bar cache can store: where to fetch it and in which time zone its days are counted. */
export interface SeriesSource {
  id: string;
  /** Display name, shown in the French UI. */
  name: string;
  provider: ProviderId;
  providerSymbol: string;
  /** IANA time zone of the exchange. A daily bar is finished once this zone has moved to the next date. */
  exchangeTz: string;
  quoteCcy: Currency;
}

export interface UniverseInstrument extends SeriesSource {
  assetClass: Exclude<AssetClass, "mystery">;
}

export interface FxSeries extends SeriesSource {
  assetClass: "fx";
}

function parisStock(id: string, name: string): UniverseInstrument {
  return { id, name, assetClass: "stock_fr", quoteCcy: "EUR", provider: "yahoo", providerSymbol: id, exchangeTz: "Europe/Paris" };
}

function usStock(id: string, name: string): UniverseInstrument {
  return { id, name, assetClass: "stock_us", quoteCcy: "USD", provider: "yahoo", providerSymbol: id, exchangeTz: "America/New_York" };
}

/** Binance pairs against USDT, which the game treats as USD. Daily candles are UTC days. */
function crypto(id: string, name: string): UniverseInstrument {
  return { id, name, assetClass: "crypto", quoteCcy: "USD", provider: "binance", providerSymbol: id, exchangeTz: "UTC" };
}

export const UNIVERSE: readonly UniverseInstrument[] = [
  parisStock("MC.PA", "LVMH"),
  parisStock("TTE.PA", "TotalEnergies"),
  parisStock("AIR.PA", "Airbus"),
  parisStock("SAN.PA", "Sanofi"),
  parisStock("BNP.PA", "BNP Paribas"),
  parisStock("OR.PA", "L'Oréal"),
  parisStock("SU.PA", "Schneider Electric"),
  parisStock("AI.PA", "Air Liquide"),
  parisStock("RMS.PA", "Hermès"),
  parisStock("CAP.PA", "Capgemini"),
  usStock("AAPL", "Apple"),
  usStock("MSFT", "Microsoft"),
  usStock("NVDA", "Nvidia"),
  usStock("AMZN", "Amazon"),
  usStock("GOOGL", "Alphabet"),
  usStock("META", "Meta"),
  usStock("TSLA", "Tesla"),
  usStock("JPM", "JPMorgan Chase"),
  usStock("KO", "Coca-Cola"),
  usStock("DIS", "Disney"),
  crypto("BTCUSDT", "Bitcoin"),
  crypto("ETHUSDT", "Ethereum"),
  crypto("SOLUSDT", "Solana"),
  crypto("BNBUSDT", "BNB"),
  crypto("XRPUSDT", "XRP"),
];

/**
 * Yahoo's EUR/USD series. Its prices are USD per 1 EUR and its daily bars are stamped at midnight
 * London time, Monday to Friday. Use `eurPerUsdByDate` to get what the engine expects.
 */
export const FX_EURUSD: FxSeries = {
  id: "EURUSD=X",
  name: "EUR/USD",
  assetClass: "fx",
  quoteCcy: "USD",
  provider: "yahoo",
  providerSymbol: "EURUSD=X",
  exchangeTz: "Europe/London",
};

/** Everything the cache knows how to fetch: the 25 instruments and the FX series. */
export const ALL_SERIES: readonly (UniverseInstrument | FxSeries)[] = [...UNIVERSE, FX_EURUSD];

export function findInstrument(id: string): UniverseInstrument | undefined {
  return UNIVERSE.find((instrument) => instrument.id === id);
}

/** The engine's view of an instrument: no provider detail leaks into a scenario. */
export function toEngineInstrument(instrument: UniverseInstrument): Instrument {
  return { id: instrument.id, name: instrument.name, assetClass: instrument.assetClass, quoteCcy: instrument.quoteCcy };
}

/**
 * Turns EUR/USD bars (USD per 1 EUR) into the engine's fixing: EUR per 1 USD, keyed by date.
 * The close of the day is the fixing of that day.
 */
export function eurPerUsdByDate(eurUsdBars: readonly DailyBar[]): Record<string, number> {
  const fixings: Record<string, number> = {};
  for (const bar of eurUsdBars) fixings[bar.date] = 1 / bar.c;
  return fixings;
}
