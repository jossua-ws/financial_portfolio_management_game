import { orderIdFromSeq, positionOf } from "./account.ts";
import type { AccountResult } from "./account.ts";
import { barAt, findInstrument } from "./calendar.ts";
import { fxRate } from "./fx.ts";
import { decreasePosition, increasePosition } from "./portfolio.ts";
import type { Account, AccountEvent, Bar, CancelReason, Fill, Order, Scenario } from "./types.ts";

/**
 * A buy that cash shortage shrinks below this EUR notional is cancelled instead of filled.
 * Placement refuses a buy that asks for less to begin with (see `validateOrder`).
 */
export const MIN_BUY_NOTIONAL_EUR = 1;

/**
 * A sell that would leave less than this fraction of the position sells the whole position instead,
 * so that floating-point residue never survives as a ghost position.
 */
export const POSITION_DUST_RATIO = 1e-9;

/**
 * The price an order fills at on a bar, in the quote currency, or null when the bar does not trigger it.
 *
 * - market: at the open.
 * - buy limit: when low <= limit, at min(open, limit).
 * - sell limit (take-profit): when high >= limit, at max(open, limit).
 * - stop (sell): when low <= stop, at min(open, stop); a gap below the stop fills at the open.
 */
export function fillPrice(order: Pick<Order, "side" | "type" | "limitPrice" | "stopPrice">, bar: Bar): number | null {
  switch (order.type) {
    case "market":
      return bar.o;
    case "limit": {
      const limit = order.limitPrice;
      if (limit === undefined) return null;
      if (order.side === "buy") return bar.l <= limit ? Math.min(bar.o, limit) : null;
      return bar.h >= limit ? Math.max(bar.o, limit) : null;
    }
    case "stop": {
      const stop = order.stopPrice;
      if (stop === undefined || order.side !== "sell") return null;
      return bar.l <= stop ? Math.min(bar.o, stop) : null;
    }
  }
}

interface BuySize {
  qty: number;
  notionalEur: number;
  feeEur: number;
  totalEur: number;
}

/**
 * Sizes a buy from an all-in EUR budget: qty = budget / (price * fx * (1 + feeRate)).
 * The EUR amounts are derived from the budget itself, so exactly the budget leaves the cash,
 * and spending all the cash leaves exactly zero rather than a rounding residue of either sign.
 */
function sizeFromBudget(budgetEur: number, unitEur: number, feeRate: number): BuySize {
  const notionalEur = budgetEur / (1 + feeRate);
  return {
    qty: budgetEur / (unitEur * (1 + feeRate)),
    notionalEur,
    feeEur: budgetEur - notionalEur,
    totalEur: budgetEur,
  };
}

/**
 * Sizes a buy at fill time. `unitEur` is the EUR price of one unit, fees excluded.
 * Open orders reserve no cash, so the cash is only known here: when it falls short, the quantity shrinks
 * to what the cash allows, and the order is given up (null) when that is worth less than 1 EUR.
 */
export function sizeBuy(
  order: Pick<Order, "qty" | "amountEur">,
  unitEur: number,
  feeRate: number,
  cashEur: number,
): BuySize | null {
  let wanted: BuySize;
  if (order.qty !== undefined) {
    const notionalEur = order.qty * unitEur;
    const feeEur = notionalEur * feeRate;
    wanted = { qty: order.qty, notionalEur, feeEur, totalEur: notionalEur + feeEur };
  } else {
    wanted = sizeFromBudget(order.amountEur ?? 0, unitEur, feeRate);
  }
  if (wanted.totalEur <= cashEur) return wanted.qty > 0 ? wanted : null;
  const affordable = sizeFromBudget(Math.max(cashEur, 0), unitEur, feeRate);
  return affordable.notionalEur >= MIN_BUY_NOTIONAL_EUR ? affordable : null;
}

interface DayContext {
  scenario: Scenario;
  day: number;
  /** Working copy of the account: its containers are fresh, its orders and positions are replaced, never edited. */
  draft: Account;
  events: AccountEvent[];
}

function cancelAt(ctx: DayContext, index: number, reason: CancelReason): void {
  const order = ctx.draft.orders[index];
  if (!order || order.status !== "open") return;
  ctx.draft.orders[index] = { ...order, status: "cancelled", cancelReason: reason };
  ctx.events.push({ type: "order_cancelled", orderId: order.id, reason });
}

function addBracketChild(ctx: DayContext, parent: Order, qty: number, kind: "stop" | "limit", price: number): void {
  const { draft, day, events } = ctx;
  const child: Order = {
    id: orderIdFromSeq(draft.nextOrderSeq),
    instrumentId: parent.instrumentId,
    side: "sell",
    type: kind,
    qty,
    createdDay: day,
    status: "open",
    ocoGroup: `oco-${parent.id}`,
    parentId: parent.id,
  };
  if (kind === "stop") child.stopPrice = price;
  else child.limitPrice = price;
  draft.nextOrderSeq += 1;
  draft.orders.push(child);
  events.push({ type: "order_placed", order: child });
}

function executeBuy(ctx: DayContext, index: number, order: Order, price: number): void {
  const { scenario, day, draft, events } = ctx;
  const instrument = findInstrument(scenario, order.instrumentId);
  if (!instrument) return;
  const fx = fxRate(scenario, instrument.quoteCcy, day);
  const size = sizeBuy(order, price * fx, scenario.feeRate, draft.cashEur);
  if (!size) {
    cancelAt(ctx, index, "insufficient_cash");
    return;
  }

  draft.cashEur -= size.totalEur;
  draft.feesPaidEur += size.feeEur;
  draft.positions[order.instrumentId] = increasePosition(
    positionOf(draft, order.instrumentId),
    order.instrumentId,
    size.qty,
    price,
    size.notionalEur,
  );
  const fill: Fill = {
    orderId: order.id,
    instrumentId: order.instrumentId,
    side: "buy",
    day,
    qty: size.qty,
    price,
    fx,
    feeEur: size.feeEur,
    cashDeltaEur: -size.totalEur,
    trigger: order.type,
  };
  draft.fills.push(fill);
  draft.orders[index] = { ...order, status: "filled" };
  events.push({ type: "fill", fill });

  if (order.stopLoss !== undefined) addBracketChild(ctx, order, size.qty, "stop", order.stopLoss);
  if (order.takeProfit !== undefined) addBracketChild(ctx, order, size.qty, "limit", order.takeProfit);
}

function executeSell(ctx: DayContext, index: number, order: Order, price: number): void {
  const { scenario, day, draft, events } = ctx;
  const instrument = findInstrument(scenario, order.instrumentId);
  if (!instrument) return;
  const position = positionOf(draft, order.instrumentId);
  if (!position) {
    cancelAt(ctx, index, "position_closed");
    return;
  }

  // Long only: never sell more than what is held.
  let qty = Math.min(order.qty ?? 0, position.qty);
  if (position.qty - qty <= position.qty * POSITION_DUST_RATIO) qty = position.qty;
  if (!(qty > 0)) {
    cancelAt(ctx, index, "position_closed");
    return;
  }

  const fx = fxRate(scenario, instrument.quoteCcy, day);
  const notionalEur = qty * price * fx;
  const feeEur = notionalEur * scenario.feeRate;
  const { position: remaining, costSoldEur } = decreasePosition(position, qty);
  const realizedPnlEur = notionalEur - costSoldEur;

  draft.cashEur += notionalEur - feeEur;
  draft.feesPaidEur += feeEur;
  draft.realizedPnlEur += realizedPnlEur;
  if (remaining) draft.positions[order.instrumentId] = remaining;
  else delete draft.positions[order.instrumentId];

  const fill: Fill = {
    orderId: order.id,
    instrumentId: order.instrumentId,
    side: "sell",
    day,
    qty,
    price,
    fx,
    feeEur,
    cashDeltaEur: notionalEur - feeEur,
    realizedPnlEur,
    trigger: order.type,
  };
  draft.fills.push(fill);
  draft.orders[index] = { ...order, status: "filled" };
  events.push({ type: "fill", fill });

  // One OCO sibling filled: the others are void.
  if (order.ocoGroup !== undefined) {
    draft.orders.forEach((other, otherIndex) => {
      if (other.status === "open" && other.ocoGroup === order.ocoGroup) cancelAt(ctx, otherIndex, "oco");
    });
  }

  // Remaining sells on this instrument can never exceed what is left of the position.
  draft.orders.forEach((other, otherIndex) => {
    if (other.status !== "open" || other.side !== "sell" || other.instrumentId !== order.instrumentId) return;
    if (!remaining) cancelAt(ctx, otherIndex, "position_closed");
    else if ((other.qty ?? 0) > remaining.qty) draft.orders[otherIndex] = { ...other, qty: remaining.qty };
  });
}

function evaluate(ctx: DayContext, index: number): void {
  const order = ctx.draft.orders[index];
  if (!order || order.status !== "open") return;
  // No bar: that market is closed today, the order simply waits.
  const bar = barAt(ctx.scenario, order.instrumentId, ctx.day);
  if (!bar) return;
  const price = fillPrice(order, bar);
  if (price === null || !Number.isFinite(price) || price <= 0) return;
  if (order.side === "buy") executeBuy(ctx, index, order, price);
  else executeSell(ctx, index, order, price);
}

/** Evaluates, in creation order, the orders that were open and matching when the phase started. */
function runPhase(ctx: DayContext, matches: (order: Order, index: number) => boolean): void {
  const candidates: number[] = [];
  ctx.draft.orders.forEach((order, index) => {
    if (order.status === "open" && matches(order, index)) candidates.push(index);
  });
  for (const index of candidates) evaluate(ctx, index);
}

/**
 * Evaluates the open orders against the bars of `day`.
 *
 * An order created on day D is only evaluated on days > D. Within a day the order is fixed:
 * market sells, market buys, stops, limit sells, limit buys; creation order inside each group.
 * A stop-loss and a take-profit touched on the same bar therefore resolve to the stop-loss.
 *
 * Bracket children are created on their parent's fill day. Deliberately pessimistic exception to the
 * creation-bar rule: the stop child is evaluated on that same bar, the take-profit child is not.
 */
export function processDay(scenario: Scenario, account: Account, day: number): AccountResult {
  if (!account.orders.some((order) => order.status === "open")) return { account, events: [] };

  const ctx: DayContext = {
    scenario,
    day,
    draft: {
      ...account,
      positions: { ...account.positions },
      orders: [...account.orders],
      fills: [...account.fills],
    },
    events: [],
  };

  const isOlder = (order: Order): boolean => order.createdDay < day;
  const isBracketStopOfToday = (order: Order): boolean =>
    order.type === "stop" && order.parentId !== undefined && order.createdDay === day;

  runPhase(ctx, (order) => order.type === "market" && order.side === "sell" && isOlder(order));
  runPhase(ctx, (order) => order.type === "market" && order.side === "buy" && isOlder(order));
  runPhase(ctx, (order) => (order.type === "stop" && isOlder(order)) || isBracketStopOfToday(order));
  runPhase(ctx, (order) => order.type === "limit" && order.side === "sell" && isOlder(order));
  const firstChildOfLimitBuys = ctx.draft.orders.length;
  runPhase(ctx, (order) => order.type === "limit" && order.side === "buy" && isOlder(order));
  // Stop children of the limit buys that just filled: they too face their parent's fill bar.
  runPhase(ctx, (order, index) => index >= firstChildOfLimitBuys && isBracketStopOfToday(order));

  if (ctx.events.length === 0) return { account, events: [] };
  return { account: ctx.draft, events: ctx.events };
}
