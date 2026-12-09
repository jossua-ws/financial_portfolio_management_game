/**
 * French wording of the engine's vocabulary: order kinds, refusals, cancellations, wallet movements.
 * Written for a beginner: each sentence says what happened, not the name of a rule, and one thing
 * keeps one name everywhere (a take-profit sale is always an "objectif de gain").
 */
import type { AssetClass, CancelReason, Fill, Order, RejectReason, WalletEntryKind } from "@portfolio-game/engine";
import type { InstrumentView, SessionKind } from "@portfolio-game/protocol";
import { formatEur, formatPrice, formatQty } from "./format.ts";

export const REJECT_MESSAGES: Record<RejectReason, string> = {
  unknown_instrument: "Cet actif ne fait pas partie de cette partie.",
  invalid_quantity: "Indique un montant ou une quantité supérieurs à zéro. Un achat doit valoir au moins 1 €.",
  invalid_price: "Indique un prix supérieur à zéro.",
  invalid_bracket:
    "Le stop-loss doit être sous ton prix d'entrée (le dernier cours, ou ton prix limite s'il est plus bas), et l'objectif de gain au-dessus.",
  amount_not_allowed_for_sell: "Une vente se saisit en quantité, pas en euros.",
  stop_must_be_sell: "Un stop-loss sert à vendre : il ne peut pas être un ordre d'achat.",
  no_position: "Tu ne détiens pas cet actif : il n'y a rien à vendre.",
  exceeds_position: "Tu ne peux pas vendre plus que ce que tu détiens.",
  session_finished: "La partie est terminée : plus aucun ordre n'est accepté.",
};

/** Why an order disappeared without being executed. */
export const CANCEL_MESSAGES: Record<CancelReason, string> = {
  user: "annulé à ta demande",
  oco: "annulé, car l'autre protection de cette position s'est exécutée",
  position_closed: "annulé, car il ne reste plus rien à vendre",
  insufficient_cash: "annulé, faute de liquidités au moment de l'exécution",
  session_finished: "annulé à la fin de la partie",
};

/** The two kinds of game that have no title of their own, named as the server names them in their titles. */
export const GAME_KIND_LABELS: Record<Exclude<SessionKind, "preset">, string> = {
  custom: "Partie libre",
  quick: "Partie rapide",
};

export const WALLET_KIND_LABELS: Record<WalletEntryKind, string> = {
  welcome: "Cadeau de bienvenue",
  topup: "Recharge",
  stake: "Mise d'une partie",
  payout: "Retour d'une partie",
  refund: "Mise rendue (partie effacée)",
  live_buy: "Achat (portefeuille libre)",
  live_sell: "Vente (portefeuille libre)",
};

export const ASSET_CLASS_LABELS: Record<AssetClass, string> = {
  stock_fr: "Action française",
  stock_us: "Action américaine",
  crypto: "Cryptomonnaie",
  mystery: "Actif mystère",
};

/** When an order without a price condition executes. One wording, used everywhere. */
export const NEXT_OPEN = "à la prochaine ouverture du marché";

type Named = Pick<InstrumentView, "name" | "assetClass"> | undefined;

/**
 * A quantity with what it counts: "2 actions", "1,673 action" (the French plural starts at two),
 * "0,0701 Bitcoin" for a cryptocurrency, which is counted in its own name.
 */
export function unitsLabel(qty: number, instrument: Named): string {
  const plural = Math.abs(qty) >= 2 ? "s" : "";
  if (instrument?.assetClass === "crypto") return `${formatQty(qty)} ${instrument.name}`;
  if (instrument?.assetClass === "stock_fr" || instrument?.assetClass === "stock_us") return `${formatQty(qty)} action${plural}`;
  return `${formatQty(qty)} unité${plural}`;
}

/** The same with the asset named: "2 actions LVMH", "0,0701 Bitcoin". */
export function holdingLabel(qty: number, instrument: Named): string {
  const units = unitsLabel(qty, instrument);
  return instrument && instrument.assetClass !== "crypto" ? `${units} ${instrument.name}` : units;
}

/** Short name of the kind of order, as shown in the ticket, the list of pending orders and the history. */
export function orderKindLabel(order: Pick<Order, "side" | "type">): string {
  if (order.side === "buy") return order.type === "limit" ? "Achat à prix limite" : "Achat au prix du marché";
  if (order.type === "stop") return "Stop-loss";
  if (order.type === "limit") return "Objectif de gain";
  return "Vente au prix du marché";
}

/** When a pending order will execute, in plain words. */
export function orderConditionLabel(order: Order, instrument: InstrumentView | undefined): string {
  const currency = instrument?.quoteCcy ?? "EUR";
  if (order.type === "limit" && order.limitPrice !== undefined) {
    return order.side === "buy"
      ? `si le cours descend à ${formatPrice(order.limitPrice, currency)}`
      : `si le cours monte à ${formatPrice(order.limitPrice, currency)}`;
  }
  if (order.type === "stop" && order.stopPrice !== undefined) {
    return `si le cours tombe à ${formatPrice(order.stopPrice, currency)}`;
  }
  return NEXT_OPEN;
}

/** How much a pending order is for: an amount in euros or a quantity of the asset. */
export function orderSizeLabel(order: Pick<Order, "qty" | "amountEur">, instrument: Named): string {
  if (order.amountEur !== undefined) return formatEur(order.amountEur);
  if (order.qty !== undefined) return unitsLabel(order.qty, instrument);
  return "";
}

/** "Achat", "Achat (prix limite)", "Vente", "Vente (stop-loss)", "Vente (objectif de gain)". */
export function fillKindLabel(fill: Pick<Fill, "side" | "trigger">): string {
  if (fill.side === "buy") return fill.trigger === "limit" ? "Achat (prix limite)" : "Achat";
  if (fill.trigger === "stop") return "Vente (stop-loss)";
  if (fill.trigger === "limit") return "Vente (objectif de gain)";
  return "Vente";
}

export interface SaleResult {
  /** What the units sold had cost, purchase fees included. */
  paidEur: number;
  /** What the sale brought in, minus what those units had cost: every fee is in it. */
  resultEur: number;
}

/**
 * The result of a sale the way a player would compute it: received minus paid, fees included on
 * both sides. Derived exactly from the fill: its fee gives the rate, and its realized gain gives
 * the cost of the units sold (the engine releases the cost pro rata).
 */
export function saleResult(fill: Fill): SaleResult | null {
  if (fill.side !== "sell" || fill.realizedPnlEur === undefined) return null;
  const notionalEur = fill.qty * fill.price * fill.fx;
  const feeRate = notionalEur > 0 ? fill.feeEur / notionalEur : 0;
  const paidEur = (notionalEur - fill.realizedPnlEur) * (1 + feeRate);
  return { paidEur, resultEur: fill.cashDeltaEur - paidEur };
}

function outcomeText(resultEur: number): string {
  return resultEur >= 0 ? `gain de ${formatEur(resultEur)}` : `perte de ${formatEur(Math.abs(resultEur))}`;
}

/** Prices compared with a tolerance far below a cent, so that rounding never invents a gap. */
function isBelow(price: number, level: number): boolean {
  return price < level * (1 - 1e-9);
}

/**
 * One or two sentences telling the player that an order was just executed, and why it did not go
 * as asked when that is the case (a stop filled under its threshold, a buy cut down for lack of cash).
 * `order` is the order as it stood before the execution, when the client still has it.
 */
export function fillSentence(fill: Fill, instrument: InstrumentView | undefined, order?: Order): string {
  const currency = instrument?.quoteCcy ?? "EUR";
  const price = formatPrice(fill.price, currency);
  const what = holdingLabel(fill.qty, instrument ?? { name: fill.instrumentId, assetClass: "mystery" });

  if (fill.side === "buy") {
    const paidEur = -fill.cashDeltaEur;
    const done = `${what} à ${price}, pour ${formatEur(paidEur)} frais compris.`;
    const askedEur = order?.amountEur;
    if (askedEur !== undefined && paidEur < askedEur - 0.005) {
      return `Achat réduit, faute de liquidités : tu demandais ${formatEur(askedEur)}, il ne te restait que ${formatEur(paidEur)}. Exécuté : ${done}`;
    }
    if (order?.qty !== undefined && fill.qty < order.qty * (1 - 1e-9)) {
      return `Achat réduit, faute de liquidités : tu demandais ${unitsLabel(order.qty, instrument)}, tes liquidités n'en payaient que ${formatQty(fill.qty)}. Exécuté : ${done}`;
    }
    return `Achat exécuté : ${done}`;
  }

  const result = saleResult(fill);
  const outcome = result ? ` Résultat : ${outcomeText(result.resultEur)}, frais compris.` : "";
  if (fill.trigger === "stop") {
    const threshold = order?.stopPrice;
    const gap =
      threshold !== undefined && isBelow(fill.price, threshold)
        ? `, sous ton seuil de ${formatPrice(threshold, currency)}, car le cours a ouvert plus bas`
        : "";
    return `Ton stop-loss s'est déclenché : vente de ${what} à ${price}${gap}.${outcome}`;
  }
  if (fill.trigger === "limit") {
    const target = order?.limitPrice;
    const gap =
      target !== undefined && isBelow(target, fill.price)
        ? `, au-dessus de ton objectif de ${formatPrice(target, currency)}, car le cours a ouvert plus haut`
        : "";
    return `Ton objectif de gain est atteint : vente de ${what} à ${price}${gap}.${outcome}`;
  }
  return `Vente exécutée : ${what} à ${price}.${outcome}`;
}
