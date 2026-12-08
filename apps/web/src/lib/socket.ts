/**
 * One WebSocket per game, kept outside React.
 *
 * The connection says `hello` every time the socket opens, reconnects with a backoff when it
 * drops, and hands every server message to its owner. It knows nothing about the game state.
 */
import type { ClientMessage, ServerMessage } from "@portfolio-game/protocol";

/** The part of a WebSocket the connection needs; the development fake implements it too. */
export interface SocketLike {
  send(data: string): void;
  close(): void;
  onopen: (() => void) | null;
  onmessage: ((data: unknown) => void) | null;
  onclose: (() => void) | null;
}

export type SocketFactory = (sessionId: string) => SocketLike;

/** The real thing: same origin, `/ws` (proxied to the game server in development). */
export const browserSocketFactory: SocketFactory = () => {
  const scheme = window.location.protocol === "https:" ? "wss:" : "ws:";
  const socket = new WebSocket(`${scheme}//${window.location.host}/ws`);
  const wrapper: SocketLike = {
    send: (data) => socket.send(data),
    close: () => socket.close(),
    onopen: null,
    onmessage: null,
    onclose: null,
  };
  socket.addEventListener("open", () => wrapper.onopen?.());
  socket.addEventListener("message", (event) => wrapper.onmessage?.(event.data));
  socket.addEventListener("close", () => wrapper.onclose?.());
  return wrapper;
};

export type LinkState =
  /** First connection attempt. */
  | "connecting"
  /** The socket is open and `hello` was sent. */
  | "open"
  /** The socket dropped; a new attempt is scheduled or under way. */
  | "reconnecting"
  /** Stopped on purpose. */
  | "closed";

export type Command = Exclude<ClientMessage, { t: "hello" }>;

export interface ConnectionHandlers {
  /** `failures` counts the attempts that failed in a row since the last snapshot received. */
  onLink(state: LinkState, failures: number): void;
  onMessage(message: ServerMessage): void;
}

/** Delay before the n-th reconnection attempt, in milliseconds. */
export const RECONNECT_DELAYS_MS = [400, 1000, 2000, 4000, 8000] as const;

export function reconnectDelay(attempt: number): number {
  const index = Math.min(Math.max(attempt, 0), RECONNECT_DELAYS_MS.length - 1);
  return RECONNECT_DELAYS_MS[index] ?? 8000;
}

function isServerMessage(value: unknown): value is ServerMessage {
  return typeof value === "object" && value !== null && typeof (value as { t?: unknown }).t === "string";
}

export class GameConnection {
  readonly sessionId: string;
  private readonly factory: SocketFactory;
  private readonly handlers: ConnectionHandlers;
  private socket: SocketLike | null = null;
  private state: LinkState = "closed";
  /** Failed attempts since the last snapshot received; drives the backoff. */
  private attempt = 0;
  private everOpened = false;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(sessionId: string, factory: SocketFactory, handlers: ConnectionHandlers) {
    this.sessionId = sessionId;
    this.factory = factory;
    this.handlers = handlers;
  }

  get link(): LinkState {
    return this.state;
  }

  start(): void {
    if (this.state !== "closed") return;
    this.attempt = 0;
    this.everOpened = false;
    this.setState("connecting");
    this.connect();
  }

  /** Closes for good: no reconnection, no further callback. */
  stop(): void {
    this.clearTimer();
    this.detach();
    this.state = "closed";
  }

  /** Drops the current socket and opens a new one at once: the server answers `hello` with a fresh snapshot. */
  restart(): void {
    if (this.state === "closed") {
      this.start();
      return;
    }
    this.clearTimer();
    this.detach();
    this.setState(this.everOpened ? "reconnecting" : "connecting");
    this.connect();
  }

  /** Drops the current socket and tries again after the backoff, as if the link had dropped by itself. */
  hangUp(): void {
    if (this.state === "closed") return;
    this.detach();
    this.scheduleReconnect();
  }

  private detach(): void {
    const socket = this.socket;
    this.socket = null;
    if (!socket) return;
    socket.onopen = null;
    socket.onmessage = null;
    socket.onclose = null;
    try {
      socket.close();
    } catch {
      // Already closed.
    }
  }

  /** Sends a command. Returns false, and sends nothing, when the socket is not open. */
  send(command: Command): boolean {
    if (this.state !== "open" || !this.socket) return false;
    try {
      this.socket.send(JSON.stringify(command));
      return true;
    } catch {
      return false;
    }
  }

  /** Skips the rest of the backoff, e.g. when the browser reports the network is back. */
  retryNow(): void {
    if (this.state === "closed" || this.timer === null) return;
    this.clearTimer();
    this.connect();
  }

  private setState(state: LinkState): void {
    this.state = state;
    this.handlers.onLink(state, this.attempt);
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  private connect(): void {
    let socket: SocketLike;
    try {
      socket = this.factory(this.sessionId);
    } catch {
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.onopen = () => {
      if (this.socket !== socket) return;
      this.everOpened = true;
      this.setState("open");
      const hello: ClientMessage = { t: "hello", sessionId: this.sessionId };
      try {
        socket.send(JSON.stringify(hello));
      } catch {
        // The close event follows and triggers the reconnection.
      }
    };

    socket.onmessage = (data) => {
      if (this.socket !== socket) return;
      let message: unknown;
      try {
        message = typeof data === "string" ? JSON.parse(data) : null;
      } catch {
        return;
      }
      if (!isServerMessage(message)) return;
      // The game is on screen again: the next drop restarts the backoff from its shortest delay.
      if (message.t === "snapshot") this.attempt = 0;
      this.handlers.onMessage(message);
    };

    socket.onclose = () => {
      if (this.socket !== socket) return;
      this.socket = null;
      this.scheduleReconnect();
    };
  }

  private scheduleReconnect(): void {
    if (this.state === "closed") return;
    const delay = reconnectDelay(this.attempt);
    this.attempt += 1;
    // Before the very first successful open the player sees "connexion", afterwards "reconnexion".
    this.setState(this.everOpened ? "reconnecting" : "connecting");
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.state === "closed") return;
      this.connect();
    }, delay);
  }
}
