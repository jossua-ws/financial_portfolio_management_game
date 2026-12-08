import type { ApiError, ApiErrorCode } from "@portfolio-game/protocol";

/**
 * A refusal the client is meant to see: an HTTP status, a stable code and a French sentence for the UI.
 * Thrown by the services and turned into an `ApiError` body by the error handler of the app.
 * The message never contains anything the client sent.
 */
export class ApiFailure extends Error {
  readonly statusCode: number;
  readonly code: ApiErrorCode;

  constructor(statusCode: number, code: ApiErrorCode, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "ApiFailure";
    this.statusCode = statusCode;
    this.code = code;
  }
}

export function apiError(code: ApiErrorCode, message: string): ApiError {
  return { error: code, message };
}

/** Refusals raised outside the services: by the security hook, the router and the body parser. */
export const FAILURES = {
  forbiddenHost: () => new ApiFailure(403, "forbidden_host", "Ce serveur ne répond qu'aux adresses locales."),
  forbiddenOrigin: () => new ApiFailure(403, "forbidden_origin", "Cette page n'est pas autorisée à utiliser le serveur du jeu."),
  unsupportedMediaType: () => new ApiFailure(415, "unsupported_media_type", "Le contenu de la requête doit être du JSON."),
  payloadTooLarge: () => new ApiFailure(413, "payload_too_large", "La requête est trop volumineuse."),
  invalidBody: () => new ApiFailure(400, "invalid_body", "La requête est invalide."),
  notFound: () => new ApiFailure(404, "not_found", "Cette adresse n'existe pas."),
  internal: () => new ApiFailure(500, "internal_error", "Une erreur interne est survenue. Réessaie dans un instant."),
} as const;
