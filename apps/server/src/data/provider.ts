/** The contract every market-data source implements. Source-specific parsing never leaves its own file. */

export type ProviderId = "yahoo" | "binance";

/** One finished daily bar, in the instrument's quote currency. */
export interface DailyBar {
  /** Calendar date of the trading day in the exchange's own time zone, "YYYY-MM-DD". */
  date: string;
  o: number;
  h: number;
  l: number;
  c: number;
  volume: number;
}

export interface MarketDataProvider {
  readonly id: ProviderId;
  /**
   * Finished daily bars of `symbol` with fromDate <= date <= toDate (both inclusive), ascending by date.
   * The bar of the day still in progress on the exchange is never returned.
   * An empty array means the source has nothing in that range (market closed, or not listed yet).
   * Rejects with a ProviderError (unknown symbol, unexpected payload, refused request) or with the
   * queue's HttpQueueError once the retries are exhausted.
   */
  getDailyBars(symbol: string, fromDate: string, toDate: string): Promise<DailyBar[]>;
  // Live quotes arrive with the live mode (milestone 4) as a second method here.
}

export type ProviderErrorKind =
  /** The source does not know the symbol. */
  | "unknown_symbol"
  /** The payload no longer has the shape this code was written for. */
  | "unexpected_response"
  /** The source answered with an HTTP error that retrying would not fix. */
  | "http_error";

export class ProviderError extends Error {
  readonly provider: ProviderId;
  readonly kind: ProviderErrorKind;
  readonly symbol: string;

  constructor(provider: ProviderId, kind: ProviderErrorKind, symbol: string, detail: string) {
    super(`${provider} ${symbol}: ${detail}`);
    this.name = "ProviderError";
    this.provider = provider;
    this.kind = kind;
    this.symbol = symbol;
  }
}
