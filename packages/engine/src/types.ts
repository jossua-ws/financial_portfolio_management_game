/**
 * Shared contract of the simulation engine.
 *
 * The engine is pure: no network, no disk, no clock, no randomness outside a seeded generator.
 * Every function takes its inputs explicitly and returns new values without mutating its arguments.
 * See docs/plan-v1.md ("Règles du moteur") for the rules these types encode.
 */

export type Currency = "EUR" | "USD";

/** "mystery" hides the real class while a mystery game is being played. */
export type AssetClass = "stock_fr" | "stock_us" | "crypto" | "mystery";

export interface Instrument {
  /** Stable identifier, e.g. "MC.PA", "AAPL", "BTCUSDT" (or "A", "B"... in a mystery game). */
  id: string;
  name: string;
  assetClass: AssetClass;
  /** Currency the instrument is quoted in. USDT is treated as USD. */
  quoteCcy: Currency;
}

/** One daily bar, in the instrument's quote currency. */
export interface Bar {
  o: number;
  h: number;
  l: number;
  c: number;
}

/**
 * A frozen, self-contained game scenario. All arrays are aligned on `days`.
 * Day indexes (never dates) are what the engine works with.
 */
export interface Scenario {
  id: string;
  instruments: Instrument[];
  /** Master calendar, ISO dates "YYYY-MM-DD", ascending. Includes the warm-up history. */
  days: string[];
  /** Index of the first playable day. Days before it are warm-up history: visible, not playable. */
  startIndex: number;
  /** bars[instrumentId][dayIndex]: the bar, or null when that market is closed on that day. */
  bars: Record<string, (Bar | null)[]>;
  /** EUR per 1 unit of the currency, one fixing per day, carried forward when FX is closed. EUR is always 1. */
  fx: { USD: number[] };
  /** Proportional fee applied to the EUR notional of every fill, e.g. 0.001. */
  feeRate: number;
  startingCashEur: number;
}

export type Side = "buy" | "sell";

/**
 * - market: fills at the open of the instrument's next bar.
 * - limit:  buy fills when low <= limitPrice at min(open, limitPrice);
 *           sell (take-profit) fills when high >= limitPrice at max(open, limitPrice).
 * - stop:   sell only (stop-loss); fills when low <= stopPrice at min(open, stopPrice).
 * Long only: a sell can never exceed the position.
 */
export type OrderType = "market" | "limit" | "stop";

export interface OrderRequest {
  instrumentId: string;
  side: Side;
  type: OrderType;
  /** Exactly one of qty / amountEur. amountEur (fees included) is only valid for buys. */
  qty?: number;
  amountEur?: number;
  /** Required for limit orders, in the quote currency. */
  limitPrice?: number;
  /** Required for stop orders, in the quote currency. */
  stopPrice?: number;
  /** Optional bracket on a buy: when the buy fills, a stop sell and/or a limit sell are created as an OCO pair. */
  stopLoss?: number;
  takeProfit?: number;
}

export type OrderStatus = "open" | "filled" | "cancelled";

export type RejectReason =
  | "unknown_instrument"
  | "invalid_quantity"
  | "invalid_price"
  | "invalid_bracket"
  | "amount_not_allowed_for_sell"
  | "stop_must_be_sell"
  | "no_position"
  | "exceeds_position"
  | "session_finished";

export type CancelReason = "user" | "oco" | "position_closed" | "insufficient_cash" | "session_finished";

export interface Order extends OrderRequest {
  id: string;
  /** Day index on which the order was created. An order is never evaluated on that bar. */
  createdDay: number;
  status: OrderStatus;
  /** Orders sharing a group cancel each other when one fills. */
  ocoGroup?: string;
  /** Set on bracket children: id of the buy order that created them. */
  parentId?: string;
  cancelReason?: CancelReason;
}

export interface Fill {
  orderId: string;
  instrumentId: string;
  side: Side;
  /** Day index of the bar the fill happened on. */
  day: number;
  qty: number;
  /** Fill price in the quote currency. */
  price: number;
  /** EUR per 1 unit of the quote currency on the fill day. */
  fx: number;
  feeEur: number;
  /** Cash movement in EUR, fees included: negative for a buy, positive for a sell. */
  cashDeltaEur: number;
  /** Sells only: EUR proceeds before fees minus the EUR cost of the units sold. */
  realizedPnlEur?: number;
  trigger: OrderType;
}

export interface Position {
  instrumentId: string;
  qty: number;
  /** Quantity-weighted average buy price, in the quote currency. */
  avgPriceNative: number;
  /** EUR paid for the quantity currently held, fees excluded. */
  costEur: number;
}

/** One actor's books (the player's, or the bot's). */
export interface Account {
  cashEur: number;
  positions: Record<string, Position>;
  /** Every order ever created, in creation order. */
  orders: Order[];
  fills: Fill[];
  feesPaidEur: number;
  realizedPnlEur: number;
  nextOrderSeq: number;
}

export interface PositionValuation {
  instrumentId: string;
  qty: number;
  /** Last known close at or before the valuation day, in the quote currency. */
  price: number;
  fx: number;
  valueEur: number;
  /** qty * (price - avgPriceNative) * fx */
  priceEffectEur: number;
  /** qty * avgPriceNative * fx - costEur */
  fxEffectEur: number;
  /** priceEffectEur + fxEffectEur */
  unrealizedPnlEur: number;
}

export interface Valuation {
  day: number;
  cashEur: number;
  positions: PositionValuation[];
  equityEur: number;
}

export type AccountEvent =
  | { type: "order_placed"; order: Order }
  | { type: "order_rejected"; request: OrderRequest; reason: RejectReason }
  | { type: "order_cancelled"; orderId: string; reason: CancelReason }
  | { type: "fill"; fill: Fill };

export type SessionStatus = "active" | "finished";

/** The player's game: a deterministic function of the scenario and the commands applied so far. */
export interface SessionState {
  /** Bars up to and including this day index are visible. Starts at scenario.startIndex - 1. */
  day: number;
  status: SessionStatus;
  account: Account;
  /** Equity in EUR at the close of each day reached so far; equityByDay[0] is day startIndex - 1. */
  equityByDay: number[];
}

export type Command =
  | { type: "place"; order: OrderRequest }
  | { type: "cancel"; orderId: string }
  | { type: "advance"; days: number }
  | { type: "finish" };

export type SessionEvent = AccountEvent | { type: "day"; day: number; equityEur: number } | { type: "finished"; equityEur: number };

export interface CommandResult {
  state: SessionState;
  events: SessionEvent[];
}

/** One line of the wallet ledger. The balance is the sum of the amounts. */
/** "refund" gives a stake back in full when an active game is erased. */
export type WalletEntryKind = "welcome" | "topup" | "stake" | "payout" | "refund" | "live_buy" | "live_sell";

export interface WalletEntry {
  kind: WalletEntryKind;
  /** Signed EUR amount: positive credits the wallet, negative debits it. */
  amountEur: number;
  /** ISO timestamp supplied by the caller (the engine has no clock). */
  at: string;
  sessionId?: string;
}
