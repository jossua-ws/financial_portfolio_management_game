/**
 * Top bar of a game: which challenge and which day, the clock, the value of the portfolio and the
 * cash, and the two ways out (ending the game, or stopping and erasing it). It is always in view,
 * so the clock is always at hand: it heads a screen that does not scroll, or sticks to the top of a
 * page that does (a narrow or a very low window).
 *
 * Three rows on a phone (challenge and exits, clock, figures), two from 640px, one from 1280px.
 * On a phone the first row scrolls away with the page; the clock, the figures, the price of the
 * asset on screen and the date stay. Whatever the width, the two clock buttons carry their name, and a line
 * under the clock says why the game is not running when it paused itself or lost its connection.
 */
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { Link } from "react-router";
import { Flag, House, LogOut, Pause, Play, StepForward, Trash2, WifiOff } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { usePaths } from "../../lib/env.tsx";
import { formatDay, formatEur, formatPct, tieSeparators } from "../../lib/format.ts";
import { showSection } from "../../lib/scroll.ts";
import { daysPlayed } from "../../lib/sessionView.ts";
import { SPEEDS, selectInstrument, setSpeed, stepOneDay, togglePlay, useGame } from "../../stores/game.ts";
import { Button, Delta, ICON, cx } from "../ui.tsx";
import { FEED_ID } from "./layout.ts";

const CLOCK_BUTTON =
  "inline-flex h-11 min-w-11 items-center justify-center gap-1.5 border-l border-line px-2.5 text-sm text-ink-2 " +
  "transition-colors duration-150 ease-out first:border-l-0 enabled:hover:bg-raised enabled:hover:text-ink " +
  "focus-visible:focus-ring-inset disabled:cursor-not-allowed disabled:opacity-55 desk:h-[34px] desk:min-w-9";

export function GameBar({
  view,
  onFinish,
  onDiscard,
  quoteLine,
  demo,
}: {
  view: SessionView;
  onFinish: () => void;
  /** "Arrêter et effacer": a different action from ending the game. In a demonstration: leaving it. */
  onDiscard: () => void;
  /** On a phone, where the chart scrolls away: the price of the asset on screen and the date, kept under the clock. */
  quoteLine: ReactNode;
  /**
   * A demonstration: the books are the bot's, the two exits are "Quitter" and "Terminer la
   * démonstration", and the line under the clock says why the clock stopped (a decision to read).
   */
  demo?: { notice: ReactNode; leaving: boolean };
}) {
  const paths = usePaths();
  const playing = useGame((state) => state.playing);
  const autoPaused = useGame((state) => state.autoPaused);
  const pauseReason = useGame((state) => state.pauseReason);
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
  const dayTextShort = played === 0 ? `${view.totalDays} jours à jouer` : `Jour ${played} sur ${view.totalDays}`;

  // On a phone the first row (title, exits) scrolls away and the rest sticks. The row is measured
  // because a long title takes two lines there instead of being cut.
  const firstRowRef = useRef<HTMLDivElement | null>(null);
  const [firstRowHeight, setFirstRowHeight] = useState(44);
  useEffect(() => {
    const row = firstRowRef.current;
    if (!row) return;
    const measure = (): void => setFirstRowHeight(Math.round(row.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(row);
    return () => observer.disconnect();
  }, []);

  // Whether the full title holds on one line of the room the bar gives it: the title is written once
  // out of sight, on a single line, and its width is compared with that room whenever either changes.
  const titleBoxRef = useRef<HTMLDivElement | null>(null);
  const titleProbeRef = useRef<HTMLSpanElement | null>(null);
  const [titleFits, setTitleFits] = useState(true);
  useLayoutEffect(() => {
    const box = titleBoxRef.current;
    const probe = titleProbeRef.current;
    if (!box || !probe) return;
    const measure = (): void => setTitleFits(probe.offsetWidth <= box.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    observer.observe(probe);
    return () => observer.disconnect();
  }, [view.title]);

  return (
    <header
      // What leaves the screen on a phone: the first row, the padding above it and the gap under it (1rem together).
      style={{ "--bar-first-row": `${firstRowHeight}px` } as CSSProperties}
      className="sticky top-[calc(-1*var(--bar-first-row)-1rem)] z-20 flex flex-none flex-col gap-2 border-b border-line bg-card px-3 py-2 sm:top-0 sm:rounded-t-card sm:px-4 sm:py-3 short:py-2 xl:flex-row xl:flex-wrap xl:items-center xl:gap-x-6"
    >
      {/* Under 1280px each wrapper is a row; above, they dissolve and the bar is a single row. */}
      <div ref={firstRowRef} className="flex min-h-11 items-center gap-2 sm:gap-3 xl:contents">
        <div className="flex min-w-0 flex-1 items-center gap-2 xl:order-1">
          <Link
            to={paths.home()}
            aria-label={demo ? "Retour à l'accueil" : "Retour à l'accueil (la partie reste en cours)"}
            title="Retour à l'accueil"
            className="inline-flex h-11 w-11 flex-none items-center justify-center rounded-control text-ink-2 transition-colors duration-150 ease-out hover:bg-raised hover:text-ink desk:h-9 desk:w-9"
          >
            <House {...ICON} size={18} />
          </Link>
          <div ref={titleBoxRef} className="min-w-0 flex-1">
            {/* Never cut short. The title of a free or a quick game carries its dates: where it would
                take a second line, the title without the dates is shown instead (the current date is
                on the line under it). Assistive technology always reads the full one. */}
            <h1 className="relative text-sm leading-tight font-semibold text-ink">
              <span aria-hidden="true" className="pointer-events-none invisible absolute left-0 top-0 block h-0 w-0 overflow-hidden">
                <span ref={titleProbeRef} className="inline-block whitespace-nowrap">
                  {tieSeparators(view.title)}
                </span>
              </span>
              {titleFits || view.shortTitle === view.title ? (
                tieSeparators(view.title)
              ) : (
                <>
                  <span aria-hidden="true">{view.shortTitle}</span>
                  <span className="sr-only">{view.title}</span>
                </>
              )}
            </h1>
            {/* On a phone this row is narrow and scrolls away: it keeps the count, and the date goes to the line that stays. */}
            <p className="num mt-0.5 text-xs text-ink-2 sm:hidden">{dayTextShort}</p>
            <p className="num mt-0.5 hidden text-xs text-ink-2 sm:block">
              {tieSeparators(dayText)}
              {/* The date stays in one piece: a line break falls before it, never inside it. */}
              {today !== undefined ? ` · ${formatDay(today, "weekday").replaceAll(" ", " ")}` : null}
            </p>
          </div>
        </div>

        <div className="flex flex-none justify-end gap-1 sm:gap-2 xl:order-5">
          {demo ? (
            <>
              <Button
                variant="quiet"
                size="compact"
                onClick={onDiscard}
                busy={demo.leaving}
                aria-label="Quitter la démonstration"
                title="Quitter la démonstration : rien n'est enregistré"
              >
                {demo.leaving ? null : <LogOut {...ICON} />}
                {/* On a phone the title needs the room: the exit keeps its icon, and its name in its label. */}
                <span className="hidden sm:inline">Quitter</span>
              </Button>
              {active ? (
                <Button
                  variant="secondary"
                  size="compact"
                  onClick={onFinish}
                  disabled={!synced || demo.leaving}
                  busy={finishing}
                  aria-label="Terminer la démonstration ici et voir le bilan du bot"
                  title="Terminer la démonstration ici : elle ne pourra pas être reprise"
                >
                  {finishing ? null : <Flag {...ICON} />}
                  {/* The same words as in a game, for the same act: it ends, and cannot be taken up again.
                      Between 1280 and 1536px the bar is a single row and keeps one word, as a game does. */}
                  <span className="sm:hidden xl:inline 2xl:hidden">Terminer</span>
                  <span className="hidden sm:inline xl:hidden 2xl:inline">Terminer la démonstration</span>
                </Button>
              ) : null}
            </>
          ) : active ? (
            <>
              <Button
                variant="quiet"
                size="compact"
                onClick={onDiscard}
                disabled={finishing}
                aria-label="Arrêter et effacer la partie"
                title="Arrêter et effacer la partie : ta mise t'est rendue"
              >
                <Trash2 {...ICON} />
                {/* Between 1280 and 1536px the bar is a single row and the title needs the room (it carries
                    the dates of the game): the two exits keep one word each, their full name in their label. */}
                <span className="hidden sm:inline xl:hidden 2xl:inline">Arrêter et effacer</span>
                <span className="hidden xl:inline 2xl:hidden">Effacer</span>
              </Button>
              <Button variant="secondary" size="compact" onClick={onFinish} disabled={!synced} busy={finishing} aria-label="Terminer la partie" title="Terminer la partie">
                {finishing ? null : <Flag {...ICON} />}
                <span className="sm:hidden xl:inline 2xl:hidden">Terminer</span>
                <span className="hidden sm:inline xl:hidden 2xl:inline">Terminer la partie</span>
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 xl:contents">
        <div
          role="group"
          aria-label={demo ? "Horloge de la démonstration" : "Horloge de la partie"}
          className="flex w-full overflow-hidden rounded-control border border-line sm:inline-flex sm:w-auto sm:flex-none xl:order-2"
        >
          <button
            type="button"
            className={cx(CLOCK_BUTTON, "flex-1 sm:flex-none", playing ? "bg-raised font-semibold text-ink" : null)}
            onClick={togglePlay}
            disabled={!canAct}
            title={playing ? "Mettre en pause" : "Faire défiler les jours tout seuls"}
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
        <dl className="num m-0 flex min-w-0 flex-wrap items-baseline gap-x-4 gap-y-0.5 text-xs sm:justify-end sm:gap-x-6 xl:order-4">
          <div className="flex items-baseline gap-x-1.5 sm:block">
            <dt className="text-ink-2">{demo ? "Portefeuille du bot" : "Portefeuille"}</dt>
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

      <div className="num flex flex-wrap items-baseline gap-x-2 text-xs text-ink-2 sm:hidden">{quoteLine}</div>

      {active && !synced ? (
        <p role="status" className="flex items-center gap-1.5 text-xs text-ink-2 xl:order-6 xl:basis-full">
          <WifiOff {...ICON} className="flex-none" />
          Reconnexion…
        </p>
      ) : active && demo && demo.notice !== null ? (
        <div role="status" className="flex items-start gap-1.5 text-xs text-ink xl:order-6 xl:basis-full">
          <Pause {...ICON} className="mt-px flex-none text-ink-2" />
          <span className="min-w-0">{demo.notice}</span>
        </div>
      ) : active && autoPaused ? (
        // The line names what happened, and the account of it is one click away: it sits further down the right column.
        <div role="status" className="flex items-start gap-1.5 text-xs text-ink xl:order-6 xl:basis-full">
          <Pause {...ICON} className="mt-px flex-none text-ink-2" />
          <p className="min-w-0">
            Partie en pause : {pauseReason?.text ?? "un de tes ordres vient de s'exécuter"}.{" "}
            <button
              type="button"
              onClick={() => {
                if (pauseReason) selectInstrument(pauseReason.instrumentId);
                showSection(FEED_ID);
              }}
              className="-my-3.5 inline-flex min-h-11 items-center rounded-sm text-accent-soft underline desk:my-0 desk:min-h-0"
            >
              Lire ce qui s'est passé
            </button>
            , puis relance avec « Lecture » ou « Jour suivant ».
          </p>
        </div>
      ) : null}
    </header>
  );
}
