/**
 * The game being played: what the server showed so far, the state of the link, and the clock.
 *
 * The WebSocket lives in this module, outside React. The clock is paced here: one `advance` is
 * sent, its `tick` is awaited, and only then is the next one scheduled according to the speed, so
 * commands never pile up. Every command carries a fresh `cmdId`.
 *
 * The server answers every message with exactly one message, in order. After a reconnection the
 * client says `hello`, then sends again, under the same `cmdId`, whatever was left unanswered: the
 * server answers a command it had already applied with a snapshot, and a new one normally.
 */
import { create } from "zustand";
import type { Order, OrderRequest, OrderType, RejectReason, SessionEvent, Side } from "@portfolio-game/engine";
import type { ProtocolError, ServerMessage, SessionView, WalletResponse } from "@portfolio-game/protocol";
import type { ApiClient } from "../lib/api.ts";
import { CANCEL_MESSAGES, fillSentence, orderKindLabel, pauseReasonText } from "../lib/labels.ts";
import { formatPrice } from "../lib/format.ts";
import { applyTick, instrumentOf, withAccount } from "../lib/sessionView.ts";
import { GameConnection, browserSocketFactory } from "../lib/socket.ts";
import type { Command, LinkState, SocketFactory } from "../lib/socket.ts";

export type Speed = 1 | 2 | 5;
export const SPEEDS: readonly Speed[] = [1, 2, 5];

/** Time between two days at each speed. A six-month game lasts about three minutes at ×1. */
export const DAY_INTERVAL_MS: Record<Speed, number> = { 1: 1200, 2: 600, 5: 240 };

/** A command left unanswered this long on an open link is treated as a dead link. */
export const ANSWER_TIMEOUT_MS = 8000;

/** How many times an unanswered command is sent again before giving up on it. */
const MAX_RESENDS = 3;

/**
 * What the settings say about every game: the speed a game starts at, and whether the clock stops
 * when an order that was waiting for its price executes. The game page hands them over as soon as
 * it knows them; until then, the defaults of the server apply.
 */
export interface GamePreferences {
  defaultSpeed: Speed;
  pauseOnFill: boolean;
}

export const DEFAULT_GAME_PREFERENCES: GamePreferences = { defaultSpeed: 1, pauseOnFill: true };

const SPEED_KEY = "portfolio-game.speed";

function isSpeed(value: unknown): value is Speed {
  return value === 1 || value === 2 || value === 5;
}

/**
 * The speed the player chose in this very game, so that a reload does not put its clock back to
 * the default. A new game starts at the speed of the settings: the choice belongs to one game.
 */
function chosenSpeed(sessionId: string): Speed | null {
  if (typeof window === "undefined") return null;
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(SPEED_KEY) ?? "null");
    if (typeof stored !== "object" || stored === null) return null;
    const { sessionId: storedId, speed } = stored as { sessionId?: unknown; speed?: unknown };
    return storedId === sessionId && isSpeed(speed) ? speed : null;
  } catch {
    // Storage can be unavailable (private mode, tests), or hold something else: the default speed then.
    return null;
  }
}

export interface FeedItem {
  id: number;
  /** Day index the event happened on. */
  day: number;
  tone: "fill" | "notice";
  text: string;
}

/** Why the game paused itself: the orders that just executed, in a few words, and the asset of the first of them. */
export interface PauseReason {
  /** "ton stop-loss sur Apple s'est déclenché". */
  text: string;
  instrumentId: string;
}

export interface GameState {
  sessionId: string | null;
  view: SessionView | null;
  link: LinkState;
  /** Connection attempts that failed in a row. */
  failures: number;
  /** A snapshot was received on the current socket: commands can be sent. */
  synced: boolean;
  /** The server does not know this game. */
  unknown: boolean;
  playing: boolean;
  /** The clock was paused by the game because a stop-loss or a limit order executed. Cleared when it runs again. */
  autoPaused: boolean;
  /** What paused it, said under the clock; null whenever `autoPaused` is false. */
  pauseReason: PauseReason | null;
  speed: Speed;
  /** An `advance` is waiting for its tick. */
  advancing: boolean;
  finishing: boolean;
  placing: boolean;
  /** Ids of the orders whose cancellation is waiting for its answer. */
  cancelling: readonly string[];
  selectedId: string | null;
  /** The last day of the period was played on this screen: the player is told before the result is shown. */
  reachedEnd: boolean;
  /** Side and type of the order ticket. Kept here so that "Vendre" and "Protéger" on a position can set them. */
  ticketSide: Side;
  ticketType: OrderType;
  /** The player has typed something in the ticket that is not sent yet: nothing may change the asset on screen behind their back. */
  ticketDirty: boolean;
  /** What just happened, most recent first. Lost on reload: the history of executions is the durable record. */
  feed: readonly FeedItem[];
  /** A problem with the last command that the player should know about. */
  problem: string | null;
}

const INITIAL: GameState = {
  sessionId: null,
  view: null,
  link: "closed",
  failures: 0,
  synced: false,
  unknown: false,
  playing: false,
  autoPaused: false,
  pauseReason: null,
  speed: DEFAULT_GAME_PREFERENCES.defaultSpeed,
  advancing: false,
  finishing: false,
  placing: false,
  cancelling: [],
  selectedId: null,
  reachedEnd: false,
  ticketSide: "buy",
  ticketType: "market",
  ticketDirty: false,
  feed: [],
  problem: null,
};

export const useGame = create<GameState>(() => INITIAL);

export type CommandOutcome =
  /**
   * Applied. `replayed` is true when the answer was lost in a reconnection and the server only
   * confirmed that the command had been applied: an order may then have been refused, the
   * snapshot on screen tells.
   */
  | { ok: true; replayed: boolean }
  | { ok: false; reason: RejectReason }
  /** Not sent: the link is down. */
  | { ok: false; reason: "offline" }
  /** Sent, but the server answered with an error or never answered. */
  | { ok: false; reason: "failed" };

interface Pending {
  command: Command;
  resends: number;
  resolve?: (outcome: CommandOutcome) => void;
}

/* --------------------------------------------------------------------------------- module state */

let connection: GameConnection | null = null;
let connectionFactory: SocketFactory | null = null;
let releaseTimer: ReturnType<typeof setTimeout> | null = null;
let clockTimer: ReturnType<typeof setTimeout> | null = null;
let watchdog: ReturnType<typeof setTimeout> | null = null;
let lastAdvanceAt = Number.NEGATIVE_INFINITY;
let feedSeq = 0;
let preferences: GamePreferences = DEFAULT_GAME_PREFERENCES;
/** The player set the speed of the game on screen: the default of the settings no longer applies to it. */
let speedChosen = false;
/** The request to erase a game that is on its way, and whether the server's notice on the socket came first. */
let discarding: { sessionId: string; noticed: boolean } | null = null;

/** Commands sent and not answered yet, in the order they were first sent. */
const pending = new Map<string, Pending>();

const HELLO = "hello";
/** What the server still owes an answer to on the current socket, in order: HELLO or a cmdId. */
let awaited: string[] = [];

const FEED_LIMIT = 20;
const OFFLINE: CommandOutcome = { ok: false, reason: "offline" };
const FAILED: CommandOutcome = { ok: false, reason: "failed" };

function now(): number {
  return performance.now();
}

function newCmdId(): string {
  return crypto.randomUUID();
}

/* --------------------------------------------------------------------------------------- lifecycle */

/**
 * Connects to a game. Calling it again for the game already open changes nothing, so a component
 * may call it on every mount.
 */
export function openGame(sessionId: string, factory: SocketFactory = browserSocketFactory): void {
  if (releaseTimer !== null) {
    clearTimeout(releaseTimer);
    releaseTimer = null;
  }
  if (connection && connection.sessionId === sessionId && connectionFactory === factory) return;
  dispose();

  const chosen = chosenSpeed(sessionId);
  speedChosen = chosen !== null;
  useGame.setState({ ...INITIAL, sessionId, speed: chosen ?? preferences.defaultSpeed, link: "connecting" });

  connectionFactory = factory;
  connection = new GameConnection(sessionId, factory, { onLink: handleLink, onMessage: handleMessage });
  connection.start();
}

/**
 * Lets go of the game when its screen unmounts. The socket is closed on the next task, so that a
 * remount in the same task (React's development double mount) keeps the connection.
 */
export function releaseGame(): void {
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  releaseTimer = setTimeout(() => {
    releaseTimer = null;
    dispose();
  }, 0);
}

/**
 * Applies the settings. Safe to call at any time, and again when they change: the game on screen
 * takes the default speed unless the player has already set one for it.
 */
export function setGamePreferences(next: GamePreferences): void {
  preferences = next;
  if (!speedChosen && useGame.getState().speed !== next.defaultSpeed) {
    useGame.setState({ speed: next.defaultSpeed });
    scheduleClock();
  }
}

function dispose(): void {
  clearClock();
  clearWatchdog();
  connection?.stop();
  connection = null;
  connectionFactory = null;
  awaited = [];
  for (const entry of pending.values()) entry.resolve?.(OFFLINE);
  pending.clear();
  useGame.setState({
    link: "closed",
    synced: false,
    playing: false,
    advancing: false,
    finishing: false,
    placing: false,
    cancelling: [],
  });
}

/* ------------------------------------------------------------------------------------------- link */

function handleLink(link: LinkState, failures: number): void {
  clearClock();
  clearWatchdog();
  // The connection says `hello` as soon as the socket opens: that is the first answer owed.
  awaited = link === "open" ? [HELLO] : [];
  useGame.setState({ link, failures, synced: false });
}

/** Drops the socket and opens a new one: the snapshot that follows is the truth. */
function resync(): void {
  clearClock();
  clearWatchdog();
  connection?.restart();
}

/** Tries again at once instead of waiting for the backoff, e.g. when the tab comes back to the front. */
export function retryConnection(): void {
  connection?.retryNow();
}

/* --------------------------------------------------------------------------------------- messages */

function handleMessage(message: ServerMessage): void {
  switch (message.t) {
    case "snapshot":
      handleSnapshot(message.view);
      return;
    case "tick":
      handleTick(message);
      return;
    case "ack":
      handleAck(message);
      return;
    case "error":
      handleError(message.error, message.cmdId);
      return;
  }
}

function forget(cmdId: string): void {
  const index = awaited.indexOf(cmdId);
  if (index >= 0) awaited.splice(index, 1);
}

function showView(view: SessionView): void {
  const state = useGame.getState();
  const selectedStillThere = view.instruments.some((instrument) => instrument.id === state.selectedId);
  useGame.setState({
    view,
    synced: true,
    unknown: false,
    selectedId: selectedStillThere ? state.selectedId : (view.instruments[0]?.id ?? null),
    playing: view.status === "active" ? state.playing : false,
    // After a reload the feed is rebuilt from what the snapshot knows: the executions of the current day.
    // A demonstration has no such feed: the fills are the bot's, and its cards tell them.
    feed: state.feed.length > 0 || view.kind === "demo" ? state.feed : todaysFills(view),
  });
}

function todaysFills(view: SessionView): FeedItem[] {
  return view.fills
    .filter((fill) => fill.day === view.day)
    .map((fill) => ({ id: ++feedSeq, day: fill.day, tone: "fill", text: fillSentence(fill, instrumentOf(view, fill.instrumentId)) }));
}

function handleSnapshot(view: SessionView): void {
  const answered = awaited.shift();
  showView(view);
  if (answered === undefined || answered === HELLO) {
    // A fresh link: whatever was left unanswered is sent again under the same cmdId.
    resendPending();
  } else {
    // The answer to a command sent again: the server had already applied it.
    settle(answered, { ok: true, replayed: true });
  }
  scheduleClock();
}

function resendPending(): void {
  for (const [cmdId, entry] of [...pending]) {
    if (entry.resends >= MAX_RESENDS || !connection?.send(entry.command)) {
      settle(cmdId, FAILED);
      useGame.setState({
        playing: false,
        problem: "Le serveur n'a pas confirmé ta dernière action. Vérifie l'état de ta partie, puis réessaie.",
      });
      continue;
    }
    entry.resends += 1;
    awaited.push(cmdId);
  }
  armWatchdog();
}

/** Forgets a pending command, releases the flag it held and answers whoever is waiting for it. */
function settle(cmdId: string, outcome: CommandOutcome): void {
  forget(cmdId);
  const entry = pending.get(cmdId);
  if (!entry) return;
  pending.delete(cmdId);
  const { command } = entry;
  if (command.t === "advance") useGame.setState({ advancing: false });
  else if (command.t === "finish") useGame.setState({ finishing: false });
  else if (command.t === "place") useGame.setState({ placing: false });
  else {
    useGame.setState({ cancelling: useGame.getState().cancelling.filter((orderId) => orderId !== command.orderId) });
  }
  entry.resolve?.(outcome);
  if (pending.size === 0) clearWatchdog();
  else armWatchdog();
}

function handleTick(tick: Extract<ServerMessage, { t: "tick" }>): void {
  const state = useGame.getState();
  if (!state.view) return;
  const next = applyTick(state.view, tick);
  if (!next) {
    // The tick does not start where the screen stands (the game moved elsewhere): start again from a snapshot.
    settle(tick.cmdId, { ok: true, replayed: true });
    resync();
    return;
  }
  // In a demonstration the events are the bot's: its cards tell them, not sentences addressed to the player.
  const demo = next.kind === "demo";
  const feed = demo ? state.feed : pushFeed(state.feed, describeEvents(tick.events, state.view, next));
  // An order that was waiting for its price has just executed (a stop-loss, a limit): the clock
  // stops so that the player reads what happened instead of watching it scroll by at ×5. The
  // settings can turn this off. In a demonstration the server says when to stop: on a decision
  // of the bot worth reading.
  const waited = !demo && preferences.pauseOnFill ? tick.newFills.filter((fill) => fill.trigger !== "market") : [];
  const autoPaused = state.playing && waited.length > 0 && next.status === "active";
  const stopped = autoPaused || (tick.pause && next.status === "active");
  // The pause says which order executed, and the chart shows the asset it happened on: "lis ce qui
  // s'est passé" must not leave the player looking at another asset. Unless an order is being typed:
  // the ticket belongs to the asset on screen, and changing it would throw the draft away.
  const paused = autoPaused ? waited[0] : undefined;
  const pauseReason: PauseReason | null = paused
    ? { text: pauseReasonText(waited, (instrumentId) => instrumentOf(next, instrumentId)?.name ?? instrumentId), instrumentId: paused.instrumentId }
    : null;
  const selectedId = paused && !state.ticketDirty ? paused.instrumentId : state.selectedId;
  // A game ends either because the player asked (`finish`) or because the last day was reached.
  const justEnded = state.view.status === "active" && next.status === "finished";
  const askedToFinish = pending.get(tick.cmdId)?.command.t === "finish";
  useGame.setState({
    view: next,
    feed,
    selectedId,
    playing: next.status === "active" && !stopped ? state.playing : false,
    autoPaused: autoPaused ? true : state.autoPaused,
    pauseReason: pauseReason ?? state.pauseReason,
    reachedEnd: justEnded && !askedToFinish ? true : state.reachedEnd,
    // The position the ticket was about to sell has just been sold (a stop-loss, an objective), or
    // the asset on screen is now one the player does not hold: the ticket goes back to buying
    // rather than offer to sell nothing.
    ...(state.ticketSide === "sell" && !next.account.positions.some((position) => position.instrumentId === selectedId)
      ? { ticketSide: "buy" as const, ticketType: "market" as const }
      : {}),
  });
  settle(tick.cmdId, { ok: true, replayed: false });
  scheduleClock();
}

function handleAck(ack: Extract<ServerMessage, { t: "ack" }>): void {
  const state = useGame.getState();
  if (!state.view) return;
  const next = withAccount(state.view, ack.account);
  const feed = pushFeed(state.feed, describeEvents(ack.events, state.view, next));
  useGame.setState({ view: next, feed });
  settle(ack.cmdId, ack.rejected !== undefined ? { ok: false, reason: ack.rejected } : { ok: true, replayed: false });
}

function handleError(error: ProtocolError, cmdId: string | undefined): void {
  // An error without a cmdId answers the oldest message still awaited (the server keeps the order).
  const answered = cmdId ?? awaited[0];
  if (answered !== undefined) forget(answered);

  if (error === "unknown_session") {
    if (discarding !== null && discarding.sessionId === useGame.getState().sessionId) {
      // The player is erasing this very game: the answer to that request says what comes next.
      discarding.noticed = true;
      dispose();
      return;
    }
    useGame.setState({ unknown: true, playing: false });
    dispose();
    return;
  }
  if (answered === undefined || answered === HELLO || error === "not_connected_to_session") {
    // The `hello` itself failed, or the server lost it: hang up and let the backoff try again.
    clearClock();
    connection?.hangUp();
    return;
  }
  if (error === "session_finished") {
    // The game ended elsewhere (another tab): the snapshot of a fresh link shows it finished.
    settle(answered, { ok: false, reason: "session_finished" });
    resync();
    return;
  }
  // invalid_message, internal_error: that command is lost, the game goes on.
  clearClock();
  settle(answered, FAILED);
  useGame.setState({
    playing: false,
    problem: "Le serveur a refusé la dernière commande. La partie est en pause : tu peux réessayer.",
  });
}

/* ------------------------------------------------------------------------------------------- feed */

function pushFeed(feed: readonly FeedItem[], items: FeedItem[]): readonly FeedItem[] {
  if (items.length === 0) return feed;
  // Newest batch first; inside a batch, the order things happened in (the purchase, then its protections).
  return [...items, ...feed].slice(0, FEED_LIMIT);
}

function describeEvents(events: readonly SessionEvent[], before: SessionView, after: SessionView): FeedItem[] {
  const items: FeedItem[] = [];
  // The orders as they stood before they executed: those that were waiting, and those created in
  // this very batch (the protections of a purchase can trigger on the day they are placed).
  const orders = new Map<string, Order>(before.account.openOrders.map((order) => [order.id, order]));
  for (const event of events) {
    if (event.type === "order_placed") orders.set(event.order.id, event.order);
    if (event.type === "fill") {
      const instrument = instrumentOf(after, event.fill.instrumentId);
      items.push({ id: ++feedSeq, day: event.fill.day, tone: "fill", text: fillSentence(event.fill, instrument, orders.get(event.fill.orderId)) });
    } else if (event.type === "order_cancelled" && event.reason !== "user" && event.reason !== "session_finished") {
      const order = orders.get(event.orderId);
      if (!order) continue;
      const name = instrumentOf(after, order.instrumentId)?.name ?? order.instrumentId;
      items.push({
        id: ++feedSeq,
        day: after.day,
        tone: "notice",
        text: `${orderKindLabel(order)} sur ${name} : ${CANCEL_MESSAGES[event.reason]}.`,
      });
    } else if (event.type === "order_placed" && event.order.parentId !== undefined) {
      const order = event.order;
      const instrument = instrumentOf(after, order.instrumentId);
      const level = order.type === "stop" ? order.stopPrice : order.limitPrice;
      if (level === undefined) continue;
      items.push({
        id: ++feedSeq,
        day: order.createdDay,
        tone: "notice",
        text: `${orderKindLabel(order)} placé sur ${instrument?.name ?? order.instrumentId} à ${formatPrice(level, instrument?.quoteCcy ?? "EUR")}.`,
      });
    }
  }
  return items;
}

/* ------------------------------------------------------------------------------------------ clock */

function clearClock(): void {
  if (clockTimer !== null) {
    clearTimeout(clockTimer);
    clockTimer = null;
  }
}

function canCommand(state: GameState): state is GameState & { view: SessionView } {
  return state.synced && state.view !== null && state.view.status === "active" && !state.finishing;
}

/** Schedules the next day when the clock runs and nothing is in flight. Safe to call at any time. */
function scheduleClock(): void {
  clearClock();
  const state = useGame.getState();
  if (!state.playing || state.advancing || !canCommand(state)) return;
  const wait = Math.max(0, DAY_INTERVAL_MS[state.speed] - (now() - lastAdvanceAt));
  clockTimer = setTimeout(() => {
    clockTimer = null;
    sendAdvance();
  }, wait);
}

/** Registers a command, then sends it. False when the link is down: nothing was sent, nothing is pending. */
function dispatch(command: Command, resolve?: (outcome: CommandOutcome) => void): boolean {
  if (!connection) return false;
  // Registered before it is sent, so that an answer can never arrive for an unknown command.
  const entry: Pending = { command, resends: 0 };
  if (resolve) entry.resolve = resolve;
  pending.set(command.cmdId, entry);
  awaited.push(command.cmdId);
  if (!connection.send(command)) {
    pending.delete(command.cmdId);
    forget(command.cmdId);
    return false;
  }
  armWatchdog();
  return true;
}

function sendAdvance(): boolean {
  const state = useGame.getState();
  if (state.advancing || !canCommand(state)) return false;
  useGame.setState({ advancing: true });
  if (!dispatch({ t: "advance", cmdId: newCmdId(), days: 1 })) {
    useGame.setState({ advancing: false });
    return false;
  }
  lastAdvanceAt = now();
  return true;
}

export function play(): void {
  useGame.setState({ playing: true, autoPaused: false, pauseReason: null, problem: null });
  scheduleClock();
}

export function pause(): void {
  clearClock();
  useGame.setState({ playing: false });
}

export function togglePlay(): void {
  if (useGame.getState().playing) pause();
  else play();
}

/** Pauses, then advances by exactly one day. */
export function stepOneDay(): void {
  pause();
  useGame.setState({ autoPaused: false, pauseReason: null, problem: null });
  sendAdvance();
}

export function setSpeed(speed: Speed): void {
  speedChosen = true;
  useGame.setState({ speed });
  try {
    const { sessionId } = useGame.getState();
    if (typeof window !== "undefined" && sessionId !== null) window.localStorage.setItem(SPEED_KEY, JSON.stringify({ sessionId, speed }));
  } catch {
    // Not remembered: the speed still applies to this game.
  }
  scheduleClock();
}

/* --------------------------------------------------------------------------------------- commands */

/** Sends a command and resolves with its answer. Null when the link is down: nothing was sent. */
function request(command: Command): Promise<CommandOutcome> | null {
  let resolve: (outcome: CommandOutcome) => void = () => {};
  const outcome = new Promise<CommandOutcome>((done) => {
    resolve = done;
  });
  return dispatch(command, resolve) ? outcome : null;
}

export function placeOrder(order: OrderRequest): Promise<CommandOutcome> {
  const state = useGame.getState();
  if (state.placing) return Promise.resolve(FAILED);
  if (!canCommand(state)) {
    return Promise.resolve(state.view?.status === "finished" ? { ok: false, reason: "session_finished" } : OFFLINE);
  }
  useGame.setState({ placing: true });
  const outcome = request({ t: "place", cmdId: newCmdId(), order });
  if (outcome) return outcome;
  useGame.setState({ placing: false });
  return Promise.resolve(OFFLINE);
}

export function cancelOrder(orderId: string): Promise<CommandOutcome> {
  const state = useGame.getState();
  if (state.cancelling.includes(orderId)) return Promise.resolve(FAILED);
  if (!canCommand(state)) return Promise.resolve(OFFLINE);
  useGame.setState({ cancelling: [...state.cancelling, orderId] });
  const outcome = request({ t: "cancel", cmdId: newCmdId(), orderId });
  if (outcome) return outcome;
  useGame.setState({ cancelling: useGame.getState().cancelling.filter((id) => id !== orderId) });
  return Promise.resolve(OFFLINE);
}

export interface ReplaceOutcome {
  /** What became of the new order. */
  placed: CommandOutcome;
  /** Ids of the orders it was to replace that are still pending: nothing is cancelled unless the new order is known to be in place. */
  kept: string[];
}

/**
 * Places a stop-loss (or an objective) that takes the place of others. The new order goes first and
 * the old ones are cancelled only once it is placed, so the position is never left without its
 * protection: if anything fails on the way, the old orders stay.
 */
export async function placeReplacing(order: OrderRequest, replacedIds: readonly string[]): Promise<ReplaceOutcome> {
  const placed = await placeOrder(order);
  // After a reconnection the server only confirms that the command was applied, not that the order
  // was accepted: the old protection is kept, and the player is told to look.
  if (!placed.ok || placed.replayed) return { placed, kept: [...replacedIds] };
  const kept: string[] = [];
  for (const orderId of replacedIds) {
    const cancelled = await cancelOrder(orderId);
    if (!cancelled.ok) kept.push(orderId);
  }
  return { placed, kept };
}

/** Ends the game now. The answer is a tick whose status is "finished". */
export function finishGame(): Promise<CommandOutcome> {
  if (useGame.getState().finishing) return Promise.resolve(FAILED);
  pause();
  const state = useGame.getState();
  if (!canCommand(state)) return Promise.resolve(OFFLINE);
  useGame.setState({ finishing: true });
  const outcome = request({ t: "finish", cmdId: newCmdId() });
  if (outcome) return outcome;
  useGame.setState({ finishing: false });
  return Promise.resolve(OFFLINE);
}

export type DiscardOutcome = { ok: true; refundedEur: number; wallet: WalletResponse } | { ok: false; error: unknown };

/**
 * Stops an active game and erases it: the stake comes back in full, the game leaves the history.
 * This goes through the REST API, not the socket. When the erased game is the one on screen, its
 * clock is stopped first and its connection is let go once the server has confirmed, so that the
 * client never keeps talking to a game that no longer exists.
 *
 * The server also tells every socket attached to the game that it is gone, and that notice can
 * arrive before the answer to this request: while the request is on its way, the notice is noted
 * and the answer alone decides what the player sees next.
 */
export async function discardGame(api: Pick<ApiClient, "discardSession">, sessionId: string): Promise<DiscardOutcome> {
  const onScreen = useGame.getState().sessionId === sessionId;
  if (onScreen) pause();
  const request = { sessionId, noticed: false };
  discarding = request;
  try {
    const { refundedEur, wallet } = await api.discardSession(sessionId);
    if (useGame.getState().sessionId === sessionId) {
      dispose();
      speedChosen = false;
      useGame.setState({ ...INITIAL, speed: preferences.defaultSpeed });
    }
    return { ok: true, refundedEur, wallet };
  } catch (error) {
    // The game is gone all the same (the server said so on the socket) and only the answer was lost: the screen says so.
    if (request.noticed && useGame.getState().sessionId === sessionId) useGame.setState({ unknown: true, playing: false });
    return { ok: false, error };
  } finally {
    if (discarding === request) discarding = null;
  }
}

/** Shows an asset. The ticket goes back to buying when the player holds none of it: there is nothing to sell. */
export function selectInstrument(instrumentId: string): void {
  const state = useGame.getState();
  const held = state.view?.account.positions.some((position) => position.instrumentId === instrumentId) ?? false;
  if (state.ticketSide === "sell" && !held) {
    useGame.setState({ selectedId: instrumentId, ticketSide: "buy", ticketType: "market" });
  } else {
    useGame.setState({ selectedId: instrumentId });
  }
}

export function setTicketSide(side: Side): void {
  // A stop-loss only exists on the sell side, and an "objectif de gain" is not a buy at a limit price.
  useGame.setState({ ticketSide: side, ticketType: "market" });
}

export function setTicketType(type: OrderType): void {
  useGame.setState({ ticketType: type });
}

/** The ticket says whether it holds something typed and not sent (see `GameState.ticketDirty`). */
export function setTicketDirty(dirty: boolean): void {
  if (useGame.getState().ticketDirty !== dirty) useGame.setState({ ticketDirty: dirty });
}

/** "Vendre" on a position: shows that asset and turns the ticket to a sale at the market price. */
export function startSelling(instrumentId: string): void {
  useGame.setState({ selectedId: instrumentId, ticketSide: "sell", ticketType: "market" });
}

/** "Protéger" on a position: shows that asset and opens the ticket on a stop-loss. */
export function startProtecting(instrumentId: string): void {
  useGame.setState({ selectedId: instrumentId, ticketSide: "sell", ticketType: "stop" });
}

export function dismissProblem(): void {
  useGame.setState({ problem: null });
}

/* --------------------------------------------------------------------------------------- watchdog */

function clearWatchdog(): void {
  if (watchdog !== null) {
    clearTimeout(watchdog);
    watchdog = null;
  }
}

/** Restarts the countdown; when a command stays unanswered on an open link, the link is renewed. */
function armWatchdog(): void {
  clearWatchdog();
  if (pending.size === 0) return;
  watchdog = setTimeout(() => {
    watchdog = null;
    if (pending.size > 0) resync();
  }, ANSWER_TIMEOUT_MS);
}

/* ---------------------------------------------------------------------------------------- testing */

/** Puts the module back to its initial state. For tests only. */
export function resetGameForTests(): void {
  if (releaseTimer !== null) clearTimeout(releaseTimer);
  releaseTimer = null;
  dispose();
  lastAdvanceAt = Number.NEGATIVE_INFINITY;
  preferences = DEFAULT_GAME_PREFERENCES;
  speedChosen = false;
  useGame.setState(INITIAL);
}
