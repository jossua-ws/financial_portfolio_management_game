/**
 * French wording of the engine's vocabulary: order kinds, refusals, cancellations, wallet movements.
 * Written for a beginner: each sentence says what happened, not the name of a rule, and one thing
 * keeps one name everywhere (a take-profit sale is always an "objectif de gain").
 */
import { BOT_PROFILES, netSaleResultEur } from "@portfolio-game/engine";
import type { AssetClass, BotProfileId, CancelReason, Fill, Order, RejectReason, WalletEntryKind } from "@portfolio-game/engine";
import type { InstrumentView, Opponent, SessionKind } from "@portfolio-game/protocol";
import { directionOf, formatEur, formatPct, formatPrice, formatQty } from "./format.ts";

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

/** The kinds of game that have no title of their own, named as the server names them in their titles. */
export const GAME_KIND_LABELS: Record<Exclude<SessionKind, "preset">, string> = {
  custom: "Partie libre",
  quick: "Partie rapide",
  demo: "Démonstration",
};

/* --------------------------------------------------------------------------------------- the bots */

/** Every profile the protocol knows, from the most careful to the boldest. Typed against the engine's ids. */
export const BOT_PROFILE_ORDER: readonly BotProfileId[] = ["prudent", "balanced", "aggressive"];

/** Who can play beside the player, in the order the choice is offered. */
export const OPPONENT_ORDER: readonly Opponent[] = ["none", ...BOT_PROFILE_ORDER];

export const BOT_PROFILE_LABELS: Record<BotProfileId, string> = {
  prudent: "Prudent",
  balanced: "Équilibré",
  aggressive: "Agressif",
};

/** "Sans adversaire", "Bot Prudent"...: the choice as it is listed. */
export function opponentLabel(opponent: Opponent): string {
  return opponent === "none" ? "Sans adversaire" : `Bot ${BOT_PROFILE_LABELS[opponent]}`;
}

/** "2 %": the share of its portfolio a bot accepts to lose on one purchase, read from its profile. */
function riskShare(profile: BotProfileId): string {
  return formatPct(BOT_PROFILES[profile].riskPerTrade * 100, { digits: 0, signed: false });
}

/**
 * One line on the character of each choice: what really tells it from the two others, in the game's
 * own words. Not the size of its positions: the three size a purchase by the risk they accept, and
 * the same asset can weigh about as much in the careful bot's books as in the bold one's. What
 * differs is how much each one risks per purchase, how fast it reacts, what it keeps aside when it
 * buys, and how it takes its gains. The cash a bot sets aside is a rule of its purchases, and is
 * said so: between two purchases the share it holds in cash moves with the prices.
 */
export const OPPONENT_DESCRIPTIONS: Record<Opponent, string> = {
  none: "Tu joues seul : ta courbe est la seule à s'afficher.",
  prudent: `Il risque ${riskShare("prudent")} de son portefeuille à chaque achat, garde des liquidités de côté quand il achète et prend ses gains tôt, à un objectif fixé d'avance.`,
  balanced: `Il risque ${riskShare("balanced")} de son portefeuille à chaque achat, sur plusieurs actifs, avec un stop-loss qui suit le cours quand il monte.`,
  aggressive: `Il réagit plus vite à la tendance, risque ${riskShare("aggressive")} de son portefeuille à chaque achat, ne garde presque rien de côté quand il achète et laisse courir ses gains.`,
};

/** "bot Équilibré": preceded by "le" or "du" in a sentence. The word "bot" is explained where the choice is made. */
export function botName(profile: BotProfileId): string {
  return `bot ${BOT_PROFILE_LABELS[profile]}`;
}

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

/**
 * Whether the prices of an asset are adjusted for what happened since: a share whose price was
 * divided (a split) shows its whole past divided too, so that its curve stays continuous. A share
 * that trades at 130 $ today after several splits is shown at 0,33 $ ten years earlier, which looks
 * like a bug to whoever is not told. A cryptocurrency is never split.
 */
export function hasAdjustedPrices(assetClass: AssetClass): boolean {
  return assetClass === "stock_fr" || assetClass === "stock_us";
}

/** The explanation, where such a price is read: in the help of the chart. */
export const ADJUSTED_PRICES_HELP =
  "Un cours ancien peut sembler très bas : il est ajusté des divisions d'actions survenues depuis (une action divisée en dix affiche tout son passé dix fois plus bas). Les variations en pourcentage, elles, sont les vraies.";

/** The same in a few words, on the line that describes the asset. */
export const ADJUSTED_PRICES_NOTE = "cours ajustés des divisions d'actions";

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
 * The fee rate an execution paid, read from the execution itself. Every fill of a game pays the
 * same rate on its value; a screen that has the game's own rate passes it instead (the result of a
 * finished game does not carry it).
 */
export function feeRateOf(fill: Pick<Fill, "qty" | "price" | "fx" | "feeEur">): number {
  const notionalEur = fill.qty * fill.price * fill.fx;
  return notionalEur > 0 ? fill.feeEur / notionalEur : 0;
}

/**
 * The result of a sale the way a player would compute it: received minus paid, fees included on
 * both sides. The figure is the engine's (`netSaleResultEur`), the one every screen tells a sale
 * by; what the units had cost follows from it.
 */
export function saleResult(fill: Fill, feeRate: number = feeRateOf(fill)): SaleResult | null {
  const resultEur = netSaleResultEur(fill, feeRate);
  if (resultEur === null) return null;
  return { paidEur: fill.cashDeltaEur - resultEur, resultEur };
}

/** How a net result is said next to a sale: every fee is in it, and the sentence says so. */
export const ALL_FEES_INCLUDED = "frais d'achat et de vente compris";

/** "gain de 12,40 €", "perte de 51,20 €", and neither for a result that shows as 0,00 €. */
export function outcomeText(resultEur: number): string {
  const direction = directionOf(resultEur);
  if (direction === 0) return "ni gain ni perte";
  return direction > 0 ? `gain de ${formatEur(resultEur)}` : `perte de ${formatEur(Math.abs(resultEur))}`;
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
  const outcome = result ? ` Résultat : ${outcomeText(result.resultEur)}, ${ALL_FEES_INCLUDED}.` : "";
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

/** An order that was waiting for its price and has just executed, in a few words: "ton stop-loss sur Apple s'est déclenché". */
function executedOrderText(fill: Pick<Fill, "side" | "trigger">, name: string): string {
  if (fill.side === "buy") return `ton achat à prix limite sur ${name} s'est exécuté`;
  if (fill.trigger === "stop") return `ton stop-loss sur ${name} s'est déclenché`;
  if (fill.trigger === "limit") return `ton objectif de gain sur ${name} est atteint`;
  return `ta vente sur ${name} s'est exécutée`;
}

/**
 * Why the game paused itself, for the line under the clock: which order executed, on which asset.
 * `fills` are the executions that stopped the clock; `nameOf` gives the name of an asset.
 */
export function pauseReasonText(fills: ReadonlyArray<Pick<Fill, "side" | "trigger" | "instrumentId">>, nameOf: (instrumentId: string) => string): string {
  const [first, second] = fills;
  if (!first) return "un de tes ordres vient de s'exécuter";
  if (fills.length === 1) return executedOrderText(first, nameOf(first.instrumentId));
  if (fills.length === 2 && second) return `${executedOrderText(first, nameOf(first.instrumentId))} et ${executedOrderText(second, nameOf(second.instrumentId))}`;
  const names = [...new Set(fills.map((fill) => nameOf(fill.instrumentId)))];
  return `${fills.length} de tes ordres en attente se sont exécutés (${names.join(", ")})`;
}
