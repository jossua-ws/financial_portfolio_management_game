/**
 * The game screen, laid out as in the validated mock: one framed surface, the chart on the left
 * (about two thirds), the order ticket and the portfolio on the right, a single column under 640px
 * with the chart first. With two columns the left part never scrolls and the right column scrolls
 * on its own, so the charts stay in view whatever the player is doing.
 */
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import type { GamesLocationState } from "../../pages/Games.tsx";
import { DiscardDialog } from "../DiscardDialog.tsx";
import { TriangleAlert, X } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { formatDay, formatPct, formatPrice } from "../../lib/format.ts";
import { opponentLabel } from "../../lib/labels.ts";
import { raceSentence } from "../../lib/opponent.ts";
import { daysPlayed, instrumentOf, quoteOf } from "../../lib/sessionView.ts";
import { dismissProblem, finishGame, pause, selectInstrument, useGame } from "../../stores/game.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { FillsList } from "../FillsList.tsx";
import { usePaths } from "../../lib/env.tsx";
import { ButtonLink, Delta, ICON } from "../ui.tsx";
import { Feed } from "./Feed.tsx";
import { GameBar } from "./GameBar.tsx";
import { GAME_FRAME, GAME_GRID, GAME_SIDE } from "./layout.ts";
import { MarketPane } from "./MarketPane.tsx";
import { OpenOrders } from "./OpenOrders.tsx";
import { OrderTicket } from "./OrderTicket.tsx";
import { Portfolio } from "./Portfolio.tsx";

const HISTORY_LIMIT = 8;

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

  const instrument = (selectedId !== null ? instrumentOf(view, selectedId) : undefined) ?? view.instruments[0];
  const instrumentId = instrument?.id ?? "";
  const quote = instrument ? quoteOf(view, instrument.id) : null;

  const fills = useMemo(() => view.fills.filter((fill) => fill.instrumentId === instrumentId), [view.fills, instrumentId]);
  const orders = useMemo(
    () => view.account.openOrders.filter((order) => order.instrumentId === instrumentId),
    [view.account.openOrders, instrumentId],
  );
  // Against a bot, its curve is drawn beside the player's: its value at the close of each day already played, nothing else.
  const opponent = view.kind !== "demo" && view.bot !== null && view.opponentEquityByDay !== null ? { profile: view.bot.profile, values: view.opponentEquityByDay } : null;
  const equitySeries = useMemo<EquitySeries[]>(() => {
    const series: EquitySeries[] = [{ id: "player", name: "Toi", values: view.equityByDay }];
    if (view.kind !== "demo" && view.bot !== null && view.opponentEquityByDay !== null) {
      series.push({ id: "bot", name: opponentLabel(view.bot.profile), shortName: "Bot", values: view.opponentEquityByDay });
    }
    return series;
  }, [view.equityByDay, view.opponentEquityByDay, view.bot, view.kind]);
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
    // With two columns and a window tall enough (the `pin` variant), the frame fills the height the
    // page gives it and nothing in it grows past that: the bar and the messages keep their height,
    // the grid under them takes the rest.
    <div className={GAME_FRAME}>
      <GameBar
        view={view}
        onFinish={openConfirm}
        onDiscard={() => {
          pause();
          setDiscarding(true);
        }}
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
        <div role="status" className="flex flex-none flex-wrap items-center justify-between gap-x-6 gap-y-3 border-b border-line bg-raised px-4 py-3 short:py-2">
          <div className="min-w-0">
            <p className="font-semibold text-ink">La période est terminée : tu as joué les {view.totalDays} jours.</p>
            {/* In a low window the charts need this paragraph's room; the result page says the same. */}
            <p className="max-w-[68ch] text-ink-2 short:hidden">
              Ton portefeuille a été évalué au dernier cours et sa valeur est revenue dans ton porte-monnaie. Regarde une dernière fois
              tes graphiques, puis passe au résultat.
            </p>
          </div>
          {/* The result takes the place of the game in the history: "back" from it must not land on a
              finished game, which would send the player straight to the result again. */}
          <ButtonLink to={resultPath} replace>
            Voir mon résultat
          </ButtonLink>
        </div>
      ) : null}

      {problem ? (
        <div role="alert" className="flex flex-none items-start gap-2 border-b border-line bg-raised px-4 py-2.5 text-ink">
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
          portfolio curve) never scrolls: it has exactly the height left under the bar, and never more
          (see MarketPane). The right column scrolls on its own, so every action stays reachable with
          the charts still in view. In a narrower or a lower window everything is one page that scrolls,
          and the bar keeps the price in view. */}
      <div className={GAME_GRID}>
        <MarketPane
          view={view}
          instrument={instrument}
          onSelect={selectInstrument}
          fills={fills}
          orders={orders}
          equityTitle="Valeur du portefeuille"
          equitySeries={equitySeries}
          {...(opponent
            ? { equityLead: raceSentence(opponent.profile, view.account.equityEur, opponent.values.at(-1) ?? view.stakeEur, daysPlayed(view)) }
            : {})}
          equityEmptyHint={
            opponent
              ? "Les deux courbes se dessinent à partir du premier jour joué. Passe au jour suivant pour commencer."
              : "La courbe se dessine à partir du premier jour joué. Passe au jour suivant pour commencer."
          }
        />

        <div className={GAME_SIDE}>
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
