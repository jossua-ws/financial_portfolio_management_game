/**
 * Top bar of a game: which challenge and which day, the clock, the value of the portfolio and the
 * cash, and the way out. It stays in view while the page scrolls, so the clock is always at hand.
 *
 * Three rows on a phone (challenge and exit, clock, figures), two from 640px, one from 1024px.
 * Whatever the width, the two clock buttons carry their name, and a line under the clock says why
 * the game is not running when it paused itself or lost its connection.
 */
import { Link } from "react-router";
import { Flag, House, Pause, Play, StepForward, WifiOff } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { usePaths } from "../../lib/env.tsx";
import { formatDay, formatEur, formatPct } from "../../lib/format.ts";
import { daysPlayed } from "../../lib/sessionView.ts";
import { SPEEDS, setSpeed, stepOneDay, togglePlay, useGame } from "../../stores/game.ts";
import { Button, Delta, ICON, cx } from "../ui.tsx";

const CLOCK_BUTTON =
  "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 border-l border-line px-2.5 text-sm text-ink-2 " +
  "transition-colors duration-150 ease-out first:border-l-0 enabled:hover:bg-raised enabled:hover:text-ink " +
  "focus-visible:focus-ring-inset disabled:cursor-not-allowed disabled:opacity-55 desk:h-[34px] desk:min-w-9";

export function GameBar({ view, onFinish }: { view: SessionView; onFinish: () => void }) {
  const paths = usePaths();
  const playing = useGame((state) => state.playing);
  const autoPaused = useGame((state) => state.autoPaused);
  const speed = useGame((state) => state.speed);
  const synced = useGame((state) => state.synced);
  const advancing = useGame((state) => state.advancing);
  const finishing = useGame((state) => state.finishing);

  const played = daysPlayed(view);
  const today = view.days[view.day];
  const active = view.status === "active";
  const canAct = active && synced && !finishing;
  const returnPct = view.stakeEur > 0 ? (view.account.equityEur / view.stakeEur - 1) * 100 : 0;
  const dayText = played === 0 ? `Avant le premier jour · ${view.totalDays} jours à jouer` : `Jour ${played} sur ${view.totalDays}`;
  // On a phone the line must also hold the date: the shortest wording that still says both.
  const dayTextShort = played === 0 ? `${view.totalDays} jours à jouer` : `Jour ${played}/${view.totalDays}`;

  return (
    <header className="sticky top-0 z-20 flex flex-col gap-2 border-b border-line bg-card px-3 py-2 sm:rounded-t-card sm:px-4 sm:py-3 lg:flex-row lg:flex-wrap lg:items-center lg:gap-x-6">
      {/* Under 1024px each wrapper is a row; above, they dissolve and the bar is a single row. */}
      <div className="flex items-center gap-3 lg:contents">
        <div className="flex min-w-0 flex-1 items-center gap-2 lg:order-1">
          <Link
            to={paths.home()}
            aria-label="Retour à l'accueil (la partie reste en cours)"
            title="Retour à l'accueil"
            className="inline-flex h-11 w-11 flex-none items-center justify-center rounded-control text-ink-2 transition-colors duration-150 ease-out hover:bg-raised hover:text-ink desk:h-9 desk:w-9"
          >
            <House {...ICON} size={18} />
          </Link>
          <div className="min-w-0">
            <h1 className="truncate text-sm font-semibold text-ink">{view.title}</h1>
            <p className="num truncate text-xs text-ink-2">
              <span className="sm:hidden">{dayTextShort}</span>
              <span className="hidden sm:inline">{dayText}</span>
              {today !== undefined ? (
                <>
                  {" · "}
                  {/* The weekday matters (markets close at the weekend); the year gives way first on a phone. */}
                  <span className="sm:hidden">{formatDay(today, "weekdayShort")}</span>
                  <span className="hidden sm:inline">{formatDay(today, "weekday")}</span>
                </>
              ) : null}
            </p>
          </div>
        </div>

        <div className="flex flex-none justify-end lg:order-5">
          {active ? (
            <Button variant="secondary" size="compact" onClick={onFinish} disabled={!synced} busy={finishing} aria-label="Terminer la partie">
              <Flag {...ICON} />
              <span className="sm:hidden">Terminer</span>
              <span className="hidden sm:inline">Terminer la partie</span>
            </Button>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 lg:contents">
        <div role="group" aria-label="Horloge de la partie" className="flex w-full overflow-hidden rounded-control border border-line sm:inline-flex sm:w-auto sm:flex-none lg:order-2">
          <button
            type="button"
            className={cx(CLOCK_BUTTON, "flex-1 sm:flex-none", playing ? "bg-raised font-semibold text-ink" : null)}
            onClick={togglePlay}
            disabled={!canAct}
            title={playing ? "Mettre la partie en pause" : "Faire défiler les jours tout seuls"}
          >
            {playing ? <Pause {...ICON} /> : <Play {...ICON} />}
            {playing ? "Pause" : "Lecture"}
          </button>
          <button
            type="button"
            className={cx(CLOCK_BUTTON, "flex-1 sm:flex-none")}
            onClick={stepOneDay}
            disabled={!canAct || advancing}
            aria-label="Jour suivant"
            title="Passer au jour suivant"
          >
            <StepForward {...ICON} />
            {/* The one control a beginner must find: it always carries its name, shortened on a phone. */}
            <span className="sm:hidden">Suivant</span>
            <span className="hidden sm:inline">Jour suivant</span>
          </button>
          {SPEEDS.map((option) => (
            <button
              key={option}
              type="button"
              className={cx(CLOCK_BUTTON, "num", option === speed ? "bg-raised font-semibold text-ink" : null)}
              onClick={() => setSpeed(option)}
              aria-pressed={option === speed}
              aria-label={`Vitesse ×${option}`}
              title={`Vitesse ×${option}`}
            >
              ×{option}
            </button>
          ))}
        </div>

        {/* One line on a phone (the labels beside their values), two columns with the label above from 640px. */}
        <dl className="num m-0 flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs sm:justify-end sm:gap-x-6 lg:order-4">
          <div className="flex items-baseline gap-x-1.5 sm:block">
            <dt className="text-ink-2">Portefeuille</dt>
            <dd className="m-0 flex items-baseline gap-x-1.5">
              <span className="font-semibold text-ink sm:text-sm">{formatEur(view.account.equityEur)}</span>
              <Delta value={returnPct} digits={1} className="text-xs">
                {formatPct(returnPct)}
              </Delta>
            </dd>
          </div>
          <div className="flex items-baseline gap-x-1.5 sm:block">
            <dt className="text-ink-2">Liquidités</dt>
            <dd className="m-0 font-semibold text-ink sm:text-sm">{formatEur(view.account.cashEur)}</dd>
          </div>
        </dl>
      </div>

      {active && !synced ? (
        <p role="status" className="flex items-center gap-1.5 text-xs text-ink-2 lg:order-6 lg:basis-full">
          <WifiOff {...ICON} className="flex-none" />
          Reconnexion…
        </p>
      ) : active && autoPaused ? (
        <p role="status" className="flex items-start gap-1.5 text-xs text-ink lg:order-6 lg:basis-full">
          <Pause {...ICON} className="mt-px flex-none text-ink-2" />
          <span>
            Partie en pause : un de tes ordres vient de s'exécuter. Lis ce qui s'est passé, puis relance avec « Lecture » ou « Jour suivant ».
          </span>
        </p>
      ) : null}
    </header>
  );
}
