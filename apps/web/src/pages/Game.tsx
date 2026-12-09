/**
 * Partie: connects to the game, shows it, and leaves for the result when it ends.
 */
import { useEffect } from "react";
import { useNavigate, useParams } from "react-router";
import { Disclaimer, DisclaimerText, SkipLink, useTitle } from "../components/AppShell.tsx";
import { GameScreen } from "../components/game/GameScreen.tsx";
import { ButtonLink, ErrorState, Loading, Skeleton } from "../components/ui.tsx";
import { useEnv, usePaths } from "../lib/env.tsx";
import { openGame, pause, releaseGame, retryConnection, useGame } from "../stores/game.ts";

/** Failed attempts after which the screen says the server does not answer (about four seconds). */
const FAILURES_BEFORE_ERROR = 3;

export function GamePage() {
  const { sessionId = "" } = useParams();
  const { socketFactory } = useEnv();
  const paths = usePaths();
  const navigate = useNavigate();

  const current = useGame((state) => state.sessionId === sessionId);
  const view = useGame((state) => (state.sessionId === sessionId ? state.view : null));
  const unknown = useGame((state) => state.unknown);
  const failures = useGame((state) => state.failures);
  const reachedEnd = useGame((state) => state.reachedEnd);
  // A finished game goes to its result: at once when the player ended it or when it was already
  // finished on arrival, but not when the last day has just been played here. That moment is marked
  // on the game screen, and the player moves on when ready.
  const over = view?.status === "finished" && !reachedEnd;

  // A game that no longer exists keeps its last picture in the store: the tab must not keep its name.
  useTitle(current && unknown ? "Partie introuvable" : (view?.title ?? "Partie"));

  useEffect(() => {
    openGame(sessionId, socketFactory);
    return releaseGame;
  }, [sessionId, socketFactory]);

  // A game left in a background tab should not keep running without its player.
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.hidden) pause();
      else retryConnection();
    };
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("online", retryConnection);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("online", retryConnection);
    };
  }, []);

  const resultPath = paths.result(sessionId);
  useEffect(() => {
    // Replaced, not pushed: "back" from the result must not land on a game that redirects again.
    if (over) void navigate(resultPath, { replace: true });
  }, [over, navigate, resultPath]);

  const chartCredit = (
    <p className="mt-1">
      Graphique en chandeliers :{" "}
      <a href="https://www.tradingview.com/" target="_blank" rel="noreferrer" className="text-accent-soft">
        Lightweight Charts, par TradingView
      </a>
      .
    </p>
  );

  let content;
  let inGame = false;
  if (current && unknown) {
    content = (
      <div className="p-4 sm:p-0">
        <h1 className="sr-only">Partie</h1>
        <ErrorState
          title="Cette partie est introuvable"
          detail="Elle n'existe pas, ou elle a été arrêtée et effacée : sa mise est alors revenue dans ton porte-monnaie. Reviens à l'accueil pour en lancer une nouvelle."
          action={
            <ButtonLink to={paths.home()} size="compact">
              Retour à l'accueil
            </ButtonLink>
          }
        />
      </div>
    );
  } else if (!view || over) {
    // A finished game shows the same placeholder for the instant before the result screen takes over.
    content =
      !over && failures >= FAILURES_BEFORE_ERROR ? (
        <div className="p-4 sm:p-0">
          <h1 className="sr-only">Partie</h1>
          <ErrorState
            title="Le serveur du jeu ne répond pas"
            detail="Vérifie qu'il est bien lancé sur cet ordinateur. La connexion est retentée automatiquement : la partie s'affichera dès qu'il répondra."
            onRetry={retryConnection}
            action={
              <ButtonLink to={paths.home()} variant="secondary" size="compact">
                Retour à l'accueil
              </ButtonLink>
            }
          />
        </div>
      ) : (
        <Loading label="Connexion à la partie">
          <h1 className="sr-only">Partie</h1>
          <div className="border-line bg-card sm:rounded-card sm:border">
            <div className="flex items-center gap-4 border-b border-line p-4">
              <Skeleton className="h-9 w-48" />
              <Skeleton className="h-9 w-44" />
              <Skeleton className="ml-auto h-9 w-32" />
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)] xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
              <div className="flex flex-col gap-4 p-4">
                <Skeleton className="h-16" />
                <Skeleton className="h-[340px]" />
                <Skeleton className="h-40" />
              </div>
              <div className="flex flex-col gap-4 border-t border-line p-4 sm:border-l sm:border-t-0">
                <Skeleton className="h-72" />
                <Skeleton className="h-32" />
              </div>
            </div>
          </div>
        </Loading>
      );
  } else {
    inGame = true;
    content = <GameScreen view={view} footnote={<DisclaimerText>{chartCredit}</DisclaimerText>} />;
  }

  return (
    <div className="flex min-h-dvh flex-col">
      <SkipLink />
      <main id="contenu" className="mx-auto w-full max-w-[1440px] flex-1 sm:px-4 sm:py-4 lg:px-6">
        {content}
      </main>
      {/* From 640px the game screen carries this text at the end of its right column: nothing must
          sit under the frame there, or the part that stays in view would be pushed up at the end of the page. */}
      <Disclaimer wide className={inGame ? "sm:hidden" : undefined}>
        {chartCredit}
      </Disclaimer>
    </div>
  );
}
