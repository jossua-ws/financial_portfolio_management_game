import { describe, expect, it } from "vitest";
import { createAccount, openOrders, orderIdFromSeq, positionOf } from "./account.ts";
import type { Account } from "./types.ts";

describe("account", () => {
  it("starts with the cash and nothing else", () => {
    expect(createAccount(2_500)).toEqual({
      cashEur: 2_500,
      positions: {},
      orders: [],
      fills: [],
      feesPaidEur: 0,
      realizedPnlEur: 0,
      nextOrderSeq: 1,
    });
  });

  it("returns independent books on every call", () => {
    const first = createAccount(100);
    const second = createAccount(100);
    expect(first).not.toBe(second);
    expect(first.orders).not.toBe(second.orders);
    expect(first.positions).not.toBe(second.positions);
  });

  it("derives order ids from the sequence", () => {
    expect([1, 2, 10].map(orderIdFromSeq)).toEqual(["o1", "o2", "o10"]);
  });

  it("reads positions by instrument without being fooled by inherited keys", () => {
    const account: Account = {
      ...createAccount(0),
      positions: { X: { instrumentId: "X", qty: 1, avgPriceNative: 10, costEur: 10 } },
    };
    expect(positionOf(account, "X")?.qty).toBe(1);
    expect(positionOf(account, "Y")).toBeUndefined();
    expect(positionOf(account, "constructor")).toBeUndefined();
  });

  it("lists open orders in creation order", () => {
    const account: Account = {
      ...createAccount(0),
      orders: [
        { id: "o1", instrumentId: "X", side: "buy", type: "market", qty: 1, createdDay: 0, status: "filled" },
        { id: "o2", instrumentId: "X", side: "buy", type: "market", qty: 1, createdDay: 0, status: "open" },
        { id: "o3", instrumentId: "X", side: "buy", type: "market", qty: 1, createdDay: 0, status: "cancelled", cancelReason: "user" },
        { id: "o4", instrumentId: "X", side: "buy", type: "market", qty: 1, createdDay: 1, status: "open" },
      ],
    };
    expect(openOrders(account).map((order) => order.id)).toEqual(["o2", "o4"]);
  });
});
