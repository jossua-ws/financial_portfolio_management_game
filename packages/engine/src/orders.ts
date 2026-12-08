import { orderIdFromSeq, positionOf } from "./account.ts";
import type { AccountResult } from "./account.ts";
import { findInstrument, lastCloseAtOrBefore } from "./calendar.ts";
import { MIN_BUY_NOTIONAL_EUR } from "./fills.ts";
import type { Account, AccountEvent, CancelReason, Instrument, Order, OrderRequest, RejectReason, Scenario } from "./types.ts";

function isSet(value: number | undefined | null): boolean {
  return value !== undefined && value !== null;
}

function isPositiveFinite(value: number | undefined | null): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

/**
 * Whether a buy is too small to be worth a position: under MIN_BUY_NOTIONAL_EUR, the floor fills
 * already apply to a buy that a cash shortage shrinks.
 *
 * An amount is compared as it is. A quantity is priced at the highest price the buy is expected to fill
 * at (see `bracketReference`: the last close, capped by the limit of a limit buy), at the fixing of `day`. This is only an estimate of the fill, so when the price or the
 * fixing is missing the order is let through. Unlike `fxRate`, it never throws.
 */
function isDustBuy(
  scenario: Scenario,
  instrument: Instrument,
  day: number,
  request: OrderRequest,
  lastClose: number | null,
): boolean {
  if (isPositiveFinite(request.amountEur)) return request.amountEur < MIN_BUY_NOTIONAL_EUR;
  if (!isPositiveFinite(request.qty)) return false;
  // A limit buy without a usable limit is reported as an invalid price, not as a small quantity.
  if (request.type === "limit" && !isPositiveFinite(request.limitPrice)) return false;
  const price = bracketReference(request, lastClose);
  const fx = instrument.quoteCcy === "EUR" ? 1 : scenario.fx.USD[day];
  if (!isPositiveFinite(price) || !isPositiveFinite(fx)) return false;
  return request.qty * price * fx < MIN_BUY_NOTIONAL_EUR;
}

/**
 * The price a bracket is checked against: the highest price the buy is expected to fill at.
 * A market buy fills around the last close. A limit buy fills at min(open, limit): never above its
 * limit, and around the last close when the limit is above the market. Null when nothing is known yet.
 */
function bracketReference(request: OrderRequest, lastClose: number | null): number | null {
  if (request.type !== "limit" || !isPositiveFinite(request.limitPrice)) return lastClose;
  return lastClose === null ? request.limitPrice : Math.min(request.limitPrice, lastClose);
}

/**
 * Checks a request against the books as they stand after the close of `day`.
 * Returns the first failing rule, or null when the order can be placed.
 *
 * Checks run in a fixed order: instrument, stop side, amount on a sell, quantity (a dust buy included),
 * prices, bracket, position.
 */
export function validateOrder(scenario: Scenario, account: Account, day: number, request: OrderRequest): RejectReason | null {
  const instrument = findInstrument(scenario, request.instrumentId);
  if (!instrument) return "unknown_instrument";

  const { side, type } = request;
  if (type === "stop" && side === "buy") return "stop_must_be_sell";
  if (side === "sell" && isSet(request.amountEur)) return "amount_not_allowed_for_sell";

  const hasQty = isSet(request.qty);
  const hasAmount = isSet(request.amountEur);
  if (hasQty === hasAmount) return "invalid_quantity";
  if (!isPositiveFinite(hasQty ? request.qty : request.amountEur)) return "invalid_quantity";

  const lastClose = side === "buy" ? lastCloseAtOrBefore(scenario, request.instrumentId, day) : null;
  if (side === "buy" && isDustBuy(scenario, instrument, day, request, lastClose)) return "invalid_quantity";

  if (type === "limit" && !isPositiveFinite(request.limitPrice)) return "invalid_price";
  if (type === "stop" && !isPositiveFinite(request.stopPrice)) return "invalid_price";

  const hasStopLoss = isSet(request.stopLoss);
  const hasTakeProfit = isSet(request.takeProfit);
  if (hasStopLoss || hasTakeProfit) {
    // Brackets protect a purchase; a sell cannot carry one.
    if (side !== "buy") return "invalid_bracket";
    if (hasStopLoss && !isPositiveFinite(request.stopLoss)) return "invalid_bracket";
    if (hasTakeProfit && !isPositiveFinite(request.takeProfit)) return "invalid_bracket";
    const reference = bracketReference(request, lastClose);
    if (reference !== null) {
      // The stop child faces its parent's fill bar and sells at min(open, stop). Below the reference it is
      // also below the limit of a limit buy, so it never sells above the entry price min(open, limit):
      // no gain the market did not offer. The take-profit child only starts on the next bar.
      if (isPositiveFinite(request.stopLoss) && !(request.stopLoss < reference)) return "invalid_bracket";
      if (isPositiveFinite(request.takeProfit) && !(request.takeProfit > reference)) return "invalid_bracket";
    } else if (isPositiveFinite(request.stopLoss) && isPositiveFinite(request.takeProfit)) {
      // No reference price yet (a market buy before the first close): the two levels must at least be ordered.
      if (!(request.stopLoss < request.takeProfit)) return "invalid_bracket";
    }
  }

  if (side === "sell") {
    const position = positionOf(account, request.instrumentId);
    if (!position) return "no_position";
    if (isPositiveFinite(request.qty) && request.qty > position.qty) return "exceeds_position";
  }

  return null;
}

/** Builds the stored order, keeping only the fields that mean something for its type. */
function buildOrder(request: OrderRequest, id: string, day: number): Order {
  const order: Order = {
    id,
    instrumentId: request.instrumentId,
    side: request.side,
    type: request.type,
    createdDay: day,
    status: "open",
  };
  if (isPositiveFinite(request.qty)) order.qty = request.qty;
  else if (isPositiveFinite(request.amountEur)) order.amountEur = request.amountEur;
  if (request.type === "limit" && isPositiveFinite(request.limitPrice)) order.limitPrice = request.limitPrice;
  if (request.type === "stop" && isPositiveFinite(request.stopPrice)) order.stopPrice = request.stopPrice;
  if (isPositiveFinite(request.stopLoss)) order.stopLoss = request.stopLoss;
  if (isPositiveFinite(request.takeProfit)) order.takeProfit = request.takeProfit;
  return order;
}

/**
 * Places an order after the close of `day`. The order is created on `day` and is first evaluated on a later bar.
 * Emits `order_placed`, or `order_rejected` and leaves the account untouched.
 */
export function placeOrder(scenario: Scenario, account: Account, day: number, request: OrderRequest): AccountResult {
  const reason = validateOrder(scenario, account, day, request);
  if (reason !== null) {
    return { account, events: [{ type: "order_rejected", request, reason }] };
  }
  const order = buildOrder(request, orderIdFromSeq(account.nextOrderSeq), day);
  return {
    account: { ...account, orders: [...account.orders, order], nextOrderSeq: account.nextOrderSeq + 1 },
    events: [{ type: "order_placed", order }],
  };
}

/** Cancels every open order accepted by `matches`, in creation order. */
export function cancelOpenOrders(
  account: Account,
  reason: CancelReason,
  matches: (order: Order) => boolean = () => true,
): AccountResult {
  const events: AccountEvent[] = [];
  const orders = account.orders.map((order): Order => {
    if (order.status !== "open" || !matches(order)) return order;
    events.push({ type: "order_cancelled", orderId: order.id, reason });
    return { ...order, status: "cancelled", cancelReason: reason };
  });
  if (events.length === 0) return { account, events };
  return { account: { ...account, orders }, events };
}

/** Cancels one open order at the player's request. Unknown, filled or already cancelled orders are left alone. */
export function cancelOrder(account: Account, orderId: string): AccountResult {
  return cancelOpenOrders(account, "user", (order) => order.id === orderId);
}
