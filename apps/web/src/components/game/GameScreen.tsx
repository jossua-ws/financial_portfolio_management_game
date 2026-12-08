/**
 * The game screen, laid out as in the validated mock: one framed surface, the chart on the left
 * (about two thirds), the order ticket and the portfolio on the right, a single column under 640px
 * with the chart first.
 */
import { useMemo, useState } from "react";
import { TriangleAlert, X } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { formatNumber, formatPct, formatPrice } from "../../lib/format.ts";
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

export function GameScreen({ view }: { view: SessionView }) {
  const selectedId = useGame((state) => state.selectedId);
  const problem = useGame((state) => state.problem);
  const finishing = useGame((state) => state.finishing);
  const reachedEnd = useGame((state) => state.reachedEnd);
  const resultPath = usePaths().result(view.sessionId);
  const [confirming, setConfirming] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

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

  return (
    <div className="border-line bg-card shadow-float sm:rounded-card sm:border">
      <GameBar view={view} onFinish={openConfirm} />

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

      {/* Reading order, and the single column of a phone: chart, ticket, portfolio, history. From 640px the
          history moves under the chart, so that the two columns end at about the same height. */}
      <div
        className={
          "grid grid-cols-1 sm:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)] sm:grid-rows-[auto_auto_1fr] " +
          "sm:[grid-template-areas:'chart_ticket'_'chart_side'_'history_side'] xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)]"
        }
      >
        <div className="min-w-0 p-3 sm:p-4 sm:[grid-area:chart]">
          <AssetTabs view={view} selectedId={instrument.id} onSelect={selectInstrument} />

          <div id={ASSET_PANEL_ID} role="tabpanel" aria-labelledby={tabId(instrument.id)} className="mt-4">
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

            <CandleChart instrument={instrument} days={view.days} bars={view.bars[instrument.id] ?? []} fills={fills} orders={orders} />
          </div>

          <section aria-labelledby="titre-valeur" className="mt-6">
            <h2 id="titre-valeur" className="mb-2 text-sm font-semibold text-ink">
              Valeur du portefeuille
            </h2>
            <EquityChart
              series={equitySeries}
              labels={equityLabels}
              baseline={view.stakeEur}
              emptyHint="La courbe se dessine à partir du premier jour joué. Passe au jour suivant pour commencer."
            />
          </section>
        </div>

        <div className="min-w-0 border-t border-line p-3 sm:border-l sm:border-t-0 sm:p-4 sm:[grid-area:ticket]">
          <OrderTicket key={instrument.id} view={view} instrument={instrument} openToday={quote?.openToday ?? false} />
        </div>

        <div className="flex min-w-0 flex-col gap-6 px-3 pb-3 pt-3 sm:border-l sm:border-line sm:px-4 sm:pb-4 sm:pt-2 sm:[grid-area:side]">
          <Feed view={view} />
          <Portfolio view={view} />
          <OpenOrders view={view} />
        </div>

        <section aria-labelledby="titre-historique" className="min-w-0 border-t border-line p-3 sm:p-4 sm:[grid-area:history]">
          <h2 id="titre-historique" className="text-sm font-semibold text-ink">
            Tes ordres exécutés
          </h2>
          <div className="max-w-[640px]">
            <FillsList
              fills={view.fills}
              context={view}
              headingId="titre-historique"
              limit={HISTORY_LIMIT}
              emptyText="Chaque achat ou vente exécuté s'ajoute ici, avec son prix et ses frais."
            />
          </div>
        </section>
      </div>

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
