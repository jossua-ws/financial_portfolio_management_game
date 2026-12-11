/**
 * Orders waiting for their execution, each with the condition it waits for and a way to cancel it.
 */
import { useId, useState } from "react";
import type { Order } from "@portfolio-game/engine";
import type { InstrumentView, SessionView } from "@portfolio-game/protocol";
import { formatPrice } from "../../lib/format.ts";
import { CANCEL_MESSAGES, orderConditionLabel, orderKindLabel, orderSizeLabel } from "../../lib/labels.ts";
import { gameDayNumber, instrumentOf } from "../../lib/sessionView.ts";
import { cancelOrder, useGame } from "../../stores/game.ts";
import { Button, EmptyState, TextButton } from "../ui.tsx";

function protectionsLabel(order: Order, instrument: InstrumentView | undefined): string | null {
  const currency = instrument?.quoteCcy ?? "EUR";
  const parts: string[] = [];
  if (order.stopLoss !== undefined) parts.push(`stop-loss à ${formatPrice(order.stopLoss, currency)}`);
  if (order.takeProfit !== undefined) parts.push(`objectif de gain à ${formatPrice(order.takeProfit, currency)}`);
  return parts.length > 0 ? `Avec ${parts.join(" et ")}` : null;
}

export function OpenOrders({ view }: { view: SessionView }) {
  const cancelling = useGame((state) => state.cancelling);
  const synced = useGame((state) => state.synced);
  const [failedId, setFailedId] = useState<string | null>(null);
  const orders = view.account.openOrders;

  const onCancel = async (orderId: string): Promise<void> => {
    setFailedId(null);
    const outcome = await cancelOrder(orderId);
    if (!outcome.ok) setFailedId(orderId);
  };

  return (
    <section aria-labelledby="titre-ordres">
      <h2 id="titre-ordres" className="text-sm font-semibold text-ink">
        Ordres en attente
      </h2>
      {orders.length === 0 ? (
        <EmptyState title="Aucun ordre en attente.">Un ordre que tu passes apparaît ici jusqu'à son exécution : tu peux l'annuler tant qu'il attend.</EmptyState>
      ) : (
        <ul className="m-0 mt-1 list-none p-0">
          {orders.map((order) => {
            const instrument = instrumentOf(view, order.instrumentId);
            const name = instrument?.name ?? order.instrumentId;
            const protections = protectionsLabel(order, instrument);
            const createdOn = gameDayNumber(view, order.createdDay);
            return (
              <li key={order.id} className="border-b border-line/55 py-2.5">
                <div className="flex items-center justify-between gap-3">
                  <p className="min-w-0 font-medium text-ink">
                    {orderKindLabel(order)} · {name}
                  </p>
                  <Button
                    variant="secondary"
                    size="compact"
                    busy={cancelling.includes(order.id)}
                    disabled={!synced || view.status !== "active"}
                    onClick={() => void onCancel(order.id)}
                    aria-label={`Annuler : ${orderKindLabel(order)} sur ${name}`}
                    className="flex-none"
                  >
                    Annuler
                  </Button>
                </div>
                <p className="num mt-1 text-xs text-ink-2">
                  {orderSizeLabel(order, instrument)}, {orderConditionLabel(order, instrument)}
                </p>
                {protections ? <p className="num text-xs text-ink-2">{protections}</p> : null}
                <p className="num text-xs text-ink-2">{createdOn >= 1 ? `Passé le jour ${createdOn}` : "Passé avant le premier jour"}</p>
                {failedId === order.id ? (
                  <p role="alert" className="mt-1 text-xs text-ink">
                    L'annulation n'a pas abouti. Réessaie quand la connexion est rétablie.
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      <CancelledOrders view={view} />
    </section>
  );
}

/** How many cancelled orders are listed before the player asks for the rest. */
const CANCELLED_SHOWN = 3;

/** "annulé, car il ne reste plus rien à vendre" as a sentence of its own. */
function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The orders that left the list without being executed, each with the reason. That reason is told
 * once in "Ce qui vient de se passer", which a reload empties: here it stays. An executed order is
 * not repeated: it is in "Tes ordres exécutés", with its price and its fees.
 */
function CancelledOrders({ view }: { view: SessionView }) {
  const [all, setAll] = useState(false);
  const headingId = useId();
  // `closedOrders` holds the last orders that left the list, most recent first: executed and cancelled alike.
  const cancelled = view.account.closedOrders.filter((order) => order.status === "cancelled");
  if (cancelled.length === 0) return null;
  const shown = all ? cancelled : cancelled.slice(0, CANCELLED_SHOWN);

  return (
    <div className="mt-4">
      <h3 id={headingId} className="text-xs font-semibold text-ink-2">
        Annulés récemment
      </h3>
      <ul aria-labelledby={headingId} className="m-0 list-none p-0">
        {shown.map((order) => {
          const instrument = instrumentOf(view, order.instrumentId);
          return (
            <li key={order.id} className="border-b border-line/55 py-2">
              <p className="min-w-0 text-ink">
                {orderKindLabel(order)} · {instrument?.name ?? order.instrumentId}
              </p>
              <p className="num text-xs text-ink-2">
                {orderSizeLabel(order, instrument)}, {orderConditionLabel(order, instrument)}
              </p>
              <p className="text-xs text-ink">{capitalized(order.cancelReason !== undefined ? CANCEL_MESSAGES[order.cancelReason] : "annulé")}.</p>
            </li>
          );
        })}
      </ul>
      {cancelled.length > CANCELLED_SHOWN ? (
        <TextButton className="mt-2" onClick={() => setAll((value) => !value)} aria-expanded={all}>
          {all ? "Ne montrer que les plus récents" : `Voir les ${cancelled.length - CANCELLED_SHOWN} précédents`}
        </TextButton>
      ) : null}
    </div>
  );
}
