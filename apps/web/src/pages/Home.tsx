/**
 * Accueil: the hub. The wallet at a glance, the game in progress if there is one, the periods to
 * replay (each opens its stake step in place), and the last finished games.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useNavigate, useSearchParams } from "react-router";
import { ArrowRight, CalendarDays, Play, TriangleAlert, Wallet } from "lucide-react";
import type { ScenarioPresetView, SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { Button, ButtonLink, Delta, EmptyState, ErrorState, Field, ICON, Loading, Skeleton } from "../components/ui.tsx";
import { failureSentence, hasCode } from "../lib/api.ts";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import type { Resource } from "../lib/env.tsx";
import { formatDay, formatEur, formatEurWhole, formatPct, formatTimestamp, moneyProblemText, parseMoney, toInputText } from "../lib/format.ts";
import type { MoneyInput } from "../lib/format.ts";

const MIN_STAKE_EUR = 100;
const DEFAULT_STAKE_EUR = 10_000;
const SUGGESTED_STAKES_EUR = [1_000, 5_000, 10_000];
const RECENT_GAMES = 5;

export function HomePage() {
  useTitle("");
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();
  const [searchParams, setSearchParams] = useSearchParams();

  const loadPresets = useCallback(() => api.getPresets(), [api]);
  const loadSessions = useCallback(() => api.getSessions(), [api]);
  const presets = useResource(loadPresets);
  const sessions = useResource(loadSessions);

  // The wallet lives above the routes: refresh it when coming back from a game.
  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  const requested = searchParams.get("jouer");
  const [openPresetId, setOpenPresetId] = useState<string | null>(requested);
  useEffect(() => {
    if (requested !== null) setOpenPresetId(requested);
  }, [requested]);
  const closeStake = (): void => {
    setOpenPresetId(null);
    if (requested !== null) setSearchParams({}, { replace: true });
  };

  const everythingFailed =
    wallet.resource.status === "error" && presets.resource.status === "error" && sessions.resource.status === "error";
  const retryAll = (): void => {
    wallet.reload();
    presets.reload();
    sessions.reload();
  };

  const activeGames = sessions.resource.status === "ready" ? sessions.resource.data.sessions.filter((game) => game.status === "active") : [];
  // The server allows one game at a time: while one is in progress, resuming it is the only way to play.
  const gameInProgress = activeGames.length > 0;

  return (
    <div className="flex flex-col gap-10">
      <div>
        <h1 className="text-title text-ink">Rejoue une vraie période de bourse</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Tu mises de l'argent fictif, puis tu achètes et tu vends au fil de vrais cours, rejoués jour après jour. À la fin, ta mise te
          revient avec ton gain ou ta perte.
        </p>
      </div>

      {everythingFailed ? (
        <ErrorState error={wallet.resource.error} onRetry={retryAll} />
      ) : (
        <>
          <WalletSummary resource={wallet.resource} onRetry={wallet.reload} />

          {activeGames.length > 0 ? (
            <section aria-labelledby="titre-en-cours">
              <h2 id="titre-en-cours" className="text-heading text-ink">
                {activeGames.length > 1 ? "Tes parties en cours" : "Ta partie en cours"}
              </h2>
              <ul className="m-0 mt-3 flex list-none flex-col gap-3 p-0">
                {activeGames.map((game) => (
                  <li key={game.sessionId} className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-card border border-line bg-card p-4">
                    <div className="min-w-0">
                      <p className="font-semibold text-ink">{game.title}</p>
                      <p className="num text-ink-2">
                        {game.daysPlayed === 0 ? `Pas encore commencée, ${game.totalDays} jours à jouer` : `Jour ${game.daysPlayed} sur ${game.totalDays}`}
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
                      <p className="num flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold text-ink">{formatEur(game.equityEur)}</span>
                        <Delta value={game.returnPct} digits={1} className="text-xs">
                          {formatPct(game.returnPct)}
                        </Delta>
                      </p>
                      <ButtonLink to={paths.game(game.sessionId)}>
                        <Play {...ICON} />
                        Reprendre la partie
                      </ButtonLink>
                    </div>
                  </li>
                ))}
              </ul>
            </section>
          ) : null}

          <section aria-labelledby="titre-periodes">
            <h2 id="titre-periodes" className="text-heading text-ink">
              {gameInProgress ? "Les périodes à rejouer" : "Choisis une période"}
            </h2>
            {gameInProgress ? (
              <p className="mt-1 max-w-[68ch] text-ink-2">Une seule partie à la fois : termine ta partie en cours pour en lancer une autre.</p>
            ) : null}
            <PresetList
              resource={presets.resource}
              onRetry={presets.reload}
              wallet={wallet.resource.status === "ready" ? wallet.resource.data : null}
              openPresetId={gameInProgress ? null : openPresetId}
              onOpen={setOpenPresetId}
              onClose={closeStake}
              onConflict={() => {
                closeStake();
                sessions.reload();
              }}
              playable={!gameInProgress}
            />
          </section>

          <section aria-labelledby="titre-recentes">
            <h2 id="titre-recentes" className="text-heading text-ink">
              Tes dernières parties
            </h2>
            <RecentGames resource={sessions.resource} onRetry={sessions.reload} />
          </section>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------------------------------- wallet */

function WalletSummary({ resource, onRetry }: { resource: Resource<WalletResponse>; onRetry: () => void }) {
  const paths = usePaths();
  if (resource.status === "error") {
    return <ErrorState error={resource.error} title="Ton porte-monnaie n'a pas pu être chargé" onRetry={onRetry} />;
  }
  return (
    <section aria-labelledby="titre-porte-monnaie" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3 rounded-card border border-line bg-card p-4">
      <h2 id="titre-porte-monnaie" className="flex items-center gap-2 font-semibold text-ink">
        <Wallet {...ICON} size={18} className="text-accent-soft" />
        Ton porte-monnaie
      </h2>
      {resource.status === "loading" ? (
        <Loading label="Chargement du porte-monnaie">
          <Skeleton className="h-5 w-56" />
        </Loading>
      ) : (
        <dl className="num m-0 flex flex-wrap gap-x-8 gap-y-2">
          <div>
            <dt className="text-xs text-ink-2">Disponible</dt>
            <dd className="m-0 font-semibold text-ink">{formatEur(resource.data.balanceEur)}</dd>
          </div>
          <div>
            <dt className="text-xs text-ink-2">En jeu</dt>
            <dd className="m-0 font-semibold text-ink">{formatEur(resource.data.committedEur)}</dd>
          </div>
        </dl>
      )}
      <Link to={paths.wallet()} className="inline-flex min-h-11 items-center gap-1 text-accent-soft desk:min-h-0">
        Voir et recharger
        <ArrowRight {...ICON} />
      </Link>
    </section>
  );
}

/* ------------------------------------------------------------------------------------------ presets */

function PresetList({
  resource,
  onRetry,
  wallet,
  openPresetId,
  onOpen,
  onClose,
  onConflict,
  playable,
}: {
  resource: Resource<{ presets: ScenarioPresetView[] }>;
  onRetry: () => void;
  wallet: WalletResponse | null;
  openPresetId: string | null;
  onOpen: (presetId: string) => void;
  onClose: () => void;
  /** The server refused a new game because one is already in progress. */
  onConflict: () => void;
  /** False while a game is in progress: the periods are then listed without their "Jouer" action. */
  playable: boolean;
}) {
  if (resource.status === "loading") {
    return (
      <Loading label="Chargement des périodes">
        <div className="mt-3 flex flex-col gap-3">
          <Skeleton className="h-24" />
          <Skeleton className="h-24" />
        </div>
      </Loading>
    );
  }
  if (resource.status === "error") {
    return <ErrorState className="mt-3" error={resource.error} title="Les périodes n'ont pas pu être chargées" onRetry={onRetry} />;
  }
  if (resource.data.presets.length === 0) {
    return (
      <div className="mt-3">
        <EmptyState title="Aucune période n'est disponible pour l'instant.">
          Les cours historiques ne sont peut-être pas encore préchargés sur cet ordinateur.
        </EmptyState>
      </div>
    );
  }
  return (
    <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
      {resource.data.presets.map((preset) => (
        <PresetRow
          key={preset.id}
          preset={preset}
          wallet={wallet}
          open={preset.id === openPresetId}
          onOpen={() => onOpen(preset.id)}
          onClose={onClose}
          onConflict={onConflict}
          playable={playable}
        />
      ))}
    </ul>
  );
}

function PresetRow({
  preset,
  wallet,
  open,
  onOpen,
  onClose,
  onConflict,
  playable,
}: {
  preset: ScenarioPresetView;
  wallet: WalletResponse | null;
  open: boolean;
  onOpen: () => void;
  onClose: () => void;
  onConflict: () => void;
  playable: boolean;
}) {
  const playRef = useRef<HTMLButtonElement | null>(null);
  const wasOpen = useRef(open);
  // Closing the stake step gives the focus back to the button that opened it.
  useEffect(() => {
    if (wasOpen.current && !open) playRef.current?.focus();
    wasOpen.current = open;
  }, [open]);
  return (
    <li className="border-t border-line p-4 first:border-t-0">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="min-w-0 flex-1 basis-72">
          <h3 className="text-sm font-semibold text-ink">{preset.title}</h3>
          <p className="mt-0.5 max-w-[68ch] text-ink-2">{preset.description}</p>
          <p className="num mt-2 flex items-center gap-1.5 text-xs text-ink-2">
            <CalendarDays {...ICON} size={14} className="flex-none" />
            Du {formatDay(preset.start, "medium")} au {formatDay(preset.end, "medium")}
          </p>
          <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0" aria-label="Actifs de cette période">
            {preset.instruments.map((instrument) => (
              <li key={instrument.id} className="inline-flex h-6 items-center rounded-full bg-raised px-2.5 text-xs text-ink">
                {instrument.name}
              </li>
            ))}
          </ul>
        </div>
        {open || !playable ? null : (
          <Button ref={playRef} onClick={onOpen} aria-label={`Jouer : ${preset.title}`}>
            <Play {...ICON} />
            Jouer
          </Button>
        )}
      </div>
      {open ? <StakeStep preset={preset} wallet={wallet} onClose={onClose} onConflict={onConflict} /> : null}
    </li>
  );
}

/* -------------------------------------------------------------------------------------------- stake */

function stakeError(parsed: MoneyInput, wallet: WalletResponse | null): string | undefined {
  if (!parsed.ok) return parsed.problem === "empty" ? "Indique ta mise en euros." : moneyProblemText(parsed.problem, "5000");
  const amount = parsed.value;
  if (amount < MIN_STAKE_EUR) return `La mise minimale est de ${formatEurWhole(MIN_STAKE_EUR)}.`;
  if (wallet && amount > wallet.balanceEur) {
    return `Tu n'as que ${formatEur(wallet.balanceEur)} dans ton porte-monnaie. Baisse ta mise, ou recharge-le d'abord.`;
  }
  return undefined;
}

function StakeStep({
  preset,
  wallet,
  onClose,
  onConflict,
}: {
  preset: ScenarioPresetView;
  wallet: WalletResponse | null;
  onClose: () => void;
  onConflict: () => void;
}) {
  const { api } = useEnv();
  const paths = usePaths();
  const navigate = useNavigate();
  const walletHandle = useWallet();
  const formRef = useRef<HTMLFormElement | null>(null);
  const balance = wallet?.balanceEur ?? null;
  const [text, setText] = useState(() => toInputText(Math.min(DEFAULT_STAKE_EUR, balance ?? DEFAULT_STAKE_EUR)));
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);

  // Opening the step moves the focus to the amount, and brings the step into view.
  useEffect(() => {
    const input = formRef.current?.querySelector<HTMLInputElement>("input");
    input?.focus({ preventScroll: true });
    input?.select();
    formRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const parsed = parseMoney(text);
  const amount = parsed.ok ? parsed.value : null;
  const error = stakeError(parsed, wallet);
  const tooPoor = balance !== null && balance < MIN_STAKE_EUR;
  const suggestions = SUGGESTED_STAKES_EUR.filter((value) => balance === null || value <= balance);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setShowError(true);
    setFailure(null);
    if (error !== undefined || amount === null) {
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    setBusy(true);
    try {
      const created = await api.createSession({ presetId: preset.id, stakeEur: Math.round(amount * 100) / 100 });
      walletHandle.reload();
      await navigate(paths.game(created.sessionId));
    } catch (caught) {
      setFailure(caught);
      setBusy(false);
      // The balance on screen was stale, or a game started elsewhere: show the truth next to the refusal.
      if (hasCode(caught, "insufficient_balance")) walletHandle.reload();
      if (hasCode(caught, "session_already_active")) onConflict();
    }
  };

  if (tooPoor) {
    return (
      <div className="mt-4 border-t border-line pt-4">
        <p className="text-ink">
          Ton porte-monnaie contient {formatEur(balance)} : c'est moins que la mise minimale de {formatEurWhole(MIN_STAKE_EUR)}.
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <ButtonLink to={paths.wallet()}>Recharger mon porte-monnaie</ButtonLink>
          <Button variant="secondary" onClick={onClose}>
            Annuler
          </Button>
        </div>
      </div>
    );
  }

  const failureText = failure !== null ? failureSentence(failure) : null;

  return (
    <form ref={formRef} onSubmit={(event) => void onSubmit(event)} noValidate className="mt-4 border-t border-line pt-4" aria-label={`Mise pour ${preset.title}`}>
      <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
        <Field
          className="w-full sm:w-60"
          label="Ta mise"
          unit="€"
          value={text}
          onChange={(event) => {
            setText(event.target.value);
            setFailure(null);
          }}
          onBlur={() => setShowError(true)}
          error={showError ? error : undefined}
          hint={balance !== null ? `Entre ${formatEurWhole(MIN_STAKE_EUR)} et ${formatEur(balance)}` : `Au moins ${formatEurWhole(MIN_STAKE_EUR)}`}
        />
        <div role="group" aria-label="Montants proposés" className="flex flex-wrap gap-2 sm:pt-[22px]">
          {suggestions.map((value) => (
            <Button key={value} variant="secondary" size="compact" onClick={() => setText(toInputText(value))} className="num font-medium">
              {formatEurWhole(value)}
            </Button>
          ))}
          {balance !== null && !suggestions.includes(balance) ? (
            <Button variant="secondary" size="compact" onClick={() => setText(toInputText(balance))} className="num font-medium">
              Tout : {formatEur(balance)}
            </Button>
          ) : null}
        </div>
      </div>
      <p className="mt-3 max-w-[68ch] text-xs text-ink-2">
        La mise est prélevée sur ton porte-monnaie et te revient à la fin de la partie, augmentée de ton gain ou diminuée de ta perte.
      </p>
      {failureText ? (
        <p role="alert" className="mt-3 flex gap-2 text-ink">
          <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
          <span>{failureText}</span>
        </p>
      ) : null}
      <div className="mt-4 flex flex-wrap gap-2">
        <Button type="submit" busy={busy}>
          {amount !== null && error === undefined ? `Lancer la partie avec ${formatEur(amount)}` : "Lancer la partie"}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={busy}>
          Annuler
        </Button>
      </div>
    </form>
  );
}

/* ------------------------------------------------------------------------------------- recent games */

function RecentGames({ resource, onRetry }: { resource: Resource<{ sessions: SessionSummary[] }>; onRetry: () => void }) {
  const paths = usePaths();
  if (resource.status === "loading") {
    return (
      <Loading label="Chargement de tes parties">
        <div className="mt-3 flex flex-col gap-2">
          <Skeleton className="h-12" />
          <Skeleton className="h-12" />
        </div>
      </Loading>
    );
  }
  if (resource.status === "error") {
    return <ErrorState className="mt-3" error={resource.error} title="Tes parties n'ont pas pu être chargées" onRetry={onRetry} />;
  }
  const finished = resource.data.sessions
    .filter((game) => game.status === "finished")
    .sort((a, b) => (b.finishedAt ?? b.createdAt).localeCompare(a.finishedAt ?? a.createdAt))
    .slice(0, RECENT_GAMES);
  if (finished.length === 0) {
    return (
      <div className="mt-2">
        <EmptyState title="Tu n'as pas encore terminé de partie.">
          Le résultat de chaque partie terminée apparaîtra ici : ce que tu as misé, ce que tu as récupéré.
        </EmptyState>
      </div>
    );
  }
  return (
    <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
      {finished.map((game) => (
        <li key={game.sessionId} className="border-t border-line first:border-t-0">
          <Link
            to={paths.result(game.sessionId)}
            className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 px-4 py-3 text-ink no-underline transition-colors duration-150 ease-out hover:bg-raised"
          >
            <span className="min-w-0">
              <span className="block font-medium">{game.title}</span>
              <span className="num block text-xs text-ink-2">
                {game.finishedAt ? `Terminée le ${formatTimestamp(game.finishedAt)}` : "Terminée"} · mise {formatEur(game.stakeEur)}
              </span>
            </span>
            <span className="num flex items-baseline gap-x-3">
              <span className="font-semibold">{formatEur(game.equityEur)}</span>
              <Delta value={game.returnPct} digits={1} className="text-xs">
                {formatPct(game.returnPct)}
              </Delta>
              <span className="sr-only">Voir le résultat</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
