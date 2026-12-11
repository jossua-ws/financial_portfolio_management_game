/**
 * Replay games: creation, commands, end of game, erasure. A game is the engine's reducer over a
 * frozen scenario; all of its state lives in SQLite, so a restart loses nothing.
 *
 * node:sqlite is synchronous and a command is handled without yielding, inside one transaction:
 * commands can never interleave, and what is answered is what was stored.
 *
 * Every number stored or sent is a finite one. A scenario can hold a price that is a valid number
 * and still absurd (the builder refuses them now, a scenario frozen earlier may have one); held in a
 * portfolio it makes the equity overflow, and JSON would write the result as `null`. A game that
 * comes to that is ended on the spot and its stake refunded (see `voidGame`), so that ending a game
 * never fails and the wallet is never left locked.
 *
 * A game can have an opponent: a bot that plays the same frozen scenario with the same stake through
 * the same reducer. Its play is not stored. It is a deterministic function of the scenario and of the
 * bot's parameters, which are frozen with the game, so it is recomputed whenever it is needed and
 * comes out identical after a reload or a restart. Until the game is over, the only thing that
 * leaves the server about it is its equity for the days already played (see views.ts).
 *
 * The commented demonstration is not a game: it has its own table and its own module (demoGames.ts).
 * This manager only routes to it what arrives under a demonstration's id.
 */
import { randomUUID } from "node:crypto";
import type { BotProfile, Command, Scenario, SessionState, StakeRefusal, WalletResult } from "@portfolio-game/engine";
import {
  applyCommand,
  BOT_PROFILES,
  computeMetrics,
  createAccount,
  createSession,
  detectFindings,
  roundToCents,
  runBuyAndHold,
  ScenarioBuildError,
  topFindings,
  walletPayout,
  walletRefund,
  walletStake,
} from "@portfolio-game/engine";
import type {
  ClientMessage,
  CreateSessionBody,
  CreateSessionResponse,
  ServerMessage,
  SessionResultResponse,
  SessionSummary,
  SessionView,
} from "@portfolio-game/protocol";
import type { AvailabilityReader, MarketAvailability } from "../data/availability.ts";
import { fxCarryDaysForGame } from "../data/availability.ts";
import type { ScenarioRequest } from "../data/barCache.ts";
import type { Db } from "../db/db.ts";
import { withTransaction } from "../db/db.ts";
import { eraseGameData } from "../db/gameData.ts";
import type { CommandRepo } from "../db/repos/commandRepo.ts";
import type { DemoRepo } from "../db/repos/demoRepo.ts";
import type { ResultDetails, ResultRepo } from "../db/repos/resultRepo.ts";
import type { SessionRecord, SessionRepo } from "../db/repos/sessionRepo.ts";
import type { WalletRepo } from "../db/repos/walletRepo.ts";
import { ApiFailure } from "../http/errors.ts";
import { WELCOME_GIFT_EUR } from "../wallet/service.ts";
import { createBotRuns } from "./botRuns.ts";
import { createDemoGames } from "./demoGames.ts";
import type { DemoPeriod } from "./demos.ts";
import { DEMO_STAKE_EUR, findDemo } from "./demos.ts";
import type { GamePlan } from "./newGame.ts";
import { drawQuickGame, marketNotLoaded, planCustomGame, planPresetGame, quickGameStarts } from "./newGame.ts";
import type { ScenarioPreset } from "./presets.ts";
import { FEE_RATE } from "./presets.ts";
import { protocolError } from "./protocolErrors.ts";
import type { OpponentCurve } from "./views.ts";
import {
  accountView,
  ackMessage,
  benchmarkResult,
  completedOpponentResult,
  finalPositions,
  instrumentView,
  opponentCurve,
  opponentResult,
  resultMetrics,
  sessionSummary,
  sessionView,
  tickMessage,
} from "./views.ts";

/** Loads the frozen scenario of a game. Injected: the real one reads the bar cache, tests build theirs. */
export type ScenarioLoader = (request: ScenarioRequest) => Promise<Scenario>;

/** A WebSocket message that changes a game: everything but `hello`. */
export type CommandMessage = Exclude<ClientMessage, { t: "hello" }>;

/** Calls `callback` once after `ms`, unless the function it returns is called first. */
export type SetTimer = (callback: () => void, ms: number) => () => void;

/** How many times a quick game is drawn again when the history cannot make the one that came out. */
export const QUICK_GAME_DRAWS = 10;

/**
 * How many draws of a quick game may fail on prices that could not be fetched before the creation
 * gives up. The first such draw may simply have reached past what the cache holds (a period close to
 * today, on a machine that is offline): the next one almost always needs nothing from a provider.
 * Two in a row mean the cache is too thin to play without a connection.
 */
export const QUICK_GAME_FETCH_FAILURES = 2;

/**
 * How many findings a result carries: the mistakes that cost the most and the habits that paid the
 * most. As many of each as the debrief has room for.
 */
export const RESULT_FINDINGS = { negative: 3, positive: 3 } as const;

/**
 * How long the prices of a new game may take to load before the creation gives up, in milliseconds.
 * A provider that does not answer is tried again for minutes by the HTTP queue; the player is told
 * well before that, and under the timeouts browsers and proxies apply to a request.
 */
export const SCENARIO_LOAD_DEADLINE_MS = 75_000;

export interface SessionManager {
  /**
   * Starts a game (a preset, a custom game, or a quick game drawn here) and stakes the wallet, or
   * starts a commented demonstration, which stakes nothing and replaces the previous one.
   * Throws an ApiFailure when it is refused; nothing is staked then.
   *
   * One creation at a time: while the prices of one are being loaded, another is refused at once.
   */
  create(body: CreateSessionBody): Promise<CreateSessionResponse>;
  /**
   * Stops an active game and erases it: the stake goes back to the wallet in full and nothing of the
   * game is kept, in one transaction. Returns what was given back. A demonstration is simply deleted,
   * whatever its status: nothing was staked, nothing is given back.
   * Throws an ApiFailure: 404 for an unknown game, 409 for a game that is already finished.
   */
  discard(sessionId: string): { refundedEur: number };
  /**
   * Erases every game, in progress or finished, the demonstration, and the whole wallet, then gives
   * the welcome amount again: one transaction. The market data and the settings are not touched.
   * Nothing of an erased game stays in memory, and every connection that follows one is told, as for
   * `discard`.
   *
   * It wins over a creation whose prices are still loading: that creation is refused when its load
   * ends, and writes nothing. The erasure is never made to wait: a load can take minutes, cannot be
   * interrupted, and the player who typed the confirmation expects everything gone at once.
   */
  eraseAll(): void;
  /** Calls `listener` with the id of every game or demonstration that is erased, once it is gone. */
  onDiscard(listener: (sessionId: string) => void): void;
  /**
   * Calls `listener` with the id of every game that ends, once its result is stored: after its last
   * day, after `finish`, or when it had to be voided. Never for a demonstration.
   */
  onFinish(listener: (sessionId: string) => void): void;
  /** Most recent first. Demonstrations are not games: they are never listed. */
  list(): SessionSummary[];
  /** Throws an ApiFailure (404) for an unknown game. */
  summary(sessionId: string): SessionSummary;
  /** Throws an ApiFailure: 404 for an unknown game and for a demonstration, 409 while the game is still being played. */
  result(sessionId: string): SessionResultResponse;
  /**
   * The game as the player may see it right now, or undefined when it does not exist.
   * A game in progress that can no longer be valued is ended first (see `voidGame`).
   */
  snapshot(sessionId: string): SessionView | undefined;
  /**
   * Applies a command at most once, stores the new state, and returns the message to answer with:
   * a tick or an ack, or the snapshot of the game as it stands when the command had already been
   * applied or when it left the game impossible to value (the game is then over, see `voidGame`).
   */
  execute(sessionId: string, message: CommandMessage): ServerMessage;
}

export interface SessionManagerDeps {
  db: Db;
  sessions: SessionRepo;
  commands: CommandRepo;
  results: ResultRepo;
  ledger: WalletRepo;
  demoRepo: DemoRepo;
  loadScenario: ScenarioLoader;
  now: () => Date;
  presets: readonly ScenarioPreset[];
  /** The periods of the commented demonstration. */
  demos: readonly DemoPeriod[];
  /** What custom and quick games can be built from. */
  availability: AvailabilityReader;
  /** The source of the quick game's draws: numbers in [0, 1). */
  random: () => number;
  /** Defaults to SCENARIO_LOAD_DEADLINE_MS. */
  scenarioDeadlineMs?: number;
  /** Defaults to a timer of the process that does not keep it alive. */
  setTimer?: SetTimer;
  /** Told what went wrong where nothing is stopped for it. Defaults to saying nothing. */
  onError?: (error: unknown, context: string) => void;
}

const STAKE_REFUSALS: Record<StakeRefusal, () => ApiFailure> = {
  invalid_amount: () => new ApiFailure(400, "invalid_amount", "Le montant de la mise est invalide."),
  // A no-break space before the unit, as everywhere an amount is written.
  below_minimum: () => new ApiFailure(400, "below_minimum", "La mise minimale est de 100 €."),
  insufficient_balance: () =>
    new ApiFailure(409, "insufficient_balance", "Ton solde est insuffisant pour cette mise. Recharge ton porte-monnaie ou mise moins."),
  already_staked: () => new ApiFailure(409, "already_staked", "Cette partie a déjà été financée."),
};

function unknownSession(): ApiFailure {
  return new ApiFailure(404, "unknown_session", "Cette partie n'existe pas.");
}

/**
 * The scenario of a game could not be loaded. Either the prices could not be fetched (offline, a
 * provider that does not answer), or they were, and cannot make a fair scenario. The cause is for
 * the log; the player is told which of the two it is, and what to do about it.
 */
function scenarioUnavailable(cause: unknown): ApiFailure {
  if (cause instanceof ApiFailure) return cause;
  const message =
    cause instanceof ScenarioBuildError
      ? "Les cours de cette période sont incomplets : cette partie ne peut pas être lancée. Essaies-en une autre."
      : "Impossible de récupérer les cours de cette période pour le moment. Vérifie ta connexion à Internet, puis réessaie.";
  return new ApiFailure(503, "scenario_unavailable", message, { cause });
}

/** The prices are still loading when the deadline passes. What was fetched so far stays in the cache. */
function scenarioTooSlow(): ApiFailure {
  return new ApiFailure(
    503,
    "scenario_unavailable",
    "Le téléchargement des cours prend trop de temps. Vérifie ta connexion à Internet, puis réessaie dans une minute : ce qui a déjà été téléchargé est conservé.",
  );
}

/**
 * Another creation is still loading its prices. No code of the protocol says exactly that; this one
 * is the closest: a game is on its way, and the player's next move is to wait for it.
 */
function creationInProgress(): ApiFailure {
  return new ApiFailure(
    409,
    "session_already_active",
    "Une partie est déjà en cours de préparation : ses cours sont en train d'être chargés. Patiente un instant, puis réessaie.",
  );
}

/**
 * Everything was erased while the prices of this creation were loading. The erasure wins: nothing is
 * created and nothing is staked. No code of the protocol says exactly that; this one is the closest
 * that makes the interface do nothing but show the sentence.
 */
function erasedMeanwhile(): ApiFailure {
  return new ApiFailure(
    409,
    "session_not_active",
    "Tes parties et ton porte-monnaie ont été remis à zéro pendant la préparation : rien n'a été lancé ni misé. Relance ta partie quand tu veux.",
  );
}

/** The figures of a void game: those of a game in which nothing was played. */
const VOID_METRICS: SessionResultResponse["metrics"] = {
  totalReturnPct: 0,
  maxDrawdownPct: 0,
  feesEur: 0,
  fillCount: 0,
  winRatePct: null,
  bestTradeEur: null,
  worstTradeEur: null,
};

function voidDetails(): ResultDetails {
  return { finalPositions: [], orders: [], benchmark: null, opponent: null, findings: [] };
}

/**
 * True when `value` holds, at any depth, a number that JSON cannot carry: NaN or an infinity, which
 * `JSON.stringify` writes as `null` without a word.
 *
 * With `nullToo`, a `null` counts as well. That is for the state of a game, where no `null` is ever
 * legitimate: one found there is what such a number became when the state was stored.
 */
function isDamaged(value: unknown, nullToo: boolean): boolean {
  if (value === null) return nullToo;
  if (typeof value === "number") return !Number.isFinite(value);
  if (typeof value !== "object") return false;
  return Object.values(value).some((item) => isDamaged(item, nullToo));
}

function toCommand(message: CommandMessage): Command {
  switch (message.t) {
    case "place":
      return { type: "place", order: message.order };
    case "cancel":
      return { type: "cancel", orderId: message.orderId };
    case "advance":
      return { type: "advance", days: message.days };
    case "finish":
      return { type: "finish" };
  }
}

const processTimer: SetTimer = (callback, ms) => {
  const timer = setTimeout(callback, ms);
  // A deadline that is still running never keeps the process from ending.
  timer.unref();
  return () => clearTimeout(timer);
};

/** What a load can ask about the creation it works for. */
interface LoadAttempt {
  /** True once the creation has given up waiting: nothing more should be started for it. */
  abandoned: boolean;
}

export function createSessionManager(deps: SessionManagerDeps): SessionManager {
  const { db, sessions, commands, results, ledger, loadScenario, now, presets, demos, availability, random } = deps;
  const deadlineMs = deps.scenarioDeadlineMs ?? SCENARIO_LOAD_DEADLINE_MS;
  const setTimer = deps.setTimer ?? processTimer;
  const report = deps.onError ?? (() => undefined);
  const discardListeners: Array<(sessionId: string) => void> = [];
  const finishListeners: Array<(sessionId: string) => void> = [];

  const runs = createBotRuns();
  const demoGames = createDemoGames({ db, repo: deps.demoRepo, runs, now });
  // The games whose opponent failed (see `opponentOf`), so that the failure is reported once and not at every command.
  const failedOpponents = new Set<string>();

  // A scenario never changes once stored: the last one read is kept parsed, so that a game in
  // progress does not parse it again on every command. The state is always read from the database.
  let parsedScenario: { sessionId: string; scenario: Scenario } | undefined;

  function scenarioOf(sessionId: string): Scenario {
    if (parsedScenario?.sessionId === sessionId) return parsedScenario.scenario;
    const json = sessions.scenarioJson(sessionId);
    if (json === undefined) throw new Error(`Session ${sessionId} has no scenario`);
    const scenario = JSON.parse(json) as Scenario;
    parsedScenario = { sessionId, scenario };
    return scenario;
  }

  function stateOf(sessionId: string): SessionState {
    const json = sessions.stateJson(sessionId);
    if (json === undefined) throw new Error(`Session ${sessionId} has no state`);
    return JSON.parse(json) as SessionState;
  }

  function told(listeners: ReadonlyArray<(sessionId: string) => void>, sessionId: string): void {
    for (const listener of listeners) {
      try {
        listener(sessionId);
      } catch (error) {
        // What is done is done: a listener that fails must not make it look as if it were not.
        report(error, "a listener of the session manager failed");
      }
    }
  }

  /* ------------------------------------------------------------------------------------------ creation */

  /** The two rules of a new game: no other game in progress, and a stake the wallet can pay. */
  function stakeFor(sessionId: string, stakeEur: number, at: string): Extract<WalletResult<never>, { ok: true }> {
    if (sessions.findActive()) {
      throw new ApiFailure(409, "session_already_active", "Une partie est déjà en cours. Termine-la avant d'en lancer une autre.");
    }
    const stake = walletStake(ledger.entries(), { amountEur: stakeEur, at, sessionId });
    if (!stake.ok) throw STAKE_REFUSALS[stake.reason]();
    return stake;
  }

  /** What the loader is asked. The scenario is the same whatever the kind of game, demonstration included. */
  function scenarioRequest(id: string, period: Pick<GamePlan, "instrumentIds" | "start" | "end">, startingCashEur: number): ScenarioRequest {
    const request: ScenarioRequest = {
      id,
      instrumentIds: period.instrumentIds,
      start: period.start,
      end: period.end,
      feeRate: FEE_RATE,
      startingCashEur,
    };
    // Only a game whose days touch a known hole of the EUR/USD source may carry a fixing for longer.
    const fxCarryDays = fxCarryDaysForGame(period.start, period.end);
    if (fxCarryDays !== undefined) request.maxFxCarryDays = fxCarryDays;
    return request;
  }

  function gameRequest(plan: GamePlan, stakeEur: number): ScenarioRequest {
    return scenarioRequest(plan.presetId ?? plan.kind, plan, stakeEur);
  }

  // The load of the creation in flight, until it settles, whether the creation waited for it or not.
  let loading: { settled: Promise<void>; attempt: LoadAttempt } | undefined;

  // How many times everything was erased (`eraseAll`). A creation waits for its prices while other
  // requests run: it notes this count before the wait and compares it when it writes, in the same
  // turn as the write. What was asked for before an erasure never appears after it.
  let erasures = 0;

  /**
   * Runs the load of a creation, and waits for it no longer than the deadline.
   *
   * A load cannot be interrupted: past the deadline it goes on by itself, and what it fetches stays
   * in the cache for the next attempt. Until it settles no other creation is accepted, so loads never
   * pile up behind a provider that is slow to answer.
   */
  async function withinDeadline<T>(load: (attempt: LoadAttempt) => Promise<T>): Promise<T> {
    if (loading) throw creationInProgress();
    const attempt: LoadAttempt = { abandoned: false };
    const work = load(attempt);
    const settled = work.then(
      () => undefined,
      () => undefined,
    );
    loading = { settled, attempt };
    void settled.then(() => {
      if (loading?.settled === settled) loading = undefined;
    });

    let cancel: () => void = () => undefined;
    const late = new Promise<never>((_resolve, reject) => {
      cancel = setTimer(() => {
        attempt.abandoned = true;
        reject(scenarioTooSlow());
      }, deadlineMs);
    });
    const erasuresBefore = erasures;
    try {
      return await Promise.race([work, late]);
    } catch (error) {
      // A load that was told to stop by an erasure fails in its own words: the erasure is the reason.
      throw erasures === erasuresBefore ? error : erasedMeanwhile();
    } finally {
      cancel();
    }
  }

  /** Draws quick games until one can be built, a bounded number of times. */
  async function loadQuickGame(market: MarketAvailability, stakeEur: number, attempt: LoadAttempt): Promise<{ plan: GamePlan; scenario: Scenario }> {
    let buildFailure: unknown;
    let fetchFailure: unknown;
    let fetchFailures = 0;
    for (let draw = 0; draw < QUICK_GAME_DRAWS && !attempt.abandoned; draw++) {
      const plan = drawQuickGame(market, random);
      if (!plan) continue;
      try {
        return { plan, scenario: await loadScenario(gameRequest(plan, stakeEur)) };
      } catch (cause) {
        // The history cannot make this very game: another draw may do.
        if (cause instanceof ScenarioBuildError) {
          buildFailure = cause;
          continue;
        }
        // Prices that could not be fetched: this draw reached past what the cache holds. Another one
        // may need nothing from a provider; a second failure says the cache will not do without one.
        fetchFailure ??= cause;
        fetchFailures += 1;
        if (fetchFailures >= QUICK_GAME_FETCH_FAILURES) break;
      }
    }
    if (fetchFailure !== undefined) throw scenarioUnavailable(fetchFailure);
    throw new ApiFailure(
      503,
      "scenario_unavailable",
      "Le tirage d'une partie rapide n'a rien donné cette fois. Réessaie, ou compose ta partie toi-même.",
      { cause: buildFailure },
    );
  }

  /**
   * What the request asks for: a game that is already decided (a preset, a custom game), or the
   * history a quick game is to be drawn from. Throws the refusals that depend on the request and on
   * the known history alone.
   */
  function gameAskedFor(body: Exclude<CreateSessionBody, { kind: "demo" }>): { plan: GamePlan } | { drawFrom: MarketAvailability } {
    switch (body.kind) {
      case "preset":
        return { plan: planPresetGame(presets, body.presetId) };
      case "custom":
        return { plan: planCustomGame(body, availability()) };
      case "quick": {
        const market = availability();
        if (!quickGameStarts(market)) throw marketNotLoaded();
        return { drawFrom: market };
      }
    }
  }

  /** The parameters a bot plays with from now on, copied: what is stored never follows a later retuning. */
  function frozenProfile(id: BotProfile["id"]): BotProfile {
    return { ...BOT_PROFILES[id] };
  }

  async function createGame(body: Exclude<CreateSessionBody, { kind: "demo" }>): Promise<CreateSessionResponse> {
    const asked = gameAskedFor(body);
    if (loading) throw creationInProgress();

    const sessionId = randomUUID();
    // The ledger works in cents: the game starts with exactly what the wallet is debited.
    const stakeEur = roundToCents(body.stakeEur);
    // Refuse early, before a load that may be slow. Checked again below, where it counts.
    stakeFor(sessionId, stakeEur, now().toISOString());

    const erasuresBefore = erasures;
    const { plan, scenario } = await withinDeadline(async (attempt) => {
      if (!("plan" in asked)) return loadQuickGame(asked.drawFrom, stakeEur, attempt);
      try {
        return { plan: asked.plan, scenario: await loadScenario(gameRequest(asked.plan, stakeEur)) };
      } catch (cause) {
        throw scenarioUnavailable(cause);
      }
    });
    if (scenario.startingCashEur !== stakeEur || scenario.startIndex >= scenario.days.length) {
      throw new Error(`Scenario ${scenario.id} does not match the game it was loaded for`);
    }

    const state = createSession(scenario);
    const createdAt = now().toISOString();
    const opponent = body.opponent === undefined || body.opponent === "none" ? null : frozenProfile(body.opponent);
    // Other requests ran while the scenario was loading: the rules are checked again, and the
    // session and its stake are written together or not at all.
    withTransaction(db, () => {
      // One of them erased everything: the wallet that would pay is no longer the one that was asked.
      if (erasures !== erasuresBefore) throw erasedMeanwhile();
      const stake = stakeFor(sessionId, stakeEur, createdAt);
      sessions.insert({
        id: sessionId,
        kind: plan.kind,
        presetId: plan.presetId,
        title: plan.title,
        start: plan.start,
        end: plan.end,
        instruments: scenario.instruments.map(instrumentView),
        status: state.status,
        stakeEur,
        startIndex: scenario.startIndex,
        dayCount: scenario.days.length,
        day: state.day,
        equityEur: accountView(scenario, state).equityEur,
        opponent,
        opponentReturnPct: null,
        createdAt,
        finishedAt: null,
        scenarioJson: JSON.stringify(scenario),
        stateJson: JSON.stringify(state),
      });
      ledger.append(stake.entry);
    });
    parsedScenario = { sessionId, scenario };
    return { sessionId };
  }

  async function createDemo(body: Extract<CreateSessionBody, { kind: "demo" }>): Promise<CreateSessionResponse> {
    const demo = findDemo(demos, body.demoId);
    if (!demo) throw new ApiFailure(404, "unknown_demo", "Cette démonstration n'existe pas.");

    const erasuresBefore = erasures;
    const scenario = await withinDeadline(async () => {
      try {
        return await loadScenario(scenarioRequest(demo.id, demo, DEMO_STAKE_EUR));
      } catch (cause) {
        throw scenarioUnavailable(cause);
      }
    });
    if (scenario.startingCashEur !== DEMO_STAKE_EUR || scenario.startIndex >= scenario.days.length) {
      throw new Error(`Scenario ${scenario.id} does not match the demonstration it was loaded for`);
    }
    // Everything was erased while the prices were loading, the demonstration included: none comes back.
    if (erasures !== erasuresBefore) throw erasedMeanwhile();

    const { sessionId, replaced } = demoGames.start(demo, frozenProfile(body.profile), scenario);
    // A connection still showing the demonstration that was replaced is told it is gone.
    for (const id of replaced) told(discardListeners, id);
    return { sessionId };
  }

  /* ------------------------------------------------------------------------------------------- erasure */

  function discard(sessionId: string): { refundedEur: number } {
    if (!sessions.find(sessionId) && demoGames.discard(sessionId)) {
      told(discardListeners, sessionId);
      return { refundedEur: 0 };
    }
    const refundedEur = withTransaction(db, () => {
      const record = sessions.find(sessionId);
      if (!record) throw unknownSession();
      if (record.status !== "active") {
        throw new ApiFailure(409, "session_not_active", "Cette partie est déjà terminée : seule une partie en cours peut être arrêtée et effacée.");
      }
      // The ledger stays append-only: the stake line is kept and a line of the opposite amount is added.
      const refund = walletRefund(ledger.entries(), { at: now().toISOString(), sessionId });
      if (!refund.ok) throw new Error(`Refund of session ${sessionId} refused: ${refund.reason}`);
      ledger.append(refund.entry);
      // Nothing of the game counts: its commands, its scenario and the session itself are deleted.
      sessions.delete(sessionId);
      return refund.entry.amountEur;
    });
    if (parsedScenario?.sessionId === sessionId) parsedScenario = undefined;
    runs.forget(sessionId);
    failedOpponents.delete(sessionId);
    told(discardListeners, sessionId);
    return { refundedEur };
  }

  function eraseAll(): void {
    const { sessionIds } = withTransaction(db, () => {
      const erased = eraseGameData(db);
      // The ledger is empty again: the wallet starts over as on the first day.
      ledger.append({ kind: "welcome", amountEur: WELCOME_GIFT_EUR, at: now().toISOString() });
      return erased;
    });
    // A creation whose prices are still loading was asked for before the erasure: it will write
    // nothing (see `erasures`), and starts no further load. Its load in flight cannot be interrupted.
    erasures += 1;
    if (loading) loading.attempt.abandoned = true;
    // What is kept in memory belongs to games that no longer exist.
    parsedScenario = undefined;
    runs.clear();
    failedOpponents.clear();
    demoGames.forgetAll();
    for (const sessionId of sessionIds) told(discardListeners, sessionId);
  }

  /* -------------------------------------------------------------------------------------------- playing */

  /**
   * What may be shown of the opponent on the day the player is on: its curve up to that day. Null for
   * a game played alone. The run is brought to the player's day and no further.
   *
   * Null as well when the bot's play cannot be computed, whatever the reason: the opponent is then
   * left out and the player's own game goes on. Every command and every `hello` of the game come
   * through here; a failure of the bot must not become a failure of the game.
   */
  function opponentOf(record: SessionRecord, scenario: Scenario, state: SessionState): OpponentCurve | null {
    if (!record.opponent) return null;
    try {
      return opponentCurve(runs.reach(record.id, scenario, record.opponent, state.day), state);
    } catch (error) {
      if (!failedOpponents.has(record.id)) {
        failedOpponents.add(record.id);
        report(error, "the opponent's play could not be computed: the game goes on without it");
      }
      return null;
    }
  }

  /**
   * The game as the player may see it, or undefined when it is in progress and can no longer be
   * valued: its stored state holds a `null` where a number was, or its view a number JSON cannot carry.
   */
  function soundView(record: SessionRecord, scenario: Scenario, state: SessionState): SessionView | undefined {
    const view = sessionView(record, scenario, state, opponentOf(record, scenario, state));
    return record.status === "active" && (isDamaged(state, true) || isDamaged(view, false)) ? undefined : view;
  }

  /** Runs `compute`; on a failure, or on a result JSON cannot carry, reports it and gives `fallback`. */
  function soundly<T>(what: string, fallback: T, compute: () => T): T {
    try {
      const value = compute();
      if (!isDamaged(value, false)) return value;
      report(new Error(`${what} holds a number that is not one`), "a part of a result was left out");
    } catch (error) {
      report(error, "a part of a result was left out");
    }
    return fallback;
  }

  /**
   * What a finished game reveals beyond its figures, all of it stopped on the day the game ended on.
   * Each part is computed on its own: one that fails is left out, and the game still ends.
   */
  function resultDetails(record: SessionRecord, scenario: Scenario, state: SessionState): ResultDetails {
    const { opponent } = record;
    return {
      finalPositions: soundly("the final positions", [], () => finalPositions(scenario, state)),
      orders: state.account.orders,
      benchmark: soundly("the benchmark", null, () => benchmarkResult(scenario, runBuyAndHold(scenario, state.day))),
      opponent: opponent
        ? soundly("the opponent's play", null, () => opponentResult(scenario, runs.reach(record.id, scenario, opponent, state.day)))
        : null,
      findings: soundly("the findings", [], () => topFindings(detectFindings(scenario, state), RESULT_FINDINGS)),
    };
  }

  /**
   * Ends a game in progress that can no longer be valued, and returns it as it then stands. The game
   * is void: nobody can say what the portfolio is worth, so the stake goes back to the wallet whole,
   * and what is stored is a finished game in which nothing was played, the only figures that are
   * certain. The result says so (`voided`). The commands already applied stay in the journal.
   *
   * Writes the state, the payout and the result together: call it inside a transaction.
   */
  function voidGame(record: SessionRecord, scenario: Scenario, at: string): SessionView {
    const { id: sessionId, stakeEur } = record;
    const state: SessionState = {
      day: record.startIndex - 1,
      status: "finished",
      account: createAccount(stakeEur),
      equityByDay: [stakeEur],
    };
    const payout = walletPayout(ledger.entries(), { equityEur: stakeEur, at, sessionId });
    if (!payout.ok) throw new Error(`Refund of session ${sessionId} refused: ${payout.reason}`);
    ledger.append(payout.entry);
    sessions.saveProgress(sessionId, {
      status: state.status,
      day: state.day,
      equityEur: stakeEur,
      finishedAt: at,
      stateJson: JSON.stringify(state),
      opponentReturnPct: null,
    });
    results.insert({
      sessionId,
      finalEquityEur: stakeEur,
      payoutEur: payout.entry.amountEur,
      metrics: VOID_METRICS,
      equityByDay: state.equityByDay,
      fills: [],
      voided: true,
      details: voidDetails(),
    });
    // The view a later `hello` would get: an opponent that has not played either, still on the stake.
    return sessionView(record, scenario, state, opponentOf(record, scenario, state));
  }

  function executeGame(sessionId: string, message: CommandMessage): ServerMessage {
    const { cmdId } = message;
    let ended = false;
    const answer = withTransaction(db, (): ServerMessage => {
      const record = sessions.find(sessionId);
      if (!record) return protocolError("unknown_session", cmdId);
      const scenario = scenarioOf(sessionId);
      const before = stateOf(sessionId);
      const at = now().toISOString();

      /** Ends the game as a void one and answers with what is left of it. */
      const voided = (): ServerMessage => {
        ended = true;
        return { t: "snapshot", view: voidGame(record, scenario, at) };
      };

      // A retry (after a lost answer, a reconnection, a restart): the client gets the truth as it stands.
      if (commands.has(sessionId, cmdId)) {
        const view = soundView(record, scenario, before);
        return view ? { t: "snapshot", view } : voided();
      }
      if (before.status === "finished") return protocolError("session_finished", cmdId);

      const command = toCommand(message);
      const { state: after, events } = applyCommand(scenario, before, command);
      const tick =
        message.t === "advance" || message.t === "finish"
          ? tickMessage(cmdId, scenario, before, after, events, opponentOf(record, scenario, after))
          : ackMessage(cmdId, scenario, after, events);
      commands.insert({ sessionId, cmdId, command, appliedAt: at });
      const equityEur = accountView(scenario, after).equityEur;

      // The state is what would be stored and the answer what would be sent. When either holds a
      // number that is not one, whether the command was ending the game or not, the game ends here.
      // So does a game whose equity is still a number but no longer an amount: rounded to the cent
      // it overflows, and the wallet would be credited with infinity.
      if (isDamaged(after, true) || isDamaged(tick, false) || !Number.isFinite(roundToCents(equityEur))) return voided();

      const finished = after.status === "finished";
      // Everything the result reveals is frozen with it, on the day the game ended on.
      const details = finished ? resultDetails(record, scenario, after) : undefined;

      sessions.saveProgress(sessionId, {
        status: after.status,
        day: after.day,
        equityEur,
        finishedAt: finished ? at : null,
        stateJson: JSON.stringify(after),
        ...(details ? { opponentReturnPct: details.opponent?.metrics.totalReturnPct ?? null } : {}),
      });
      if (details) {
        // Stake and result go back to the wallet together, with the session marked finished.
        const payout = walletPayout(ledger.entries(), { equityEur, at, sessionId });
        if (!payout.ok) throw new Error(`Payout of session ${sessionId} refused: ${payout.reason}`);
        ledger.append(payout.entry);
        results.insert({
          sessionId,
          finalEquityEur: equityEur,
          payoutEur: payout.entry.amountEur,
          metrics: resultMetrics(computeMetrics(scenario, after)),
          equityByDay: after.equityByDay,
          fills: after.account.fills,
          details,
        });
        ended = true;
      }

      return tick;
    });
    // Told once the result is stored for good: what listens may read it, and must never undo it.
    if (ended) told(finishListeners, sessionId);
    return answer;
  }

  function result(sessionId: string): SessionResultResponse {
    const record = sessions.find(sessionId);
    if (!record) {
      if (demoGames.has(sessionId)) throw new ApiFailure(404, "not_found", "Une démonstration n'a pas de résultat : c'est le bot qui y joue.");
      throw unknownSession();
    }
    if (record.status !== "finished") {
      throw new ApiFailure(409, "session_active", "Cette partie est encore en cours : son résultat sera disponible à la fin.");
    }
    const stored = results.find(sessionId);
    if (!stored) throw new Error(`Finished session ${sessionId} has no result`);
    const scenario = scenarioOf(sessionId);
    const state = stateOf(sessionId);
    // A game finished before the details were stored: they are worked out from what it left.
    const details = stored.voided ? voidDetails() : (stored.details ?? resultDetails(record, scenario, state));
    const response: SessionResultResponse = {
      summary: sessionSummary(record),
      metrics: stored.metrics,
      payoutEur: stored.payoutEur,
      instruments: scenario.instruments.map(instrumentView),
      // Cut at the day the game ended on: an abandoned game never reveals what came next.
      days: scenario.days.slice(0, state.day + 1),
      startIndex: scenario.startIndex,
      equityByDay: stored.equityByDay,
      fills: stored.fills,
      ...details,
    };
    // The summary names the opponent, here and in the list of games: a play nobody is named for is
    // not shown, so that the result never tells of a bot the summary says was not there.
    if (response.summary.opponent === "none") response.opponent = null;
    // A result stored before a card of the bot carried its result with fees gets it here, on the way
    // out: whoever reads a result, the interface or the analysis, always receives the same shape. The
    // stored row is left as it is.
    else if (response.opponent) response.opponent = completedOpponentResult(response.opponent, scenario.feeRate);
    if (stored.voided) response.voided = true;
    return response;
  }

  return {
    create(body) {
      return body.kind === "demo" ? createDemo(body) : createGame(body);
    },
    discard,
    eraseAll,
    result,
    execute(sessionId, message) {
      // A game first: a demonstration is only looked for under an id that is not a game's.
      if (!sessions.find(sessionId) && demoGames.has(sessionId)) return demoGames.execute(sessionId, message);
      return executeGame(sessionId, message);
    },
    onDiscard(listener) {
      discardListeners.push(listener);
    },
    onFinish(listener) {
      finishListeners.push(listener);
    },
    list() {
      return sessions.list().map(sessionSummary);
    },
    summary(sessionId) {
      const record = sessions.find(sessionId);
      if (record) return sessionSummary(record);
      const demo = demoGames.summary(sessionId);
      if (!demo) throw unknownSession();
      return demo;
    },
    snapshot(sessionId) {
      const record = sessions.find(sessionId);
      if (!record) return demoGames.snapshot(sessionId);
      const scenario = scenarioOf(sessionId);
      const view = soundView(record, scenario, stateOf(sessionId));
      if (view) return view;
      // A game that sits on a day it cannot be valued on (stored before such games were ended): it ends now.
      const voided = withTransaction(db, () => voidGame(record, scenario, now().toISOString()));
      told(finishListeners, sessionId);
      return voided;
    },
  };
}
