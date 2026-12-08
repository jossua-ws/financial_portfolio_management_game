/**
 * History of executions, most recent first. Shared by the game screen and the result screen:
 * both the session view and the result carry the asset names and the days a fill refers to.
 */
import type { Fill } from "@portfolio-game/engine";
import type { InstrumentView } from "@portfolio-game/protocol";
import { formatDay, formatEur, formatPrice } from "../lib/format.ts";
import { fillKindLabel, saleResult, unitsLabel } from "../lib/labels.ts";
import { Delta, EmptyState } from "./ui.tsx";

export interface FillsContext {
  instruments: readonly InstrumentView[];
  /** The session's days (ISO dates), indexed like `fill.day`. */
  days: readonly string[];
  /** Index of the first playable day: turns a day index into "Jour N". */
  startIndex: number;
}

function whenLabel(fill: Fill, context: FillsContext): string {
  const number = fill.day - context.startIndex + 1;
  const iso = context.days[fill.day];
  return iso !== undefined ? `Jour ${number}, ${formatDay(iso, "short")}` : `Jour ${number}`;
}

export function FillsList({
  fills,
  context,
  headingId,
  emptyText,
  limit,
}: {
  fills: readonly Fill[];
  context: FillsContext;
  /** Id of the heading that names the list. */
  headingId: string;
  emptyText: string;
  /** Shows only the most recent executions when set. */
  limit?: number;
}) {
  if (fills.length === 0) return <EmptyState title="Aucun ordre exécuté.">{emptyText}</EmptyState>;

  const ordered = [...fills].reverse();
  const shown = limit !== undefined ? ordered.slice(0, limit) : ordered;

  return (
    <>
      <ol aria-labelledby={headingId} className="m-0 mt-1 list-none p-0">
        {shown.map((fill) => {
          const instrument = context.instruments.find((candidate) => candidate.id === fill.instrumentId);
          const currency = instrument?.quoteCcy ?? "EUR";
          const sale = saleResult(fill);
          return (
            <li key={fill.orderId} className="border-b border-line/55 py-2.5">
              <div className="flex items-baseline justify-between gap-3">
                <p className="min-w-0 font-medium text-ink">
                  {fillKindLabel(fill)} · {instrument?.name ?? fill.instrumentId}
                </p>
                {/* Worded, not signed: "−700 €" next to a purchase reads as a loss. */}
                <span className="num flex-none font-medium text-ink">
                  {fill.side === "buy" ? "Payé" : "Reçu"} {formatEur(Math.abs(fill.cashDeltaEur))}
                </span>
              </div>
              <p className="num mt-0.5 text-xs text-ink-2">
                {whenLabel(fill, context)} · {unitsLabel(fill.qty, instrument)} à {formatPrice(fill.price, currency)} · dont frais{" "}
                {formatEur(fill.feeEur)}
              </p>
              {/* Received minus paid, fees included on both sides: the subtraction a player would do. */}
              {sale ? (
                <p className="num flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-ink-2">
                  <span>Tu avais payé {formatEur(sale.paidEur)} pour les acheter, frais compris</span>
                  <span className="flex items-baseline gap-1.5">
                    Résultat
                    <Delta value={sale.resultEur} className="text-xs">
                      {formatEur(sale.resultEur, { signed: true })}
                    </Delta>
                  </span>
                </p>
              ) : null}
            </li>
          );
        })}
      </ol>
      {shown.length < ordered.length ? (
        <p className="mt-2 text-xs text-ink-2">
          Les {shown.length} plus récents sur {ordered.length}. Tu retrouveras la liste complète à la fin de la partie.
        </p>
      ) : null}
    </>
  );
}
