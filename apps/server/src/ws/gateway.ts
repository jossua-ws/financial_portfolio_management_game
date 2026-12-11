/**
 * The WebSocket of a game. One connection follows one session, chosen with `hello`.
 * The client sets the pace: each message is answered by exactly one message, in order.
 *
 * One message is sent without being asked for: when the game a connection follows is erased, the
 * connection is told so (an `unknown_session` error without a command id). From then on every
 * command it sends for that game is answered `unknown_session`.
 *
 * The `Origin` of the upgrade request is checked before this handler runs (see app.ts).
 */
import { ClientMessage } from "@portfolio-game/protocol";
import type { ServerMessage } from "@portfolio-game/protocol";
import type { FastifyInstance } from "fastify";
import type { SessionManager } from "../sessions/manager.ts";
import { protocolError, sessionDiscardedNotice } from "../sessions/protocolErrors.ts";

/** Largest inbound frame accepted, in bytes. An order is a few hundred bytes; `ws` closes the socket beyond this. */
export const MAX_WS_PAYLOAD_BYTES = 16 * 1024;

/** The part of the `ws` socket used here (the `ws` package ships no type declarations). */
interface GatewaySocket {
  send(data: string): void;
  on(event: "message", listener: (data: unknown, isBinary: boolean) => void): unknown;
  on(event: "close", listener: () => void): unknown;
}

/** The message a frame carries, or undefined when it is not a valid client message. */
function parseClientMessage(data: unknown, isBinary: boolean): ClientMessage | undefined {
  if (isBinary || !Buffer.isBuffer(data)) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(data.toString("utf8"));
  } catch {
    return undefined;
  }
  const parsed = ClientMessage.safeParse(json);
  return parsed.success ? parsed.data : undefined;
}

export function registerGateway(app: FastifyInstance, manager: SessionManager): void {
  /** The connections that follow each game, to tell them when it is erased. */
  const followers = new Map<string, Set<GatewaySocket>>();

  function follow(sessionId: string, socket: GatewaySocket): void {
    const sockets = followers.get(sessionId) ?? new Set<GatewaySocket>();
    sockets.add(socket);
    followers.set(sessionId, sockets);
  }

  function unfollow(sessionId: string | undefined, socket: GatewaySocket): void {
    if (sessionId === undefined) return;
    const sockets = followers.get(sessionId);
    if (!sockets) return;
    sockets.delete(socket);
    if (sockets.size === 0) followers.delete(sessionId);
  }

  manager.onDiscard((sessionId) => {
    const notice = JSON.stringify(sessionDiscardedNotice());
    for (const socket of followers.get(sessionId) ?? []) {
      try {
        socket.send(notice);
      } catch (error) {
        // The game is erased whatever happens here: a connection that cannot be told must not fail the erasure.
        app.log.warn(error, "could not tell a connection that its game was erased");
      }
    }
    followers.delete(sessionId);
  });

  app.get("/ws", { websocket: true }, (socket: GatewaySocket, request) => {
    let sessionId: string | undefined;

    function answer(data: unknown, isBinary: boolean): ServerMessage {
      const message = parseClientMessage(data, isBinary);
      // Nothing of an invalid frame is sent back, not even its command id.
      if (!message) return protocolError("invalid_message");
      try {
        if (message.t === "hello") {
          const view = manager.snapshot(message.sessionId);
          if (!view) return protocolError("unknown_session");
          unfollow(sessionId, socket);
          sessionId = message.sessionId;
          follow(sessionId, socket);
          return { t: "snapshot", view };
        }
        if (sessionId === undefined) return protocolError("not_connected_to_session", message.cmdId);
        return manager.execute(sessionId, message);
      } catch (error) {
        request.log.error(error, "websocket command failed");
        return protocolError("internal_error", message.t === "hello" ? undefined : message.cmdId);
      }
    }

    // Attached synchronously: a message that arrives right after the upgrade must not be missed.
    socket.on("message", (data, isBinary) => {
      socket.send(JSON.stringify(answer(data, isBinary)));
    });
    socket.on("close", () => unfollow(sessionId, socket));
  });
}
