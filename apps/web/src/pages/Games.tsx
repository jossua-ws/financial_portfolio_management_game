/**
 * Mes parties: the game in progress (resume it, or stop and erase it) and every finished game
 * with its period, its assets, its stake, its result and its date, each leading to its result page.
 */
import { useCallback, useEffect, useState } from "react";
import { Link, useLocation, useNavigate } from "react-router";
import { Bot, CalendarDays, ChevronRight, CircleCheck, Play, Trash2, UserRound } from "lucide-react";
import type { SessionSummary } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { DiscardDialog } from "../components/DiscardDialog.tsx";
import { Button, ButtonLink, Delta, EmptyState, ErrorState, ICON, Loading, Skeleton } from "../components/ui.tsx";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { formatDay, formatEur, formatPct, formatTimestamp } from "../lib/format.ts";
import { GAME_KIND_LABELS, botName } from "../lib/labels.ts";
import { outcomeOf, outcomeSentence } from "../lib/opponent.ts";

/** What the game screen hands over after erasing a game: the amount that went back to the wallet. */
export interface GamesLocationState {
  refundedEur?: number;
}

function period(game: Pick<SessionSummary, "start" | "end">): string {
  return `Du ${formatDay(game.start, "medium")} au ${formatDay(game.end, "medium")}`;
}

export function GamesPage() {
  useTitle("Mes parties");
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();
  const location = useLocation();
  const loadSessions = useCallback(() => api.getSessions(), [api]);
  const sessions = useResource(loadSessions);
  const [discarding, setDiscarding] = useState<SessionSummary | null>(null);
  const navigate = useNavigate();
  const [refunded, setRefunded] = useState<number | null>(() => (location.state as GamesLocationState | null)?.refundedEur ?? null);

  // The message came with the navigation, and the browser keeps what came with a history entry:
  // once read, it is taken off the entry, so that a reload does not announce the erasure again.
  const handedOver = (location.state as GamesLocationState | null)?.refundedEur !== undefined;
  useEffect(() => {
    if (handedOver) void navigate({ pathname: location.pathname, search: location.search }, { replace: true, state: null });
  }, [handedOver, navigate, location.pathname, location.search]);

  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  const games = sessions.resource.status === "ready" ? sessions.resource.data.sessions : [];
  const active = games.filter((game) => game.status === "active");
  const finished = games
    .filter((game) => game.status === "finished")
    .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt));

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-title text-ink">Mes parties</h1>

      {refunded !== null ? (
        <p role="status" className="flex max-w-[68ch] items-start gap-2 rounded-card border border-line bg-card px-4 py-3 text-ink">
          <CircleCheck {...ICON} size={18} className="mt-0.5 flex-none" />
          <span>
            Partie effacée : ta mise de <strong className="num font-semibold">{formatEur(refunded)}</strong> est revenue en entier dans ton porte-monnaie.
            Elle ne compte ni en gain ni en perte.
          </span>
        </p>
      ) : null}

      {sessions.resource.status === "loading" ? (
        <Loading label="Chargement de tes parties">
          <div className="flex flex-col gap-3">
            <Skeleton className="h-28" />
            <Skeleton className="h-20" />
            <Skeleton className="h-20" />
          </div>
        </Loading>
      ) : sessions.resource.status === "error" ? (
        <ErrorState error={sessions.resource.error} title="Tes parties n'ont pas pu être chargées" onRetry={sessions.reload} />
      ) : games.length === 0 ? (
        <EmptyState
          title="Tu n'as encore joué aucune partie."
          action={
            <ButtonLink to={paths.home()}>
              <Play {...ICON} />
              Lancer une première partie
            </ButtonLink>
          }
        >
          La partie en cours et toutes celles que tu termineras s'afficheront ici, avec leur période, leurs actifs et leur résultat.
        </EmptyState>
      ) : (
        <>
          <section aria-labelledby="titre-en-cours">
            <h2 id="titre-en-cours" className="text-heading text-ink">
              En cours
            </h2>
            {active.length === 0 ? (
              <div className="mt-2">
                <EmptyState
                  title="Aucune partie en cours."
                  action={
                    <ButtonLink to={paths.home()} variant="secondary" size="compact">
                      Lancer une partie
                    </ButtonLink>
                  }
                />
              </div>
            ) : (
              <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                {active.map((game) => (
                  <li key={game.sessionId} className="rounded-card border border-line bg-card p-4">
                    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
                      <GameFacts game={game} />
                      <p className="num flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold text-ink">{formatEur(game.equityEur)}</span>
                        <Delta value={game.returnPct} digits={1} className="text-xs">
                          {formatPct(game.returnPct)}
                        </Delta>
                      </p>
                    </div>
                    <p className="num mt-2 text-xs text-ink-2">
                      {game.daysPlayed === 0 ? `Pas encore commencée, ${game.totalDays} jours à jouer` : `Jour ${game.daysPlayed} sur ${game.totalDays}`} · mise{" "}
                      {formatEur(game.stakeEur)}
                    </p>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <ButtonLink to={paths.game(game.sessionId)}>
                        <Play {...ICON} />
                        Reprendre la partie
                      </ButtonLink>
                      <Button variant="secondary" onClick={() => setDiscarding(game)}>
                        <Trash2 {...ICON} />
                        Arrêter et effacer
                      </Button>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section aria-labelledby="titre-terminees">
            <h2 id="titre-terminees" className="text-heading text-ink">
              Terminées
            </h2>
            {finished.length === 0 ? (
              <div className="mt-2">
                <EmptyState title="Aucune partie terminée pour l'instant.">Le résultat de chaque partie terminée apparaîtra ici : ce que tu as misé, ce que tu as récupéré.</EmptyState>
              </div>
            ) : (
              <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
                {finished.map((game) => (
                  <li key={game.sessionId} className="border-t border-line first:border-t-0">
                    <Link
                      to={paths.result(game.sessionId)}
                      className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2 px-4 py-3 text-ink no-underline transition-colors duration-150 ease-out hover:bg-raised"
                    >
                      <span className="min-w-0">
                        <GameFacts game={game} />
                        <span className="num mt-1 block text-xs text-ink-2">
                          {game.finishedAt ? `Terminée le ${formatTimestamp(game.finishedAt)}` : "Terminée"} · mise {formatEur(game.stakeEur)}
                          {game.daysPlayed < game.totalDays ? ` · arrêtée au jour ${game.daysPlayed} sur ${game.totalDays}` : ""}
                        </span>
                      </span>
                      <span className="flex w-full flex-wrap items-baseline justify-between gap-x-6 gap-y-1 sm:w-auto sm:flex-col sm:items-end sm:justify-start">
                        <span className="num flex items-baseline gap-x-3">
                          <span className="font-semibold">{formatEur(game.equityEur)}</span>
                          <Delta value={game.returnPct} digits={1} className="text-xs">
                            {formatPct(game.returnPct)}
                          </Delta>
                        </span>
                        <span className="inline-flex items-center gap-0.5 text-xs text-accent-soft">
                          Voir le résultat
                          <ChevronRight {...ICON} size={14} />
                        </span>
                      </span>
                    </Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}

      {discarding ? (
        <DiscardDialog
          open
          sessionId={discarding.sessionId}
          stakeEur={discarding.stakeEur}
          onCancel={() => setDiscarding(null)}
          onDiscarded={(refundedEur) => {
            setDiscarding(null);
            setRefunded(refundedEur);
            sessions.reload();
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * Title, period and assets of a game: what tells one game from another. The server puts the period
 * in the title of a free or a quick game: here the period has its own line, so the name alone heads the row.
 */
function GameFacts({ game }: { game: SessionSummary }) {
  return (
    <span className="block min-w-0">
      <span className="block font-semibold text-ink">{game.kind === "preset" ? game.title : GAME_KIND_LABELS[game.kind]}</span>
      <span className="num mt-0.5 flex items-center gap-1.5 text-xs text-ink-2">
        <CalendarDays {...ICON} size={14} className="flex-none" />
        {period(game)}
      </span>
      <span className="mt-0.5 block text-xs text-ink-2">{game.instruments.map((instrument) => instrument.name).join(", ")}</span>
      <OpponentLine game={game} />
    </span>
  );
}

/** Who the game is played against and, once it is finished, who won and by how much. */
function OpponentLine({ game }: { game: SessionSummary }) {
  const outcome = outcomeOf(game);
  if (outcome.kind === "alone") {
    return (
      <span className="mt-1 flex items-center gap-1.5 text-xs text-ink-2">
        <UserRound {...ICON} size={14} className="flex-none" />
        Sans adversaire
      </span>
    );
  }
  if (outcome.kind === "versus") {
    return (
      <span className="mt-1 flex items-center gap-1.5 text-xs text-ink-2">
        <Bot {...ICON} size={14} className="flex-none" />
        Contre le {botName(outcome.profile)}
      </span>
    );
  }
  return (
    <span className="num mt-1 flex flex-wrap items-center gap-x-1.5 text-xs text-ink">
      <Bot {...ICON} size={14} className="flex-none text-ink-2" />
      <span className="font-medium">{outcomeSentence(outcome)}.</span>
      {/* A sentence of its own: when the line breaks, it breaks between the two. */}
      <span className="inline-flex items-center gap-x-1.5 text-ink-2">
        Il termine à
        <Delta value={outcome.opponentReturnPct} digits={1} className="text-xs">
          {formatPct(outcome.opponentReturnPct)}
        </Delta>
      </span>
    </span>
  );
}
