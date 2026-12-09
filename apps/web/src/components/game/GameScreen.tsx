/**
 * The game screen, laid out as in the validated mock: one framed surface, the chart on the left
 * (about two thirds), the order ticket and the portfolio on the right, a single column under 640px
 * with the chart first.
 */
import { useEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, ReactNode } from "react";
import { useNavigate } from "react-router";
import type { GamesLocationState } from "../../pages/Games.tsx";
import { DiscardDialog } from "../DiscardDialog.tsx";
import { TriangleAlert, X } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { formatDay, formatNumber, formatPct, formatPrice } from "../../lib/format.ts";
import { ASSET_CLASS_LABELS } from "../../lib/labels.ts";
import { fxToday, instrumentOf, quoteOf } from "../../lib/sessionView.ts";
import { dismissProblem, finishGame, pause, selectInstrument, useGame } from "../../stores/game.ts";
import { CandleChart } from "../CandleChart.tsx";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import { EquityChart } from "../EquityChart.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { FillsList } from "../FillsList.tsx";
import { usePaths } from "../../lib/env.tsx";
import { ButtonLink, Delta, ICON } from "../ui.tsx";
import { ASSET_PANEL_ID, AssetTabs, ClosedTag, tabId } from "./AssetTabs.tsx";
import { Feed } from "./Feed.tsx";
import { GameBar } from "./GameBar.tsx";
import { OpenOrders } from "./OpenOrders.tsx";
import { OrderTicket } from "./OrderTicket.tsx";
import { Portfolio } from "./Portfolio.tsx";

const HISTORY_LIMIT = 8;
/** The margin of the page under the frame, in pixels: the left part never reaches lower than that. */
const MIN_ROOM_AROUND = 16;

export function GameScreen({
  view,
  footnote,
}: {
  view: SessionView;
  /** The reminder that this is a game: from 640px it closes the right column instead of sitting under the frame. */
  footnote: ReactNode;
}) {
  const selectedId = useGame((state) => state.selectedId);
  const problem = useGame((state) => state.problem);
  const finishing = useGame((state) => state.finishing);
  const reachedEnd = useGame((state) => state.reachedEnd);
  const paths = usePaths();
  const navigate = useNavigate();
  const resultPath = paths.result(view.sessionId);
  const [confirming, setConfirming] = useState(false);
  const [discarding, setDiscarding] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  // Two measures place the left part: the height of the bar it sticks under, and what sits above
  // it before the page has scrolled (the margin of the page, a message under the bar). The second
  // is taken off its height, so that it fits the window at the top of the page as well as further down.
  const frameRef = useRef<HTMLDivElement | null>(null);
  const barRef = useRef<HTMLElement | null>(null);
  const gridRef = useRef<HTMLDivElement | null>(null);
  const [barHeight, setBarHeight] = useState(64);
  const [aboveHeight, setAboveHeight] = useState(MIN_ROOM_AROUND);
  useEffect(() => {
    const frame = frameRef.current;
    const bar = barRef.current;
    const grid = gridRef.current;
    if (!frame || !bar || !grid) return;
    const measure = (): void => {
      const height = Math.round(bar.getBoundingClientRect().height);
      const gridTop = Math.round(grid.getBoundingClientRect().top + window.scrollY);
      setBarHeight(height);
      setAboveHeight(Math.max(MIN_ROOM_AROUND, gridTop - height));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(bar);
    observer.observe(frame);
    window.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", measure);
    };
  }, []);

  const instrument = (selectedId !== null ? instrumentOf(view, selectedId) : undefined) ?? view.instruments[0];
  const instrumentId = instrument?.id ?? "";
  const quote = instrument ? quoteOf(view, instrument.id) : null;

  const fills = useMemo(() => view.fills.filter((fill) => fill.instrumentId === instrumentId), [view.fills, instrumentId]);
  const orders = useMemo(
    () => view.account.openOrders.filter((order) => order.instrumentId === instrumentId),
    [view.account.openOrders, instrumentId],
  );
  const equitySeries = useMemo<EquitySeries[]>(() => [{ id: "player", name: "Toi", values: view.equityByDay }], [view.equityByDay]);
  // equityByDay[0] is the day before the first playable day.
  const equityLabels = useMemo(() => view.days.slice(Math.max(0, view.startIndex - 1)), [view.days, view.startIndex]);

  const openConfirm = (): void => {
    pause();
    setFinishError(null);
    setConfirming(true);
  };
  const confirmFinish = async (): Promise<void> => {
    setFinishError(null);
    const outcome = await finishGame();
    if (outcome.ok) {
      setConfirming(false);
      return;
    }
    setFinishError(
      outcome.reason === "offline"
        ? "Connexion interrompue : la partie n'a pas pu être terminée. Réessaie dès qu'elle est rétablie."
        : "Le serveur n'a pas confirmé la fin de la partie. Réessaie dans un instant.",
    );
  };

  if (!instrument) {
    return <p className="p-6 text-ink-2">Cette partie ne contient aucun actif.</p>;
  }

  const currency = instrument.quoteCcy;
  const today = view.days[view.day];

  return (
    <div
      ref={frameRef}
      className="border-line bg-card shadow-float sm:rounded-card sm:border"
      style={{ "--game-bar-h": `${barHeight}px`, "--game-above": `${aboveHeight}px` } as CSSProperties}
    >
      <GameBar
        view={view}
        onFinish={openConfirm}
        onDiscard={() => {
          pause();
          setDiscarding(true);
        }}
        barRef={barRef}
        quoteLine={
          <>
            <span className="font-semibold text-ink">{instrument.name}</span>
            <span className="text-ink">{quote ? formatPrice(quote.price, currency) : "–"}</span>
            {quote && !quote.openToday ? (
              <span>marché fermé</span>
            ) : quote && quote.changePct !== null ? (
              <Delta value={quote.changePct} digits={1} className="text-xs">
                {formatPct(quote.changePct)}
              </Delta>
            ) : null}
            {/* The weekday matters (markets close at the weekend) and so does the year: the period can be any. */}
            {today !== undefined ? <span>· {formatDay(today, "weekday")}</span> : null}
          </>
        }
      />

      {reachedEnd && view.status === "finished" ? (
        <div role="status" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line bg-raised px-4 py-3">
          <div className="min-w-0">
            <p className="font-semibold text-ink">La période est terminée : tu as joué les {view.totalDays} jours.</p>
            <p className="max-w-[68ch] text-ink-2">
              Ton portefeuille a été évalué au dernier cours et sa valeur est revenue dans ton porte-monnaie. Regarde une dernière fois
              tes graphiques, puis passe au résultat.
            </p>
          </div>
          <ButtonLink to={resultPath}>Voir mon résultat</ButtonLink>
        </div>
      ) : null}

      {problem ? (
        <div role="alert" className="flex items-start gap-2 border-b border-line bg-raised px-4 py-2.5 text-ink">
          <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
          <p className="min-w-0 flex-1">{problem}</p>
          <button
            type="button"
            onClick={dismissProblem}
            aria-label="Fermer ce message"
            className="-my-2 inline-flex h-11 w-11 flex-none items-center justify-center rounded-control text-ink-2 hover:text-ink desk:my-0 desk:h-7 desk:w-7"
          >
            <X {...ICON} />
          </button>
        </div>
      ) : null}

      {/* With two columns and a window tall enough (the `pin` variant), the left part (the market and the
          portfolio curve) stays in view under the bar while the right column scrolls with the page. It
          takes exactly the height left under the bar. Both charts start from a minimum (160px of candles,
          96px of curve) and share the room above it, three parts for the candles and two for the curve;
          once the curve has reached its full 168px, the candles take the rest. Should the window be too
          short even for the minimums, the left part scrolls on its own rather than hide anything.
          On a phone everything is one column, and the bar keeps the price in view. */}
      <div ref={gridRef} className="grid grid-cols-1 sm:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)] xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]">
        <div
          className={
            "min-w-0 p-3 sm:p-4 pin:sticky pin:top-[var(--game-bar-h)] pin:flex pin:h-[calc(100dvh-var(--game-bar-h)-var(--game-above))] " +
            "pin:flex-col pin:self-start pin:overflow-y-auto pin:py-3"
          }
        >
          <AssetTabs view={view} selectedId={instrument.id} onSelect={selectInstrument} />

          <div id={ASSET_PANEL_ID} role="tabpanel" aria-labelledby={tabId(instrument.id)} className="mt-4 pin:flex pin:flex-[3_0_auto] pin:flex-col">
            <div className="mb-3 flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h2 className="text-sm font-semibold text-ink">{instrument.name}</h2>
              <span className="text-price text-ink">{quote ? formatPrice(quote.price, currency) : "–"}</span>
              {quote && quote.changePct !== null && quote.openToday ? (
                <Delta value={quote.changePct} digits={1}>
                  {formatPct(quote.changePct)}
                </Delta>
              ) : null}
              {quote && !quote.openToday ? <ClosedTag /> : null}
              <span className="num w-full text-xs text-ink-2 sm:ml-auto sm:w-auto">
                {ASSET_CLASS_LABELS[instrument.assetClass]}
                {currency === "USD" ? ` · cotée en dollars, 1 $ = ${formatNumber(fxToday(view, "USD"), { digits: 4 })} € aujourd'hui` : null}
                {quote && !quote.openToday ? " · marché fermé aujourd'hui, dernier cours connu" : null}
              </span>
            </div>

            <CandleChart
              instrument={instrument}
              days={view.days}
              bars={view.bars[instrument.id] ?? []}
              fills={fills}
              orders={orders}
              fill
              className="pin:flex pin:flex-1 pin:flex-col"
            />
          </div>

          {/* 9rem holds the title, 96px of curve and the note; 13.5rem holds the full 168px of curve. */}
          <section aria-labelledby="titre-valeur" className="mt-5 pin:mt-4 pin:flex pin:max-h-[13.5rem] pin:min-h-0 pin:flex-[2_0_9rem] pin:flex-col">
            <h2 id="titre-valeur" className="mb-2 flex-none text-sm font-semibold text-ink">
              Valeur du portefeuille
            </h2>
            <EquityChart
              series={equitySeries}
              labels={equityLabels}
              baseline={view.stakeEur}
              fill
              emptyHint="La courbe se dessine à partir du premier jour joué. Passe au jour suivant pour commencer."
            />
          </section>
        </div>

        <div className="flex min-w-0 flex-col gap-6 border-t border-line p-3 sm:border-l sm:border-t-0 sm:p-4">
          <OrderTicket key={instrument.id} view={view} instrument={instrument} openToday={quote?.openToday ?? false} />
          <Feed view={view} />
          <Portfolio view={view} />
          <OpenOrders view={view} />
          <section aria-labelledby="titre-historique">
            <h2 id="titre-historique" className="text-sm font-semibold text-ink">
              Tes ordres exécutés
            </h2>
            <FillsList
              fills={view.fills}
              context={view}
              headingId="titre-historique"
              limit={HISTORY_LIMIT}
              emptyText="Chaque achat ou vente exécuté s'ajoute ici, avec son prix et ses frais."
            />
          </section>
          <footer className="hidden border-t border-line pt-4 text-xs text-ink-2 sm:block">{footnote}</footer>
        </div>
      </div>

      <DiscardDialog
        open={discarding}
        sessionId={view.sessionId}
        stakeEur={view.stakeEur}
        onCancel={() => setDiscarding(false)}
        onDiscarded={(refundedEur) => {
          setDiscarding(false);
          const state: GamesLocationState = { refundedEur };
          void navigate(paths.games(), { replace: true, state });
        }}
      />

      <ConfirmDialog
        open={confirming}
        title="Terminer la partie maintenant ?"
        confirmLabel="Terminer la partie"
        cancelLabel="Continuer à jouer"
        busy={finishing}
        error={finishError}
        onConfirm={() => void confirmFinish()}
        onCancel={() => setConfirming(false)}
      >
        <p>Ton portefeuille est évalué au dernier cours connu et sa valeur revient dans ton porte-monnaie.</p>
        <p>Tes ordres en attente sont annulés. Une partie terminée ne peut pas être reprise.</p>
      </ConfirmDialog>
    </div>
  );
}
