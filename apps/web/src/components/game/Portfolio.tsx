/**
 * What the player holds: each position valued in euros with its gain (sign, arrow, colour), the
 * share of that gain that comes from the exchange rate for assets quoted in dollars, and the cash.
 */
import type { SessionView } from "@portfolio-game/protocol";
import { formatEur, formatPct, formatPrice } from "../../lib/format.ts";
import { unitsLabel } from "../../lib/labels.ts";
import { cashOutlook } from "../../lib/orders.ts";
import { showSection } from "../../lib/scroll.ts";
import { instrumentOf } from "../../lib/sessionView.ts";
import { selectInstrument, startProtecting, startSelling } from "../../stores/game.ts";
import { Delta, EmptyState, TextButton } from "../ui.tsx";
import { TICKET_ID } from "./layout.ts";

/** Brings the order ticket into view once it shows the asset just asked for (the ticket of another asset is a new one). */
function showTicket(): void {
  requestAnimationFrame(() => showSection(TICKET_ID));
}

export function Portfolio({ view }: { view: SessionView }) {
  const { account } = view;
  const active = view.status === "active";
  const cash = cashOutlook(view);

  return (
    <section aria-labelledby="titre-positions">
      <h2 id="titre-positions" className="text-sm font-semibold text-ink">
        Tes positions
      </h2>

      {account.positions.length === 0 ? (
        view.fills.length === 0 ? (
          <EmptyState title="Tu ne détiens encore aucun actif.">
            Choisis un actif, indique un montant et passe ton premier ordre : il s'exécutera à la prochaine ouverture du marché.
          </EmptyState>
        ) : (
          <EmptyState title="Tu ne détiens plus aucun actif.">Tout ton portefeuille est en liquidités : sa valeur ne bouge plus tant que tu n'achètes rien.</EmptyState>
        )
      ) : (
        <ul className="m-0 mt-1 list-none p-0">
          {account.positions.map((position) => {
            const instrument = instrumentOf(view, position.instrumentId);
            const currency = instrument?.quoteCcy ?? "EUR";
            const name = instrument?.name ?? position.instrumentId;
            // What these units cost, purchase fees included: the fee is the same share of every purchase,
            // and the engine keeps the cost of what is still held. Value minus paid is the gain shown.
            const paidEur = position.costEur * (1 + view.feeRate);
            const gainEur = position.valueEur - paidEur;
            const gainPct = paidEur > 0 ? (gainEur / paidEur) * 100 : 0;
            return (
              <li key={position.instrumentId} className="border-b border-line/55 py-2.5">
                <div className="flex items-baseline justify-between gap-3">
                  <button
                    type="button"
                    onClick={() => selectInstrument(position.instrumentId)}
                    className="-my-3 inline-flex min-h-11 min-w-0 items-center rounded-sm text-left font-medium text-ink hover:underline desk:my-0 desk:min-h-0"
                  >
                    <span className="truncate">{name}</span>
                  </button>
                  <span className="num flex-none font-medium text-ink">Vaut {formatEur(position.valueEur)}</span>
                </div>
                <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3">
                  <span className="num text-xs text-ink-2">Payé {formatEur(paidEur)}, frais compris</span>
                  <Delta value={gainEur} className="text-xs">
                    {formatEur(gainEur, { signed: true })} ({formatPct(gainPct)})
                  </Delta>
                </div>
                <p className="num mt-0.5 text-xs text-ink-2">
                  {unitsLabel(position.qty, instrument)} · prix d'achat moyen {formatPrice(position.avgPriceNative, currency)}
                </p>
                {currency !== "EUR" ? (
                  <p className="num text-xs text-ink-2">
                    dont {formatEur(position.fxEffectEur, { signed: true })} dus au taux de change entre l'euro et le dollar
                  </p>
                ) : null}
                {active ? (
                  // Both open the order ticket, which sits higher up the column: it is brought into view.
                  <div className="mt-1 flex justify-end gap-4">
                    <TextButton
                      onClick={() => {
                        startProtecting(position.instrumentId);
                        showTicket();
                      }}
                      aria-label={`Protéger ${name} par un stop-loss`}
                    >
                      Protéger
                    </TextButton>
                    <TextButton
                      onClick={() => {
                        startSelling(position.instrumentId);
                        showTicket();
                      }}
                      aria-label={`Vendre ${name}`}
                    >
                      Vendre
                    </TextButton>
                  </div>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}

      <dl className="num m-0 mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
        <dt className="text-ink-2">Liquidités (argent non investi)</dt>
        <dd className="m-0 text-right text-ink">{formatEur(account.cashEur)}</dd>
        {/* Nothing is set aside for an order that waits: the cash shown is whole, and this says what is already spoken for. */}
        {active && cash.pendingEur > 0.005 ? (
          <>
            <dt className="pl-3 text-xs text-ink-2">dont pour tes achats en attente, environ</dt>
            <dd className="m-0 text-right text-xs text-ink-2">{formatEur(cash.pendingEur)}</dd>
          </>
        ) : null}
        <dt className="font-semibold text-ink">Valeur du portefeuille</dt>
        <dd className="m-0 text-right font-semibold text-ink">{formatEur(account.equityEur)}</dd>
      </dl>
    </section>
  );
}
