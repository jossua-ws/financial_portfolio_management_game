import type { Account, AccountEvent, Order, Position } from "./types.ts";

/** What every account operation returns: the new books and what happened. The input account is never mutated. */
export interface AccountResult {
  account: Account;
  events: AccountEvent[];
}

export function createAccount(startingCashEur: number): Account {
  return {
    cashEur: startingCashEur,
    positions: {},
    orders: [],
    fills: [],
    feesPaidEur: 0,
    realizedPnlEur: 0,
    nextOrderSeq: 1,
  };
}

/** Order ids are derived from the account's sequence, so they are deterministic and sort in creation order. */
export function orderIdFromSeq(seq: number): string {
  return `o${seq}`;
}

/** The position held on an instrument, or undefined. Long only: a position always has qty > 0. */
export function positionOf(account: Account, instrumentId: string): Position | undefined {
  return Object.hasOwn(account.positions, instrumentId) ? account.positions[instrumentId] : undefined;
}

/** Open orders, in creation order. */
export function openOrders(account: Account): Order[] {
  return account.orders.filter((order) => order.status === "open");
}
