/**
 * Development sample: a backend that lives in the browser tab. It answers the REST calls and the
 * WebSocket messages with the real engine reducer and validates what the client sends with the
 * protocol's own Zod schemas, so the screens are exercised against the same rules as the server.
 *
 * State is in memory: a reload starts again from the seeded profile.
 */
import { applyCommand, computeMetrics, createSession, valuation, walletBalance, walletPayout, walletStake } from "@portfolio-game/engine";
import type { Command, Scenario, SessionEvent, SessionState, StakeRefusal, WalletEntry } from "@portfolio-game/engine";
import { ClientMessage, CreateSessionBody, QUICK_GAME_MONTHS, TopUpBody } from "@portfolio-game/protocol";
import type {
  AccountView,
  ApiErrorCode,
  DiscardSessionResponse,
  InstrumentView,
  ServerMessage,
  SessionKind,
  SessionResultResponse,
  SessionSummary,
  SessionView,
  WalletResponse,
} from "@portfolio-game/protocol";
import { ApiFailure } from "../lib/api.ts";
import type { ApiClient } from "../lib/api.ts";
import { formatDay } from "../lib/format.ts";
import { addDays, isPlayable, latestStart, periodEnd } from "../lib/newGame.ts";
import type { SocketFactory, SocketLike } from "../lib/socket.ts";
import { SAMPLE_PRESET, SAMPLE_PRESETS, createRng, sampleScenario, sampleUniverse } from "./sampleMarket.ts";

export type SampleProfile = "joueur" | "nouveau";

/** What defines a game before it is played. */
interface GameSpec {
  kind: SessionKind;
  presetId: string | null;
  title: string;
  instrumentIds: readonly string[];
  start: string;
  end: string;
}

interface Game extends GameSpec {
  sessionId: string;
  scenario: Scenario;
  state: SessionState;
  stakeEur: number;
  createdAt: string;
  finishedAt: string | null;
  payoutEur: number | null;
  /** Commands already applied: like the server, a retried one is answered with a snapshot and has no second effect. */
  applied: Set<string>;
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

function accountView(game: Game): AccountView {
  const { scenario, state } = game;
  const valued = valuation(scenario, state.account, state.day);
  return {
    cashEur: state.account.cashEur,
    equityEur: valued.equityEur,
    feesPaidEur: state.account.feesPaidEur,
    realizedPnlEur: state.account.realizedPnlEur,
    positions: valued.positions.map((position) => {
      const held = state.account.positions[position.instrumentId];
      return { ...position, avgPriceNative: held?.avgPriceNative ?? position.price, costEur: held?.costEur ?? 0 };
    }),
    openOrders: state.account.orders.filter((order) => order.status === "open"),
  };
}

function sessionView(game: Game): SessionView {
  const { scenario, state } = game;
  const visible = state.day + 1;
  const bars: SessionView["bars"] = {};
  for (const instrument of scenario.instruments) bars[instrument.id] = (scenario.bars[instrument.id] ?? []).slice(0, visible);
  return {
    sessionId: game.sessionId,
    title: game.title,
    status: state.status,
    instruments: scenario.instruments,
    days: scenario.days.slice(0, visible),
    startIndex: scenario.startIndex,
    totalDays: scenario.days.length - scenario.startIndex,
    day: state.day,
    bars,
    fxUsd: scenario.fx.USD.slice(0, visible),
    account: accountView(game),
    equityByDay: [...state.equityByDay],
    fills: [...state.account.fills],
    feeRate: scenario.feeRate,
    stakeEur: game.stakeEur,
  };
}

function summaryOf(game: Game): SessionSummary {
  const { scenario, state } = game;
  const equityEur = valuation(scenario, state.account, state.day).equityEur;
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
    createdAt: game.createdAt,
    finishedAt: game.finishedAt,
  };
}

export class FakeBackend {
  readonly profile: SampleProfile;
  /** Artificial delay of every answer, in milliseconds. */
  latencyMs: number;
  /** Extra delay of a game creation, to show the wait while prices are "downloaded". */
  creationDelayMs = 0;
  private ledger: WalletEntry[] = [];
  private readonly games = new Map<string, Game>();
  private readonly sockets = new Set<FakeSocket>();
  private offlineUntil = 0;
  private sequence = 0;

  constructor(profile: SampleProfile, latencyMs: number) {
    this.profile = profile;
    this.latencyMs = latencyMs;
    this.seed();
  }

  /* --------------------------------------------------------------------------------------- seeding */

  private seed(): void {
    this.ledger = [{ kind: "welcome", amountEur: 10_000, at: "2026-11-28T18:02:00.000Z" }];
    if (this.profile === "nouveau") return;

    this.ledger.push({ kind: "topup", amountEur: 5_000, at: "2026-11-30T19:40:00.000Z" });

    // A finished custom game, bought once and held to the end.
    const custom = this.start(
      "partie-libre",
      {
        kind: "custom",
        presetId: null,
        title: `Partie libre · ${periodTitle("2019-06-03", periodEnd("2019-06-03", 3))}`,
        instrumentIds: ["AIR.PA", "MSFT", "BTCUSDT"],
        start: "2019-06-03",
        end: periodEnd("2019-06-03", 3),
      },
      2_000,
      "2026-11-30T20:02:00.000Z",
    );
    this.play(custom, [
      { type: "place", order: { instrumentId: "MSFT", side: "buy", type: "market", amountEur: 1_200 } },
      { type: "advance", days: 400 },
    ]);
    this.close(custom, "2026-11-30T20:09:00.000Z");

    // A finished proposed period, played to the end with a few trades.
    const finished = this.start("partie-terminee", presetSpec(SAMPLE_PRESET.id), 8_000, "2026-12-01T20:10:00.000Z");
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

    // The game in progress: a few positions, a protected purchase, a pending limit order.
    const active = this.start("demo", presetSpec(SAMPLE_PRESET.id), 10_000, "2026-12-07T21:05:00.000Z");
    this.play(active, [
      { type: "place", order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 2_500 } },
      { type: "advance", days: 6 },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 2_000 } },
      { type: "advance", days: 12 },
      { type: "place", order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_200 } },
      { type: "advance", days: 16 },
    ]);
    const lvmh = this.lastClose(active, "MC.PA");
    const apple = this.lastClose(active, "AAPL");
    this.play(active, [
      { type: "place", order: { instrumentId: "MC.PA", side: "sell", type: "stop", qty: this.heldQty(active, "MC.PA"), stopPrice: round2(lvmh * 0.93) } },
      { type: "place", order: { instrumentId: "AAPL", side: "buy", type: "limit", amountEur: 800, limitPrice: round2(apple * 0.95), stopLoss: round2(apple * 0.86) } },
    ]);
  }

  /** Debits the stake and creates the game. Throws the server's refusal when the wallet or the data cannot make it. */
  private start(sessionId: string, spec: GameSpec, stakeEur: number, at: string): Game {
    let scenario: Scenario;
    try {
      scenario = sampleScenario({ id: sessionId, instrumentIds: spec.instrumentIds, start: spec.start, end: spec.end, stakeEur });
    } catch {
      throw refusal(503, "scenario_unavailable", "Les données de marché de ce scénario sont indisponibles pour le moment. Réessaie plus tard.");
    }
    const staked = walletStake(this.ledger, { amountEur: stakeEur, at, sessionId });
    if (!staked.ok) throw STAKE_REFUSALS[staked.reason]();
    this.ledger = staked.entries;
    const game: Game = {
      ...spec,
      sessionId,
      scenario,
      state: createSession(scenario),
      stakeEur,
      createdAt: at,
      finishedAt: null,
      payoutEur: null,
      applied: new Set(),
    };
    this.games.set(sessionId, game);
    return game;
  }

  private play(game: Game, commands: Command[]): void {
    for (const command of commands) game.state = applyCommand(game.scenario, game.state, command).state;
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

  /** Pays a finished game back to the wallet, once. */
  private close(game: Game, at: string): void {
    if (game.state.status !== "finished" || game.finishedAt !== null) return;
    const equityEur = valuation(game.scenario, game.state.account, game.state.day).equityEur;
    const paid = walletPayout(this.ledger, { equityEur, at, sessionId: game.sessionId });
    if (paid.ok) {
      this.ledger = paid.entries;
      game.payoutEur = paid.entry.amountEur;
    }
    game.finishedAt = at;
  }

  private activeGame(): Game | undefined {
    return [...this.games.values()].find((game) => game.state.status === "active");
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
  private specOf(body: CreateSessionBody): GameSpec {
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
      return { kind: "quick", presetId: null, title: `Partie rapide · ${periodTitle(start, end)}`, instrumentIds: picked, start, end };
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
    return { kind: "custom", presetId: null, title: `Partie libre · ${periodTitle(body.start, end)}`, instrumentIds: body.instrumentIds, start: body.start, end };
  }

  readonly api: ApiClient = {
    getPresets: () => this.answer(() => ({ presets: SAMPLE_PRESETS })),
    getUniverse: () => this.answer(() => sampleUniverse()),
    getWallet: () => this.answer(() => this.walletResponse()),
    topUp: (body) =>
      this.answer(() => {
        const parsed = TopUpBody.safeParse(body);
        if (!parsed.success) throw refusal(400, "invalid_body", "La demande est invalide.");
        if (this.activeGame()) throw refusal(409, "game_active", "Tu ne peux pas recharger pendant une partie. Termine-la d'abord.");
        this.ledger = [...this.ledger, { kind: "topup", amountEur: round2(parsed.data.amountEur), at: new Date().toISOString() }];
        return this.walletResponse();
      }),
    getSessions: () =>
      this.answer(() => ({
        sessions: [...this.games.values()].map(summaryOf).sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      })),
    createSession: (body) =>
      this.answer(() => {
        const parsed = CreateSessionBody.safeParse(body);
        if (!parsed.success) throw refusal(400, "invalid_body", "La demande est invalide.");
        if (this.activeGame()) {
          throw refusal(409, "session_already_active", "Une partie est déjà en cours. Termine-la avant d'en lancer une autre.");
        }
        const spec = this.specOf(parsed.data);
        const sessionId = `partie-${++this.sequence}`;
        this.start(sessionId, spec, round2(parsed.data.stakeEur), new Date().toISOString());
        return { sessionId };
      }, this.creationDelayMs),
    discardSession: (sessionId) =>
      this.answer((): DiscardSessionResponse => {
        const game = this.games.get(sessionId);
        if (!game) throw refusal(404, "unknown_session", "Cette partie n'existe pas.");
        if (game.state.status !== "active") throw refusal(409, "session_not_active", "Cette partie est terminée : elle ne peut plus être effacée.");
        this.games.delete(sessionId);
        // The stake comes back in full, as a movement of its own.
        this.ledger = [...this.ledger, { kind: "refund", amountEur: game.stakeEur, at: new Date().toISOString(), sessionId }];
        // Like the server: every socket attached to the game is told, without having asked, and can no longer act.
        for (const socket of [...this.sockets]) {
          if (socket.sessionId !== sessionId) continue;
          socket.sessionId = null;
          socket.push({ t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." });
        }
        return { refundedEur: game.stakeEur, wallet: this.walletResponse() };
      }),
    getResult: (sessionId) =>
      this.answer((): SessionResultResponse => {
        const game = this.games.get(sessionId);
        if (!game) throw refusal(404, "unknown_session", "Cette partie n'existe pas.");
        if (game.state.status !== "finished") {
          throw refusal(409, "session_active", "Cette partie est encore en cours : son résultat sera disponible à la fin.");
        }
        const metrics = computeMetrics(game.scenario, game.state);
        return {
          summary: summaryOf(game),
          metrics: {
            totalReturnPct: metrics.totalReturnPct,
            maxDrawdownPct: metrics.maxDrawdownPct,
            feesEur: metrics.feesPaidEur,
            fillCount: metrics.fillCount,
            winRatePct: metrics.winRatePct,
            bestTradeEur: metrics.bestTrade?.realizedPnlEur ?? null,
            worstTradeEur: metrics.worstTrade?.realizedPnlEur ?? null,
          },
          payoutEur: game.payoutEur ?? 0,
          instruments: game.scenario.instruments as InstrumentView[],
          days: game.scenario.days.slice(0, game.state.day + 1),
          startIndex: game.scenario.startIndex,
          equityByDay: [...game.state.equityByDay],
          fills: [...game.state.account.fills],
        };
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

    let command: Command;
    if (message.t === "advance") command = { type: "advance", days: message.days };
    else if (message.t === "place") command = { type: "place", order: stripUndefined(message.order) };
    else if (message.t === "cancel") command = { type: "cancel", orderId: message.orderId };
    else command = { type: "finish" };

    const result = applyCommand(game.scenario, before, command);
    game.state = result.state;
    if (game.state.status === "finished") this.close(game, new Date().toISOString());

    game.applied.add(message.cmdId);
    return this.describe(game, before, message, result.events);
  }

  private describe(
    game: Game,
    before: SessionState,
    message: Exclude<ClientMessage, { t: "hello" }>,
    events: SessionEvent[],
  ): ServerMessage {
    const { scenario, state } = game;
    if (message.t === "place" || message.t === "cancel") {
      const ack: ServerMessage = { t: "ack", cmdId: message.cmdId, account: accountView(game), events };
      const rejection = events.find((event) => event.type === "order_rejected");
      if (rejection && rejection.type === "order_rejected") ack.rejected = rejection.reason;
      return ack;
    }
    const from = before.day + 1;
    const to = state.day + 1;
    const newBars: Record<string, SessionView["bars"][string]> = {};
    for (const instrument of scenario.instruments) newBars[instrument.id] = (scenario.bars[instrument.id] ?? []).slice(from, to);
    return {
      t: "tick",
      cmdId: message.cmdId,
      status: state.status,
      day: state.day,
      newDays: scenario.days.slice(from, to),
      newBars,
      newFxUsd: scenario.fx.USD.slice(from, to),
      newEquity: state.equityByDay.slice(before.equityByDay.length),
      newFills: state.account.fills.slice(before.account.fills.length),
      account: accountView(game),
      events,
    };
  }
}

function presetSpec(presetId: string): GameSpec {
  const preset = SAMPLE_PRESETS.find((candidate) => candidate.id === presetId) ?? SAMPLE_PRESET;
  return {
    kind: "preset",
    presetId: preset.id,
    title: preset.title,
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
