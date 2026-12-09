/**
 * Contract between the server and the web client.
 *
 * Inbound payloads (client -> server) are Zod schemas: the server validates every one of them.
 * Outbound payloads (server -> client) are plain TypeScript types.
 *
 * The server is authoritative: it never sends a bar, an FX fixing or an equity point
 * for a day the player has not reached yet.
 */
import { z } from "zod";
import type {
  AssetClass,
  Bar,
  Currency,
  Fill,
  Order,
  PositionValuation,
  RejectReason,
  SessionEvent,
  SessionStatus,
  WalletEntry,
} from "@portfolio-game/engine";

// ---------------------------------------------------------------------------
// Inbound: REST bodies
// ---------------------------------------------------------------------------

export const TopUpBody = z.object({
  amountEur: z.number().positive().max(1_000_000),
});
export type TopUpBody = z.infer<typeof TopUpBody>;

const stakeEur = z.number().min(100).max(10_000_000);
const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The durations a custom game can last, in months. */
export const CUSTOM_GAME_MONTHS = [1, 3, 6, 12] as const;
/** A custom game holds between 1 and this many instruments. */
export const CUSTOM_GAME_MAX_INSTRUMENTS = 6;
/** A quick game always lasts this many months. */
export const QUICK_GAME_MONTHS = 6;

/**
 * Three ways to start a game:
 * - preset: one of the proposed periods;
 * - custom: a start date, a duration and 1 to 6 instruments chosen by the player;
 * - quick: a period and three instruments drawn at random by the server.
 */
export const CreateSessionBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preset"), presetId: z.string().min(1).max(64), stakeEur }),
  z.object({
    kind: z.literal("custom"),
    /** First day of the period, "YYYY-MM-DD". */
    start: isoDate,
    months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
    instrumentIds: z.array(z.string().min(1).max(32)).min(1).max(CUSTOM_GAME_MAX_INSTRUMENTS),
    stakeEur,
  }),
  z.object({ kind: z.literal("quick"), stakeEur }),
]);
export type CreateSessionBody = z.infer<typeof CreateSessionBody>;

export type SessionKind = CreateSessionBody["kind"];

// ---------------------------------------------------------------------------
// Inbound: WebSocket messages
// ---------------------------------------------------------------------------

const price = z.number().positive().finite();

export const OrderRequestSchema = z.object({
  instrumentId: z.string().min(1).max(32),
  side: z.enum(["buy", "sell"]),
  type: z.enum(["market", "limit", "stop"]),
  qty: price.optional(),
  amountEur: price.optional(),
  limitPrice: price.optional(),
  stopPrice: price.optional(),
  stopLoss: price.optional(),
  takeProfit: price.optional(),
});

/** Every command carries a client-generated id so that a retry after a reconnect has no double effect. */
const cmdId = z.string().min(8).max(64);

export const ClientMessage = z.discriminatedUnion("t", [
  z.object({ t: z.literal("hello"), sessionId: z.string().min(1).max(64) }),
  z.object({ t: z.literal("advance"), cmdId, days: z.number().int().min(1).max(30) }),
  z.object({ t: z.literal("place"), cmdId, order: OrderRequestSchema }),
  z.object({ t: z.literal("cancel"), cmdId, orderId: z.string().min(1).max(64) }),
  z.object({ t: z.literal("finish"), cmdId }),
]);
export type ClientMessage = z.infer<typeof ClientMessage>;

// ---------------------------------------------------------------------------
// Outbound: shared views
// ---------------------------------------------------------------------------

export interface InstrumentView {
  id: string;
  name: string;
  assetClass: AssetClass;
  quoteCcy: Currency;
}

export interface PositionView extends PositionValuation {
  avgPriceNative: number;
  costEur: number;
}

export interface AccountView {
  cashEur: number;
  equityEur: number;
  feesPaidEur: number;
  realizedPnlEur: number;
  positions: PositionView[];
  openOrders: Order[];
}

/** Full state of a game as the player is allowed to see it. Sent on connection. */
export interface SessionView {
  sessionId: string;
  title: string;
  status: SessionStatus;
  instruments: InstrumentView[];
  /** Labels of the days visible so far (ISO dates), warm-up history included. */
  days: string[];
  /** Index in `days` of the first playable day. */
  startIndex: number;
  /** Number of playable days in the whole game. */
  totalDays: number;
  /** Index in `days` of the current day (the last visible one). */
  day: number;
  /** Bars visible so far, aligned on `days`; null when that market was closed. */
  bars: Record<string, (Bar | null)[]>;
  /** EUR per 1 USD for each visible day. */
  fxUsd: number[];
  account: AccountView;
  /** Equity at the close of each played day; index 0 is the day before the first playable day. */
  equityByDay: number[];
  fills: Fill[];
  feeRate: number;
  stakeEur: number;
}

// ---------------------------------------------------------------------------
// Outbound: WebSocket messages
// ---------------------------------------------------------------------------

export type ProtocolError =
  | "invalid_message"
  | "unknown_session"
  | "not_connected_to_session"
  | "session_finished"
  | "internal_error";

export type ServerMessage =
  | { t: "snapshot"; view: SessionView }
  /** Answer to place / cancel: the account after the command, and what happened. */
  | { t: "ack"; cmdId: string; account: AccountView; events: SessionEvent[]; rejected?: RejectReason }
  /** Answer to advance / finish: only what became visible. */
  | {
      t: "tick";
      cmdId: string;
      status: SessionStatus;
      day: number;
      newDays: string[];
      newBars: Record<string, (Bar | null)[]>;
      newFxUsd: number[];
      newEquity: number[];
      newFills: Fill[];
      account: AccountView;
      events: SessionEvent[];
    }
  | { t: "error"; cmdId?: string; error: ProtocolError; message: string };

// ---------------------------------------------------------------------------
// Outbound: REST responses
// ---------------------------------------------------------------------------

/** Stable error codes of the REST API. `message` is a French sentence the interface can show as is. */
export type ApiErrorCode =
  | "invalid_body"
  | "invalid_amount"
  | "amount_too_large"
  | "below_minimum"
  | "already_staked"
  | "forbidden_origin"
  | "forbidden_host"
  | "unknown_preset"
  | "unknown_session"
  | "not_found"
  | "game_active"
  | "session_already_active"
  | "insufficient_balance"
  | "session_active"
  | "session_not_active"
  | "invalid_period"
  | "instrument_unavailable"
  | "payload_too_large"
  | "unsupported_media_type"
  | "scenario_unavailable"
  | "internal_error";

export interface ApiError {
  error: ApiErrorCode;
  message: string;
}

/** GET /api/health */
export interface HealthResponse {
  status: "ok";
}

export interface UniverseInstrumentView extends InstrumentView {
  /** First date a game can start with this instrument: its history must cover the warm-up before it. */
  playableFrom: string;
}

/** GET /api/universe: what a custom game can be built from. */
export interface UniverseResponse {
  instruments: UniverseInstrumentView[];
  /** Earliest start date of a custom game, whatever the instruments (limited by the EUR/USD history). */
  earliestStart: string;
  /** Last day whose prices are final: a game cannot end after it. */
  latestEnd: string;
}

export interface ScenarioPresetView {
  id: string;
  title: string;
  description: string;
  instruments: InstrumentView[];
  start: string;
  end: string;
}

export interface PresetsResponse {
  presets: ScenarioPresetView[];
}

/** GET /api/wallet, and the answer of POST /api/wallet/topup. */
export interface WalletResponse {
  balanceEur: number;
  /** Stake currently locked in an active game. */
  committedEur: number;
  /** Total the player has put in: welcome gift plus top-ups. */
  depositedEur: number;
  /** False while a replay game is active. */
  canTopUp: boolean;
  /** Most recent first. */
  entries: WalletEntry[];
}

/** One game. Also the answer of GET /api/sessions/:id. */
export interface SessionSummary {
  sessionId: string;
  kind: SessionKind;
  /** Null for a custom or a quick game. */
  presetId: string | null;
  title: string;
  /** First and last day of the period, "YYYY-MM-DD". */
  start: string;
  end: string;
  instruments: InstrumentView[];
  status: SessionStatus;
  stakeEur: number;
  /** Playable days played so far, and in total. */
  daysPlayed: number;
  totalDays: number;
  equityEur: number;
  returnPct: number;
  createdAt: string;
  finishedAt: string | null;
}

export interface SessionsResponse {
  sessions: SessionSummary[];
}

/**
 * DELETE /api/sessions/:id: stops an active game and erases it.
 * The stake goes back to the wallet in full and the game leaves the history.
 */
export interface DiscardSessionResponse {
  refundedEur: number;
  wallet: WalletResponse;
}

export interface CreateSessionResponse {
  sessionId: string;
}

export interface SessionResultResponse {
  summary: SessionSummary;
  metrics: {
    totalReturnPct: number;
    maxDrawdownPct: number;
    feesEur: number;
    fillCount: number;
    winRatePct: number | null;
    bestTradeEur: number | null;
    worstTradeEur: number | null;
  };
  /** What went back to the wallet: the final equity rounded to the cent. */
  payoutEur: number;
  /**
   * Present, and true, when the server ended the game itself because its market data made the
   * portfolio impossible to value (a price so large that the equity is no longer a number). The game
   * is void: the stake went back to the wallet whole, and the rest of this result is that of a game
   * in which nothing was played (equity equal to the stake, no execution, no day played).
   */
  voided?: true;
  instruments: InstrumentView[];
  /** Labels of the days up to the day the game ended on (an abandoned game never reveals the rest). */
  days: string[];
  /** Index in `days` of the first playable day; `Fill.day` and `equityByDay` are relative to `days`. */
  startIndex: number;
  /** Equity at the close of each played day; index 0 is the day before the first playable day. */
  equityByDay: number[];
  fills: Fill[];
}
