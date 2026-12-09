/**
 * Porte-monnaie: what is available, what is in play, what the player really gained (what the
 * account is worth minus what was put in), the top-up form, and every movement.
 */
import { useCallback, useEffect } from "react";
import { Link } from "react-router";
import type { SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { TopUpForm } from "../components/TopUpForm.tsx";
import { Delta, EmptyState, ErrorState, Loading, Skeleton } from "../components/ui.tsx";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { formatEur, formatPct, formatTimestamp, tieSeparators } from "../lib/format.ts";
import { WALLET_KIND_LABELS } from "../lib/labels.ts";

export function WalletPage() {
  useTitle("Porte-monnaie");
  const { api } = useEnv();
  const wallet = useWallet();
  const loadSessions = useCallback(() => api.getSessions(), [api]);
  // Only used to name the games in the history and to link to the one in progress: its failure is not shown.
  const sessions = useResource(loadSessions);
  const games = sessions.resource.status === "ready" ? sessions.resource.data.sessions : [];

  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  return (
    <div className="flex flex-col gap-8">
      <h1 className="text-title text-ink">Porte-monnaie</h1>
      {wallet.resource.status === "loading" ? (
        <Loading label="Chargement du porte-monnaie">
          <div className="flex flex-col gap-4">
            <Skeleton className="h-28" />
            <Skeleton className="h-40" />
          </div>
        </Loading>
      ) : wallet.resource.status === "error" ? (
        <ErrorState error={wallet.resource.error} onRetry={wallet.reload} />
      ) : (
        <WalletContent wallet={wallet.resource.data} games={games} onChange={wallet.set} />
      )}
    </div>
  );
}

function WalletContent({
  wallet,
  games,
  onChange,
}: {
  wallet: WalletResponse;
  games: readonly SessionSummary[];
  onChange: (wallet: WalletResponse) => void;
}) {
  const paths = usePaths();
  // A stake in play is counted at what was staked until its game ends.
  const worth = wallet.balanceEur + wallet.committedEur;
  const gain = worth - wallet.depositedEur;
  const gainPct = wallet.depositedEur > 0 ? (gain / wallet.depositedEur) * 100 : 0;
  const activeGame = games.find((game) => game.status === "active");

  return (
    // Reading order, and the single column of a phone: balance, top-up, history. From 1024px the form sits beside them.
    <div
      className={
        "grid grid-cols-1 gap-8 lg:grid-cols-[minmax(0,1.5fr)_minmax(0,1fr)] lg:grid-rows-[auto_1fr] lg:gap-x-10 " +
        "lg:[grid-template-areas:'solde_recharge'_'mouvements_recharge']"
      }
    >
        <section aria-labelledby="titre-solde" className="min-w-0 rounded-card border border-line bg-card p-4 sm:p-5 lg:[grid-area:solde]">
          <h2 id="titre-solde" className="sr-only">
            Solde
          </h2>
          <dl className="m-0 flex flex-wrap gap-x-12 gap-y-4">
            <div>
              <dt className="text-xs text-ink-2">Solde disponible</dt>
              <dd className="m-0 text-title text-ink">{formatEur(wallet.balanceEur)}</dd>
            </div>
            <div>
              <dt className="text-xs text-ink-2">En jeu dans une partie</dt>
              <dd className="m-0 text-title text-ink">{formatEur(wallet.committedEur)}</dd>
              {activeGame ? (
                <Link to={paths.game(activeGame.sessionId)} className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
                  Reprendre « {activeGame.title} »
                </Link>
              ) : null}
            </div>
          </dl>

          <div className="mt-5 border-t border-line pt-4">
            <p className="max-w-[62ch] text-ink">
              Tu as versé <strong className="num font-semibold">{formatEur(wallet.depositedEur)}</strong>, ton compte vaut{" "}
              <strong className="num font-semibold">{formatEur(worth)}</strong>.
            </p>
            <p className="mt-1 flex flex-wrap items-baseline gap-x-2 text-ink">
              Ton résultat depuis le début :
              <Delta value={gain}>
                {formatEur(gain, { signed: true })} ({formatPct(gainPct)})
              </Delta>
            </p>
            <p className="mt-2 max-w-[62ch] text-xs text-ink-2">
              Recharger n'est pas gagner : ce qui compte, c'est l'écart entre ce que tu as versé (le cadeau de bienvenue et tes recharges)
              et ce que ton compte vaut.
              {wallet.committedEur > 0 ? " La mise d'une partie en cours est comptée à sa valeur de départ jusqu'à la fin de la partie." : ""}
            </p>
          </div>
        </section>

      <TopUpForm wallet={wallet} activeGame={activeGame} onChange={onChange} />

      <section aria-labelledby="titre-mouvements" className="min-w-0 lg:[grid-area:mouvements]">
        <h2 id="titre-mouvements" className="text-heading text-ink">
          Historique des mouvements
        </h2>
        <Movements wallet={wallet} games={games} />
      </section>
    </div>
  );
}

/* ---------------------------------------------------------------------------------------- movements */

function Movements({ wallet, games }: { wallet: WalletResponse; games: readonly SessionSummary[] }) {
  if (wallet.entries.length === 0) {
    return (
      <div className="mt-2">
        <EmptyState title="Aucun mouvement pour l'instant.">Tes recharges, tes mises et les retours de tes parties s'afficheront ici.</EmptyState>
      </div>
    );
  }
  // An erased game no longer exists, so its title cannot be shown: its stake line says at least that
  // it was erased afterwards, which pairs it with the line that gives the stake back.
  const erased = new Set(wallet.entries.filter((entry) => entry.kind === "refund").map((entry) => entry.sessionId));
  return (
    <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
      {wallet.entries.map((entry, index) => {
        const game = entry.sessionId !== undefined ? games.find((candidate) => candidate.sessionId === entry.sessionId) : undefined;
        const stakeOfErased = entry.kind === "stake" && entry.sessionId !== undefined && erased.has(entry.sessionId);
        return (
          <li key={`${entry.at}-${entry.kind}-${index}`} className="flex items-baseline justify-between gap-4 border-t border-line px-4 py-3 first:border-t-0">
            <div className="min-w-0">
              <p className="font-medium text-ink">
                {stakeOfErased ? "Mise d'une partie (effacée ensuite)" : WALLET_KIND_LABELS[entry.kind]}
                {game ? <span className="font-normal text-ink-2"> · {tieSeparators(game.title)}</span> : null}
              </p>
              <p className="num text-xs text-ink-2">{formatTimestamp(entry.at)}</p>
            </div>
            <p className="num flex-none font-semibold text-ink">{formatEur(entry.amountEur, { signed: true })}</p>
          </li>
        );
      })}
    </ul>
  );
}
