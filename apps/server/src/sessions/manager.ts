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
 */
import { randomUUID } from "node:crypto";
import type { Command, Scenario, SessionState, StakeRefusal, WalletResult } from "@portfolio-game/engine";
import {
  applyCommand,
  computeMetrics,
  createAccount,
  createSession,
  roundToCents,
  ScenarioBuildError,
  walletPayout,
  walletRefund,
  walletStake,
} from "@portfolio-game/engine";
import type {
  ClientMessage,
  CreateSessionBody,
  CreateSessionResponse,
  ProtocolError,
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
import type { CommandRepo } from "../db/repos/commandRepo.ts";
import type { ResultRepo } from "../db/repos/resultRepo.ts";
import type { SessionRecord, SessionRepo } from "../db/repos/sessionRepo.ts";
import type { WalletRepo } from "../db/repos/walletRepo.ts";
import { ApiFailure } from "../http/errors.ts";
import type { GamePlan } from "./newGame.ts";
import { drawQuickGame, marketNotLoaded, planCustomGame, planPresetGame, quickGameStarts } from "./newGame.ts";
import type { ScenarioPreset } from "./presets.ts";
import { FEE_RATE } from "./presets.ts";
import { accountView, ackMessage, instrumentView, resultMetrics, sessionSummary, sessionView, tickMessage } from "./views.ts";

/** Loads the frozen scenario of a game. Injected: the real one reads the bar cache, tests build theirs. */
export type ScenarioLoader = (request: ScenarioRequest) => Promise<Scenario>;

/** A WebSocket message that changes a game: everything but `hello`. */
export type CommandMessage = Exclude<ClientMessage, { t: "hello" }>;

/** How many times a quick game is drawn again when the history cannot make the one that came out. */
export const QUICK_GAME_DRAWS = 10;

export interface SessionManager {
  /**
   * Stakes the wallet and starts a game: a preset, a custom game, or a quick game drawn here.
   * Throws an ApiFailure when it is refused; nothing is staked then.
   */
  create(body: CreateSessionBody): Promise<CreateSessionResponse>;
  /**
   * Stops an active game and erases it: the stake goes back to the wallet in full and nothing of the
   * game is kept, in one transaction. Returns what was given back.
   * Throws an ApiFailure: 404 for an unknown game, 409 for a game that is already finished.
   */
  discard(sessionId: string): { refundedEur: number };
  /** Calls `listener` with the id of every game that is erased, once it is gone. */
  onDiscard(listener: (sessionId: string) => void): void;
  /** Most recent first. */
  list(): SessionSummary[];
  /** Throws an ApiFailure (404) for an unknown game. */
  summary(sessionId: string): SessionSummary;
  /** Throws an ApiFailure: 404 for an unknown game, 409 while it is still being played. */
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
  loadScenario: ScenarioLoader;
  now: () => Date;
  presets: readonly ScenarioPreset[];
  /** What custom and quick games can be built from. */
  availability: AvailabilityReader;
  /** The source of the quick game's draws: numbers in [0, 1). */
  random: () => number;
}

const PROTOCOL_ERRORS: Record<ProtocolError, string> = {
  invalid_message: "Message invalide.",
  unknown_session: "Cette partie n'existe pas.",
  not_connected_to_session: "Aucune partie n'est ouverte sur cette connexion.",
  session_finished: "Cette partie est terminée.",
  internal_error: "Une erreur interne est survenue. Réessaie dans un instant.",
};

export function protocolError(error: ProtocolError, cmdId?: string): ServerMessage {
  const message: Extract<ServerMessage, { t: "error" }> = { t: "error", error, message: PROTOCOL_ERRORS[error] };
  if (cmdId !== undefined) message.cmdId = cmdId;
  return message;
}

const STAKE_REFUSALS: Record<StakeRefusal, () => ApiFailure> = {
  invalid_amount: () => new ApiFailure(400, "invalid_amount", "Le montant de la mise est invalide."),
  below_minimum: () => new ApiFailure(400, "below_minimum", "La mise minimale est de 100 €."),
  insufficient_balance: () =>
    new ApiFailure(409, "insufficient_balance", "Ton solde est insuffisant pour cette mise. Recharge ton porte-monnaie ou mise moins."),
  already_staked: () => new ApiFailure(409, "already_staked", "Cette partie a déjà été financée."),
};

/**
 * What a socket that follows a game is told when that game is erased. Sent without being asked for,
 * hence without a command id: the game it was showing no longer exists.
 */
export function sessionDiscardedNotice(): ServerMessage {
  return { t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." };
}

function unknownSession(): ApiFailure {
  return new ApiFailure(404, "unknown_session", "Cette partie n'existe pas.");
}

/**
 * The scenario of a game could not be loaded. Either the prices could not be fetched (offline, a
 * provider that does not answer), or they were, and cannot make a fair scenario. The cause is for
 * the log; the player is told which of the two it is, and what to do about it.
 */
function scenarioUnavailable(cause: unknown): ApiFailure {
  const message =
    cause instanceof ScenarioBuildError
      ? "Les cours de cette période sont incomplets : cette partie ne peut pas être lancée. Essaies-en une autre."
      : "Impossible de récupérer les cours de cette période pour le moment. Vérifie ta connexion à Internet, puis réessaie.";
  return new ApiFailure(503, "scenario_unavailable", message, { cause });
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

export function createSessionManager(deps: SessionManagerDeps): SessionManager {
  const { db, sessions, commands, results, ledger, loadScenario, now, presets, availability, random } = deps;
  const discardListeners: Array<(sessionId: string) => void> = [];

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

  /** The two rules of a new game: no other game in progress, and a stake the wallet can pay. */
  function stakeFor(sessionId: string, stakeEur: number, at: string): Extract<WalletResult<never>, { ok: true }> {
    if (sessions.findActive()) {
      throw new ApiFailure(409, "session_already_active", "Une partie est déjà en cours. Termine-la avant d'en lancer une autre.");
    }
    const stake = walletStake(ledger.entries(), { amountEur: stakeEur, at, sessionId });
    if (!stake.ok) throw STAKE_REFUSALS[stake.reason]();
    return stake;
  }

  /** What the loader is asked for a game. The scenario is the same whatever the kind of game. */
  function scenarioRequest(plan: GamePlan, stakeEur: number): ScenarioRequest {
    const request: ScenarioRequest = {
      id: plan.presetId ?? plan.kind,
      instrumentIds: plan.instrumentIds,
      start: plan.start,
      end: plan.end,
      feeRate: FEE_RATE,
      startingCashEur: stakeEur,
    };
    // Only a game whose days touch a known hole of the EUR/USD source may carry a fixing for longer.
    const fxCarryDays = fxCarryDaysForGame(plan.start, plan.end);
    if (fxCarryDays !== undefined) request.maxFxCarryDays = fxCarryDays;
    return request;
  }

  /** Draws quick games until one can be built, a bounded number of times. */
  async function loadQuickGame(market: MarketAvailability, stakeEur: number): Promise<{ plan: GamePlan; scenario: Scenario }> {
    let lastCause: unknown;
    for (let draw = 0; draw < QUICK_GAME_DRAWS; draw++) {
      const plan = drawQuickGame(market, random);
      if (!plan) continue;
      try {
        return { plan, scenario: await loadScenario(scenarioRequest(plan, stakeEur)) };
      } catch (cause) {
        // The history cannot make this very game: another draw may do. Prices that could not be
        // fetched are another matter: the provider will not answer the next draw either.
        if (!(cause instanceof ScenarioBuildError)) throw scenarioUnavailable(cause);
        lastCause = cause;
      }
    }
    throw new ApiFailure(
      503,
      "scenario_unavailable",
      "Le tirage d'une partie rapide n'a rien donné cette fois. Réessaie, ou compose ta partie toi-même.",
      { cause: lastCause },
    );
  }

  /**
   * What the request asks for: a game that is already decided (a preset, a custom game), or the
   * history a quick game is to be drawn from. Throws the refusals that depend on the request and on
   * the known history alone.
   */
  function gameAskedFor(body: CreateSessionBody): { plan: GamePlan } | { drawFrom: MarketAvailability } {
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

  async function create(body: CreateSessionBody): Promise<CreateSessionResponse> {
    const asked = gameAskedFor(body);

    const sessionId = randomUUID();
    // The ledger works in cents: the game starts with exactly what the wallet is debited.
    const stakeEur = roundToCents(body.stakeEur);
    // Refuse early, before a load that may be slow. Checked again below, where it counts.
    stakeFor(sessionId, stakeEur, now().toISOString());

    let loaded: { plan: GamePlan; scenario: Scenario };
    if ("plan" in asked) {
      try {
        loaded = { plan: asked.plan, scenario: await loadScenario(scenarioRequest(asked.plan, stakeEur)) };
      } catch (cause) {
        throw scenarioUnavailable(cause);
      }
    } else {
      loaded = await loadQuickGame(asked.drawFrom, stakeEur);
    }
    const { plan, scenario } = loaded;
    if (scenario.startingCashEur !== stakeEur || scenario.startIndex >= scenario.days.length) {
      throw new Error(`Scenario ${scenario.id} does not match the game it was loaded for`);
    }

    const state = createSession(scenario);
    const createdAt = now().toISOString();
    // Other requests ran while the scenario was loading: the rules are checked again, and the
    // session and its stake are written together or not at all.
    withTransaction(db, () => {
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

  function requireSession(sessionId: string): SessionRecord {
    const record = sessions.find(sessionId);
    if (!record) throw unknownSession();
    return record;
  }

  function discard(sessionId: string): { refundedEur: number } {
    const refundedEur = withTransaction(db, () => {
      const record = requireSession(sessionId);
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
    for (const listener of discardListeners) listener(sessionId);
    return { refundedEur };
  }

  /**
   * The game as the player may see it, or undefined when it is in progress and can no longer be
   * valued: its stored state holds a `null` where a number was, or its view a number JSON cannot carry.
   */
  function soundView(record: SessionRecord, scenario: Scenario, state: SessionState): SessionView | undefined {
    const view = sessionView(record, scenario, state);
    return record.status === "active" && (isDamaged(state, true) || isDamaged(view, false)) ? undefined : view;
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
    sessions.saveProgress(sessionId, { status: state.status, day: state.day, equityEur: stakeEur, finishedAt: at, stateJson: JSON.stringify(state) });
    results.insert({
      sessionId,
      finalEquityEur: stakeEur,
      payoutEur: payout.entry.amountEur,
      metrics: VOID_METRICS,
      equityByDay: state.equityByDay,
      fills: [],
      voided: true,
    });
    return sessionView(record, scenario, state);
  }

  function execute(sessionId: string, message: CommandMessage): ServerMessage {
    const { cmdId } = message;
    return withTransaction(db, () => {
      const record = sessions.find(sessionId);
      if (!record) return protocolError("unknown_session", cmdId);
      const scenario = scenarioOf(sessionId);
      const before = stateOf(sessionId);
      const at = now().toISOString();

      // A retry (after a lost answer, a reconnection, a restart): the client gets the truth as it stands.
      if (commands.has(sessionId, cmdId)) {
        return { t: "snapshot", view: soundView(record, scenario, before) ?? voidGame(record, scenario, at) };
      }
      if (before.status === "finished") return protocolError("session_finished", cmdId);

      const command = toCommand(message);
      const { state: after, events } = applyCommand(scenario, before, command);
      const answer =
        message.t === "advance" || message.t === "finish"
          ? tickMessage(cmdId, scenario, before, after, events)
          : ackMessage(cmdId, scenario, after, events);
      commands.insert({ sessionId, cmdId, command, appliedAt: at });
      const equityEur = accountView(scenario, after).equityEur;

      // The state is what would be stored and the answer what would be sent. When either holds a
      // number that is not one, whether the command was ending the game or not, the game ends here.
      // So does a game whose equity is still a number but no longer an amount: rounded to the cent
      // it overflows, and the wallet would be credited with infinity.
      if (isDamaged(after, true) || isDamaged(answer, false) || !Number.isFinite(roundToCents(equityEur))) {
        return { t: "snapshot", view: voidGame(record, scenario, at) };
      }

      const finished = after.status === "finished";

      sessions.saveProgress(sessionId, {
        status: after.status,
        day: after.day,
        equityEur,
        finishedAt: finished ? at : null,
        stateJson: JSON.stringify(after),
      });
      if (finished) {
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
        });
      }

      return answer;
    });
  }

  return {
    create,
    discard,
    execute,
    onDiscard(listener) {
      discardListeners.push(listener);
    },
    list() {
      return sessions.list().map(sessionSummary);
    },
    summary(sessionId) {
      return sessionSummary(requireSession(sessionId));
    },
    result(sessionId) {
      const record = requireSession(sessionId);
      if (record.status !== "finished") {
        throw new ApiFailure(409, "session_active", "Cette partie est encore en cours : son résultat sera disponible à la fin.");
      }
      const stored = results.find(sessionId);
      if (!stored) throw new Error(`Finished session ${sessionId} has no result`);
      const scenario = scenarioOf(sessionId);
      const state = stateOf(sessionId);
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
      };
      if (stored.voided) response.voided = true;
      return response;
    },
    snapshot(sessionId) {
      const record = sessions.find(sessionId);
      if (!record) return undefined;
      const scenario = scenarioOf(sessionId);
      return (
        soundView(record, scenario, stateOf(sessionId)) ??
        // A game that sits on a day it cannot be valued on (stored before such games were ended): it ends now.
        withTransaction(db, () => voidGame(record, scenario, now().toISOString()))
      );
    },
  };
}
