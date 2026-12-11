/**
 * Jouer: more choice than the home page. The proposed periods, each with its stake step, and a game
 * on a date of the player's choice: start date, duration, one to six assets, stake.
 */
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link, useSearchParams } from "react-router";
import { CalendarDays, Play } from "lucide-react";
import type { ScenarioPresetView, SessionSummary, UniverseResponse, WalletResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { LaunchFailure, OpponentChoice, StakeField, useLaunch, useOpponentChoice } from "../components/play/launch.tsx";
import { Button, ButtonLink, EmptyState, ErrorState, Hint, ICON, Loading, Segmented, Skeleton, cx } from "../components/ui.tsx";
import { AGAINST_PARAM, againstProfile, useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { formatDay, formatEur, formatEurWhole, tieSeparators, toMoneyInputText } from "../lib/format.ts";
import { botName } from "../lib/labels.ts";
import { FAMILIES, GAME_MONTHS, MAX_INSTRUMENTS, MIN_STAKE_EUR, checkCustomGame, checkStake, defaultStake, isPlayable } from "../lib/newGame.ts";
import type { GameMonths } from "../lib/newGame.ts";

export function PlayPage() {
  useTitle("Jouer");
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();
  const [searchParams, setSearchParams] = useSearchParams();

  const loadPresets = useCallback(() => api.getPresets(), [api]);
  const loadSessions = useCallback(() => api.getSessions(), [api]);
  const loadUniverse = useCallback(() => api.getUniverse(), [api]);
  const presets = useResource(loadPresets);
  const sessions = useResource(loadSessions);
  const universe = useResource(loadUniverse);

  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  // Coming from a demonstration: the bot just watched is the opponent proposed in every form below.
  const against = againstProfile(searchParams.get(AGAINST_PARAM));
  const requested = searchParams.get("jouer");
  const [openPresetId, setOpenPresetId] = useState<string | null>(requested);
  useEffect(() => {
    if (requested !== null) setOpenPresetId(requested);
  }, [requested]);
  const closeStake = (): void => {
    setOpenPresetId(null);
    if (requested !== null) setSearchParams({}, { replace: true });
  };

  const activeGame: SessionSummary | undefined =
    sessions.resource.status === "ready" ? sessions.resource.data.sessions.find((game) => game.status === "active") : undefined;
  const walletData = wallet.resource.status === "ready" ? wallet.resource.data : null;
  const onConflict = (): void => {
    closeStake();
    sessions.reload();
  };

  return (
    <div className="flex flex-col gap-10">
      <div>
        <h1 className="text-title text-ink">Jouer</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Rejoue une période proposée, ou compose ta partie : la date de départ, la durée et les actifs que tu veux suivre.
        </p>
        {against !== null ? (
          <p className="mt-2 max-w-[68ch] text-ink">
            Tu viens de regarder le {botName(against)} : il est déjà choisi comme adversaire ci-dessous. Tu peux en changer au moment de miser.
          </p>
        ) : (
          <p className="mt-2 max-w-[68ch] text-ink-2">
            Pas encore prêt à miser ?{" "}
            <Link to={paths.demos()} className="text-accent-soft">
              Regarde d'abord le bot jouer
            </Link>{" "}
            : une démonstration commentée, sans mise.
          </p>
        )}
      </div>

      {activeGame ? (
        <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-card border border-line bg-card p-4">
          <p className="min-w-0 max-w-[60ch] text-ink">
            Une seule partie à la fois : « {tieSeparators(activeGame.title)} » est en cours. Reprends-la, ou termine-la pour en lancer une autre.
          </p>
          <div className="flex flex-wrap gap-2">
            <ButtonLink to={paths.game(activeGame.sessionId)}>
              <Play {...ICON} />
              Reprendre la partie
            </ButtonLink>
            <ButtonLink to={paths.games()} variant="secondary">
              Mes parties
            </ButtonLink>
          </div>
        </div>
      ) : null}

      <section aria-labelledby="titre-periodes">
        <h2 id="titre-periodes" className="text-heading text-ink">
          Périodes proposées
        </h2>
        {presets.resource.status === "loading" ? (
          <Loading label="Chargement des périodes">
            <div className="mt-3 flex flex-col gap-3">
              <Skeleton className="h-24" />
              <Skeleton className="h-24" />
            </div>
          </Loading>
        ) : presets.resource.status === "error" ? (
          <ErrorState className="mt-3" error={presets.resource.error} title="Les périodes n'ont pas pu être chargées" onRetry={presets.reload} />
        ) : presets.resource.data.presets.length === 0 ? (
          <div className="mt-3">
            <EmptyState title="Aucune période n'est proposée pour l'instant.">Tu peux composer ta partie juste en dessous.</EmptyState>
          </div>
        ) : (
          <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
            {presets.resource.data.presets.map((preset) => (
              <PresetRow
                key={preset.id}
                preset={preset}
                wallet={walletData}
                open={!activeGame && preset.id === openPresetId}
                onOpen={() => setOpenPresetId(preset.id)}
                onClose={closeStake}
                onConflict={onConflict}
                playable={!activeGame}
              />
            ))}
          </ul>
        )}
      </section>

      <section aria-labelledby="titre-partie-libre">
        {/* "Partie libre" is the name the server gives these games in their title: one name per thing. */}
        <h2 id="titre-partie-libre" className="text-heading text-ink">
          Partie libre
        </h2>
        <p className="mt-1 max-w-[68ch] text-ink-2">Choisis toi-même quand la partie commence, combien de temps elle dure et quels actifs tu suis.</p>
        {universe.resource.status === "loading" ? (
          <Loading label="Chargement des actifs">
            <Skeleton className="mt-3 h-72" />
          </Loading>
        ) : universe.resource.status === "error" ? (
          <ErrorState className="mt-3" error={universe.resource.error} title="La liste des actifs n'a pas pu être chargée" onRetry={universe.reload} />
        ) : (
          <CustomGame universe={universe.resource.data} wallet={walletData} blocked={activeGame !== undefined} onConflict={onConflict} />
        )}
      </section>
    </div>
  );
}

/* ------------------------------------------------------------------------------------------ presets */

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
  /** False while a game is in progress: the periods are then listed without their "Jouer" action. */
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
          <AssetChips names={preset.instruments.map((instrument) => instrument.name)} />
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

export function AssetChips({ names }: { names: readonly string[] }) {
  return (
    <ul className="m-0 mt-2 flex list-none flex-wrap gap-1.5 p-0" aria-label="Actifs">
      {names.map((name) => (
        <li key={name} className="inline-flex h-6 items-center rounded-full bg-raised px-2.5 text-xs text-ink">
          {name}
        </li>
      ))}
    </ul>
  );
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
  const paths = usePaths();
  const formRef = useRef<HTMLFormElement | null>(null);
  const balance = wallet?.balanceEur ?? null;
  // Until the player types an amount, the one proposed follows the balance (the wallet may load after the form).
  const [typed, setText] = useState<string | null>(null);
  const text = typed ?? toMoneyInputText(defaultStake(balance));
  const [showError, setShowError] = useState(false);
  const launch = useLaunch(onConflict);
  const { opponent, choose } = useOpponentChoice();

  // Opening the step moves the focus to the amount, and brings the step into view.
  useEffect(() => {
    const input = formRef.current?.querySelector<HTMLInputElement>("input");
    input?.focus({ preventScroll: true });
    input?.select();
    formRef.current?.scrollIntoView({ block: "nearest" });
  }, []);

  const stake = checkStake(text, balance);

  if (balance !== null && balance < MIN_STAKE_EUR) {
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

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setShowError(true);
    if (!stake.ok) {
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    void launch.start({ kind: "preset", presetId: preset.id, stakeEur: stake.stakeEur, opponent });
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="mt-4 flex flex-col gap-3 border-t border-line pt-4" aria-label={`Mise et adversaire pour ${preset.title}`}>
      <StakeField
        value={text}
        onChange={(value) => {
          setText(value);
          launch.clearFailure();
        }}
        balanceEur={balance}
        error={showError && !stake.ok ? stake.error : undefined}
        disabled={launch.busy}
      />
      <p className="max-w-[68ch] text-xs text-ink-2">
        La mise est prélevée sur ton porte-monnaie et te revient à la fin de la partie, augmentée de ton gain ou diminuée de ta perte.
      </p>
      <OpponentChoice
        value={opponent}
        onChange={(value) => {
          choose(value);
          launch.clearFailure();
        }}
        disabled={launch.busy}
      />
      <LaunchFailure text={launch.failure} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" busy={launch.busy}>
          {stake.ok ? `Lancer la partie avec ${formatEur(stake.stakeEur)}` : "Lancer la partie"}
        </Button>
        <Button variant="secondary" onClick={onClose} disabled={launch.busy}>
          Annuler
        </Button>
      </div>
    </form>
  );
}

/* -------------------------------------------------------------------------------------- custom game */

const MONTH_OPTIONS = GAME_MONTHS.map((months) => ({ value: String(months), label: `${months} mois` }));

function CustomGame({
  universe,
  wallet,
  blocked,
  onConflict,
}: {
  universe: UniverseResponse;
  wallet: WalletResponse | null;
  /** A game is already in progress: the form can be filled but not sent. */
  blocked: boolean;
  onConflict: () => void;
}) {
  const balance = wallet?.balanceEur ?? null;
  const paths = usePaths();
  const dateId = useId();
  const formRef = useRef<HTMLFormElement | null>(null);
  const [start, setStart] = useState("");
  const [months, setMonths] = useState<GameMonths>(6);
  const [chosen, setChosen] = useState<readonly string[]>([]);
  // Until the player types an amount, the one proposed follows the balance (the wallet may load after the form).
  const [typedStake, setStake] = useState<string | null>(null);
  const stake = typedStake ?? toMoneyInputText(defaultStake(balance));
  const [submitted, setSubmitted] = useState(false);
  const launch = useLaunch(onConflict);
  const { opponent, choose } = useOpponentChoice();

  const check = checkCustomGame({ start, months, instrumentIds: chosen, stake, opponent }, universe, balance);
  const full = chosen.length >= MAX_INSTRUMENTS;
  const dateValid = check.errors.start === undefined;

  const toggle = (id: string): void => {
    setChosen((current) => (current.includes(id) ? current.filter((other) => other !== id) : [...current, id]));
    launch.clearFailure();
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    setSubmitted(true);
    if (!check.body) {
      requestAnimationFrame(() => formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"] input')?.focus());
      return;
    }
    void launch.start(check.body);
  };

  return (
    <form ref={formRef} onSubmit={onSubmit} noValidate className="mt-3 flex flex-col gap-6 rounded-card border border-line bg-card p-4 sm:p-5" aria-labelledby="titre-partie-libre">
      <div className="flex flex-wrap items-start gap-x-8 gap-y-4">
        <div className="min-w-0">
          <label htmlFor={dateId} className="mb-1 block text-xs text-ink-2">
            Date de début
          </label>
          <input
            id={dateId}
            type="date"
            value={start}
            min={check.minStart}
            max={check.maxStart}
            onChange={(event) => {
              setStart(event.target.value);
              launch.clearFailure();
            }}
            aria-invalid={submitted && !dateValid ? true : undefined}
            aria-describedby={`${dateId}-aide`}
            disabled={launch.busy}
            className={cx(
              "num h-11 w-full min-w-44 rounded-control border bg-page px-2.5 text-base text-ink desk:h-[38px] desk:text-sm",
              submitted && !dateValid ? "border-down" : "border-line hover:border-ink-2",
            )}
          />
          <p id={`${dateId}-aide`} className="mt-1 max-w-[44ch] text-xs text-ink-2">
            {submitted && check.errors.start !== undefined
              ? check.errors.start
              : `Entre le ${formatDay(check.minStart, "medium")} et le ${formatDay(check.maxStart, "medium")} pour une partie ${months === 1 ? "d'un mois" : `de ${months} mois`}.`}
          </p>
        </div>
        <Segmented
          legend="Durée"
          options={MONTH_OPTIONS}
          value={String(months)}
          onChange={(value) => setMonths(Number(value) as GameMonths)}
          disabled={launch.busy}
          className="w-full sm:w-80"
        />
      </div>

      <p className="num flex items-center gap-2 text-ink" aria-live="polite">
        <CalendarDays {...ICON} className="flex-none text-ink-2" />
        {check.end !== null ? (
          <span>
            Ta partie ira <strong className="font-semibold">du {formatDay(start, "medium")} au {formatDay(check.end, "medium")}</strong>.
          </span>
        ) : (
          <span className="text-ink-2">Choisis une date de début pour voir la période de ta partie.</span>
        )}
      </p>

      <fieldset className="m-0 min-w-0 border-0 p-0" data-invalid={submitted && check.errors.instruments !== undefined ? "true" : undefined} disabled={launch.busy}>
        <legend className="p-0 text-sm font-semibold text-ink">
          Tes actifs <span className="num font-normal text-ink-2">({chosen.length} sur {MAX_INSTRUMENTS} au maximum)</span>
        </legend>
        <p className="mt-0.5 text-xs text-ink-2">
          {dateValid
            ? "Un actif grisé n'était pas encore coté, ou pas depuis assez longtemps, à la date choisie."
            : "Choisis d'abord la date : elle décide des actifs qui peuvent être joués."}
        </p>
        <div className="mt-3 grid grid-cols-1 gap-x-8 gap-y-5 md:grid-cols-3">
          {FAMILIES.map((family) => (
            <div key={family.assetClass} role="group" aria-label={family.label}>
              <p className="mb-1 text-xs font-semibold text-ink-2">{family.label}</p>
              {/* Under 768px the families are stacked: two assets per row keep the list of 25 to a reasonable length. */}
              <ul className="m-0 grid list-none grid-cols-2 gap-x-4 p-0 md:block">
                {universe.instruments
                  .filter((instrument) => instrument.assetClass === family.assetClass)
                  .map((instrument) => {
                    const checked = chosen.includes(instrument.id);
                    const available = !dateValid || isPlayable(instrument, start);
                    const disabled = !available || (full && !checked);
                    return (
                      <li key={instrument.id}>
                        <label className={cx("flex min-h-11 items-center gap-2.5 py-1 desk:min-h-8", disabled && !checked ? "cursor-not-allowed" : "cursor-pointer")}>
                          <input
                            type="checkbox"
                            className="h-4 w-4 flex-none"
                            checked={checked}
                            disabled={disabled && !checked}
                            onChange={() => toggle(instrument.id)}
                          />
                          <span className="min-w-0">
                            <span className={cx("block text-sm", available ? "text-ink" : "text-ink-2")}>{instrument.name}</span>
                            {available ? null : (
                              <span className="num block text-xs text-ink-2">Jouable à partir du {formatDay(instrument.playableFrom, "medium")}</span>
                            )}
                          </span>
                        </label>
                      </li>
                    );
                  })}
              </ul>
            </div>
          ))}
        </div>
        {submitted && check.errors.instruments !== undefined ? (
          <p role="alert" className="mt-2 text-xs text-ink">
            {check.errors.instruments}
          </p>
        ) : full ? (
          <p className="mt-2 text-xs text-ink-2">Tu as choisi {MAX_INSTRUMENTS} actifs, le maximum : décoche-en un pour en prendre un autre.</p>
        ) : null}
      </fieldset>

      <StakeField
        value={stake}
        onChange={(value) => {
          setStake(value);
          launch.clearFailure();
        }}
        balanceEur={balance}
        error={submitted ? check.errors.stake : undefined}
        disabled={launch.busy}
      />

      <OpponentChoice
        value={opponent}
        onChange={(value) => {
          choose(value);
          launch.clearFailure();
        }}
        disabled={launch.busy}
      />

      <Hint>
        Les cours qui ne sont pas encore sur cet ordinateur sont téléchargés au lancement : cela peut prendre quelques secondes et demande
        une connexion à Internet.
      </Hint>

      <LaunchFailure text={launch.failure} />
      {blocked ? (
        <p className="text-ink">
          Tu as déjà une partie en cours : termine-la ou efface-la depuis <Link to={paths.games()} className="text-accent-soft">Mes parties</Link> pour lancer celle-ci.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" busy={launch.busy} disabled={blocked}>
          {launch.busy ? "Préparation des cours…" : "Lancer la partie"}
        </Button>
        {launch.busy ? (
          <p role="status" className="text-xs text-ink-2">
            Le serveur rassemble les cours de ta période. Reste sur cette page : la partie s'ouvre toute seule.
          </p>
        ) : null}
      </div>
    </form>
  );
}
