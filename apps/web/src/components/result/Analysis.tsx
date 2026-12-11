/**
 * The analysis of a finished game: headline, summary, comparison, strengths, mistakes with their
 * lesson, what the bot did differently, next steps. It is always there, written by the rules of
 * the game; an AI replaces the text only when the player has turned that on in the settings.
 *
 * The AI is an option and never a nag. Off: the analysis is simply the analysis, with one quiet
 * line at its end. Ready and not asked: one button. Being written: the rules' text stays readable.
 * Written: the AI's text, labelled with its model. Failed: the server's sentence, the rules' text
 * still there, and a way to ask again.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import { ArrowRight, Bot, CircleCheck, LoaderCircle, TriangleAlert } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { DebriefContent, DebriefResponse } from "@portfolio-game/protocol";
import { failureSentence } from "../../lib/api.ts";
import { DEBRIEF_MAX_POLLS, DEBRIEF_POLL_MS, bylineText } from "../../lib/debrief.ts";
import { useEnv, usePaths } from "../../lib/env.tsx";
import { Button, ErrorState, ICON, Loading, Skeleton } from "../ui.tsx";

type DebriefState = { status: "loading" } | { status: "ready"; data: DebriefResponse } | { status: "error"; error: unknown };

interface DebriefHandle {
  state: DebriefState;
  /** Asks the AI for its analysis, or asks again after a failure. */
  ask: () => void;
  asking: boolean;
  /** Why the request itself was refused (the AI is no longer ready, the server is down). */
  askError: string | null;
  /** The analysis has been "being written" for so long that the page stopped looking. */
  gaveUp: boolean;
  reload: () => void;
}

/**
 * Loads the analysis, and looks again every two seconds while the AI is writing it. The text on
 * screen is never taken away by a failed look: the next one may succeed.
 */
function useDebrief(sessionId: string): DebriefHandle {
  const { api } = useEnv();
  const [state, setState] = useState<DebriefState>({ status: "loading" });
  const [generation, setGeneration] = useState(0);
  const [asking, setAsking] = useState(false);
  const [askError, setAskError] = useState<string | null>(null);
  const [gaveUp, setGaveUp] = useState(false);
  // The analysis last shown, for the decisions taken outside a render (whether to look again).
  const shown = useRef<DebriefResponse | null>(null);
  const show = useCallback((data: DebriefResponse) => {
    shown.current = data;
    setState({ status: "ready", data });
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let polls = 0;
    const again = (): void => {
      if (polls >= DEBRIEF_MAX_POLLS) {
        setGaveUp(true);
        return;
      }
      polls += 1;
      timer = setTimeout(look, DEBRIEF_POLL_MS);
    };
    const look = (): void => {
      api.getDebrief(sessionId).then(
        (data) => {
          if (cancelled) return;
          show(data);
          if (data.ai.state === "pending") again();
        },
        (error: unknown) => {
          if (cancelled) return;
          // A failed look never takes the text away; while the AI is writing, the next look may succeed.
          if (shown.current === null) setState({ status: "error", error });
          else if (shown.current.ai.state === "pending") again();
        },
      );
    };
    setGaveUp(false);
    look();
    return () => {
      cancelled = true;
      if (timer !== null) clearTimeout(timer);
    };
  }, [api, sessionId, generation, show]);

  const ask = useCallback(() => {
    setAsking(true);
    setAskError(null);
    api.requestAiDebrief(sessionId).then(
      (data) => {
        show(data);
        setAsking(false);
        // The answer is usually "being written": start looking for the text.
        setGeneration((value) => value + 1);
      },
      (error: unknown) => {
        setAskError(failureSentence(error));
        setAsking(false);
      },
    );
  }, [api, sessionId, show]);

  const reload = useCallback(() => {
    if (shown.current === null) setState({ status: "loading" });
    setGeneration((value) => value + 1);
  }, []);

  return { state, ask, asking, askError, gaveUp, reload };
}

export function Analysis({ sessionId }: { sessionId: string }) {
  const debrief = useDebrief(sessionId);
  return (
    <section id="analyse" tabIndex={-1} aria-labelledby="titre-analyse" className="scroll-mt-4 outline-none">
      <h2 id="titre-analyse" className="text-heading text-ink">
        L'analyse de ta partie
      </h2>
      {debrief.state.status === "loading" ? (
        <Loading label="Chargement de l'analyse">
          <div className="mt-3 flex max-w-[30rem] flex-col gap-3">
            <Skeleton className="h-5 w-4/5" />
            <Skeleton className="h-20" />
            <Skeleton className="h-16" />
          </div>
        </Loading>
      ) : debrief.state.status === "error" ? (
        <ErrorState
          className="mt-3 max-w-[760px]"
          error={debrief.state.error}
          title="L'analyse n'a pas pu être chargée"
          detail="Le reste de ton résultat est complet. L'analyse est rédigée par le jeu lui-même : elle reviendra dès que le serveur répondra."
          onRetry={debrief.reload}
        />
      ) : (
        <Written debrief={debrief.state.data} handle={debrief} />
      )}
    </section>
  );
}

function Written({ debrief, handle }: { debrief: DebriefResponse; handle: DebriefHandle }) {
  const paths = usePaths();
  const { content, ai } = debrief;
  // The AI's text arrived while the page was open: say so, the paragraphs under the reader's eyes have changed.
  const firstSource = useRef(debrief.source);
  const replaced = firstSource.current === "rules" && debrief.source === "ai";

  return (
    <>
      <div className="mt-1 flex max-w-[30rem] flex-col gap-2">
        <p className="text-xs text-ink-2">{bylineText(debrief)}</p>

        {replaced ? (
          <p role="status" className="note-in text-xs text-ink">
            L'analyse de l'IA vient d'arriver : elle remplace celle des règles du jeu.
          </p>
        ) : null}

        {ai.state === "idle" ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
            <Button variant="secondary" size="compact" onClick={handle.ask} busy={handle.asking}>
              Demander l'analyse à l'IA
            </Button>
            <p className="min-w-0 flex-1 basis-56 text-xs text-ink-2">Elle remplacera ce texte dès qu'elle sera écrite ; d'ici là, il reste affiché.</p>
          </div>
        ) : null}

        {ai.state === "pending" ? (
          <p role="status" className="flex items-start gap-2 text-ink">
            <LoaderCircle {...ICON} className="mt-0.5 flex-none animate-spin text-ink-2 motion-reduce:animate-none" />
            <span>
              {handle.gaveUp
                ? "L'IA met plus de temps que prévu. Recharge la page dans un moment pour voir si son analyse est arrivée ; celle des règles du jeu reste affichée."
                : "L'IA rédige son analyse. En attendant, celle des règles du jeu reste affichée ci-dessous."}
            </span>
          </p>
        ) : null}

        {ai.state === "failed" ? (
          <div role="status" className="flex flex-col items-start gap-2 rounded-card bg-raised p-3">
            <p className="flex items-start gap-2 text-ink">
              <TriangleAlert {...ICON} className="mt-0.5 flex-none text-ink-2" />
              <span>
                L'IA n'a pas rédigé l'analyse. {ai.message ?? "Le service n'a rien renvoyé d'utilisable."} L'analyse des règles du jeu reste affichée
                ci-dessous.
              </span>
            </p>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pl-6">
              <Button variant="secondary" size="compact" onClick={handle.ask} busy={handle.asking}>
                Redemander à l'IA
              </Button>
              <Link to={paths.settings()} className="inline-flex min-h-11 items-center text-xs text-accent-soft desk:min-h-0">
                Vérifier les réglages
              </Link>
            </div>
          </div>
        ) : null}

        {handle.askError !== null ? (
          <p role="alert" className="flex items-start gap-2 text-ink">
            <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
            <span>{handle.askError}</span>
          </p>
        ) : null}
      </div>

      <AnalysisText content={content} />

      {ai.state === "off" ? (
        <p className="mt-6 max-w-[30rem] text-xs text-ink-2">
          Si tu le souhaites, une IA peut rédiger cette analyse à la place des règles du jeu : c'est une option des{" "}
          <Link to={paths.settings()} className="text-accent-soft">
            réglages
          </Link>
          .
        </p>
      ) : null}
    </>
  );
}

/** The prose itself: one column, in reading order. The same layout whoever wrote it. */
function AnalysisText({ content }: { content: DebriefContent }) {
  return (
    <div className="mt-4 flex max-w-[30rem] flex-col gap-3 text-ink">
      <p className="font-semibold">{content.headline}</p>
      <p>{content.summary}</p>
      <p>{content.comparison}</p>

      {content.strengths.length > 0 ? (
        <Part icon={CircleCheck} title="Ce que tu as bien fait">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {/* Keyed by position: whoever wrote the analysis may repeat a title. */}
            {content.strengths.map((point, index) => (
              <li key={index}>
                <p className="font-semibold">{point.title}</p>
                <p className="text-ink-2">{point.detail}</p>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      <Part icon={TriangleAlert} title="Ce qui t'a coûté">
        {content.mistakes.length === 0 ? (
          <p className="text-ink-2">Aucune des erreurs habituelles n'a été relevée dans cette partie.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {content.mistakes.map((point, index) => (
              <li key={index}>
                <p className="font-semibold">{point.title}</p>
                <p className="text-ink-2">{point.detail}</p>
                <p className="mt-1">
                  <span className="font-semibold">À retenir : </span>
                  {point.lesson}
                </p>
              </li>
            ))}
          </ul>
        )}
      </Part>

      {content.botLessons.length > 0 ? (
        <Part icon={Bot} title="Ce que le bot a fait différemment">
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {content.botLessons.map((point, index) => (
              <li key={index}>
                <p className="font-semibold">{point.title}</p>
                <p className="text-ink-2">{point.detail}</p>
              </li>
            ))}
          </ul>
        </Part>
      ) : null}

      <Part icon={ArrowRight} title="Pour ta prochaine partie">
        <ol className="m-0 flex list-decimal flex-col gap-1.5 pl-5">
          {content.nextSteps.map((step, index) => (
            <li key={index}>{step}</li>
          ))}
        </ol>
      </Part>
    </div>
  );
}

function Part({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: ReactNode }) {
  return (
    <div className="mt-3">
      <h3 className="mb-2 flex items-center gap-2 text-sm font-semibold text-ink">
        <Icon {...ICON} className="flex-none text-ink-2" />
        {title}
      </h3>
      {children}
    </div>
  );
}
