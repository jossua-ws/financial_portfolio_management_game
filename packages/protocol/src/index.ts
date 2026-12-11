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
  BotProfileId,
  Currency,
  DecisionCard,
  Fill,
  Finding,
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

/** The three rule-based bots. Same ids as the engine's `BotProfileId`. */
export const BOT_PROFILES = ["prudent", "balanced", "aggressive"] as const satisfies readonly BotProfileId[];

/** Who plays the same period beside the player: nobody, or one of the three rule-based bots. */
export const OPPONENTS = ["none", ...BOT_PROFILES] as const;
export type Opponent = (typeof OPPONENTS)[number];

/** Absent means "none": the game is played alone. */
const opponent = z.enum(OPPONENTS).optional();

/**
 * Three ways to start a game, and one way to watch one:
 * - preset: one of the proposed periods;
 * - custom: a start date, a duration and 1 to 6 instruments chosen by the player;
 * - quick: a period and three instruments drawn at random by the server;
 * - demo: a commented demonstration, where the bot plays one of the demo periods and the player
 *   watches. It stakes nothing, never touches the wallet, is not listed among the games and can
 *   run beside a game in progress. Starting a demo replaces the previous one.
 *
 * With an opponent, a bot plays the same period with the same stake and the same rules. Its curve
 * is shown as the game goes; its orders stay hidden until the game is over.
 */
export const CreateSessionBody = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preset"), presetId: z.string().min(1).max(64), stakeEur, opponent }),
  z.object({
    kind: z.literal("custom"),
    /** First day of the period, "YYYY-MM-DD". */
    start: isoDate,
    months: z.union([z.literal(1), z.literal(3), z.literal(6), z.literal(12)]),
    instrumentIds: z.array(z.string().min(1).max(32)).min(1).max(CUSTOM_GAME_MAX_INSTRUMENTS),
    stakeEur,
    opponent,
  }),
  z.object({ kind: z.literal("quick"), stakeEur, opponent }),
  z.object({ kind: z.literal("demo"), demoId: z.string().min(1).max(64), profile: z.enum(BOT_PROFILES) }),
]);
export type CreateSessionBody = z.infer<typeof CreateSessionBody>;

export type SessionKind = CreateSessionBody["kind"];

// ---------------------------------------------------------------------------
// Inbound: settings
// ---------------------------------------------------------------------------

/**
 * Who can write the end-of-game analysis. The game never needs one: without a key, or with the
 * option off, the analysis is written by rules and everything else works the same.
 * - anthropic: the Claude API, with the player's own key;
 * - openai_compatible: any service speaking the OpenAI chat completions format at a base address
 *   the player gives (OpenAI, Mistral, a model running on this machine...). Its key is optional.
 */
export const AI_PROVIDERS = ["anthropic", "openai_compatible"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

/** "auto": the analysis is asked for as soon as a game ends. "on_demand": only when the player asks on the result page. */
export const AI_TRIGGERS = ["auto", "on_demand"] as const;
export type AiTrigger = (typeof AI_TRIGGERS)[number];

/** Replay speeds of the game clock. */
export const GAME_SPEEDS = [1, 2, 5] as const;
export type GameSpeed = (typeof GAME_SPEEDS)[number];

export const DEFAULT_ANTHROPIC_MODEL = "claude-opus-5-5";

const aiModel = z.string().trim().min(1).max(128);
/** Checked further by the server: https, or http on this machine only. */
const aiBaseUrl = z.string().trim().min(1).max(300);

/** PATCH /api/settings: only the fields present change. */
export const SettingsPatchBody = z.object({
  ai: z
    .object({
      enabled: z.boolean(),
      trigger: z.enum(AI_TRIGGERS),
      provider: z.enum(AI_PROVIDERS),
      anthropic: z.object({ model: aiModel }).partial(),
      /** Changing the base address erases the key stored for it: a key is never sent to an address it was not entered for. */
      openaiCompatible: z.object({ baseUrl: aiBaseUrl, model: aiModel }).partial(),
    })
    .partial()
    .optional(),
  game: z
    .object({
      defaultOpponent: z.enum(OPPONENTS),
      defaultSpeed: z.union([z.literal(1), z.literal(2), z.literal(5)]),
      /** Pause the clock when one of the player's orders is executed. */
      pauseOnFill: z.boolean(),
    })
    .partial()
    .optional(),
});
export type SettingsPatchBody = z.infer<typeof SettingsPatchBody>;

/** PUT /api/settings/ai/:provider/key. Printable characters without spaces; the key is write-only. */
export const AiKeyBody = z.object({
  key: z
    .string()
    .trim()
    .min(8)
    .max(512)
    .regex(/^[\x21-\x7E]+$/),
});
export type AiKeyBody = z.infer<typeof AiKeyBody>;

/** POST /api/settings/ai/test */
export const AiTestBody = z.object({ provider: z.enum(AI_PROVIDERS) });
export type AiTestBody = z.infer<typeof AiTestBody>;

/** POST /api/settings/reset: erases every game and the wallet (prices and settings are kept). */
export const RESET_CONFIRMATION = "EFFACER";
export const ResetBody = z.object({ confirm: z.literal(RESET_CONFIRMATION) });
export type ResetBody = z.infer<typeof ResetBody>;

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
  /** The last orders that left the pending list (executed or cancelled, with the reason), most recent first, 20 at most. */
  closedOrders: Order[];
}

/** The bot of a game: the opponent of a game played against one, or the player of a demo. */
export interface SessionBotView {
  profile: BotProfileId;
}

/**
 * Full state of a game as the player is allowed to see it. Sent on connection.
 *
 * In a demo (`kind: "demo"`) the books shown are the bot's: `account`, `equityByDay` and `fills`
 * are its own, `cards` explains each of its decisions, and the player can only move the clock.
 *
 * In a game against a bot, the only thing known of the opponent before the end is its equity at the
 * close of each day already played (`opponentEquityByDay`): never its orders, its positions, its
 * cash nor its cards.
 */
export interface SessionView {
  sessionId: string;
  kind: SessionKind;
  title: string;
  /** The title without its dates, for the places where room is short. */
  shortTitle: string;
  status: SessionStatus;
  /** Null in a game played alone. */
  bot: SessionBotView | null;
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
  /** The opponent's equity, aligned on `equityByDay`. Null without opponent, and in a demo. */
  opponentEquityByDay: number[] | null;
  /**
   * Demo only (null otherwise): the bot's cards up to the current day, oldest first. A decision card
   * is dated the day after whose close it was taken; an outcome card is dated its execution day.
   */
  cards: DecisionCard[] | null;
  fills: Fill[];
  feeRate: number;
  /** In a demo, the amount the bot starts with: nothing is taken from the wallet. */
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
      /** The opponent's equity for the same new days. Null without opponent, and in a demo. */
      newOpponentEquity: number[] | null;
      /** Demo only (null otherwise): the cards that appeared on the new days. */
      newCards: DecisionCard[] | null;
      /**
       * Demo only: true when the clock must stop here because the bot has just taken a decision worth
       * reading (a card of importance "major"). An `advance` of several days stops on that day.
       */
      pause: boolean;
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
  | "unknown_demo"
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
  | "invalid_setting"
  | "unknown_provider"
  | "ai_not_ready"
  | "session_not_finished"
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
  /** "none" for a game played alone. Demos are never listed. */
  opponent: Opponent;
  /** The opponent's return over the days played, once the game is finished. Null before, and without opponent. */
  opponentReturnPct: number | null;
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

export interface ResultMetrics {
  totalReturnPct: number;
  maxDrawdownPct: number;
  feesEur: number;
  fillCount: number;
  winRatePct: number | null;
  bestTradeEur: number | null;
  worstTradeEur: number | null;
}

/**
 * What the opponent did, revealed once the game is over. Like the rest of the result, it stops on
 * the day the game ended on: an abandoned game never reveals what the bot did afterwards.
 */
export interface OpponentResult {
  profile: BotProfileId;
  metrics: ResultMetrics;
  /** Aligned on the result's `equityByDay`. */
  equityByDay: number[];
  fills: Fill[];
  /** Every card of the bot, oldest first: its decisions and what became of them. */
  cards: DecisionCard[];
  finalPositions: PositionView[];
}

/** Buying every asset of the game in equal parts on the first day and never touching it again, fees included. */
export interface BenchmarkResult {
  totalReturnPct: number;
  maxDrawdownPct: number;
  /** Aligned on the result's `equityByDay`. */
  equityByDay: number[];
}

/** GET /api/sessions/:id/result. A demo has no result. */
export interface SessionResultResponse {
  summary: SessionSummary;
  metrics: ResultMetrics;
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
  /** What the player still held when the game ended, valued at the last known prices. */
  finalPositions: PositionView[];
  /** Every order of the game, in creation order, with its final status and the reason of a cancellation. */
  orders: Order[];
  /** Null for a void game. */
  benchmark: BenchmarkResult | null;
  /** Null for a game played alone, and for a void game. */
  opponent: OpponentResult | null;
  /**
   * What the rules noticed in the player's decisions, the most telling first: a few habits that cost
   * money and a few that paid. Codes and figures only; the debrief puts them into words.
   */
  findings: Finding[];
}

/** One period of the commented demonstration. */
export interface DemoView {
  id: string;
  title: string;
  description: string;
  instruments: InstrumentView[];
  start: string;
  end: string;
}

/** GET /api/demos */
export interface DemosResponse {
  demos: DemoView[];
}

// ---------------------------------------------------------------------------
// Debrief: the analysis shown at the end of a game
// ---------------------------------------------------------------------------

const debriefPoint = z.object({ title: z.string().min(1).max(90), detail: z.string().min(1).max(600) });

/**
 * The analysis of a finished game, in French, addressed to the player ("tu"). The same shape is
 * written by the rules of the server (always, at once, without network) and, when the player has
 * turned it on in the settings, by an AI that then replaces the rules' text.
 * Every field is required and none is optional, so that a provider's structured output can fill it.
 */
export const DebriefContent = z.object({
  /** The verdict in one sentence. */
  headline: z.string().min(1).max(200),
  /** What happened, in a short paragraph. */
  summary: z.string().min(1).max(1200),
  /** The player against the bot (when there was one) and against simply holding the assets. */
  comparison: z.string().min(1).max(900),
  /** What the player did well: none to three points. */
  strengths: z.array(debriefPoint).max(3),
  /** What cost the player money: none to three points, each with the lesson to take from it. */
  mistakes: z.array(debriefPoint.extend({ lesson: z.string().min(1).max(400) })).max(3),
  /** What the bot did differently and why (empty without opponent). */
  botLessons: z.array(debriefPoint).max(3),
  /** One to three concrete things to try in the next game. */
  nextSteps: z.array(z.string().min(1).max(300)).min(1).max(3),
});
export type DebriefContent = z.infer<typeof DebriefContent>;

/**
 * State of the AI-written analysis of one game:
 * - off: the AI is disabled or not configured (the rules' text is the analysis, nothing to offer);
 * - idle: the AI is ready and has not been asked for this game (trigger "on_demand");
 * - pending: being written;
 * - done: `content` is the AI's text;
 * - failed: the provider gave nothing usable; the rules' text stays, and the player can ask again.
 */
export type DebriefAiState = "off" | "idle" | "pending" | "done" | "failed";

/**
 * GET /api/sessions/:id/debrief, and the answer of POST /api/sessions/:id/debrief/ai (which asks
 * for the AI-written analysis, or asks again after a failure). Only a finished game has a debrief.
 */
export interface DebriefResponse {
  sessionId: string;
  /** Who wrote `content`. */
  source: "rules" | "ai";
  content: DebriefContent;
  ai: {
    state: DebriefAiState;
    /** Who was asked: set from "pending" on. */
    provider: AiProvider | null;
    /** The model that answered ("done"), or the one that was asked. */
    model: string | null;
    failure: AiFailure | null;
    /** A French sentence the interface can show as is, when `failure` is set. */
    message: string | null;
  };
}

// ---------------------------------------------------------------------------
// Outbound: settings
// ---------------------------------------------------------------------------

/** What the interface may know about a stored key: never the key itself. */
export interface AiKeyView {
  /**
   * Where the key in use comes from: entered in the settings, read from the environment of the
   * server (ANTHROPIC_API_KEY, Anthropic only), or absent. A key entered in the settings wins.
   */
  source: "settings" | "environment" | "none";
  /** The last four characters, enough to recognise which key it is. */
  hint: string | null;
}

/** GET /api/settings, and the answer of every route that changes a setting. */
export interface SettingsResponse {
  ai: {
    /** Off by default: no request ever leaves for a provider until the player turns this on. */
    enabled: boolean;
    trigger: AiTrigger;
    provider: AiProvider;
    anthropic: { model: string; key: AiKeyView };
    openaiCompatible: { baseUrl: string | null; model: string | null; key: AiKeyView };
    /** True when an analysis can be written right now: enabled, and the chosen provider fully configured. */
    ready: boolean;
  };
  game: {
    defaultOpponent: Opponent;
    defaultSpeed: GameSpeed;
    pauseOnFill: boolean;
  };
}

/** Why a provider did not give an analysis. `message` beside it is a French sentence the interface can show as is. */
export type AiFailure =
  | "no_key"
  | "auth"
  | "not_found"
  | "rate_limited"
  | "network"
  | "timeout"
  | "refused"
  | "invalid_answer"
  | "provider_error";

/** POST /api/settings/ai/test: asks the provider for its list of models, which costs nothing and proves the key. */
export interface AiTestResponse {
  ok: boolean;
  /** Models the provider lists for this key (empty when it lists none, or on failure). */
  models: string[];
  failure?: AiFailure;
  message?: string;
}

/** POST /api/settings/reset */
export interface ResetResponse {
  wallet: WalletResponse;
}
