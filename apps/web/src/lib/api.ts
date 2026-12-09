/**
 * REST client. Paths and shapes are those of the game server (see packages/protocol).
 */
import type {
  ApiErrorCode,
  CreateSessionBody,
  CreateSessionResponse,
  DiscardSessionResponse,
  PresetsResponse,
  SessionResultResponse,
  SessionsResponse,
  TopUpBody,
  UniverseResponse,
  WalletResponse,
} from "@portfolio-game/protocol";

export const API_PATHS = {
  presets: "/api/presets",
  universe: "/api/universe",
  wallet: "/api/wallet",
  topUp: "/api/wallet/topup",
  sessions: "/api/sessions",
  session: (sessionId: string): string => `/api/sessions/${encodeURIComponent(sessionId)}`,
  result: (sessionId: string): string => `/api/sessions/${encodeURIComponent(sessionId)}/result`,
} as const;

export interface ApiClient {
  getPresets(): Promise<PresetsResponse>;
  /** What a custom game can be built from: the assets, and the dates a game may cover. */
  getUniverse(): Promise<UniverseResponse>;
  getWallet(): Promise<WalletResponse>;
  topUp(body: TopUpBody): Promise<WalletResponse>;
  getSessions(): Promise<SessionsResponse>;
  createSession(body: CreateSessionBody): Promise<CreateSessionResponse>;
  /** Stops an active game and erases it: the stake comes back in full and the game leaves the history. */
  discardSession(sessionId: string): Promise<DiscardSessionResponse>;
  getResult(sessionId: string): Promise<SessionResultResponse>;
}

export type ApiFailureKind =
  /** No answer at all, or a gateway error: the game server is not running. */
  | "unreachable"
  /** The server answered with an error status. */
  | "http"
  /** The server answered 2xx with something that is not JSON. */
  | "invalid";

export class ApiFailure extends Error {
  readonly kind: ApiFailureKind;
  readonly status: number | undefined;
  /** The `error` code of the server's ApiError body, when there is one. */
  readonly code: ApiErrorCode | undefined;
  /** The server's own French sentence, safe to show as is. */
  readonly serverMessage: string | undefined;

  constructor(
    kind: ApiFailureKind,
    message: string,
    details: { status?: number; code?: ApiErrorCode; serverMessage?: string } = {},
  ) {
    super(message);
    this.name = "ApiFailure";
    this.kind = kind;
    this.status = details.status;
    this.code = details.code;
    this.serverMessage = details.serverMessage;
  }
}

function readApiError(body: unknown): { code: ApiErrorCode; serverMessage: string } | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const { error, message } = body as { error?: unknown; message?: unknown };
  if (typeof error !== "string" || typeof message !== "string" || message === "") return undefined;
  return { code: error as ApiErrorCode, serverMessage: message };
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, { ...init, headers: { Accept: "application/json", ...init?.headers } });
  } catch {
    throw new ApiFailure("unreachable", `No answer from ${path}`);
  }

  let body: unknown;
  let parsed = false;
  try {
    body = await response.json();
    parsed = true;
  } catch {
    // Not JSON: handled below according to the status.
  }

  if (!response.ok) {
    const apiError = parsed ? readApiError(body) : undefined;
    // The development proxy answers 500 with an empty body when the game server is down.
    const gateway = response.status === 502 || response.status === 504;
    if (gateway || (response.status >= 500 && apiError === undefined)) {
      throw new ApiFailure("unreachable", `${path} answered ${response.status}`, { status: response.status });
    }
    throw new ApiFailure("http", `${path} answered ${response.status}`, { status: response.status, ...apiError });
  }
  if (!parsed) throw new ApiFailure("invalid", `${path} did not answer with JSON`, { status: response.status });
  return body as T;
}

function post<T>(path: string, payload: unknown): Promise<T> {
  return request<T>(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
}

export const httpApi: ApiClient = {
  getPresets: () => request(API_PATHS.presets),
  getUniverse: () => request(API_PATHS.universe),
  getWallet: () => request(API_PATHS.wallet),
  topUp: (body) => post(API_PATHS.topUp, body),
  getSessions: () => request(API_PATHS.sessions),
  createSession: (body) => post(API_PATHS.sessions, body),
  discardSession: (sessionId) => request(API_PATHS.session(sessionId), { method: "DELETE" }),
  getResult: (sessionId) => request(API_PATHS.result(sessionId)),
};

/* ------------------------------------------------------------------------------ messages for the player */

export interface FailureText {
  title: string;
  /** What to do about it, when the title does not already say it. */
  detail: string | null;
}

/** What to tell the player when a request fails: what happened, then what to do about it. */
export function describeFailure(error: unknown): FailureText {
  if (error instanceof ApiFailure) {
    if (error.kind === "unreachable") {
      return {
        title: "Le serveur du jeu ne répond pas",
        detail: "Vérifie qu'il est bien lancé sur cet ordinateur, puis réessaie.",
      };
    }
    // The server words its refusals in French, for the player: nothing to add.
    if (error.serverMessage !== undefined) return { title: error.serverMessage, detail: null };
    if (error.status === 404) return { title: "Ce que tu cherches n'existe pas ou n'existe plus.", detail: null };
  }
  return { title: "Une erreur est survenue", detail: "Réessaie dans un instant." };
}

/** One sentence, for a message shown next to the form that failed. */
export function failureSentence(error: unknown): string {
  const { title, detail } = describeFailure(error);
  const lead = /[.!?…]$/.test(title) ? title : `${title}.`;
  return detail === null ? lead : `${lead} ${detail}`;
}

export function hasCode(error: unknown, code: ApiErrorCode): boolean {
  return error instanceof ApiFailure && error.code === code;
}
