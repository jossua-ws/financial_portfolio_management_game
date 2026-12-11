/** The errors a WebSocket command can be answered with, and the French sentence that goes with each. */
import type { ProtocolError, ServerMessage } from "@portfolio-game/protocol";

const PROTOCOL_ERRORS: Record<ProtocolError, string> = {
  invalid_message: "Message invalide.",
  unknown_session: "Cette partie n'existe pas.",
  not_connected_to_session: "Aucune partie n'est ouverte sur cette connexion.",
  session_finished: "Cette partie est terminée.",
  internal_error: "Une erreur interne est survenue. Réessaie dans un instant.",
};

export function protocolError(error: ProtocolError, cmdId?: string, text: string = PROTOCOL_ERRORS[error]): ServerMessage {
  const message: Extract<ServerMessage, { t: "error" }> = { t: "error", error, message: text };
  if (cmdId !== undefined) message.cmdId = cmdId;
  return message;
}

/**
 * What a socket that follows a game is told when that game is erased. Sent without being asked for,
 * hence without a command id: the game it was showing no longer exists.
 */
export function sessionDiscardedNotice(): ServerMessage {
  return { t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." };
}
