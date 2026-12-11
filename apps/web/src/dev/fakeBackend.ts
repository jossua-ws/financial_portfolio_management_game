/**
 * Development sample: a backend that lives in the browser tab. It answers the REST calls and the
 * WebSocket messages with the real engine (the session reducer, the three bots, buy-and-hold, the
 * detectors) and validates what the client sends with the protocol's own Zod schemas, so the
 * screens are exercised against the same rules as the server.
 *
 * It serves everything the protocol describes: games played alone or against a bot, commented
 * demonstrations, results with their opponent and their findings, the analysis of a finished game
 * in each of its AI states, and the settings.
 *
 * State is in memory: a reload starts again from the seeded profile.
 */
import {
  applyCommand,
  computeMetrics,
  createBotRun,
  createSession,
  decideBot,
  detectFindings,
  runBuyAndHold,
  settledCards,
  stepBot,
  topFindings,
  valuation,
  walletBalance,
  walletPayout,
  walletStake,
} from "@portfolio-game/engine";
import type { BotProfileId, BotRun, Command, DecisionCard, Scenario, SessionEvent, SessionState, StakeRefusal, WalletEntry } from "@portfolio-game/engine";
import { AiKeyBody, ClientMessage, CreateSessionBody, DEFAULT_ANTHROPIC_MODEL, QUICK_GAME_MONTHS, SettingsPatchBody, TopUpBody } from "@portfolio-game/protocol";
import type {
  AccountView,
  AiFailure,
  AiKeyView,
  AiProvider,
  AiTestResponse,
  AiTrigger,
  ApiErrorCode,
  DebriefResponse,
  DiscardSessionResponse,
  InstrumentView,
  Opponent,
  PositionView,
  ResultMetrics,
  ServerMessage,
  SessionKind,
  SessionResultResponse,
  SessionSummary,
  SessionView,
  SettingsResponse,
  WalletResponse,
} from "@portfolio-game/protocol";
import { ApiFailure } from "../lib/api.ts";
import type { ApiClient } from "../lib/api.ts";
import { formatDay } from "../lib/format.ts";
import { GAME_KIND_LABELS } from "../lib/labels.ts";
import { addDays, isPlayable, latestStart, periodEnd } from "../lib/newGame.ts";
import type { SocketFactory, SocketLike } from "../lib/socket.ts";
import { sampleAiDebrief, sampleRulesDebrief } from "./sampleDebrief.ts";
import { SAMPLE_DEMOS, SAMPLE_PRESET, SAMPLE_PRESETS, createRng, sampleScenario, sampleUniverse } from "./sampleMarket.ts";

export type SampleProfile = "joueur" | "nouveau";

/**
 * How the AI-written analysis behaves in the sample:
 * - non: the AI is off, as on a fresh installation (state "off");
 * - demande: configured, written on request (state "idle", then "pending", then "done");
 * - auto: configured, written at the end of each game ("pending" on the first look, then "done");
 * - echec: as "auto", but the first attempt of each game fails ("failed"); asking again succeeds;
 * - panne: as "auto", but every attempt fails.
 */
export type SampleAi = "non" | "demande" | "auto" | "echec" | "panne";

/** Where the key of the Claude API comes from: nowhere, the settings, or the environment of the server. */
export type SampleKey = "aucune" | "reglages" | "environnement";

/** What "Tester la connexion" answers: models, no model at all, a refused key, or no network. */
export type SampleTest = "ok" | "vide" | "refus" | "reseau";

export interface SampleOptions {
  /** Who plays against the player in the seeded game in progress. Default: the balanced bot. */
  opponent?: Opponent;
  /** Default: "non". */
  ai?: SampleAi;
  /** Default: "aucune" when the AI is off, "reglages" otherwise. */
  key?: SampleKey;
  /** Default: "ok". */
  test?: SampleTest;
  /**
   * How many assets the game in progress and the demonstrations hold. Default: 3. With 6 (the most
   * a game can hold) the game in progress is a custom game, and the row of asset tabs is at its widest.
   */
  assets?: 3 | 6;
}

/** The seeded games a screen can be opened on directly. */
export const SAMPLE_GAME_IDS = {
  /** In progress, against the bot of `SampleOptions.opponent`. */
  active: "partie-en-cours",
  /** Finished, a proposed period won against the careful bot. */
  finished: "partie-terminee",
  /** Finished, a quick game lost to the balanced bot. */
  finishedQuick: "partie-rapide",
  /** Finished, a custom game played alone. */
  finishedAlone: "partie-libre",
  /** Finished before its last day, against the bold bot: the result stops on the day the player left. */
  finishedEarly: "partie-arretee",
  /** Ended by the server itself because its prices could not be used: void, the stake given back whole. */
  voided: "partie-annulee",
} as const;

/** The six assets of `SampleOptions.assets`: every one of them is quoted over the periods of the sample. */
const SIX_ASSET_IDS = ["MC.PA", "TTE.PA", "AIR.PA", "AAPL", "MSFT", "BTCUSDT"] as const;

/** What a demonstration's bot starts with. Nothing is taken from the wallet. */
const DEMO_STAKE_EUR = 10_000;
const WELCOME_EUR = 10_000;

/** The sentences the server shows for each failure of a provider. */
const AI_FAILURE_MESSAGES: Record<AiFailure, string> = {
  no_key: "Aucune clé d'API n'est enregistrée pour ce service. Ajoute-la dans les réglages.",
  auth: "Le service a refusé la clé d'API. Vérifie-la dans les réglages.",
  not_found: "Le service ne connaît pas ce modèle ou cette adresse. Vérifie-les dans les réglages.",
  rate_limited: "Le service refuse de nouvelles demandes pour le moment : quota atteint ou crédit épuisé. Réessaie plus tard.",
  network: "Impossible de joindre le service. Vérifie ta connexion à Internet et l'adresse du service.",
  timeout: "Le service n'a pas répondu à temps. Réessaie dans un instant.",
  refused: "Le service a refusé de rédiger cette analyse.",
  invalid_answer: "La réponse du service est inutilisable : elle est incomplète ou n'a pas la forme attendue.",
  provider_error: "Le service a répondu par une erreur. Vérifie le modèle choisi, puis réessaie plus tard.",
};

/** Invented names, plainly so: the sample never claims to know a provider's catalogue. */
const SAMPLE_MODELS: Record<AiProvider, string[]> = {
  anthropic: [DEFAULT_ANTHROPIC_MODEL, "claude-exemple-rapide", "claude-exemple-economique"],
  openai_compatible: ["modele-exemple-grand", "modele-exemple-petit"],
};

/** What defines a game before it is played. */
interface GameSpec {
  kind: SessionKind;
  presetId: string | null;
  title: string;
  /** The title without its dates. */
  shortTitle: string;
  instrumentIds: readonly string[];
  start: string;
  end: string;
}

/** The AI-written analysis of one game, from the moment it is asked for. */
interface Analysis {
  state: "pending" | "done" | "failed";
  /** When the provider "answers". */
  readyAt: number;
  /** How many times it was asked for. */
  attempts: number;
  provider: AiProvider;
  model: string;
  failure: AiFailure | null;
}

interface Game extends GameSpec {
  sessionId: string;
  scenario: Scenario;
  /** The books on screen: the player's, or the bot's own in a demonstration. */
  state: SessionState;
  stakeEur: number;
  /** "none" for a game played alone, and for a demonstration. */
  opponent: Opponent;
  /** The opponent's own game, kept on the player's day; in a demonstration, the bot that plays. Null in a game played alone. */
  bot: BotRun | null;
  createdAt: string;
  finishedAt: string | null;
  payoutEur: number | null;
  analysis: Analysis | null;
  /** The server ended this game itself and gave the stake back: nothing of it counts. */
  voided?: true;
  /** Commands already applied: like the server, a retried one is answered with a snapshot and has no second effect. */
  applied: Set<string>;
}

/** The player's preferences, as the server stores them. */
interface StoredSettings {
  ai: {
    enabled: boolean;
    trigger: AiTrigger;
    provider: AiProvider;
    anthropicModel: string;
    openaiBaseUrl: string | null;
    openaiModel: string | null;
  };
  game: SettingsResponse["game"];
}

/** The period as the server writes it in the title of a custom or a quick game: "15 juil. 2008 – 14 oct. 2008". */
function periodTitle(start: string, end: string): string {
  return `${formatDay(start, "medium")} – ${formatDay(end, "medium")}`;
}

/** A refusal worded like the server's: a stable code and a French sentence for the player. */
function refusal(status: number, code: ApiErrorCode, serverMessage: string): ApiFailure {
  return new ApiFailure("http", `${status} ${code}`, { status, code, serverMessage });
}

const STAKE_REFUSALS: Record<StakeRefusal, () => ApiFailure> = {
  invalid_amount: () => refusal(400, "invalid_amount", "Le montant de la mise est invalide."),
  below_minimum: () => refusal(400, "below_minimum", "La mise minimale est de 100 €."),
  insufficient_balance: () =>
    refusal(409, "insufficient_balance", "Ton solde est insuffisant pour cette mise. Recharge ton porte-monnaie ou mise moins."),
  already_staked: () => refusal(409, "already_staked", "Cette partie a déjà été financée."),
};

const INVALID_BODY = (): ApiFailure => refusal(400, "invalid_body", "La demande est invalide.");
const UNKNOWN_SESSION = (): ApiFailure => refusal(404, "unknown_session", "Cette partie n'existe pas.");

/** What is still held in a set of books, valued on the day they stand on. */
function positionViews(scenario: Scenario, state: SessionState): PositionView[] {
  return valuation(scenario, state.account, state.day).positions.map((position) => {
    const held = state.account.positions[position.instrumentId];
    return { ...position, avgPriceNative: held?.avgPriceNative ?? position.price, costEur: held?.costEur ?? 0 };
  });
}

function accountView(game: Game): AccountView {
  const { scenario, state } = game;
  const orders = state.account.orders;
  return {
    cashEur: state.account.cashEur,
    equityEur: valuation(scenario, state.account, state.day).equityEur,
    feesPaidEur: state.account.feesPaidEur,
    realizedPnlEur: state.account.realizedPnlEur,
    positions: positionViews(scenario, state),
    openOrders: orders.filter((order) => order.status === "open"),
    // The engine does not date the end of an order: the most recently created come first.
    closedOrders: orders.filter((order) => order.status !== "open").reverse().slice(0, 20),
  };
}

/**
 * The cards of a bot whose game is over, as the server serves them: without the purchases and the
 * sales that never took place (the engine's `settledCards`).
 *
 * A game the player ends before its last day leaves the opponent's run active, the orders of its
 * latest decisions still open. Its session is finished first: that is what cancels the orders that
 * will never fill, and tells a decision that was executed from one that was not.
 */
function cardsOfFinishedRun(scenario: Scenario, run: BotRun): DecisionCard[] {
  const state = run.state.status === "active" ? applyCommand(scenario, run.state, { type: "finish" }).state : run.state;
  return settledCards({ state, cards: run.cards });
}

/** The opponent's equity for the days the player has reached, and not one more. */
function opponentEquity(game: Game): number[] | null {
  if (game.kind === "demo" || !game.bot) return null;
  return game.bot.state.equityByDay.slice(0, game.state.equityByDay.length);
}

function sessionView(game: Game): SessionView {
  const { scenario, state } = game;
  const visible = state.day + 1;
  const bars: SessionView["bars"] = {};
  for (const instrument of scenario.instruments) bars[instrument.id] = (scenario.bars[instrument.id] ?? []).slice(0, visible);
  return {
    sessionId: game.sessionId,
    kind: game.kind,
    title: game.title,
    shortTitle: game.shortTitle,
    status: state.status,
    bot: game.bot ? { profile: game.bot.profile.id } : null,
    instruments: scenario.instruments,
    days: scenario.days.slice(0, visible),
    startIndex: scenario.startIndex,
    totalDays: scenario.days.length - scenario.startIndex,
    day: state.day,
    bars,
    fxUsd: scenario.fx.USD.slice(0, visible),
    account: accountView(game),
    equityByDay: [...state.equityByDay],
    opponentEquityByDay: opponentEquity(game),
    // While the demonstration runs, every decision is shown as it is taken. Once it is over, the
    // decisions whose orders the end cancelled unexecuted are left out.
    cards: game.kind === "demo" && game.bot ? (state.status === "finished" ? cardsOfFinishedRun(scenario, game.bot) : [...game.bot.cards]) : null,
    fills: [...state.account.fills],
    feeRate: scenario.feeRate,
    stakeEur: game.stakeEur,
  };
}

function summaryOf(game: Game): SessionSummary {
  const { scenario, state } = game;
  const equityEur = valuation(scenario, state.account, state.day).equityEur;
  const botEquity = opponentEquity(game)?.at(-1);
  return {
    sessionId: game.sessionId,
    kind: game.kind,
    presetId: game.presetId,
    title: game.title,
    start: game.start,
    end: game.end,
    instruments: scenario.instruments as InstrumentView[],
    status: state.status,
    stakeEur: game.stakeEur,
    daysPlayed: state.day - scenario.startIndex + 1,
    totalDays: scenario.days.length - scenario.startIndex,
    equityEur,
    returnPct: (equityEur / game.stakeEur - 1) * 100,
    opponent: game.opponent,
    opponentReturnPct: state.status === "finished" && botEquity !== undefined ? (botEquity / game.stakeEur - 1) * 100 : null,
    createdAt: game.createdAt,
    finishedAt: game.finishedAt,
  };
}

function resultMetrics(scenario: Scenario, state: SessionState): ResultMetrics {
  const metrics = computeMetrics(scenario, state);
  return {
    totalReturnPct: metrics.totalReturnPct,
    maxDrawdownPct: metrics.maxDrawdownPct,
    feesEur: metrics.feesPaidEur,
    fillCount: metrics.fillCount,
    winRatePct: metrics.winRatePct,
    bestTradeEur: metrics.bestTrade?.realizedPnlEur ?? null,
    worstTradeEur: metrics.worstTrade?.realizedPnlEur ?? null,
  };
}

/** The result of a finished game. Everything in it stops on the day the game ended on. */
function resultOf(game: Game): SessionResultResponse {
  const { scenario, state, bot } = game;
  if (game.voided) {
    // A void game: the result of a game in which nothing was played, and nothing to compare it with.
    return {
      summary: { ...summaryOf(game), opponentReturnPct: null },
      metrics: resultMetrics(scenario, state),
      payoutEur: game.payoutEur ?? game.stakeEur,
      voided: true,
      instruments: scenario.instruments as InstrumentView[],
      days: scenario.days.slice(0, state.day + 1),
      startIndex: scenario.startIndex,
      equityByDay: [...state.equityByDay],
      fills: [],
      finalPositions: [],
      orders: [],
      benchmark: null,
      opponent: null,
      findings: [],
    };
  }
  const benchmark = runBuyAndHold(scenario, state.day);
  return {
    summary: summaryOf(game),
    metrics: resultMetrics(scenario, state),
    payoutEur: game.payoutEur ?? 0,
    instruments: scenario.instruments as InstrumentView[],
    days: scenario.days.slice(0, state.day + 1),
    startIndex: scenario.startIndex,
    equityByDay: [...state.equityByDay],
    fills: [...state.account.fills],
    finalPositions: positionViews(scenario, state),
    orders: [...state.account.orders],
    benchmark: {
      totalReturnPct: ((benchmark.equityByDay.at(-1) ?? game.stakeEur) / game.stakeEur - 1) * 100,
      maxDrawdownPct: computeMetrics(scenario, benchmark).maxDrawdownPct,
      equityByDay: [...benchmark.equityByDay],
    },
    opponent: bot
      ? {
          profile: bot.profile.id,
          metrics: resultMetrics(scenario, bot.state),
          equityByDay: [...bot.state.equityByDay],
          fills: [...bot.state.account.fills],
          cards: cardsOfFinishedRun(scenario, bot),
          finalPositions: positionViews(scenario, bot.state),
        }
      : null,
    findings: topFindings(detectFindings(scenario, state)),
  };
}

type CheckedUrl = { ok: true; baseUrl: string } | { ok: false; message: string };

/** The rules of the server for the address of an OpenAI-compatible service: https, or http on this machine only. */
function checkBaseUrl(input: string): CheckedUrl {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return { ok: false, message: "Cette adresse n'est pas valide. Elle doit ressembler à https://api.openai.com/v1." };
  }
  const local = url.hostname === "localhost" || url.hostname === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) {
    return {
      ok: false,
      message: "Cette adresse doit commencer par https://. Le http:// n'est accepté que pour un service qui tourne sur cet ordinateur (localhost).",
    };
  }
  if (url.username !== "" || url.password !== "") {
    return { ok: false, message: "L'adresse ne doit contenir ni identifiant ni mot de passe : la clé se saisit à part." };
  }
  if (/[?#]/.test(text)) {
    return { ok: false, message: "L'adresse ne doit contenir ni « ? » ni « # » : indique seulement l'adresse de base du service." };
  }
  return { ok: true, baseUrl: url.origin + url.pathname.replace(/\/+$/, "") };
}

/** What the interface may know of a key: where it comes from and its last four characters. */
function keyView(source: "settings" | "environment", key: string): AiKeyView {
  return { source, hint: key.length >= 20 ? key.slice(-4) : null };
}

export class FakeBackend {
  readonly profile: SampleProfile;
  /** Artificial delay of every answer, in milliseconds. */
  latencyMs: number;
  /** Extra delay of a game creation, to show the wait while prices are "downloaded". */
  creationDelayMs = 0;
  /** How long the "provider" takes to write an analysis: the time the "pending" state stays on screen. */
  aiDelayMs = 4000;
  /** How long "Tester la connexion" takes. */
  testDelayMs = 900;
  private readonly options: Required<SampleOptions>;
  private ledger: WalletEntry[] = [];
  private readonly games = new Map<string, Game>();
  private readonly sockets = new Set<FakeSocket>();
  private settings: StoredSettings;
  /** The key entered in the settings for each provider; the one of the compatible service belongs to an address. */
  private keys: { anthropic: string | null; openaiCompatible: { key: string; baseUrl: string } | null };
  /** A key found in the environment of the server (ANTHROPIC_API_KEY). */
  private readonly environmentKey: string | null;
  private offlineUntil = 0;
  private sequence = 0;

  constructor(profile: SampleProfile, latencyMs: number, options: SampleOptions = {}) {
    this.profile = profile;
    this.latencyMs = latencyMs;
    const ai = options.ai ?? "non";
    this.options = {
      opponent: options.opponent ?? "balanced",
      ai,
      key: options.key ?? (ai === "non" ? "aucune" : "reglages"),
      test: options.test ?? "ok",
      assets: options.assets ?? 3,
    };
    this.settings = {
      ai: {
        enabled: ai !== "non",
        trigger: ai === "demande" ? "on_demand" : "auto",
        provider: "anthropic",
        anthropicModel: DEFAULT_ANTHROPIC_MODEL,
        openaiBaseUrl: null,
        openaiModel: null,
      },
      // The defaults of the server.
      game: { defaultOpponent: "balanced", defaultSpeed: 1, pauseOnFill: true },
    };
    // Not keys: sample strings long enough to have a hint.
    this.keys = { anthropic: this.options.key === "reglages" ? "cle-exemple-des-reglages-a1b2" : null, openaiCompatible: null };
    this.environmentKey = this.options.key === "environnement" ? "cle-exemple-de-l-environnement-9z8y" : null;
    this.seed();
  }

  /* --------------------------------------------------------------------------------------- seeding */

  private seed(): void {
    this.ledger = [{ kind: "welcome", amountEur: WELCOME_EUR, at: "2026-11-28T18:02:00.000Z" }];
    if (this.profile === "nouveau") return;

    this.ledger.push({ kind: "topup", amountEur: 5_000, at: "2026-11-30T19:40:00.000Z" });

    // A finished custom game played alone: bought once and held to the end.
    const custom = this.start(
      SAMPLE_GAME_IDS.finishedAlone,
      {
        kind: "custom",
        presetId: null,
        title: `Partie libre · ${periodTitle("2019-06-03", periodEnd("2019-06-03", 3))}`,
        shortTitle: GAME_KIND_LABELS.custom,
        instrumentIds: ["AIR.PA", "MSFT", "BTCUSDT"],
        start: "2019-06-03",
        end: periodEnd("2019-06-03", 3),
      },
      2_000,
      "none",
      "2026-11-30T20:02:00.000Z",
    );
    this.play(custom, [
      { type: "place", order: { instrumentId: "MSFT", side: "buy", type: "market", amountEur: 1_200 } },
      { type: "advance", days: 400 },
    ]);
    this.close(custom, "2026-11-30T20:09:00.000Z");

    // A finished quick game against the balanced bot: everything on one cryptocurrency, without a stop-loss. A game lost.
    const quick = this.start(
      SAMPLE_GAME_IDS.finishedQuick,
      {
        kind: "quick",
        presetId: null,
        title: `Partie rapide · ${periodTitle("2019-07-01", periodEnd("2019-07-01", QUICK_GAME_MONTHS))}`,
        shortTitle: GAME_KIND_LABELS.quick,
        instrumentIds: ["TTE.PA", "AAPL", "BTCUSDT"],
        start: "2019-07-01",
        end: periodEnd("2019-07-01", QUICK_GAME_MONTHS),
      },
      3_000,
      "balanced",
      "2026-12-01T12:30:00.000Z",
    );
    this.play(quick, [
      { type: "place", order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_800 } },
      { type: "advance", days: 400 },
    ]);
    this.close(quick, "2026-12-01T12:41:00.000Z");

    // A finished proposed period against the careful bot, played to the end with a few trades: a game won.
    const finished = this.start(SAMPLE_GAME_IDS.finished, presetSpec(SAMPLE_PRESET.id), 8_000, "prudent", "2026-12-01T20:10:00.000Z");
    this.play(finished, [
      { type: "place", order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 3_000 } },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_500 } },
      { type: "advance", days: 30 },
      { type: "place", order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_500 } },
      { type: "advance", days: 30 },
    ]);
    // Quantities are read once the purchases above are executed.
    this.play(finished, [
      { type: "place", order: { instrumentId: "AAPL", side: "sell", type: "market", qty: this.heldQty(finished, "AAPL") } },
      { type: "advance", days: 30 },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_000 } },
      { type: "advance", days: 30 },
      { type: "place", order: { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: this.heldQty(finished, "BTCUSDT") / 2 } },
      { type: "advance", days: 400 },
    ]);
    this.close(finished, "2026-12-01T20:19:00.000Z");

    // A game the player left on its 45th day, against the bold bot: two purchases, one of them protected.
    const early = this.start(
      SAMPLE_GAME_IDS.finishedEarly,
      {
        kind: "custom",
        presetId: null,
        title: `Partie libre · ${periodTitle("2019-09-02", periodEnd("2019-09-02", 6))}`,
        shortTitle: GAME_KIND_LABELS.custom,
        instrumentIds: ["AIR.PA", "MSFT"],
        start: "2019-09-02",
        end: periodEnd("2019-09-02", 6),
      },
      1_500,
      "aggressive",
      "2026-12-03T18:40:00.000Z",
    );
    this.play(early, [
      { type: "place", order: { instrumentId: "AIR.PA", side: "buy", type: "market", amountEur: 600 } },
      { type: "advance", days: 10 },
    ]);
    this.play(early, [
      { type: "place", order: { instrumentId: "MSFT", side: "buy", type: "market", amountEur: 500, stopLoss: round2(this.lastClose(early, "MSFT") * 0.92) } },
      { type: "advance", days: 35 },
      { type: "finish" },
    ]);
    this.close(early, "2026-12-03T18:46:00.000Z");

    // A game the server ended itself: its prices could not be used. Nothing was played; the stake came back whole.
    const voided = this.start(
      SAMPLE_GAME_IDS.voided,
      {
        kind: "quick",
        presetId: null,
        title: `Partie rapide · ${periodTitle("2019-03-01", periodEnd("2019-03-01", QUICK_GAME_MONTHS))}`,
        shortTitle: GAME_KIND_LABELS.quick,
        instrumentIds: ["TTE.PA", "NVDA", "BTCUSDT"],
        start: "2019-03-01",
        end: periodEnd("2019-03-01", QUICK_GAME_MONTHS),
      },
      1_000,
      "balanced",
      "2026-12-05T09:12:00.000Z",
    );
    voided.voided = true;
    this.play(voided, [{ type: "finish" }]);
    this.close(voided, "2026-12-05T09:12:30.000Z");

    // The game in progress: a few positions, a protected purchase, a pending limit order.
    const activeSpec: GameSpec =
      this.options.assets === 6
        ? {
            kind: "custom",
            presetId: null,
            title: `Partie libre · ${periodTitle(SAMPLE_PRESET.start, SAMPLE_PRESET.end)}`,
            shortTitle: GAME_KIND_LABELS.custom,
            instrumentIds: SIX_ASSET_IDS,
            start: SAMPLE_PRESET.start,
            end: SAMPLE_PRESET.end,
          }
        : presetSpec(SAMPLE_PRESET.id);
    const active = this.start(SAMPLE_GAME_IDS.active, activeSpec, 10_000, this.options.opponent, "2026-12-07T21:05:00.000Z");
    this.play(active, [
      { type: "place", order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 2_500 } },
      { type: "advance", days: 6 },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_000 } },
      { type: "advance", days: 12 },
      { type: "place", order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_200 } },
      { type: "advance", days: 16 },
    ]);
    // An order placed, then withdrawn: the game has a cancellation to show, with its reason.
    this.play(active, [
      { type: "place", order: { instrumentId: "BTCUSDT", side: "buy", type: "limit", amountEur: 500, limitPrice: round2(this.lastClose(active, "BTCUSDT") * 0.9) } },
    ]);
    const withdrawn = active.state.account.orders.at(-1);
    if (withdrawn) this.play(active, [{ type: "cancel", orderId: withdrawn.id }]);
    const lvmh = this.lastClose(active, "MC.PA");
    const apple = this.lastClose(active, "AAPL");
    this.play(active, [
      { type: "place", order: { instrumentId: "MC.PA", side: "sell", type: "stop", qty: this.heldQty(active, "MC.PA"), stopPrice: round2(lvmh * 0.93) } },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "limit", amountEur: 800, limitPrice: round2(apple * 0.95), stopLoss: round2(apple * 0.86) } },
    ]);
  }

  /** Debits the stake and creates the game. Throws the server's refusal when the wallet or the data cannot make it. */
  private start(sessionId: string, spec: GameSpec, stakeEur: number, opponent: Opponent, at: string): Game {
    const scenario = this.scenarioOf(sessionId, spec, stakeEur);
    const staked = walletStake(this.ledger, { amountEur: stakeEur, at, sessionId });
    if (!staked.ok) throw STAKE_REFUSALS[staked.reason]();
    this.ledger = staked.entries;
    const game: Game = {
      ...spec,
      sessionId,
      scenario,
      state: createSession(scenario),
      stakeEur,
      opponent,
      // The bot plays the same scenario: same prices, same stake, same fees.
      bot: opponent === "none" ? null : createBotRun(scenario, opponent),
      createdAt: at,
      finishedAt: null,
      payoutEur: null,
      analysis: null,
      applied: new Set(),
    };
    this.games.set(sessionId, game);
    return game;
  }

  private scenarioOf(sessionId: string, spec: GameSpec, stakeEur: number): Scenario {
    try {
      return sampleScenario({ id: sessionId, instrumentIds: spec.instrumentIds, start: spec.start, end: spec.end, stakeEur });
    } catch {
      throw refusal(503, "scenario_unavailable", "Les données de marché de ce scénario sont indisponibles pour le moment. Réessaie plus tard.");
    }
  }

  /**
   * A demonstration: the bot plays, the player watches. Nothing is staked, it is not a game of the
   * history, it can run beside a game in progress, and it replaces the previous demonstration.
   */
  private startDemo(demoId: string, profile: BotProfileId): Game {
    const demo = SAMPLE_DEMOS.find((candidate) => candidate.id === demoId);
    if (!demo) throw refusal(404, "unknown_demo", "Cette démonstration n'existe pas.");
    for (const previous of [...this.games.values()]) if (previous.kind === "demo") this.forgetGame(previous.sessionId);

    const sessionId = `demonstration-${++this.sequence}`;
    const spec: GameSpec = {
      kind: "demo",
      presetId: null,
      title: demo.title,
      shortTitle: demo.title,
      instrumentIds: this.options.assets === 6 ? SIX_ASSET_IDS : demo.instruments.map((instrument) => instrument.id),
      start: demo.start,
      end: demo.end,
    };
    const scenario = this.scenarioOf(sessionId, spec, DEMO_STAKE_EUR);
    // The bot decides after the close of the last warm-up day: the first picture already holds its cards.
    const bot = decideBot(scenario, createBotRun(scenario, profile)).run;
    const game: Game = {
      ...spec,
      sessionId,
      scenario,
      state: bot.state,
      stakeEur: DEMO_STAKE_EUR,
      opponent: "none",
      bot,
      createdAt: new Date().toISOString(),
      finishedAt: null,
      payoutEur: null,
      analysis: null,
      applied: new Set(),
    };
    this.games.set(sessionId, game);
    return game;
  }

  private play(game: Game, commands: Command[]): void {
    for (const command of commands) game.state = applyCommand(game.scenario, game.state, command).state;
    this.followPlayer(game);
  }

  /** Brings the opponent to the day the player stands on, and not one day further. */
  private followPlayer(game: Game): void {
    if (game.kind === "demo" || !game.bot) return;
    let bot = game.bot;
    while (bot.state.status === "active" && bot.state.day < game.state.day) bot = stepBot(game.scenario, bot).run;
    game.bot = bot;
  }

  private heldQty(game: Game, instrumentId: string): number {
    return game.state.account.positions[instrumentId]?.qty ?? 1;
  }

  private lastClose(game: Game, instrumentId: string): number {
    const series = game.scenario.bars[instrumentId] ?? [];
    for (let day = game.state.day; day >= 0; day--) {
      const bar = series[day];
      if (bar) return bar.c;
    }
    return 1;
  }

  /** Pays a finished game back to the wallet, once. A demonstration staked nothing: nothing comes back. */
  private close(game: Game, at: string): void {
    if (game.state.status !== "finished" || game.finishedAt !== null) return;
    game.finishedAt = at;
    if (game.kind === "demo") return;
    const equityEur = valuation(game.scenario, game.state.account, game.state.day).equityEur;
    const paid = walletPayout(this.ledger, { equityEur, at, sessionId: game.sessionId });
    if (paid.ok) {
      this.ledger = paid.entries;
      game.payoutEur = paid.entry.amountEur;
    }
  }

  /** The game in progress. A demonstration is not one: it can run beside it. */
  private activeGame(): Game | undefined {
    return [...this.games.values()].find((game) => game.kind !== "demo" && game.state.status === "active");
  }

  /** Erases a game. Like the server, every socket attached to it is told, without having asked, and can no longer act. */
  private forgetGame(sessionId: string): void {
    this.games.delete(sessionId);
    for (const socket of [...this.sockets]) {
      if (socket.sessionId !== sessionId) continue;
      socket.sessionId = null;
      socket.push({ t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." });
    }
  }

  /* ------------------------------------------------------------------------------------------ REST */

  private answer<T>(produce: () => T, extraDelayMs = 0): Promise<T> {
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        if (Date.now() < this.offlineUntil) {
          reject(new ApiFailure("unreachable", "Sample backend is offline"));
          return;
        }
        try {
          resolve(produce());
        } catch (error) {
          reject(error instanceof Error ? error : new Error(String(error)));
        }
      }, this.latencyMs + extraDelayMs);
    });
  }

  private walletResponse(): WalletResponse {
    const active = this.activeGame();
    const depositedEur = this.ledger
      .filter((entry) => entry.kind === "welcome" || entry.kind === "topup")
      .reduce((sum, entry) => sum + entry.amountEur, 0);
    return {
      balanceEur: walletBalance(this.ledger),
      committedEur: active?.stakeEur ?? 0,
      depositedEur,
      canTopUp: active === undefined,
      entries: [...this.ledger].reverse(),
    };
  }

  /** The game a request describes, or the server's refusal when its dates or its assets cannot be played. */
  private specOf(body: Exclude<CreateSessionBody, { kind: "demo" }>): GameSpec {
    if (body.kind === "preset") {
      if (!SAMPLE_PRESETS.some((candidate) => candidate.id === body.presetId)) throw refusal(404, "unknown_preset", "Ce scénario n'existe pas.");
      return presetSpec(body.presetId);
    }
    const universe = sampleUniverse();
    if (body.kind === "quick") {
      // Drawn from a seeded generator: the same sequence of quick games after every reload.
      const rng = createRng(0x51c0 + this.sequence);
      const last = latestStart(universe.latestEnd, QUICK_GAME_MONTHS);
      // Not before three assets can be played together.
      const first = universe.instruments.map((instrument) => instrument.playableFrom).sort()[2] ?? universe.earliestStart;
      const span = Math.round((Date.parse(`${last}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`)) / 86_400_000);
      const start = addDays(first, Math.floor(rng() * (span + 1)));
      const playable = universe.instruments.filter((instrument) => isPlayable(instrument, start));
      const picked: string[] = [];
      while (picked.length < 3 && picked.length < playable.length) {
        const candidate = playable[Math.floor(rng() * playable.length)];
        if (candidate && !picked.includes(candidate.id)) picked.push(candidate.id);
      }
      const end = periodEnd(start, QUICK_GAME_MONTHS);
      return {
        kind: "quick",
        presetId: null,
        title: `${GAME_KIND_LABELS.quick} · ${periodTitle(start, end)}`,
        shortTitle: GAME_KIND_LABELS.quick,
        instrumentIds: picked,
        start,
        end,
      };
    }
    const end = periodEnd(body.start, body.months);
    if (body.start < universe.earliestStart || end > universe.latestEnd) {
      throw refusal(400, "invalid_period", "Cette période sort des cours disponibles. Choisis une autre date de début ou une durée plus courte.");
    }
    for (const id of body.instrumentIds) {
      const instrument = universe.instruments.find((candidate) => candidate.id === id);
      if (!instrument || !isPlayable(instrument, body.start)) {
        throw refusal(400, "instrument_unavailable", `${instrument?.name ?? id} n'est pas encore jouable à cette date.`);
      }
    }
    return {
      kind: "custom",
      presetId: null,
      title: `${GAME_KIND_LABELS.custom} · ${periodTitle(body.start, end)}`,
      shortTitle: GAME_KIND_LABELS.custom,
      instrumentIds: body.instrumentIds,
      start: body.start,
      end,
    };
  }

  /* -------------------------------------------------------------------------------------- settings */

  /** The key in use for the Claude API: the one of the settings, else the one of the environment. */
  private anthropicKey(): { view: AiKeyView; present: boolean } {
    if (this.keys.anthropic !== null) return { view: keyView("settings", this.keys.anthropic), present: true };
    if (this.environmentKey !== null) return { view: keyView("environment", this.environmentKey), present: true };
    return { view: { source: "none", hint: null }, present: false };
  }

  private settingsResponse(): SettingsResponse {
    const { ai, game } = this.settings;
    const anthropic = this.anthropicKey();
    // A key kept for another address is as good as absent.
    const stored = this.keys.openaiCompatible;
    const openaiKey: AiKeyView = stored !== null && stored.baseUrl === ai.openaiBaseUrl ? keyView("settings", stored.key) : { source: "none", hint: null };
    // The key of an OpenAI-compatible service is optional: a local model needs none.
    const configured = ai.provider === "anthropic" ? anthropic.present : ai.openaiBaseUrl !== null && ai.openaiModel !== null;
    return {
      ai: {
        enabled: ai.enabled,
        trigger: ai.trigger,
        provider: ai.provider,
        anthropic: { model: ai.anthropicModel, key: anthropic.view },
        openaiCompatible: { baseUrl: ai.openaiBaseUrl, model: ai.openaiModel, key: openaiKey },
        ready: ai.enabled && configured,
      },
      game: { ...game },
    };
  }

  private testResult(provider: AiProvider): AiTestResponse {
    const failed = (failure: AiFailure): AiTestResponse => ({ ok: false, models: [], failure, message: AI_FAILURE_MESSAGES[failure] });
    if (provider === "anthropic" && !this.anthropicKey().present) return failed("no_key");
    if (provider === "openai_compatible" && this.settings.ai.openaiBaseUrl === null) {
      throw refusal(409, "ai_not_ready", "Indique d'abord l'adresse du service, puis relance le test.");
    }
    if (this.options.test === "refus") return failed("auth");
    if (this.options.test === "reseau") return failed("network");
    return { ok: true, models: this.options.test === "vide" ? [] : [...SAMPLE_MODELS[provider]] };
  }

  /* --------------------------------------------------------------------------------------- debrief */

  /** A finished game of the history: the only kind that has a result and an analysis. */
  private finishedGame(sessionId: string, notFinished: () => ApiFailure): Game {
    const game = this.games.get(sessionId);
    if (!game) throw UNKNOWN_SESSION();
    if (game.kind === "demo") throw refusal(404, "not_found", "Une démonstration n'a ni résultat ni analyse.");
    if (game.state.status !== "finished") throw notFinished();
    return game;
  }

  /** Sends the analysis of a game to the "provider" of the settings. */
  private askAi(game: Game): Analysis {
    const { ai } = this.settings;
    const analysis: Analysis = {
      state: "pending",
      readyAt: Date.now() + this.aiDelayMs,
      attempts: (game.analysis?.attempts ?? 0) + 1,
      provider: ai.provider,
      model: (ai.provider === "anthropic" ? ai.anthropicModel : ai.openaiModel) ?? "",
      failure: null,
    };
    game.analysis = analysis;
    return analysis;
  }

  private debriefOf(game: Game): DebriefResponse {
    const result = resultOf(game);
    const settings = this.settingsResponse();
    let analysis = game.analysis;
    // Written "at the end of each game": in the sample, that is the first look at the analysis.
    if (analysis === null && settings.ai.ready && settings.ai.trigger === "auto") analysis = this.askAi(game);

    if (analysis === null) {
      return {
        sessionId: game.sessionId,
        source: "rules",
        content: sampleRulesDebrief(result),
        ai: { state: settings.ai.ready ? "idle" : "off", provider: null, model: null, failure: null, message: null },
      };
    }
    if (analysis.state === "pending" && Date.now() >= analysis.readyAt) {
      const fails = this.options.ai === "panne" || (this.options.ai === "echec" && analysis.attempts === 1);
      analysis.state = fails ? "failed" : "done";
      analysis.failure = fails ? "rate_limited" : null;
    }
    const done = analysis.state === "done";
    return {
      sessionId: game.sessionId,
      source: done ? "ai" : "rules",
      // A failure never takes the analysis away: the rules' text stays.
      content: done ? sampleAiDebrief(result) : sampleRulesDebrief(result),
      ai: {
        state: analysis.state,
        provider: analysis.provider,
        model: analysis.model,
        failure: analysis.failure,
        message: analysis.failure !== null ? AI_FAILURE_MESSAGES[analysis.failure] : null,
      },
    };
  }

  /* ------------------------------------------------------------------------------------ the client */

  readonly api: ApiClient = {
    getPresets: () => this.answer(() => ({ presets: SAMPLE_PRESETS })),
    getUniverse: () => this.answer(() => sampleUniverse()),
    getDemos: () => this.answer(() => ({ demos: SAMPLE_DEMOS })),
    getWallet: () => this.answer(() => this.walletResponse()),
    topUp: (body) =>
      this.answer(() => {
        const parsed = TopUpBody.safeParse(body);
        if (!parsed.success) throw INVALID_BODY();
        if (this.activeGame()) throw refusal(409, "game_active", "Tu ne peux pas recharger pendant une partie. Termine-la d'abord.");
        this.ledger = [...this.ledger, { kind: "topup", amountEur: round2(parsed.data.amountEur), at: new Date().toISOString() }];
        return this.walletResponse();
      }),
    // Demonstrations are never listed.
    getSessions: () =>
      this.answer(() => ({
        sessions: [...this.games.values()]
          .filter((game) => game.kind !== "demo")
          .map(summaryOf)
          .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      })),
    getSession: (sessionId) =>
      this.answer(() => {
        const game = this.games.get(sessionId);
        if (!game) throw UNKNOWN_SESSION();
        return summaryOf(game);
      }),
    createSession: (body) =>
      this.answer(() => {
        const parsed = CreateSessionBody.safeParse(body);
        if (!parsed.success) throw INVALID_BODY();
        const request = parsed.data;
        if (request.kind === "demo") return { sessionId: this.startDemo(request.demoId, request.profile).sessionId };
        if (this.activeGame()) {
          throw refusal(409, "session_already_active", "Une partie est déjà en cours. Termine-la avant d'en lancer une autre.");
        }
        const spec = this.specOf(request);
        const sessionId = `partie-${++this.sequence}`;
        this.start(sessionId, spec, round2(request.stakeEur), request.opponent ?? "none", new Date().toISOString());
        return { sessionId };
      }, this.creationDelayMs),
    discardSession: (sessionId) =>
      this.answer((): DiscardSessionResponse => {
        const game = this.games.get(sessionId);
        if (!game) throw UNKNOWN_SESSION();
        // A demonstration is erased at any time: nothing was staked, so nothing comes back.
        if (game.kind === "demo") {
          this.forgetGame(sessionId);
          return { refundedEur: 0, wallet: this.walletResponse() };
        }
        if (game.state.status !== "active") throw refusal(409, "session_not_active", "Cette partie est terminée : elle ne peut plus être effacée.");
        // The stake comes back in full, as a movement of its own.
        this.ledger = [...this.ledger, { kind: "refund", amountEur: game.stakeEur, at: new Date().toISOString(), sessionId }];
        this.forgetGame(sessionId);
        return { refundedEur: game.stakeEur, wallet: this.walletResponse() };
      }),
    getResult: (sessionId) =>
      this.answer(() =>
        resultOf(
          this.finishedGame(sessionId, () => refusal(409, "session_active", "Cette partie est encore en cours : son résultat sera disponible à la fin.")),
        ),
      ),
    getDebrief: (sessionId) => this.answer(() => this.debriefOf(this.finishedGame(sessionId, NOT_FINISHED))),
    requestAiDebrief: (sessionId) =>
      this.answer(() => {
        const game = this.finishedGame(sessionId, NOT_FINISHED);
        const current = this.debriefOf(game);
        // Being written, or already written: nothing new is started, and a written analysis is not written again.
        if (current.ai.state === "pending" || current.ai.state === "done") return current;
        if (!this.settingsResponse().ai.ready) {
          throw refusal(409, "ai_not_ready", "L'analyse par IA n'est pas prête : active-la et complète ses réglages, puis réessaie.");
        }
        this.askAi(game);
        return this.debriefOf(game);
      }),

    getSettings: () => this.answer(() => this.settingsResponse()),
    patchSettings: (body) =>
      this.answer(() => {
        const parsed = SettingsPatchBody.safeParse(body);
        if (!parsed.success) throw INVALID_BODY();
        const { ai, game } = parsed.data;
        // Everything is checked before anything is written.
        let baseUrl: string | undefined;
        if (ai?.openaiCompatible?.baseUrl !== undefined) {
          const checked = checkBaseUrl(ai.openaiCompatible.baseUrl);
          if (!checked.ok) throw refusal(400, "invalid_setting", checked.message);
          baseUrl = checked.baseUrl;
        }
        const stored = this.settings.ai;
        // A key is never sent to an address it was not entered for.
        if (baseUrl !== undefined && baseUrl !== stored.openaiBaseUrl) this.keys.openaiCompatible = null;
        this.settings = {
          ai: {
            enabled: ai?.enabled ?? stored.enabled,
            trigger: ai?.trigger ?? stored.trigger,
            provider: ai?.provider ?? stored.provider,
            anthropicModel: ai?.anthropic?.model ?? stored.anthropicModel,
            openaiBaseUrl: baseUrl ?? stored.openaiBaseUrl,
            openaiModel: ai?.openaiCompatible?.model ?? stored.openaiModel,
          },
          game: {
            defaultOpponent: game?.defaultOpponent ?? this.settings.game.defaultOpponent,
            defaultSpeed: game?.defaultSpeed ?? this.settings.game.defaultSpeed,
            pauseOnFill: game?.pauseOnFill ?? this.settings.game.pauseOnFill,
          },
        };
        return this.settingsResponse();
      }),
    setAiKey: (provider, key) =>
      this.answer(() => {
        const parsed = AiKeyBody.safeParse({ key });
        if (!parsed.success) throw INVALID_BODY();
        if (provider === "anthropic") this.keys.anthropic = parsed.data.key;
        else {
          const baseUrl = this.settings.ai.openaiBaseUrl;
          if (baseUrl === null) {
            throw refusal(409, "invalid_setting", "Indique d'abord l'adresse du service : la clé est enregistrée pour cette adresse, et pour elle seule.");
          }
          this.keys.openaiCompatible = { key: parsed.data.key, baseUrl };
        }
        return this.settingsResponse();
      }),
    deleteAiKey: (provider) =>
      this.answer(() => {
        if (provider === "anthropic") this.keys.anthropic = null;
        else this.keys.openaiCompatible = null;
        return this.settingsResponse();
      }),
    testAi: (provider) => this.answer(() => this.testResult(provider), this.testDelayMs),
    resetAll: () =>
      this.answer(() => {
        // Every game and the wallet go; the settings and the prices stay. The welcome amount is given again.
        for (const sessionId of [...this.games.keys()]) this.forgetGame(sessionId);
        this.ledger = [{ kind: "welcome", amountEur: WELCOME_EUR, at: new Date().toISOString() }];
        return { wallet: this.walletResponse() };
      }),
  };

  /* ------------------------------------------------------------------------------------- WebSocket */

  readonly socketFactory: SocketFactory = () => {
    const socket = new FakeSocket(this);
    this.sockets.add(socket);
    return socket;
  };

  /** Closes every socket and refuses connections and requests for a while, to show the reconnection. */
  dropConnections(durationMs: number): void {
    this.offlineUntil = Date.now() + durationMs;
    for (const socket of [...this.sockets]) socket.drop();
  }

  get offline(): boolean {
    return Date.now() < this.offlineUntil;
  }

  forget(socket: FakeSocket): void {
    this.sockets.delete(socket);
  }

  /** Handles one raw message from a socket and returns the answer, if any. */
  receive(socket: FakeSocket, raw: string): ServerMessage | null {
    let json: unknown;
    try {
      json = JSON.parse(raw);
    } catch {
      return { t: "error", error: "invalid_message", message: "Not JSON" };
    }
    const parsed = ClientMessage.safeParse(json);
    // Like the server: nothing of an invalid frame is sent back, not even its command id.
    if (!parsed.success) {
      console.error("Sample backend: the client sent an invalid message", parsed.error.issues);
      return { t: "error", error: "invalid_message", message: "Message invalide." };
    }
    const message = parsed.data;

    if (message.t === "hello") {
      const game = this.games.get(message.sessionId);
      if (!game) return { t: "error", error: "unknown_session", message: "Cette partie n'existe pas." };
      socket.sessionId = message.sessionId;
      return { t: "snapshot", view: sessionView(game) };
    }

    const game = socket.sessionId !== null ? this.games.get(socket.sessionId) : undefined;
    if (!game) {
      return { t: "error", cmdId: message.cmdId, error: "not_connected_to_session", message: "Aucune partie n'est ouverte sur cette connexion." };
    }

    if (game.applied.has(message.cmdId)) return { t: "snapshot", view: sessionView(game) };

    const before = game.state;
    if (before.status === "finished") {
      return { t: "error", cmdId: message.cmdId, error: "session_finished", message: "Cette partie est terminée." };
    }

    if (game.kind === "demo") return this.receiveInDemo(game, message);

    let command: Command;
    if (message.t === "advance") command = { type: "advance", days: message.days };
    else if (message.t === "place") command = { type: "place", order: stripUndefined(message.order) };
    else if (message.t === "cancel") command = { type: "cancel", orderId: message.orderId };
    else command = { type: "finish" };

    const result = applyCommand(game.scenario, before, command);
    game.state = result.state;
    this.followPlayer(game);
    if (game.state.status === "finished") this.close(game, new Date().toISOString());

    game.applied.add(message.cmdId);
    if (message.t === "place" || message.t === "cancel") {
      const ack: ServerMessage = { t: "ack", cmdId: message.cmdId, account: accountView(game), events: result.events };
      const rejection = result.events.find((event) => event.type === "order_rejected");
      if (rejection && rejection.type === "order_rejected") ack.rejected = rejection.reason;
      return ack;
    }
    return this.tick(game, before, message.cmdId, result.events, null, false);
  }

  /**
   * A demonstration only lets the clock move. `advance` stops on the first day that shows a card
   * worth reading (importance "major"); `finish` ends the demonstration where it stands.
   */
  private receiveInDemo(game: Game, message: Exclude<ClientMessage, { t: "hello" }>): ServerMessage {
    if (message.t === "place" || message.t === "cancel") {
      return { t: "error", cmdId: message.cmdId, error: "invalid_message", message: "Dans une démonstration, c'est le bot qui passe les ordres." };
    }
    const { scenario } = game;
    const before = game.state;
    let run = game.bot ?? createBotRun(scenario, "balanced");
    const events: SessionEvent[] = [];
    const newCards: DecisionCard[] = [];
    let pause = false;

    if (message.t === "finish") {
      const finished = applyCommand(scenario, run.state, { type: "finish" });
      run = { ...run, state: finished.state };
      events.push(...finished.events);
    } else {
      for (let step = 0; step < message.days && run.state.status === "active" && !pause; step++) {
        // The orders placed the day before fill on the new day, then the bot decides after its close.
        const moved = stepBot(scenario, run);
        const decided = decideBot(scenario, moved.run);
        run = decided.run;
        const cards = [...moved.cards, ...decided.cards];
        newCards.push(...cards);
        events.push(...moved.events, ...decided.events);
        pause = run.state.status === "active" && cards.some((card) => card.importance === "major");
      }
    }

    game.bot = run;
    game.state = run.state;
    if (game.state.status === "finished") this.close(game, new Date().toISOString());
    game.applied.add(message.cmdId);
    return this.tick(game, before, message.cmdId, events, newCards, pause);
  }

  /** The answer to `advance` and `finish`: only what became visible. */
  private tick(game: Game, before: SessionState, cmdId: string, events: SessionEvent[], newCards: DecisionCard[] | null, pause: boolean): ServerMessage {
    const { scenario, state } = game;
    const from = before.day + 1;
    const to = state.day + 1;
    const newBars: Record<string, SessionView["bars"][string]> = {};
    for (const instrument of scenario.instruments) newBars[instrument.id] = (scenario.bars[instrument.id] ?? []).slice(from, to);
    return {
      t: "tick",
      cmdId,
      status: state.status,
      day: state.day,
      newDays: scenario.days.slice(from, to),
      newBars,
      newFxUsd: scenario.fx.USD.slice(from, to),
      newEquity: state.equityByDay.slice(before.equityByDay.length),
      newOpponentEquity: opponentEquity(game)?.slice(before.equityByDay.length) ?? null,
      newCards,
      pause,
      newFills: state.account.fills.slice(before.account.fills.length),
      account: accountView(game),
      events,
    };
  }
}

const NOT_FINISHED = (): ApiFailure =>
  refusal(409, "session_not_finished", "Cette partie n'est pas terminée : son analyse sera disponible à la fin.");

function presetSpec(presetId: string): GameSpec {
  const preset = SAMPLE_PRESETS.find((candidate) => candidate.id === presetId) ?? SAMPLE_PRESET;
  return {
    kind: "preset",
    presetId: preset.id,
    title: preset.title,
    // The title of a proposed period carries no dates.
    shortTitle: preset.title,
    instrumentIds: preset.instruments.map((instrument) => instrument.id),
    start: preset.start,
    end: preset.end,
  };
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Zod leaves absent optional fields out, but its inferred type says `| undefined`: drop them for the engine's exact types. */
function stripUndefined<T extends object>(value: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  const result: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value)) if (entry !== undefined) result[key] = entry;
  return result as { [K in keyof T]: Exclude<T[K], undefined> };
}

/** The socket the game connection talks to in the sample: same surface as the browser adapter. */
export class FakeSocket implements SocketLike {
  onopen: (() => void) | null = null;
  onmessage: ((data: unknown) => void) | null = null;
  onclose: (() => void) | null = null;
  sessionId: string | null = null;
  private closed = false;
  private readonly backend: FakeBackend;

  constructor(backend: FakeBackend) {
    this.backend = backend;
    setTimeout(() => {
      if (this.closed) return;
      if (backend.offline) this.drop();
      else this.onopen?.();
    }, Math.max(20, backend.latencyMs));
  }

  send(data: string): void {
    if (this.closed) throw new Error("Socket is closed");
    const answer = this.backend.receive(this, data);
    if (!answer) return;
    // Through JSON, like the wire: the client never shares an object with the backend.
    const payload = JSON.stringify(answer);
    setTimeout(() => {
      if (!this.closed) this.onmessage?.(payload);
    }, Math.max(15, this.backend.latencyMs));
  }

  /** A message the server sends without having been asked. It reaches the client at once, before any REST answer. */
  push(message: ServerMessage): void {
    if (this.closed) return;
    this.onmessage?.(JSON.stringify(message));
  }

  close(): void {
    this.closed = true;
    this.backend.forget(this);
  }

  /** The server side goes away: the client is told, as with a real network drop. */
  drop(): void {
    if (this.closed) return;
    this.closed = true;
    this.backend.forget(this);
    this.onclose?.();
  }
}
