/**
 * Accueil: only the important things. Launch a quick game in one click (or resume the game in
 * progress), and reach the fuller views: more ways to play, the games already played.
 */
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { ArrowRight, Eye, History, Play, SlidersHorizontal, Zap } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import type { SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { LaunchFailure, OpponentChoice, StakeField, useLaunch, useOpponentChoice } from "../components/play/launch.tsx";
import { Button, ButtonLink, Delta, ErrorState, ICON, Loading, Skeleton, TextButton, cx } from "../components/ui.tsx";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import type { Resource } from "../lib/env.tsx";
import { formatEur, formatEurWhole, formatPct, tieSeparators, toMoneyInputText } from "../lib/format.ts";
import { OPPONENT_DESCRIPTIONS, botName } from "../lib/labels.ts";
import { MIN_STAKE_EUR, QUICK_MONTHS, checkStake, defaultStake } from "../lib/newGame.ts";

export function HomePage() {
  useTitle("");
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();
  const loadSessions = useCallback(() => api.getSessions(), [api]);
  const sessions = useResource(loadSessions);

  // The wallet lives above the routes: refresh it when coming back from a game.
  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  const games = sessions.resource.status === "ready" ? sessions.resource.data.sessions : [];
  const activeGame = games.find((game) => game.status === "active");
  const finished = games.filter((game) => game.status === "finished");
  const serverDown = wallet.resource.status === "error" && sessions.resource.status === "error";

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-title text-ink">Rejoue une vraie période de bourse</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Tu mises de l'argent fictif, puis tu achètes et tu vends au fil de vrais cours, rejoués jour après jour. À la fin, ta mise te
          revient avec ton gain ou ta perte.
        </p>
      </div>

      {serverDown ? (
        <ErrorState
          error={wallet.resource.error}
          onRetry={() => {
            wallet.reload();
            sessions.reload();
          }}
        />
      ) : (
        <>
          {sessions.resource.status === "loading" ? (
            <Loading label="Chargement de ta partie">
              <Skeleton className="h-40" />
            </Loading>
          ) : activeGame ? (
            <ActiveGame game={activeGame} />
          ) : (
            <QuickGame wallet={wallet.resource} onConflict={sessions.reload} />
          )}

          {/* Three ways in: side by side from 1024px; between 768 and 1024px three columns would squeeze
              their texts, so the demonstration takes a row of its own above the other two. */}
          <nav aria-label="Aller plus loin" className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
            <WayIn
              to={paths.demos()}
              icon={Eye}
              title="Regarder le bot jouer"
              text="Une démonstration commentée, sans mise : chaque décision du bot t'est expliquée."
              className="md:col-span-2 lg:col-span-1"
            />
            <WayIn
              to={paths.play()}
              icon={SlidersHorizontal}
              title="Jouer avec plus de choix"
              text="Les périodes proposées, ou une partie libre : la date, la durée et les actifs que tu veux."
            />
            <WayIn
              to={paths.games()}
              icon={History}
              title="Mes parties"
              text={
                sessions.resource.status !== "ready"
                  ? "La partie en cours et celles que tu as terminées."
                  : finished.length === 0
                    ? "Tes parties terminées apparaîtront ici, avec leur résultat."
                    : `${finished.length} partie${finished.length > 1 ? "s" : ""} terminée${finished.length > 1 ? "s" : ""} : retrouve chaque résultat.`
              }
            />
          </nav>
        </>
      )}
    </div>
  );
}

/** A way into a fuller view: the whole block is the link. */
function WayIn({ to, icon: Icon, title, text, className }: { to: string; icon: LucideIcon; title: string; text: string; className?: string }) {
  return (
    <Link
      to={to}
      className={cx(
        "flex items-start gap-3 rounded-card border border-line bg-card p-4 text-ink no-underline transition-colors duration-150 ease-out hover:bg-raised",
        className,
      )}
    >
      <Icon {...ICON} size={20} className="mt-0.5 flex-none text-accent-soft" />
      <span className="min-w-0 flex-1">
        <span className="block font-semibold">{title}</span>
        <span className="block text-ink-2">{text}</span>
      </span>
      <ArrowRight {...ICON} className="mt-1 flex-none text-ink-2" />
    </Link>
  );
}

function ActiveGame({ game }: { game: SessionSummary }) {
  const paths = usePaths();
  return (
    <section aria-labelledby="titre-en-cours" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-card border border-line bg-card p-4 sm:p-5">
      <div className="min-w-0">
        <h2 id="titre-en-cours" className="text-heading text-ink">
          Ta partie en cours
        </h2>
        <p className="mt-1 font-semibold text-ink">{tieSeparators(game.title)}</p>
        <p className="num text-ink-2">
          {game.daysPlayed === 0 ? `Pas encore commencée, ${game.totalDays} jours à jouer` : `Jour ${game.daysPlayed} sur ${game.totalDays}`}
        </p>
        <p className="num mt-1 flex flex-wrap items-baseline gap-x-2">
          <span className="font-semibold text-ink">{formatEur(game.equityEur)}</span>
          <Delta value={game.returnPct} digits={1} className="text-xs">
            {formatPct(game.returnPct)}
          </Delta>
        </p>
      </div>
      <ButtonLink to={paths.game(game.sessionId)}>
        <Play {...ICON} />
        Reprendre la partie
      </ButtonLink>
    </section>
  );
}

/**
 * "Partie rapide": one click starts a game on a period and three assets drawn by the server.
 * The stake it will use is shown, and can be changed in place.
 */
function QuickGame({ wallet, onConflict }: { wallet: Resource<WalletResponse>; onConflict: () => void }) {
  const paths = usePaths();
  const balance = wallet.status === "ready" ? wallet.data.balanceEur : null;
  const [editing, setEditing] = useState(false);
  // Null until the player types a stake: the default then follows the balance as it loads.
  const [typed, setTyped] = useState<string | null>(null);
  const launch = useLaunch(onConflict);
  // The opponent of the settings is used as it is, and can be changed in place like the stake.
  const { opponent, choose } = useOpponentChoice();
  const [choosing, setChoosing] = useState(false);

  const text = typed ?? toMoneyInputText(defaultStake(balance));
  const stake = checkStake(text, balance);
  const tooPoor = balance !== null && balance < MIN_STAKE_EUR;

  return (
    <section aria-labelledby="titre-rapide" className="rounded-card border border-line bg-card p-4 sm:p-5">
      <h2 id="titre-rapide" className="flex items-center gap-2 text-heading text-ink">
        <Zap {...ICON} size={20} className="text-accent-soft" />
        Partie rapide
      </h2>
      <p className="mt-1 max-w-[68ch] text-ink-2">
        Une période de {QUICK_MONTHS} mois et trois actifs tirés au hasard. Les dates restent visibles pendant toute la partie.
      </p>

      {tooPoor ? (
        <div className="mt-4">
          <p className="text-ink">
            Ton porte-monnaie contient {formatEur(balance)} : c'est moins que la mise minimale de {formatEurWhole(MIN_STAKE_EUR)}.
          </p>
          <ButtonLink to={paths.wallet()} className="mt-3">
            Recharger mon porte-monnaie
          </ButtonLink>
        </div>
      ) : (
        <form
          noValidate
          className="mt-4 flex flex-col gap-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!stake.ok) {
              setEditing(true);
              return;
            }
            void launch.start({ kind: "quick", stakeEur: stake.stakeEur, opponent });
          }}
        >
          {editing ? (
            <StakeField
              value={text}
              onChange={(value) => {
                setTyped(value);
                launch.clearFailure();
              }}
              balanceEur={balance}
              error={stake.ok ? undefined : stake.error}
              disabled={launch.busy}
            />
          ) : (
            <p className="num flex flex-wrap items-baseline gap-x-3 text-ink">
              <span>
                Mise : <strong className="font-semibold">{stake.ok ? formatEur(stake.stakeEur) : text}</strong>
              </span>
              <TextButton onClick={() => setEditing(true)} disabled={launch.busy}>
                Changer la mise
              </TextButton>
            </p>
          )}
          {choosing ? (
            <OpponentChoice
              value={opponent}
              onChange={(value) => {
                choose(value);
                launch.clearFailure();
              }}
              disabled={launch.busy}
            />
          ) : (
            <div>
              <p className="flex flex-wrap items-baseline gap-x-3 text-ink">
                <span>
                  Adversaire : <strong className="font-semibold">{opponent === "none" ? "aucun, tu joues seul" : `le ${botName(opponent)}`}</strong>
                </span>
                <TextButton onClick={() => setChoosing(true)} disabled={launch.busy}>
                  Changer d'adversaire
                </TextButton>
              </p>
              {opponent === "none" ? null : (
                <p className="mt-0.5 max-w-[68ch] text-xs text-ink-2">
                  {OPPONENT_DESCRIPTIONS[opponent]} Il joue la même période que toi, avec la même mise : sa courbe s'affiche à côté de la tienne.
                </p>
              )}
            </div>
          )}
          <LaunchFailure text={launch.failure} />
          <div className="flex flex-wrap items-center gap-3">
            <Button type="submit" busy={launch.busy}>
              {/* While it works the button already shows its spinner: one mark, not two. */}
              {launch.busy ? null : <Play {...ICON} />}
              {launch.busy ? "Tirage de la période…" : "Lancer une partie rapide"}
            </Button>
            {launch.busy ? (
              <p role="status" className="max-w-[44ch] text-xs text-ink-2">
                Le serveur tire la période et rassemble ses cours : cela peut prendre quelques secondes.
              </p>
            ) : (
              <p className="max-w-[44ch] text-xs text-ink-2">La mise est prélevée sur ton porte-monnaie et te revient à la fin, avec ton résultat.</p>
            )}
          </div>
        </form>
      )}
    </section>
  );
}
