import { describe, expect, it } from "vitest";
import { createAccount } from "./account.ts";
import { MIN_BUY_NOTIONAL_EUR } from "./fills.ts";
import { cancelOpenOrders, cancelOrder, placeOrder, validateOrder } from "./orders.ts";
import { advance, cancellationsOf, createRng, fillsOf, makeScenario, place, placedOf, play, rejectionsOf } from "./testing/scenario.ts";
import type { Account, OrderRequest } from "./types.ts";

// Last known close at day 1 is 100 for X; Y has not traded yet on day 1.
const scenario = makeScenario({
  bars: { X: [90, [95, 101, 94, 100], 100, 100], Y: [null, null, 50, 50] },
});

const empty = createAccount(10_000);
const holding: Account = {
  ...empty,
  positions: { X: { instrumentId: "X", qty: 10, avgPriceNative: 90, costEur: 900 } },
};

const reject = (request: OrderRequest, account: Account = empty, day = 1) =>
  rejectionsOf(placeOrder(scenario, account, day, request).events);

describe("placeOrder", () => {
  it("creates an open order on the placement day and emits order_placed", () => {
    const request: OrderRequest = { instrumentId: "X", side: "buy", type: "limit", qty: 3, limitPrice: 97 };
    const { account, events } = placeOrder(scenario, empty, 1, request);
    const expected = { ...request, id: "o1", createdDay: 1, status: "open" };
    expect(events).toEqual([{ type: "order_placed", order: expected }]);
    expect(account.orders).toEqual([expected]);
    expect(account.nextOrderSeq).toBe(2);
    expect(account.cashEur).toBe(10_000);
  });

  it("numbers orders in creation order", () => {
    let account = empty;
    for (let index = 0; index < 3; index++) {
      account = placeOrder(scenario, account, 1, { instrumentId: "X", side: "buy", type: "market", qty: 1 }).account;
    }
    expect(account.orders.map((order) => order.id)).toEqual(["o1", "o2", "o3"]);
  });

  it("does not touch the account and does not consume an id when it rejects", () => {
    const request: OrderRequest = { instrumentId: "NOPE", side: "buy", type: "market", qty: 1 };
    const { account, events } = placeOrder(scenario, empty, 1, request);
    expect(account).toBe(empty);
    expect(events).toEqual([{ type: "order_rejected", request, reason: "unknown_instrument" }]);
  });

  it("keeps only the price fields that mean something for the order type", () => {
    const { events } = placeOrder(scenario, empty, 1, {
      instrumentId: "X",
      side: "buy",
      type: "market",
      amountEur: 500,
      limitPrice: 97,
      stopPrice: 80,
    });
    expect(placedOf(events)).toEqual([
      { id: "o1", instrumentId: "X", side: "buy", type: "market", amountEur: 500, createdDay: 1, status: "open" },
    ]);
  });

  it("accepts every valid shape", () => {
    const valid: Array<[OrderRequest, Account]> = [
      [{ instrumentId: "X", side: "buy", type: "market", qty: 0.05 }, empty],
      [{ instrumentId: "X", side: "buy", type: "market", amountEur: 50_000 }, empty],
      [{ instrumentId: "X", side: "buy", type: "limit", amountEur: 100, limitPrice: 120 }, empty],
      [{ instrumentId: "X", side: "buy", type: "market", qty: 1, stopLoss: 99.99, takeProfit: 100.01 }, empty],
      [{ instrumentId: "X", side: "buy", type: "market", qty: 1, stopLoss: 80 }, empty],
      [{ instrumentId: "X", side: "buy", type: "market", qty: 1, takeProfit: 130 }, empty],
      [{ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 95, stopLoss: 90, takeProfit: 110 }, empty],
      [{ instrumentId: "X", side: "sell", type: "market", qty: 10 }, holding],
      [{ instrumentId: "X", side: "sell", type: "limit", qty: 4, limitPrice: 120 }, holding],
      [{ instrumentId: "X", side: "sell", type: "stop", qty: 4, stopPrice: 85 }, holding],
    ];
    for (const [request, account] of valid) {
      expect(validateOrder(scenario, account, 1, request), JSON.stringify(request)).toBeNull();
    }
  });

  it("rejects an unknown instrument", () => {
    expect(reject({ instrumentId: "Z", side: "buy", type: "market", qty: 1 })).toEqual(["unknown_instrument"]);
    expect(reject({ instrumentId: "toString", side: "buy", type: "market", qty: 1 })).toEqual(["unknown_instrument"]);
  });

  it("rejects a stop on the buy side", () => {
    expect(reject({ instrumentId: "X", side: "buy", type: "stop", qty: 1, stopPrice: 110 })).toEqual(["stop_must_be_sell"]);
  });

  it("rejects an amount on a sell", () => {
    expect(reject({ instrumentId: "X", side: "sell", type: "market", amountEur: 100 }, holding)).toEqual([
      "amount_not_allowed_for_sell",
    ]);
    expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 1, amountEur: 100 }, holding)).toEqual([
      "amount_not_allowed_for_sell",
    ]);
  });

  it.each([
    ["neither qty nor amount", {}],
    ["both qty and amount", { qty: 1, amountEur: 100 }],
    ["zero qty", { qty: 0 }],
    ["negative qty", { qty: -1 }],
    ["NaN qty", { qty: Number.NaN }],
    ["infinite qty", { qty: Number.POSITIVE_INFINITY }],
    ["zero amount", { amountEur: 0 }],
    ["negative amount", { amountEur: -50 }],
    ["infinite amount", { amountEur: Number.POSITIVE_INFINITY }],
  ])("rejects an invalid quantity: %s", (_name, sizing) => {
    expect(reject({ instrumentId: "X", side: "buy", type: "market", ...sizing })).toEqual(["invalid_quantity"]);
  });

  it("rejects a sell without any quantity", () => {
    expect(reject({ instrumentId: "X", side: "sell", type: "market" }, holding)).toEqual(["invalid_quantity"]);
  });

  describe("dust buys", () => {
    // US is quoted in USD; the fixing is 0.5 EUR on day 0 and 0.8 EUR on day 1.
    const usd = makeScenario({ bars: { US: [100, 100, 100] }, quoteCcy: { US: "USD" }, fx: [0.5, 0.8, 0.8] });

    it("rejects an amount under the minimum notional, and accepts the minimum itself", () => {
      expect(MIN_BUY_NOTIONAL_EUR).toBe(1);
      for (const type of ["market", "limit"] as const) {
        const base: OrderRequest = { instrumentId: "X", side: "buy", type, limitPrice: 95 };
        expect(reject({ ...base, amountEur: 0.99 })).toEqual(["invalid_quantity"]);
        expect(reject({ ...base, amountEur: 0.004 })).toEqual(["invalid_quantity"]);
        expect(reject({ ...base, amountEur: 1 })).toEqual([]);
      }
    });

    it("prices the quantity of a market buy at the last close", () => {
      const base: OrderRequest = { instrumentId: "X", side: "buy", type: "market" };
      // Last close 100 on day 1, 90 on day 0.
      expect(reject({ ...base, qty: 0.0099 })).toEqual(["invalid_quantity"]);
      expect(reject({ ...base, qty: 0.01 })).toEqual([]);
      expect(reject({ ...base, qty: 0.011 }, empty, 0)).toEqual(["invalid_quantity"]);
      expect(reject({ ...base, qty: 0.012 }, empty, 0)).toEqual([]);
    });

    it("prices the quantity of a limit buy at the highest price it can fill at", () => {
      const base: OrderRequest = { instrumentId: "X", side: "buy", type: "limit" };
      // Limit below the market: 0.019 is worth 1.90 EUR at the last close, but 0.95 EUR at the limit.
      expect(reject({ ...base, qty: 0.019, limitPrice: 50 })).toEqual(["invalid_quantity"]);
      expect(reject({ ...base, qty: 0.02, limitPrice: 50 })).toEqual([]);
      // Limit above the market: the buy fills around the last close, where 0.006 is worth 0.60 EUR,
      // not the 1.20 EUR its limit suggests.
      expect(reject({ ...base, qty: 0.006, limitPrice: 200 })).toEqual(["invalid_quantity"]);
      expect(reject({ ...base, qty: 0.01, limitPrice: 200 })).toEqual([]);
    });

    it("converts a USD notional at the fixing of the placement day", () => {
      const base: OrderRequest = { instrumentId: "US", side: "buy", type: "market", qty: 0.015 };
      // 1.50 USD: 0.75 EUR on day 0, 1.20 EUR on day 1.
      expect(validateOrder(usd, empty, 0, base)).toBe("invalid_quantity");
      expect(validateOrder(usd, empty, 1, base)).toBeNull();
      expect(validateOrder(usd, empty, 0, { ...base, type: "limit", limitPrice: 100 })).toBe("invalid_quantity");
      expect(validateOrder(usd, empty, 1, { ...base, type: "limit", limitPrice: 100 })).toBeNull();
      // An amount is already in EUR: the fixing plays no part.
      expect(validateOrder(usd, empty, 0, { instrumentId: "US", side: "buy", type: "market", amountEur: 1 })).toBeNull();
    });

    it("lets the order through when there is no price to estimate with", () => {
      // Y has no close yet on day 1: a market buy cannot be priced, a limit buy can.
      expect(reject({ instrumentId: "Y", side: "buy", type: "market", qty: 0.000001 })).toEqual([]);
      expect(reject({ instrumentId: "Y", side: "buy", type: "limit", qty: 0.000001, limitPrice: 50 })).toEqual(["invalid_quantity"]);
      // An amount needs no price.
      expect(reject({ instrumentId: "Y", side: "buy", type: "market", amountEur: 0.5 })).toEqual(["invalid_quantity"]);
    });

    it("lets the order through, without throwing, when there is no fixing for the day", () => {
      const dust: OrderRequest = { instrumentId: "US", side: "buy", type: "limit", qty: 0.000001, limitPrice: 100 };
      // Day -1 is where a game without warm-up history starts; day 99 is out of range.
      expect(validateOrder(usd, empty, -1, dust)).toBeNull();
      expect(validateOrder(usd, empty, 99, dust)).toBeNull();
      const broken = makeScenario({ bars: { US: [100, 100] }, quoteCcy: { US: "USD" }, fx: [Number.NaN, 0] });
      expect(validateOrder(broken, empty, 0, dust)).toBeNull();
      expect(validateOrder(broken, empty, 1, dust)).toBeNull();
      expect(validateOrder(broken, empty, 1, { ...dust, type: "market" })).toBeNull();
    });

    it("reports a missing limit price rather than guessing a notional", () => {
      expect(reject({ instrumentId: "X", side: "buy", type: "limit", qty: 0.000001 })).toEqual(["invalid_price"]);
    });

    it("does not apply to sells: any part of a position can be sold", () => {
      expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 0.000001 }, holding)).toEqual([]);
      expect(reject({ instrumentId: "X", side: "sell", type: "limit", qty: 0.000001, limitPrice: 120 }, holding)).toEqual([]);
    });
  });

  it.each([
    ["limit without a price", { type: "limit" }],
    ["limit at zero", { type: "limit", limitPrice: 0 }],
    ["negative limit", { type: "limit", limitPrice: -5 }],
    ["NaN limit", { type: "limit", limitPrice: Number.NaN }],
    ["infinite limit", { type: "limit", limitPrice: Number.POSITIVE_INFINITY }],
    ["stop without a price", { type: "stop" }],
    ["stop at zero", { type: "stop", stopPrice: 0 }],
    ["stop with only a limit price", { type: "stop", limitPrice: 95 }],
  ] as const)("rejects an invalid price: %s", (_name, pricing) => {
    expect(reject({ instrumentId: "X", side: "sell", qty: 1, ...pricing }, holding)).toEqual(["invalid_price"]);
  });

  it.each([
    ["stop-loss at the last close", { stopLoss: 100 }],
    ["stop-loss above the last close", { stopLoss: 101 }],
    ["take-profit at the last close", { takeProfit: 100 }],
    ["take-profit below the last close", { takeProfit: 99 }],
    ["stop-loss at zero", { stopLoss: 0 }],
    ["negative stop-loss", { stopLoss: -1, takeProfit: 110 }],
    ["negative take-profit", { takeProfit: -1 }],
    ["NaN take-profit", { stopLoss: 90, takeProfit: Number.NaN }],
    ["infinite take-profit", { takeProfit: Number.POSITIVE_INFINITY }],
  ])("rejects an invalid bracket: %s", (_name, bracket) => {
    expect(reject({ instrumentId: "X", side: "buy", type: "market", qty: 1, ...bracket })).toEqual(["invalid_bracket"]);
  });

  it("checks the bracket against the last known close at or before the placement day", () => {
    // On day 0 the last close is 90: a stop-loss at 95 is above it.
    expect(reject({ instrumentId: "X", side: "buy", type: "market", qty: 1, stopLoss: 95 }, empty, 0)).toEqual(["invalid_bracket"]);
    expect(reject({ instrumentId: "X", side: "buy", type: "market", qty: 1, stopLoss: 95 }, empty, 1)).toEqual([]);
  });

  it("only requires ordered levels when the instrument has no close yet", () => {
    const base: OrderRequest = { instrumentId: "Y", side: "buy", type: "market", qty: 1 };
    expect(reject({ ...base, stopLoss: 40, takeProfit: 60 })).toEqual([]);
    expect(reject({ ...base, stopLoss: 60, takeProfit: 40 })).toEqual(["invalid_bracket"]);
    expect(reject({ ...base, stopLoss: 0 })).toEqual(["invalid_bracket"]);
  });

  it("rejects a bracket on a sell", () => {
    expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 1, stopLoss: 90 }, holding)).toEqual(["invalid_bracket"]);
  });

  it("rejects a limit buy whose stop-loss is not below its limit", () => {
    const base: OrderRequest = { instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 95 };
    expect(reject({ ...base, stopLoss: 97 })).toEqual(["invalid_bracket"]);
    expect(reject({ ...base, stopLoss: 95 })).toEqual(["invalid_bracket"]);
    expect(reject({ ...base, stopLoss: 94 })).toEqual([]);
  });

  describe("bracket of a limit buy", () => {
    it("accepts a take-profit between the limit and the last close when the limit is below the market", () => {
      // Last close 100: buy the dip at 80, cut at 70, take the rebound at 95.
      expect(reject({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 80, stopLoss: 70, takeProfit: 95 })).toEqual([]);
    });

    it("checks both levels against the limit when the limit is below the last close", () => {
      const base: OrderRequest = { instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 80 };
      expect(reject({ ...base, takeProfit: 80.01 })).toEqual([]);
      expect(reject({ ...base, takeProfit: 80 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, takeProfit: 75 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, stopLoss: 79.99 })).toEqual([]);
      expect(reject({ ...base, stopLoss: 80 })).toEqual(["invalid_bracket"]);
      // Below the last close is not enough: 90 is above the entry.
      expect(reject({ ...base, stopLoss: 90 })).toEqual(["invalid_bracket"]);
    });

    it("checks both levels against the last close when the limit is above it", () => {
      // The buy will fill around 100, not at 120.
      const base: OrderRequest = { instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 120 };
      expect(reject({ ...base, stopLoss: 99, takeProfit: 105 })).toEqual([]);
      expect(reject({ ...base, stopLoss: 100 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, stopLoss: 110 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, takeProfit: 100 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, takeProfit: 99 })).toEqual(["invalid_bracket"]);
    });

    it("checks both levels against the limit alone when the instrument has no close yet", () => {
      const base: OrderRequest = { instrumentId: "Y", side: "buy", type: "limit", qty: 1, limitPrice: 50 };
      expect(reject({ ...base, stopLoss: 49, takeProfit: 51 })).toEqual([]);
      expect(reject({ ...base, stopLoss: 50 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, takeProfit: 50 })).toEqual(["invalid_bracket"]);
      // Ordered levels are not enough once the limit gives a reference.
      expect(reject({ ...base, stopLoss: 55, takeProfit: 60 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, stopLoss: 30, takeProfit: 40 })).toEqual(["invalid_bracket"]);
    });

    it("leaves the rule of a market buy as it was: both levels against the last close", () => {
      const base: OrderRequest = { instrumentId: "X", side: "buy", type: "market", qty: 1 };
      expect(reject({ ...base, stopLoss: 70, takeProfit: 95 })).toEqual(["invalid_bracket"]);
      expect(reject({ ...base, stopLoss: 70, takeProfit: 105 })).toEqual([]);
    });
  });

  describe("no free gain on the fill bar", () => {
    const dipBuy: OrderRequest = { instrumentId: "X", side: "buy", type: "limit", qty: 10, limitPrice: 80, stopLoss: 70, takeProfit: 95 };

    it("sells at the stop, at a loss, when the fill bar goes through the limit, the stop and the take-profit", () => {
      const wide = makeScenario({ bars: { X: [100, [100, 101, 60, 96], 96] } });
      const { state, events } = play(wide, [place(dipBuy), advance()]);
      expect(fillsOf(events).map((fill) => [fill.orderId, fill.price, fill.trigger])).toEqual([
        ["o1", 80, "limit"],
        ["o2", 70, "stop"],
      ]);
      expect(cancellationsOf(events)).toEqual([{ orderId: "o3", reason: "oco" }]);
      expect(state.account.realizedPnlEur).toBe(-100);
    });

    it("sells at the open, for nothing, when the fill bar opens below the stop", () => {
      const gap = makeScenario({ bars: { X: [100, [65, 96, 64, 95], 95] } });
      const { state, events } = play(gap, [place(dipBuy), advance()]);
      expect(fillsOf(events).map((fill) => [fill.orderId, fill.price])).toEqual([
        ["o1", 65],
        ["o2", 65],
      ]);
      expect(state.account.realizedPnlEur).toBe(0);
    });

    it("leaves a take-profit below the last close for a later bar, where it sells at a price that traded", () => {
      // The fill bar comes back to 96, above the take-profit: the child is not evaluated on that bar.
      const rebound = makeScenario({ bars: { X: [100, [100, 101, 75, 96], [94, 97, 93, 96], 96] } });
      const first = play(rebound, [place(dipBuy), advance()]);
      expect(fillsOf(first.events).map((fill) => [fill.orderId, fill.price])).toEqual([["o1", 80]]);
      expect(first.state.account.orders.map((order) => order.status)).toEqual(["filled", "open", "open"]);

      const second = play(rebound, [advance()], first.state);
      expect(fillsOf(second.events).map((fill) => [fill.orderId, fill.day, fill.price])).toEqual([["o3", 2, 95]]);
      expect(second.state.account.realizedPnlEur).toBe(150);
    });

    it("never realizes a gain on the bar a bracketed buy fills on, whatever the bar and the levels (seeded)", () => {
      const rng = createRng(20_261_208);
      const seen = { accepted: 0, limitFills: 0, marketFills: 0, stopped: 0, belowMarketTakeProfits: 0 };

      for (let round = 0; round < 3_000; round++) {
        const lastClose = 50 + rng() * 100;
        const o = lastClose * (0.6 + rng() * 0.7);
        const c = o * (0.8 + rng() * 0.4);
        const h = Math.max(o, c) * (1 + rng() * 0.25);
        const l = Math.min(o, c) * (1 - rng() * 0.35);
        // Day 1 is the last day of the scenario: only the fill bar is played.
        const oneBar = makeScenario({ bars: { X: [lastClose, [o, h, l, c]] } });

        const request: OrderRequest = { instrumentId: "X", side: "buy", type: rng() < 0.3 ? "market" : "limit", qty: 10 };
        if (request.type === "limit") request.limitPrice = lastClose * (0.6 + rng() * 0.7);
        if (rng() < 0.9) request.stopLoss = lastClose * (0.5 + rng() * 0.7);
        if (rng() < 0.9) request.takeProfit = lastClose * (0.5 + rng() * 0.8);

        const { state, events } = play(oneBar, [place(request), advance()]);
        if (rejectionsOf(events).length > 0) continue;
        seen.accepted += 1;
        if (request.takeProfit !== undefined && request.takeProfit < lastClose) seen.belowMarketTakeProfits += 1;

        const fills = fillsOf(events);
        const buy = fills.find((fill) => fill.side === "buy");
        if (!buy) {
          expect(fills).toEqual([]);
          continue;
        }
        if (buy.trigger === "limit") seen.limitFills += 1;
        else seen.marketFills += 1;
        for (const sell of fills.filter((fill) => fill.side === "sell")) {
          seen.stopped += 1;
          // Only the stop child may fill on that bar, and never above the entry price.
          expect(sell.trigger).toBe("stop");
          expect(sell.price).toBeLessThanOrEqual(buy.price);
          expect(sell.realizedPnlEur).toBeLessThanOrEqual(0);
        }
        expect(state.account.realizedPnlEur).toBeLessThanOrEqual(0);
      }

      // The generator must reach the cases the rule is about.
      expect(seen.accepted).toBeGreaterThan(500);
      expect(seen.limitFills).toBeGreaterThan(150);
      expect(seen.marketFills).toBeGreaterThan(100);
      expect(seen.stopped).toBeGreaterThan(100);
      expect(seen.belowMarketTakeProfits).toBeGreaterThan(50);
    });
  });

  it("rejects a sell without a position", () => {
    expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 1 })).toEqual(["no_position"]);
    expect(reject({ instrumentId: "Y", side: "sell", type: "stop", qty: 1, stopPrice: 40 }, holding)).toEqual(["no_position"]);
  });

  it("rejects a sell larger than the position", () => {
    expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 10.000001 }, holding)).toEqual(["exceeds_position"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "market", qty: 10 }, holding)).toEqual([]);
  });

  it("does not count pending sells against the position", () => {
    const first = placeOrder(scenario, holding, 1, { instrumentId: "X", side: "sell", type: "limit", qty: 10, limitPrice: 120 });
    const second = placeOrder(scenario, first.account, 1, { instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 80 });
    expect(rejectionsOf(second.events)).toEqual([]);
    expect(second.account.orders.map((order) => order.status)).toEqual(["open", "open"]);
  });

  it("reports the first failing rule when several are broken", () => {
    expect(reject({ instrumentId: "Z", side: "buy", type: "stop", amountEur: -1 })).toEqual(["unknown_instrument"]);
    expect(reject({ instrumentId: "X", side: "buy", type: "stop", amountEur: -1 })).toEqual(["stop_must_be_sell"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "limit", amountEur: -1 })).toEqual(["amount_not_allowed_for_sell"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "limit", qty: -1 })).toEqual(["invalid_quantity"]);
    // A dust buy is a quantity problem: it comes before its bracket.
    expect(reject({ instrumentId: "X", side: "buy", type: "limit", qty: 0.001, limitPrice: 95, stopLoss: 99 })).toEqual(["invalid_quantity"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "limit", qty: 1 })).toEqual(["invalid_price"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "limit", qty: 1, limitPrice: 110, takeProfit: 120 })).toEqual(["invalid_bracket"]);
    expect(reject({ instrumentId: "X", side: "sell", type: "limit", qty: 1, limitPrice: 110 })).toEqual(["no_position"]);
  });
});

describe("cancelOrder", () => {
  const placed = placeOrder(scenario, empty, 1, { instrumentId: "X", side: "buy", type: "market", qty: 1 }).account;

  it("cancels an open order with the reason user", () => {
    const { account, events } = cancelOrder(placed, "o1");
    expect(events).toEqual([{ type: "order_cancelled", orderId: "o1", reason: "user" }]);
    expect(account.orders).toEqual([{ ...placed.orders[0], status: "cancelled", cancelReason: "user" }]);
    expect(placed.orders[0]?.status).toBe("open");
  });

  it("ignores an unknown order", () => {
    const result = cancelOrder(placed, "o42");
    expect(result.events).toEqual([]);
    expect(result.account).toBe(placed);
  });

  it("ignores an order that is no longer open", () => {
    const cancelled = cancelOrder(placed, "o1").account;
    const again = cancelOrder(cancelled, "o1");
    expect(again.events).toEqual([]);
    expect(again.account).toBe(cancelled);
  });

  it("cancels every open order when asked to, in creation order", () => {
    const two = placeOrder(scenario, placed, 1, { instrumentId: "X", side: "buy", type: "market", qty: 2 }).account;
    const { account, events } = cancelOpenOrders(two, "session_finished");
    expect(events).toEqual([
      { type: "order_cancelled", orderId: "o1", reason: "session_finished" },
      { type: "order_cancelled", orderId: "o2", reason: "session_finished" },
    ]);
    expect(account.orders.map((order) => order.cancelReason)).toEqual(["session_finished", "session_finished"]);
  });
});
