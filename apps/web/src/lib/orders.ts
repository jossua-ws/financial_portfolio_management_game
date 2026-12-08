/**
 * The order ticket's logic, kept out of the component: reading the fields, validating them with
 * messages a beginner can act on, and estimating what the order will cost or bring in.
 *
 * The last check runs the engine's own `validateOrder` on the visible state, so the client refuses
 * exactly what the server would refuse.
 */
import { validateOrder } from "@portfolio-game/engine";
import type { Account, OrderRequest, OrderType, Position, RejectReason, Scenario, Side } from "@portfolio-game/engine";
import type { InstrumentView, SessionView } from "@portfolio-game/protocol";
import { formatEur, formatPrice, moneyProblemText, parseDecimal, parseMoney } from "./format.ts";
import { REJECT_MESSAGES, unitsLabel } from "./labels.ts";
import { fxToday, quoteOf } from "./sessionView.ts";

export type Sizing = "amount" | "qty";

/** The engine refuses a buy worth less than this. */
export const MIN_BUY_EUR = 1;

/** A stop-loss under this share of the entry price earns a warning: it was probably typed as a percentage. */
const DISTANT_STOP_RATIO = 0.5;

export interface TicketDraft {
  side: Side;
  type: OrderType;
  /** How a buy is sized. A sell is always sized in quantity. */
  sizing: Sizing;
  amount: string;
  qty: string;
  /** Set by "Tout vendre": the exact quantity held is sent, whatever the rounded text shows. */
  sellAll: boolean;
  limitPrice: string;
  stopPrice: string;
  stopLoss: string;
  takeProfit: string;
}

export const EMPTY_DRAFT: TicketDraft = {
  side: "buy",
  type: "market",
  sizing: "amount",
  amount: "",
  qty: "",
  sellAll: false,
  limitPrice: "",
  stopPrice: "",
  stopLoss: "",
  takeProfit: "",
};

export type TicketField = "amount" | "qty" | "limitPrice" | "stopPrice" | "stopLoss" | "takeProfit";

export interface TicketContext {
  instrument: InstrumentView;
  /** Last close at or before the current day, in the quote currency; null when the asset has not traded yet. */
  lastClose: number | null;
  /** EUR per 1 unit of the quote currency at the current day's fixing. */
  fx: number;
  feeRate: number;
  cashEur: number;
  /** Quantity currently held; 0 when there is no position. */
  heldQty: number;
}

export function ticketContext(view: SessionView, instrument: InstrumentView): TicketContext {
  const position = view.account.positions.find((candidate) => candidate.instrumentId === instrument.id);
  return {
    instrument,
    lastClose: quoteOf(view, instrument.id)?.price ?? null,
    fx: fxToday(view, instrument.quoteCcy),
    feeRate: view.feeRate,
    cashEur: view.account.cashEur,
    heldQty: position?.qty ?? 0,
  };
}

export interface Estimate {
  qty: number;
  /** The price the estimate is computed at, in the quote currency. */
  price: number;
  /** What that price is: the last close for a market order, the player's own level otherwise. */
  basis: "last_close" | "limit" | "stop";
  /** Value of the trade in euros, fees excluded. */
  notionalEur: number;
  feeEur: number;
  /** A buy: what leaves the cash, fees included. A sell: what comes in, fees deducted. */
  totalEur: number;
}

export interface TicketCheck {
  /** The request to send, or null while a field is missing or wrong. */
  request: OrderRequest | null;
  errors: Partial<Record<TicketField, string>>;
  /** A problem that belongs to no single field. */
  formError: string | null;
  /** The engine's verdict behind `formError`, when it comes from there. */
  rejected: RejectReason | null;
  /** Things the player should know that do not block the order. */
  warnings: string[];
  estimate: Estimate | null;
}

function readPositive(text: string): number | "empty" | "invalid" {
  const value = parseDecimal(text);
  if (value === null) return text.trim() === "" ? "empty" : "invalid";
  return value > 0 ? value : "invalid";
}

function roundTo(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

/** The slice of the visible state the engine's validation reads, shaped as the engine expects it. */
function engineState(view: SessionView): { scenario: Scenario; account: Account } {
  const positions: Record<string, Position> = {};
  for (const position of view.account.positions) {
    positions[position.instrumentId] = {
      instrumentId: position.instrumentId,
      qty: position.qty,
      avgPriceNative: position.avgPriceNative,
      costEur: position.costEur,
    };
  }
  return {
    scenario: {
      id: view.sessionId,
      instruments: view.instruments,
      days: view.days,
      startIndex: view.startIndex,
      bars: view.bars,
      fx: { USD: view.fxUsd },
      feeRate: view.feeRate,
      startingCashEur: view.stakeEur,
    },
    account: {
      cashEur: view.account.cashEur,
      positions,
      orders: view.account.openOrders,
      fills: view.fills,
      feesPaidEur: view.account.feesPaidEur,
      realizedPnlEur: view.account.realizedPnlEur,
      nextOrderSeq: 0,
    },
  };
}

/** The engine's verdict on a request against the visible state: null when the server will accept it. */
export function serverVerdict(view: SessionView, request: OrderRequest): RejectReason | null {
  if (view.status === "finished") return "session_finished";
  const { scenario, account } = engineState(view);
  return validateOrder(scenario, account, view.day, request);
}

/** What the buys still waiting would cost in euros, fees included, priced like the engine expects them to fill. */
export function pendingBuysEur(view: SessionView): number {
  let total = 0;
  for (const order of view.account.openOrders) {
    if (order.side !== "buy") continue;
    if (order.amountEur !== undefined) {
      total += order.amountEur;
      continue;
    }
    const instrument = view.instruments.find((candidate) => candidate.id === order.instrumentId);
    const lastClose = quoteOf(view, order.instrumentId)?.price ?? null;
    const price = order.limitPrice !== undefined ? Math.min(order.limitPrice, lastClose ?? order.limitPrice) : lastClose;
    if (!instrument || price === null) continue;
    total += (order.qty ?? 0) * price * fxToday(view, instrument.quoteCcy) * (1 + view.feeRate);
  }
  return total;
}

function estimateOf(draft: TicketDraft, context: TicketContext, request: OrderRequest): Estimate | null {
  // The player's own level is the estimate only while the market has yet to reach it. A level the
  // market has already passed (a stop above the last price, a limit the market already beats) fills
  // at the next open, so the honest estimate is the last price, never the level.
  const { lastClose } = context;
  let price: number | null = lastClose;
  let basis: Estimate["basis"] = "last_close";
  if (request.type === "limit" && request.limitPrice !== undefined) {
    const waiting = lastClose === null || (request.side === "buy" ? request.limitPrice < lastClose : request.limitPrice > lastClose);
    if (waiting) {
      price = request.limitPrice;
      basis = "limit";
    }
  } else if (request.type === "stop" && request.stopPrice !== undefined) {
    if (lastClose === null || request.stopPrice < lastClose) {
      price = request.stopPrice;
      basis = "stop";
    }
  }
  if (price === null || !(price > 0)) return null;
  const unitEur = price * context.fx;
  const { feeRate } = context;

  if (draft.side === "buy" && request.amountEur !== undefined) {
    // The amount is all-in: the engine sizes the quantity so that exactly this amount leaves the cash.
    const notionalEur = request.amountEur / (1 + feeRate);
    return {
      qty: request.amountEur / (unitEur * (1 + feeRate)),
      price,
      basis,
      notionalEur,
      feeEur: request.amountEur - notionalEur,
      totalEur: request.amountEur,
    };
  }
  const qty = request.qty ?? 0;
  const notionalEur = qty * unitEur;
  const feeEur = notionalEur * feeRate;
  return {
    qty,
    price,
    basis,
    notionalEur,
    feeEur,
    totalEur: draft.side === "buy" ? notionalEur + feeEur : notionalEur - feeEur,
  };
}

/**
 * Validates the ticket. Empty required fields are reported like wrong ones; the component decides
 * when to show the messages (after a blur or a submit attempt).
 */
export function checkTicket(draft: TicketDraft, context: TicketContext, view: SessionView): TicketCheck {
  const errors: Partial<Record<TicketField, string>> = {};
  const warnings: string[] = [];
  const { instrument, lastClose } = context;
  const currency = instrument.quoteCcy;
  const type: OrderType = draft.side === "buy" && draft.type === "stop" ? "market" : draft.type;
  const request: OrderRequest = { instrumentId: instrument.id, side: draft.side, type };

  if (draft.side === "sell" && !(context.heldQty > 0)) {
    return {
      request: null,
      errors,
      formError: REJECT_MESSAGES.no_position,
      rejected: "no_position",
      warnings,
      estimate: null,
    };
  }

  // Size.
  if (draft.side === "buy" && draft.sizing === "amount") {
    const amount = parseMoney(draft.amount);
    if (amount.ok) request.amountEur = roundTo(amount.value, 2);
    else errors.amount = amount.problem === "empty" ? "Indique le montant que tu veux investir, en euros." : moneyProblemText(amount.problem, "500");
  } else if (draft.side === "sell" && draft.sellAll) {
    request.qty = context.heldQty;
  } else {
    const qty = readPositive(draft.qty);
    if (qty === "empty") {
      errors.qty = draft.side === "buy" ? "Indique la quantité que tu veux acheter." : "Indique la quantité que tu veux vendre.";
    } else if (qty === "invalid") {
      errors.qty = "Indique une quantité supérieure à zéro, par exemple 1,5.";
    } else if (draft.side === "sell" && qty > context.heldQty) {
      errors.qty = `Tu ne détiens que ${unitsLabel(context.heldQty, instrument)}. Indique une quantité plus petite, ou choisis « Tout ».`;
    } else {
      request.qty = roundTo(qty, 8);
    }
  }

  // Trigger price.
  if (type === "limit") {
    const limit = readPositive(draft.limitPrice);
    if (limit === "empty") {
      errors.limitPrice =
        draft.side === "buy" ? "Indique le prix maximum que tu acceptes de payer." : "Indique le cours auquel tu veux vendre pour prendre ton gain.";
    } else if (limit === "invalid") {
      errors.limitPrice = "Indique un prix supérieur à zéro.";
    } else {
      request.limitPrice = limit;
      if (lastClose !== null) {
        if (draft.side === "buy" && limit >= lastClose) {
          warnings.push(
            `Ton prix limite est au-dessus du dernier cours (${formatPrice(lastClose, currency)}) : l'achat se fera sans doute dès la prochaine ouverture, au prix du marché.`,
          );
        }
        if (draft.side === "sell" && limit <= lastClose) {
          warnings.push(
            `Ton objectif est sous le dernier cours (${formatPrice(lastClose, currency)}) : la vente se fera sans doute dès la prochaine ouverture, au prix du marché.`,
          );
        }
      }
    }
  }
  if (type === "stop") {
    const stop = readPositive(draft.stopPrice);
    if (stop === "empty") errors.stopPrice = "Indique le cours en dessous duquel tu veux vendre.";
    else if (stop === "invalid") errors.stopPrice = "Indique un prix supérieur à zéro.";
    else {
      request.stopPrice = stop;
      if (lastClose !== null && stop >= lastClose) {
        warnings.push(
          `Ton seuil est au-dessus du dernier cours (${formatPrice(lastClose, currency)}) : le stop-loss se déclenchera dès la prochaine ouverture, et la vente se fera au prix du marché, pas à ton seuil.`,
        );
      }
    }
  }

  // The price a purchase is expected to fill at, as the engine reckons it: the last close, capped by
  // the limit of a limit buy (which never fills above its limit).
  const entryPrice = request.limitPrice !== undefined ? Math.min(request.limitPrice, lastClose ?? request.limitPrice) : lastClose;

  // A purchase must be worth something: the engine refuses a buy under 1 EUR.
  if (draft.side === "buy") {
    const unitEur = (entryPrice ?? 0) * context.fx;
    if (request.amountEur !== undefined && request.amountEur < MIN_BUY_EUR) {
      errors.amount = `Un achat doit valoir au moins ${formatEur(MIN_BUY_EUR)}.`;
      delete request.amountEur;
    } else if (request.qty !== undefined && unitEur > 0 && request.qty * unitEur < MIN_BUY_EUR) {
      errors.qty = `Un achat doit valoir au moins ${formatEur(MIN_BUY_EUR)} : cette quantité vaut ${formatEur(request.qty * unitEur)}.`;
      delete request.qty;
    }
  }

  // Protections of a purchase. They are measured against the expected entry price: the last close,
  // or the limit price when it is lower (a limit buy under the market enters at its limit at most).
  if (draft.side === "buy") {
    const underMarket = request.limitPrice !== undefined && (lastClose === null || request.limitPrice < lastClose);
    const entry = entryPrice;
    const entryName = underMarket ? "ton prix limite" : "le dernier cours";
    const stopLoss = readPositive(draft.stopLoss);
    if (stopLoss === "invalid") errors.stopLoss = "Indique un prix supérieur à zéro, ou laisse le champ vide.";
    else if (stopLoss !== "empty") {
      if (entry !== null && stopLoss >= entry) {
        errors.stopLoss = `Un stop-loss se place sous ${entryName} (${formatPrice(entry, currency)}) : il vend si le cours baisse jusque-là.`;
      } else {
        request.stopLoss = stopLoss;
        // A stop is a price, not a percentage: "5" typed for "5 %" would sit absurdly far under the market.
        if (entry !== null && stopLoss < entry * DISTANT_STOP_RATIO) {
          warnings.push(
            `Ton stop-loss (${formatPrice(stopLoss, currency)}) est très loin sous le cours (${formatPrice(entry, currency)}) : il ne te protégera presque pas. Vérifie que tu as bien saisi un prix, et non un pourcentage.`,
          );
        }
      }
    }
    const takeProfit = readPositive(draft.takeProfit);
    if (takeProfit === "invalid") errors.takeProfit = "Indique un prix supérieur à zéro, ou laisse le champ vide.";
    else if (takeProfit !== "empty") {
      if (entry !== null && takeProfit <= entry) {
        errors.takeProfit = `Un objectif de gain se place au-dessus ${underMarket ? "de ton prix limite" : "du dernier cours"} (${formatPrice(entry, currency)}) : il vend si le cours monte jusque-là.`;
      } else {
        request.takeProfit = takeProfit;
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    return { request: null, errors, formError: null, rejected: null, warnings: [], estimate: null };
  }

  const rejected = serverVerdict(view, request);
  if (rejected !== null) {
    return { request: null, errors, formError: REJECT_MESSAGES[rejected], rejected, warnings: [], estimate: null };
  }

  const estimate = estimateOf(draft, context, request);
  if (draft.side === "buy" && estimate) {
    // Pending orders reserve nothing: the cash is only checked when each one executes.
    const pendingEur = pendingBuysEur(view);
    if (estimate.totalEur > context.cashEur + 0.005) {
      warnings.push(
        `Tu as ${formatEur(context.cashEur)} de liquidités. S'il en manque au moment de l'exécution, l'achat sera réduit à ce que tu peux payer.`,
      );
    } else if (pendingEur > 0 && pendingEur + estimate.totalEur > context.cashEur + 0.005) {
      warnings.push(
        `Avec tes achats déjà en attente (${formatEur(pendingEur)}), cet ordre dépasse tes liquidités (${formatEur(context.cashEur)}). Si rien n'est vendu d'ici là, le dernier achat exécuté sera réduit à ce qui reste.`,
      );
    }
  }
  return { request, errors, formError: null, rejected: null, warnings, estimate };
}
