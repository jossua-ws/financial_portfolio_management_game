/**
 * The left part of the game screen, shared by a game and a demonstration: the asset tabs, the
 * candles of the asset on screen and the curve of the portfolio.
 *
 * With two columns and a window tall enough (the `pin` variant) this part never scrolls: it has
 * exactly the height left under the bar, and everything in it fits by construction. The tabs are one
 * row of a fixed height, the curve asks for a share of the window and gives some back down to its
 * minimum, and the candles take everything else, never less than 7rem. The thresholds of `pin` (see
 * styles/app.css) are the heights under which those minimums no longer fit: there the page scrolls
 * as a whole instead.
 */
import type { ReactNode } from "react";
import type { Fill, Order } from "@portfolio-game/engine";
import type { InstrumentView, SessionView } from "@portfolio-game/protocol";
import { formatNumber, formatPct, formatPrice } from "../../lib/format.ts";
import { ADJUSTED_PRICES_NOTE, ASSET_CLASS_LABELS, hasAdjustedPrices } from "../../lib/labels.ts";
import { fxToday, quoteOf } from "../../lib/sessionView.ts";
import { CandleChart } from "../CandleChart.tsx";
import { EquityChart, EquityLegend } from "../EquityChart.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { Delta, cx } from "../ui.tsx";
import { ASSET_PANEL_ID, AssetTabs, ClosedTag, tabId } from "./AssetTabs.tsx";

export function MarketPane({
  view,
  instrument,
  onSelect,
  fills,
  orders,
  equityTitle,
  equitySeries,
  equityLead,
  equityEmptyHint,
  equityNote,
}: {
  view: SessionView;
  /** The asset on screen. */
  instrument: InstrumentView;
  onSelect: (instrumentId: string) => void;
  /** Executions and pending orders of the asset on screen: the markers and the level lines of the candles. */
  fills: readonly Fill[];
  orders: readonly Order[];
  equityTitle: string;
  equitySeries: readonly EquitySeries[];
  /** One sentence beside the title of the curve (who is ahead). With it the curve is the match itself and gets more room. */
  equityLead?: ReactNode;
  equityEmptyHint: string;
  equityNote?: string;
}) {
  const quote = quoteOf(view, instrument.id);
  const currency = instrument.quoteCcy;
  const versus = equitySeries.length > 1;
  // equityByDay[0] is the day before the first playable day.
  const equityLabels = view.days.slice(Math.max(0, view.startIndex - 1));

  return (
    <div data-pane="market" className="min-w-0 p-3 sm:p-4 pin:flex pin:min-h-0 pin:flex-col pin:overflow-hidden pin:py-3">
      <AssetTabs view={view} selectedId={instrument.id} onSelect={onSelect} />

      {/* No `min-h-0` here nor on the candle chart: this panel never gets smaller than its texts and
          the smallest readable candles. When the window is low, the curve of the portfolio below
          gives its room first, down to its own minimum. */}
      <div id={ASSET_PANEL_ID} role="tabpanel" aria-labelledby={tabId(instrument.id)} className="mt-4 pin:flex pin:flex-1 pin:flex-col short:mt-2">
        {/* In a low window the selected tab already says the name, the price and the change: the candles take this line's room. */}
        <div className="mb-3 flex flex-none flex-wrap items-baseline gap-x-3 gap-y-1 short:hidden">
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
            {/* Why an old price can look far too low; the help of the chart says it in full. */}
            {hasAdjustedPrices(instrument.assetClass) ? ` · ${ADJUSTED_PRICES_NOTE}` : null}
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

      {/* Alone, the curve asks for about a fifth of the window; against a bot it is the match itself, two
          lines to tell apart, and asks for close to a third. Either gives room back to the candles, down to
          a minimum that still holds its title and 96px of plot. */}
      <section
        aria-labelledby="titre-valeur"
        className={cx(
          "mt-5 pin:mt-4 pin:flex pin:shrink pin:grow-0 pin:flex-col short:mt-2",
          // Under 1280px who is ahead takes a line of its own: the minimum grows by that line.
          versus ? "pin:h-[clamp(10rem,30dvh,17rem)] pin:min-h-[9rem] xl:pin:min-h-[7.5rem]" : "pin:h-[clamp(7.5rem,22dvh,13.5rem)] pin:min-h-[7.5rem]",
        )}
      >
        {/* The title and which line is whose on one line; who is ahead joins them from 1280px, where
            there is room, and sits on its own line under them below that. */}
        <div className="mb-2 flex flex-none flex-wrap items-baseline gap-x-4 gap-y-1 short:mb-1">
          <h2 id="titre-valeur" className="text-sm font-semibold text-ink">
            {equityTitle}
          </h2>
          {equityLead !== undefined ? <p className="num order-last w-full min-w-0 text-ink xl:order-none xl:w-auto">{equityLead}</p> : null}
          {versus ? <EquityLegend series={equitySeries} className="ml-auto" /> : null}
        </div>
        <EquityChart
          series={equitySeries}
          labels={equityLabels}
          baseline={view.stakeEur}
          fill
          legend={false}
          emptyHint={equityEmptyHint}
          {...(equityNote !== undefined ? { note: equityNote } : {})}
        />
      </section>
    </div>
  );
}
