/**
 * The analysis shown at the end of a game.
 *
 * The text written by rules (rules.ts) is the analysis: it exists for every finished game, at once,
 * and needs nothing but the game. It is computed when asked for and never stored.
 *
 * An AI may write a text that replaces it, and only when the player has turned the AI on and fully
 * configured it. `ai.client()` is the one gate: while it gives no client, nothing is built, nothing
 * is sent, and no request is even recorded. With the trigger "auto" the request starts when the game
 * ends, in the background: ending a game never waits for it. With "on_demand" only the player's
 * request starts it. There is one request at a time per game; what comes back is stored per game; a
 * failure keeps the rules' text and can be tried again.
 *
 * A request is addressed with the settings of the moment it leaves. When the player then turns the
 * AI off, or changes whom an analysis is asked of (the provider, its address, its model, its key),
 * the requests in flight are given up: nothing more is sent for them and what they bring back is not
 * kept.
 *
 * A request only lives in the process that started it. A row found "pending" while this process has
 * no request in flight for it belongs to a server that was stopped: it is turned into a failure the
 * player can retry, at the start of the server and whenever such a row is read.
 */
import { AI_PROVIDERS, DebriefContent } from "@portfolio-game/protocol";
import type { AiFailure, AiProvider, DebriefResponse, SessionResultResponse } from "@portfolio-game/protocol";
import type { AiClient, Secret } from "../ai/client.ts";
import { AI_FAILURE_MESSAGES } from "../ai/client.ts";
import type { AiService } from "../ai/service.ts";
import type { DebriefRecord, DebriefRepo } from "../db/repos/debriefRepo.ts";
import { ApiFailure } from "../http/errors.ts";
import type { SessionManager } from "../sessions/manager.ts";
import type { AiSettings, SettingsService } from "../settings/service.ts";
import { buildDebriefPrompt, DebriefDraft, toDebriefContent, toModelName } from "./prompt.ts";
import { writeRulesDebrief } from "./rules.ts";

/** What a request that was pending when its server stopped is told as: it will never be answered. */
const INTERRUPTED: AiFailure = "timeout";

export interface DebriefService {
  /**
   * The analysis of a finished game, and where its AI-written version stands.
   * Throws an ApiFailure: 404 for an unknown game and for a demonstration, 409 while the game is being played.
   */
  view(sessionId: string): DebriefResponse;
  /**
   * Asks the AI for the analysis of a finished game, or asks again after a failure, and answers at
   * once with the analysis as it then stands. `started` tells whether a request left: none does when
   * one is already in flight for that game, or when its analysis is already written.
   * Throws an ApiFailure: as `view`, and 409 when no analysis can be asked for (the AI is off or
   * not configured, or the game was voided).
   */
  request(sessionId: string): { response: DebriefResponse; started: boolean };
  /** Gives up the requests in flight and waits for them to be recorded as such. For the shutdown. */
  close(): Promise<void>;
}

export interface DebriefServiceDeps {
  repo: DebriefRepo;
  manager: SessionManager;
  ai: AiService;
  settings: SettingsService;
  now: () => Date;
  /** Told what happened to a request: a code, never the words of a provider. Defaults to saying nothing. */
  log?: (event: { sessionId: string; provider: string; failure?: AiFailure; error?: unknown }, message: string) => void;
}

/** Whom a request is addressed to, and with what: everything of the settings a request depends on. */
interface Target {
  provider: AiProvider;
  /** Null for the Claude API, whose address is not a setting. */
  baseUrl: string | null;
  model: string | null;
  apiKey: Secret | undefined;
}

interface InFlight {
  abort: AbortController;
  done: Promise<void>;
  /** As the settings were when the request left. */
  target: Target;
}

/** Whom an analysis would be asked of with these settings, or undefined when none may be asked for. */
function targetOf(config: AiSettings): Target | undefined {
  if (!config.ready) return undefined;
  if (config.provider === "anthropic") return { provider: "anthropic", baseUrl: null, model: config.anthropic.model, apiKey: config.anthropic.apiKey };
  const { baseUrl, model, apiKey } = config.openaiCompatible;
  return { provider: "openai_compatible", baseUrl, model, apiKey };
}

function sameTarget(a: Target, b: Target | undefined): boolean {
  if (b === undefined || a.provider !== b.provider || a.baseUrl !== b.baseUrl || a.model !== b.model) return false;
  return a.apiKey === undefined ? b.apiKey === undefined : a.apiKey.equals(b.apiKey);
}

function isFailure(value: unknown): value is AiFailure {
  return typeof value === "string" && Object.hasOwn(AI_FAILURE_MESSAGES, value);
}

function isProvider(value: unknown): value is AiProvider {
  return AI_PROVIDERS.some((provider) => provider === value);
}

function notFinished(): ApiFailure {
  return new ApiFailure(409, "session_not_finished", "Cette partie est encore en cours : son analyse sera disponible à la fin.");
}

function demoHasNoDebrief(): ApiFailure {
  return new ApiFailure(404, "not_found", "Une démonstration n'a pas d'analyse de fin de partie : c'est le bot qui y joue.");
}

export function createDebriefService({ repo, manager, ai, settings, now, log }: DebriefServiceDeps): DebriefService {
  /** Tells the log, when there is one. A log that fails changes nothing to what happens to a request. */
  const say: NonNullable<DebriefServiceDeps["log"]> = (event, message) => {
    try {
      log?.(event, message);
    } catch {
      // Nothing is left to tell it to.
    }
  };
  const inFlight = new Map<string, InFlight>();
  let closed = false;

  // No request of an earlier process will ever be answered.
  repo.failPending(INTERRUPTED, now().toISOString());

  /** The result of a finished game. Throws the refusals of the debrief for anything else. */
  function finishedResult(sessionId: string): SessionResultResponse {
    const summary = manager.summary(sessionId);
    if (summary.kind === "demo") throw demoHasNoDebrief();
    if (summary.status !== "finished") throw notFinished();
    return manager.result(sessionId);
  }

  /** Whom an analysis would be asked of right now, or undefined when none may be asked for. */
  function targetNow(): Target | undefined {
    try {
      return targetOf(settings.ai());
    } catch {
      // Settings that cannot be read are settings that are not ready.
      return undefined;
    }
  }

  /**
   * The client an analysis may be asked of right now, with whom it is addressed to, or undefined:
   * the gate of every request.
   */
  function gateNow(): { client: AiClient; target: Target } | undefined {
    try {
      const client = ai.client();
      const target = targetNow();
      return client && target ? { client, target } : undefined;
    } catch {
      // Settings that cannot make a client are settings that are not ready.
      return undefined;
    }
  }

  /** The stored request of a game, a pending one that nobody is working on turned into a failure. */
  function recordOf(sessionId: string): DebriefRecord | undefined {
    const record = repo.find(sessionId);
    if (record?.state !== "pending" || inFlight.has(sessionId)) return record;
    repo.complete(sessionId, { state: "failed", failure: INTERRUPTED }, now().toISOString());
    return repo.find(sessionId);
  }

  function respond(sessionId: string, result: SessionResultResponse): DebriefResponse {
    const record = recordOf(sessionId);
    const rules = writeRulesDebrief(result);
    const provider = record && isProvider(record.provider) ? record.provider : null;
    const written = (state: "off" | "idle"): DebriefResponse => ({
      sessionId,
      source: "rules",
      content: rules,
      ai: { state, provider: null, model: null, failure: null, message: null },
    });

    if (record?.state === "done") {
      // What was stored is checked like anything that comes from outside: the file may have been edited.
      const content = DebriefContent.safeParse(record.content);
      if (content.success && provider) {
        return { sessionId, source: "ai", content: content.data, ai: { state: "done", provider, model: record.model, failure: null, message: null } };
      }
    }
    if (record?.state === "pending" && provider) {
      return { sessionId, source: "rules", content: rules, ai: { state: "pending", provider, model: record.model, failure: null, message: null } };
    }
    // Nothing to offer while no analysis can be asked for: the rules' text is the analysis.
    if (result.voided || gateNow() === undefined) return written("off");
    if (record && provider) {
      // A failure, or a stored answer that can no longer be read.
      const failure: AiFailure = record.state === "failed" && isFailure(record.failure) ? record.failure : "invalid_answer";
      return {
        sessionId,
        source: "rules",
        content: rules,
        ai: { state: "failed", provider, model: record.model, failure, message: AI_FAILURE_MESSAGES[failure] },
      };
    }
    return written("idle");
  }

  /** Sends the request and records how it ends. Never throws: whatever happens ends in the row. */
  function start(sessionId: string, result: SessionResultResponse, { client, target }: { client: AiClient; target: Target }): void {
    const { provider, model } = target;
    repo.begin(sessionId, { provider, model, at: now().toISOString() });

    const abort = new AbortController();
    const work = async (): Promise<void> => {
      let outcome: Parameters<DebriefRepo["complete"]>[1];
      try {
        const prompt = buildDebriefPrompt(result);
        const answer = await client.analyse({ ...prompt, schema: DebriefDraft, schemaName: "debrief", signal: abort.signal });
        // Given up while the answer was on its way (the settings changed, the game was erased, the
        // server is stopping): what came back was no longer asked for, and no text of it is kept.
        if (abort.signal.aborted) outcome = { state: "failed", failure: INTERRUPTED };
        else if (!answer.ok) outcome = { state: "failed", failure: answer.failure };
        else {
          const content = toDebriefContent(answer.value, { hasOpponent: result.opponent !== null });
          outcome = content
            ? { state: "done", model: toModelName(answer.model) ?? model ?? "", contentJson: JSON.stringify(content) }
            : { state: "failed", failure: "invalid_answer" };
        }
      } catch (error) {
        // A client never throws; building the prompt should not either. Whatever did is not the provider's words.
        say({ sessionId, provider, error }, "the AI debrief could not be asked for");
        outcome = { state: "failed", failure: "provider_error" };
      }
      try {
        // Nothing is written when the game was erased in the meantime: its row is gone.
        repo.complete(sessionId, outcome, now().toISOString());
        if (outcome.state === "failed" && isFailure(outcome.failure)) say({ sessionId, provider, failure: outcome.failure }, "the AI debrief failed");
      } catch (error) {
        say({ sessionId, provider, error }, "the AI debrief could not be stored");
      }
    };
    const done = work()
      // `work` deals with everything it waits for. Should anything still escape it, the request ends
      // here: left pending in its row, it is read as a failure the player can retry (see `recordOf`),
      // and the process never sees a promise that nobody listens to.
      .catch((error: unknown) => say({ sessionId, provider, error }, "the AI debrief ended on an unexpected failure"))
      .finally(() => {
        if (inFlight.get(sessionId)?.done === done) inFlight.delete(sessionId);
      });
    inFlight.set(sessionId, { abort, done, target });
  }

  // With the trigger "auto", the end of a game asks for its analysis. The listener returns at once:
  // the request goes on by itself, and nothing that goes wrong here can reach the end of the game.
  manager.onFinish((sessionId) => {
    try {
      if (closed || inFlight.has(sessionId) || settings.ai().trigger !== "auto") return;
      const gate = gateNow();
      if (!gate) return;
      const result = manager.result(sessionId);
      if (result.voided) return;
      start(sessionId, result, gate);
    } catch (error) {
      say({ sessionId, provider: "", error }, "the AI debrief of a finished game could not be started");
    }
  });

  // A game that is erased takes its request with it.
  manager.onDiscard((sessionId) => inFlight.get(sessionId)?.abort.abort());

  // A request in flight was addressed with the settings of the moment it left. When the player turns
  // the AI off, erases or replaces the key, or changes the provider, the address or the model, it is
  // given up: nothing more is sent for it (a client may be about to try again), and its answer, if
  // one still comes, is not kept. It ends as a failure, which the player can ask again.
  settings.onChange(() => {
    if (inFlight.size === 0) return;
    const current = targetNow();
    for (const request of inFlight.values()) if (!sameTarget(request.target, current)) request.abort.abort();
  });

  return {
    view(sessionId) {
      return respond(sessionId, finishedResult(sessionId));
    },

    request(sessionId) {
      const result = finishedResult(sessionId);
      const record = recordOf(sessionId);
      const settled = record?.state === "done" && DebriefContent.safeParse(record.content).success;
      if (inFlight.has(sessionId) || settled) return { response: respond(sessionId, result), started: false };

      if (result.voided) {
        throw new ApiFailure(409, "ai_not_ready", "Cette partie a été annulée : il n'y a rien à analyser.");
      }
      const gate = closed ? undefined : gateNow();
      if (!gate) {
        throw new ApiFailure(
          409,
          "ai_not_ready",
          "L'analyse par IA n'est pas disponible : active-la dans les réglages et vérifie que son service est entièrement configuré.",
        );
      }
      start(sessionId, result, gate);
      return { response: respond(sessionId, result), started: true };
    },

    async close() {
      closed = true;
      const pending = [...inFlight.values()];
      for (const request of pending) request.abort.abort();
      await Promise.all(pending.map((request) => request.done));
    },
  };
}
