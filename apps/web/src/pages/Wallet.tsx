/**
 * Porte-monnaie: what is available, what is in play, what the player really gained (what the
 * account is worth minus what was put in), the top-up form, and every movement.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { CircleCheck, Lock, TriangleAlert } from "lucide-react";
import type { SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { Button, Delta, EmptyState, ErrorState, Field, ICON, Loading, Skeleton } from "../components/ui.tsx";
import { failureSentence, hasCode } from "../lib/api.ts";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { formatEur, formatEurWhole, formatPct, formatTimestamp, moneyProblemText, parseMoney, toInputText } from "../lib/format.ts";
import type { MoneyInput } from "../lib/format.ts";
import { WALLET_KIND_LABELS } from "../lib/labels.ts";

const SUGGESTED_TOPUPS_EUR = [1_000, 5_000, 10_000];
const MAX_TOPUP_EUR = 1_000_000;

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

/* ------------------------------------------------------------------------------------------- top-up */

function topUpError(parsed: MoneyInput): string | undefined {
  if (!parsed.ok) return parsed.problem === "empty" ? "Indique le montant à ajouter." : moneyProblemText(parsed.problem, "2500");
  if (parsed.value > MAX_TOPUP_EUR) return `Une recharge ne peut pas dépasser ${formatEurWhole(MAX_TOPUP_EUR)}.`;
  return undefined;
}

function TopUpForm({
  wallet,
  activeGame,
  onChange,
}: {
  wallet: WalletResponse;
  activeGame: SessionSummary | undefined;
  onChange: (wallet: WalletResponse) => void;
}) {
  const { api } = useEnv();
  const paths = usePaths();
  const reloadWallet = useWallet().reload;
  const formRef = useRef<HTMLFormElement | null>(null);
  const [text, setText] = useState("");
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<number | null>(null);

  const locked = !wallet.canTopUp;
  const parsed = parseMoney(text);
  const amount = parsed.ok ? parsed.value : null;
  const error = topUpError(parsed);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setShowError(true);
    setFailure(null);
    setDone(null);
    if (error !== undefined || amount === null) {
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    const amountEur = Math.round(amount * 100) / 100;
    setBusy(true);
    try {
      onChange(await api.topUp({ amountEur }));
      setDone(amountEur);
      setText("");
      setShowError(false);
    } catch (caught) {
      setFailure(caught);
      // A game was started elsewhere since this screen loaded: show the form as it really is.
      if (hasCode(caught, "game_active")) reloadWallet();
    } finally {
      setBusy(false);
    }
  };

  const failureText = failure !== null ? failureSentence(failure) : null;

  return (
    <section
      aria-labelledby="titre-recharge"
      className="min-w-0 self-start rounded-card border border-line bg-card p-4 sm:p-5 lg:sticky lg:top-6 lg:[grid-area:recharge]"
    >
      <h2 id="titre-recharge" className="text-heading text-ink">
        Recharger
      </h2>
      {locked ? (
        <div className="mt-3 flex gap-2 rounded-control bg-raised px-3 py-2.5 text-ink">
          <Lock {...ICON} className="mt-0.5 flex-none text-ink-2" />
          <p className="min-w-0">
            Recharge suspendue pendant une partie : la mise est fixée au départ, pour que le résultat reste comparable. Tu pourras
            recharger dès que ta partie sera terminée.{" "}
            {activeGame ? (
              <Link to={paths.game(activeGame.sessionId)} className="text-accent-soft">
                Reprendre la partie
              </Link>
            ) : null}
          </p>
        </div>
      ) : (
        <p className="mt-1 text-ink-2">Ajoute de l'argent fictif à ton porte-monnaie, autant de fois que tu veux.</p>
      )}

      <form ref={formRef} onSubmit={(event) => void onSubmit(event)} noValidate className="mt-4">
        <fieldset disabled={locked || busy} className="m-0 min-w-0 border-0 p-0">
          <legend className="sr-only">Montant de la recharge</legend>
          <div role="group" aria-label="Montants proposés" className="flex flex-wrap gap-2">
            {SUGGESTED_TOPUPS_EUR.map((value) => (
              <Button
                key={value}
                variant="secondary"
                size="compact"
                className="num font-medium"
                onClick={() => {
                  setText(toInputText(value));
                  setDone(null);
                }}
              >
                {formatEurWhole(value)}
              </Button>
            ))}
          </div>
          <Field
            className="mt-3"
            label="Autre montant"
            unit="€"
            placeholder="Ex. : 2500"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setFailure(null);
              setDone(null);
            }}
            onBlur={() => setShowError(text.trim() !== "")}
            error={showError && !locked ? error : undefined}
          />
          <Button type="submit" busy={busy} className="mt-4 w-full">
            {amount !== null && error === undefined ? `Recharger de ${formatEur(amount)}` : "Recharger"}
          </Button>
        </fieldset>
      </form>

      <div aria-live="polite">
        {done !== null ? (
          <p className="mt-3 flex gap-2 text-ink">
            <CircleCheck {...ICON} className="mt-0.5 flex-none" />
            <span>
              {formatEur(done)} ajoutés. Ton solde est maintenant de {formatEur(wallet.balanceEur)}.
            </span>
          </p>
        ) : null}
      </div>
      {failureText ? (
        <p role="alert" className="mt-3 flex gap-2 text-ink">
          <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
          <span>{failureText}</span>
        </p>
      ) : null}
    </section>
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
  return (
    <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
      {wallet.entries.map((entry, index) => {
        const game = entry.sessionId !== undefined ? games.find((candidate) => candidate.sessionId === entry.sessionId) : undefined;
        return (
          <li key={`${entry.at}-${entry.kind}-${index}`} className="flex items-baseline justify-between gap-4 border-t border-line px-4 py-3 first:border-t-0">
            <div className="min-w-0">
              <p className="font-medium text-ink">
                {WALLET_KIND_LABELS[entry.kind]}
                {game ? <span className="font-normal text-ink-2"> · {game.title}</span> : null}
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
