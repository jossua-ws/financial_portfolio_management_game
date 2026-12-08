import { describe, expect, it } from "vitest";
import { createAccount } from "./account.ts";
import { fillPrice, processDay, sizeBuy } from "./fills.ts";
import { placeOrder } from "./orders.ts";
import { valuation } from "./portfolio.ts";
import {
  advance,
  bar,
  cancellationsOf,
  fillsOf,
  makeScenario,
  place,
  placedOf,
  play,
} from "./testing/scenario.ts";
import type { Account, Order, OrderRequest } from "./types.ts";

const buyMarket = (qty: number, extra: Partial<OrderRequest> = {}): OrderRequest => ({
  instrumentId: "X",
  side: "buy",
  type: "market",
  qty,
  ...extra,
});

const sellMarket = (qty: number, extra: Partial<OrderRequest> = {}): OrderRequest => ({
  instrumentId: "X",
  side: "sell",
  type: "market",
  qty,
  ...extra,
});

const orderOf = (account: Account, id: string): Order | undefined => account.orders.find((order) => order.id === id);

describe("fillPrice", () => {
  const normal = bar(100, 105, 95, 102);
  const gapDown = bar(90, 92, 88, 91);
  const gapUp = bar(108, 109, 107, 108);

  it.each([
    { name: "market buy fills at the open", order: { side: "buy", type: "market" }, on: normal, expected: 100 },
    { name: "market sell fills at the open", order: { side: "sell", type: "market" }, on: normal, expected: 100 },
    { name: "buy limit touched fills at the limit", order: { side: "buy", type: "limit", limitPrice: 97 }, on: normal, expected: 97 },
    { name: "buy limit touched exactly at the low", order: { side: "buy", type: "limit", limitPrice: 95 }, on: normal, expected: 95 },
    { name: "buy limit not reached", order: { side: "buy", type: "limit", limitPrice: 94.99 }, on: normal, expected: null },
    { name: "buy limit with a gap below fills at the open", order: { side: "buy", type: "limit", limitPrice: 95 }, on: gapDown, expected: 90 },
    { name: "sell limit touched fills at the limit", order: { side: "sell", type: "limit", limitPrice: 104 }, on: normal, expected: 104 },
    { name: "sell limit touched exactly at the high", order: { side: "sell", type: "limit", limitPrice: 105 }, on: normal, expected: 105 },
    { name: "sell limit not reached", order: { side: "sell", type: "limit", limitPrice: 105.01 }, on: normal, expected: null },
    { name: "sell limit with a gap above fills at the open", order: { side: "sell", type: "limit", limitPrice: 104 }, on: gapUp, expected: 108 },
    { name: "stop touched fills at the stop", order: { side: "sell", type: "stop", stopPrice: 96 }, on: normal, expected: 96 },
    { name: "stop touched exactly at the low", order: { side: "sell", type: "stop", stopPrice: 95 }, on: normal, expected: 95 },
    { name: "stop not reached", order: { side: "sell", type: "stop", stopPrice: 94.99 }, on: normal, expected: null },
    { name: "stop with a gap below fills at the open", order: { side: "sell", type: "stop", stopPrice: 95 }, on: gapDown, expected: 90 },
    { name: "a stop is never a buy", order: { side: "buy", type: "stop", stopPrice: 96 }, on: normal, expected: null },
  ] as const)("$name", ({ order, on, expected }) => {
    expect(fillPrice(order, on)).toBe(expected);
  });
});

describe("fill tables", () => {
  it("fills a stop at the open when the bar gaps down through it", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 99, 100], [90, 92, 88, 91]] } });
    const { state, events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 95 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.side, fill.day, fill.price, fill.trigger])).toEqual([
      ["buy", 1, 100, "market"],
      ["sell", 2, 90, "stop"],
    ]);
    expect(state.account.cashEur).toBe(10_000 - 1_000 + 900);
    expect(state.account.realizedPnlEur).toBe(-100);
  });

  it("fills a stop at the stop price when the bar trades through it without a gap", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 99, 100], [99, 100, 94, 96]] } });
    const { events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 95 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => fill.price)).toEqual([100, 95]);
  });

  it("resolves a stop-loss and a take-profit touched on the same bar to the stop-loss", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 99, 100], [100, 112, 94, 105]] } });
    const { state, events } = play(scenario, [place(buyMarket(10, { stopLoss: 95, takeProfit: 110 })), advance(2)]);

    expect(fillsOf(events).map((fill) => [fill.orderId, fill.day, fill.price, fill.trigger])).toEqual([
      ["o1", 1, 100, "market"],
      ["o2", 2, 95, "stop"],
    ]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o3", reason: "oco" }]);
    expect(state.account.positions).toEqual({});
    expect(state.account.realizedPnlEur).toBe(-50);
  });

  it("never evaluates an order on the bar it was created on", () => {
    // Day 1 trades down to 90: a limit at 95 placed after that close must not use that bar.
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 90, 100], [100, 101, 99, 100], [100, 101, 94, 96]] } });
    const placed = placeOrder(scenario, createAccount(10_000), 1, {
      instrumentId: "X",
      side: "buy",
      type: "limit",
      qty: 10,
      limitPrice: 95,
    });
    expect(placedOf(placed.events).map((order) => order.createdDay)).toEqual([1]);

    const sameBar = processDay(scenario, placed.account, 1);
    expect(sameBar.events).toEqual([]);
    expect(sameBar.account).toBe(placed.account);

    const untouched = processDay(scenario, placed.account, 2);
    expect(untouched.events).toEqual([]);

    const touched = processDay(scenario, placed.account, 3);
    expect(fillsOf(touched.events).map((fill) => [fill.day, fill.price])).toEqual([[3, 95]]);
  });

  it("does not fill a market order on its creation bar either", () => {
    const scenario = makeScenario({ bars: { X: [100, 101, 102] } });
    const placed = placeOrder(scenario, createAccount(10_000), 1, buyMarket(1));
    expect(processDay(scenario, placed.account, 1).events).toEqual([]);
    expect(fillsOf(processDay(scenario, placed.account, 2).events).map((fill) => fill.price)).toEqual([102]);
  });

  it.each([
    { name: "market sell", request: { type: "market" }, laterPrice: 100 },
    { name: "stop", request: { type: "stop", stopPrice: 95 }, laterPrice: 95 },
    { name: "limit sell", request: { type: "limit", limitPrice: 105 }, laterPrice: 105 },
  ] as const)("does not evaluate a $name on its creation bar, whatever that bar did", ({ request, laterPrice }) => {
    // Days 1 and 2 are the same wide bar, touching every level.
    const scenario = makeScenario({ bars: { X: [100, [100, 110, 90, 100], [100, 110, 90, 100]] } });
    const holding: Account = {
      ...createAccount(0),
      positions: { X: { instrumentId: "X", qty: 10, avgPriceNative: 100, costEur: 1_000 } },
    };
    const placed = placeOrder(scenario, holding, 1, { instrumentId: "X", side: "sell", qty: 10, ...request });
    expect(placed.account.orders.map((order) => order.status)).toEqual(["open"]);
    expect(processDay(scenario, placed.account, 1).events).toEqual([]);
    expect(processDay(scenario, placed.account, 0).events).toEqual([]);
    expect(fillsOf(processDay(scenario, placed.account, 2).events).map((fill) => fill.price)).toEqual([laterPrice]);
  });

  it("makes orders wait while the market is closed, then fills a market order at the next open", () => {
    const scenario = makeScenario({ bars: { X: [100, null, null, [103, 104, 102, 103.5]] } });
    const waiting = play(scenario, [place(buyMarket(10)), advance(2)]);
    expect(fillsOf(waiting.events)).toEqual([]);
    expect(waiting.state.account.orders.map((order) => order.status)).toEqual(["open"]);
    expect(waiting.state.equityByDay).toEqual([10_000, 10_000, 10_000]);

    const resumed = play(scenario, [advance()], waiting.state);
    expect(fillsOf(resumed.events).map((fill) => [fill.day, fill.price])).toEqual([[3, 103]]);
  });

  it("makes limit and stop orders wait on a closed day even if the surrounding bars would trigger them", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 99, 100], null, [90, 91, 89, 90]] } });
    const { events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 95 }),
      advance(2),
    ]);
    expect(fillsOf(events).map((fill) => [fill.side, fill.day, fill.price])).toEqual([
      ["buy", 1, 100],
      ["sell", 3, 90],
    ]);
  });

  it("fills a limit buy at the open when the bar gaps below the limit", () => {
    const scenario = makeScenario({ bars: { X: [100, [92, 93, 90, 91]] } });
    const { events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 10, limitPrice: 95 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.price, fill.trigger])).toEqual([[92, "limit"]]);
  });

  it("fills a limit sell at the open when the bar gaps above the limit", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, [108, 109, 107, 108]] } });
    const { events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 10, limitPrice: 105 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => fill.price)).toEqual([100, 108]);
  });
});

describe("evaluation order within a day", () => {
  it("runs market sells before market buys, so a sale funds a purchase on the same day", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100], Y: [50, 50, 50] }, startingCashEur: 1_000 });
    const { state, events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      // The buy is created first, yet the sell is executed first.
      place({ instrumentId: "Y", side: "buy", type: "market", amountEur: 1_000 }),
      place(sellMarket(10)),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.orderId, fill.side, fill.qty])).toEqual([
      ["o1", "buy", 10],
      ["o3", "sell", 10],
      ["o2", "buy", 20],
    ]);
    expect(state.account.cashEur).toBe(0);
  });

  it("runs limit sells before limit buys", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, [100, 111, 100, 110]], Y: [50, 50, [50, 50, 44, 45]] }, startingCashEur: 1_000 });
    const { events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "Y", side: "buy", type: "limit", amountEur: 1_100, limitPrice: 45 }),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 10, limitPrice: 110 }),
      advance(),
    ]);
    const fills = fillsOf(events);
    expect(fills.map((fill) => [fill.orderId, fill.price])).toEqual([
      ["o1", 100],
      ["o3", 110],
      ["o2", 45],
    ]);
    expect(fills[2]?.cashDeltaEur).toBe(-1_100);
  });

  it("runs stops before limit sells and limit buys, and keeps creation order inside a group", () => {
    const scenario = makeScenario({
      bars: { X: [100, 100, [100, 120, 80, 100]], Y: [100, 100, [100, 120, 80, 100]] },
      startingCashEur: 10_000,
    });
    const { events } = play(scenario, [
      place({ instrumentId: "Y", side: "buy", type: "market", qty: 10 }),
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 90 }),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 5, limitPrice: 115 }),
      place({ instrumentId: "X", side: "sell", type: "stop", qty: 5, stopPrice: 85 }),
      place({ instrumentId: "Y", side: "sell", type: "stop", qty: 5, stopPrice: 85 }),
      place({ instrumentId: "Y", side: "buy", type: "market", qty: 1 }),
      place({ instrumentId: "Y", side: "sell", type: "market", qty: 1 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => `${fill.orderId}:${fill.trigger}:${fill.side}`)).toEqual([
      "o1:market:buy",
      "o2:market:buy",
      "o8:market:sell",
      "o7:market:buy",
      "o5:stop:sell",
      "o6:stop:sell",
      "o4:limit:sell",
      "o3:limit:buy",
    ]);
  });
});

describe("brackets and OCO", () => {
  it("creates the children for the filled quantity, linked to the parent and to each other", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 101, 99, 100], 100] } });
    const { state, events } = play(scenario, [place(buyMarket(10, { stopLoss: 95, takeProfit: 110 })), advance()]);

    expect(placedOf(events).map((order) => order.id)).toEqual(["o1", "o2", "o3"]);
    expect(orderOf(state.account, "o1")?.status).toBe("filled");
    expect(orderOf(state.account, "o2")).toEqual({
      id: "o2",
      instrumentId: "X",
      side: "sell",
      type: "stop",
      qty: 10,
      stopPrice: 95,
      createdDay: 1,
      status: "open",
      ocoGroup: "oco-o1",
      parentId: "o1",
    });
    expect(orderOf(state.account, "o3")).toEqual({
      id: "o3",
      instrumentId: "X",
      side: "sell",
      type: "limit",
      qty: 10,
      limitPrice: 110,
      createdDay: 1,
      status: "open",
      ocoGroup: "oco-o1",
      parentId: "o1",
    });
    expect(state.account.nextOrderSeq).toBe(4);
  });

  it("creates a single child when only one side of the bracket is given", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100] } });
    const { events } = play(scenario, [place(buyMarket(10, { stopLoss: 95 })), advance()]);
    expect(placedOf(events).map((order) => [order.id, order.type, order.stopPrice])).toEqual([
      ["o1", "market", undefined],
      ["o2", "stop", 95],
    ]);
  });

  it("triggers the stop child on the parent's fill bar, but never the take-profit child", () => {
    // The fill bar touches both levels: the pessimistic rule sells at the stop.
    const scenario = makeScenario({ bars: { X: [100, [100, 106, 94, 100]] } });
    const { state, events } = play(scenario, [place(buyMarket(10, { stopLoss: 95, takeProfit: 105 })), advance()]);

    expect(fillsOf(events).map((fill) => [fill.orderId, fill.day, fill.price, fill.trigger])).toEqual([
      ["o1", 1, 100, "market"],
      ["o2", 1, 95, "stop"],
    ]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o3", reason: "oco" }]);
    expect(state.account.positions).toEqual({});
    expect(state.account.cashEur).toBe(10_000 - 50);
  });

  it("leaves a take-profit touched on the parent's fill bar for a later bar", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 106, 99, 100], [101, 107, 100, 104]] } });
    const first = play(scenario, [place(buyMarket(10, { stopLoss: 95, takeProfit: 105 })), advance()]);
    expect(fillsOf(first.events).map((fill) => fill.orderId)).toEqual(["o1"]);
    expect(first.state.account.orders.map((order) => order.status)).toEqual(["filled", "open", "open"]);

    const second = play(scenario, [advance()], first.state);
    expect(fillsOf(second.events).map((fill) => [fill.orderId, fill.day, fill.price])).toEqual([["o3", 2, 105]]);
    expect(cancellationsOf(second.events)).toEqual([{ orderId: "o2", reason: "oco" }]);
  });

  it("also triggers the stop child of a limit buy on the parent's fill bar", () => {
    const scenario = makeScenario({ bars: { X: [100, [100, 111, 95, 97]] } });
    const { state, events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 10, limitPrice: 98, stopLoss: 96, takeProfit: 110 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.orderId, fill.price, fill.trigger])).toEqual([
      ["o1", 98, "limit"],
      ["o2", 96, "stop"],
    ]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o3", reason: "oco" }]);
    expect(state.account.realizedPnlEur).toBe(-20);
  });

  it("sells at the open when the fill bar opens below the stop-loss", () => {
    const scenario = makeScenario({ bars: { X: [100, [90, 91, 89, 90]] } });
    const { state, events } = play(scenario, [place(buyMarket(10, { stopLoss: 95 })), advance()]);
    expect(fillsOf(events).map((fill) => [fill.side, fill.price])).toEqual([
      ["buy", 90],
      ["sell", 90],
    ]);
    expect(state.account.cashEur).toBe(10_000);
  });

  it("cancels the stop-loss when the take-profit fills", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, [101, 112, 100, 111]] } });
    const { state, events } = play(scenario, [place(buyMarket(10, { stopLoss: 95, takeProfit: 110 })), advance(2)]);
    expect(fillsOf(events).map((fill) => [fill.orderId, fill.price])).toEqual([
      ["o1", 100],
      ["o3", 110],
    ]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o2", reason: "oco" }]);
    expect(orderOf(state.account, "o2")).toMatchObject({ status: "cancelled", cancelReason: "oco" });
    expect(state.account.realizedPnlEur).toBe(100);
  });

  it("only cancels the siblings of the bracket that filled", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100, [100, 100, 94, 96], 96] } });
    const { state, events } = play(scenario, [
      place(buyMarket(10, { stopLoss: 95, takeProfit: 120 })),
      advance(),
      place(buyMarket(10, { stopLoss: 90, takeProfit: 130 })),
      advance(2),
    ]);
    // o2/o3 belong to the first buy, o5/o6 to the second.
    expect(fillsOf(events).map((fill) => fill.orderId)).toEqual(["o1", "o4", "o2"]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o3", reason: "oco" }]);
    expect(state.account.positions.X?.qty).toBe(10);
    expect(state.account.orders.filter((order) => order.status === "open").map((order) => order.id)).toEqual(["o5", "o6"]);
  });
});

describe("buy sizing and cash", () => {
  it("spends exactly the requested amount, fees included", () => {
    const scenario = makeScenario({ bars: { X: [50, 50] }, feeRate: 0.001 });
    const { state, events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", amountEur: 1_000 }),
      advance(),
    ]);
    const [fill] = fillsOf(events);
    expect(fill?.qty).toBe(1_000 / (50 * 1 * 1.001));
    expect(fill?.cashDeltaEur).toBe(-1_000);
    expect(fill?.feeEur).toBeCloseTo((fill?.qty ?? 0) * 50 * 0.001, 10);
    expect((fill?.qty ?? 0) * 50 + (fill?.feeEur ?? 0)).toBeCloseTo(1_000, 9);
    expect(state.account.cashEur).toBe(9_000);
    expect(state.account.feesPaidEur).toBe(fill?.feeEur);
    expect(state.account.positions.X?.costEur).toBeCloseTo(1_000 / 1.001, 9);
  });

  it("charges the fee on top of a quantity-based buy", () => {
    const scenario = makeScenario({ bars: { X: [50, 50] }, feeRate: 0.01 });
    const { state, events } = play(scenario, [place(buyMarket(10)), advance()]);
    expect(fillsOf(events).map((fill) => [fill.qty, fill.feeEur, fill.cashDeltaEur])).toEqual([[10, 5, -505]]);
    expect(state.account.cashEur).toBe(9_495);
    expect(state.account.positions.X).toEqual({ instrumentId: "X", qty: 10, avgPriceNative: 50, costEur: 500 });
  });

  it("does not reserve cash for open orders", () => {
    const scenario = makeScenario({ bars: { X: [100, 100], Y: [100, 100] }, startingCashEur: 1_000 });
    const { state, events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", amountEur: 800 }),
      place({ instrumentId: "Y", side: "buy", type: "market", amountEur: 800 }),
      advance(),
    ]);
    // Both orders are accepted; the second one gets what is left.
    expect(fillsOf(events).map((fill) => [fill.instrumentId, fill.qty])).toEqual([
      ["X", 8],
      ["Y", 2],
    ]);
    expect(state.account.cashEur).toBe(0);
  });

  it("shrinks the quantity to what the cash allows", () => {
    const scenario = makeScenario({ bars: { X: [20, 20] }, feeRate: 0.001, startingCashEur: 1_000 });
    const { state, events } = play(scenario, [place(buyMarket(100)), advance()]);
    const [fill] = fillsOf(events);
    expect(fill?.qty).toBe(1_000 / (20 * 1.001));
    expect(fill?.qty).toBeLessThan(100);
    expect(fill?.cashDeltaEur).toBe(-1_000);
    expect(state.account.cashEur).toBe(0);
    expect(state.account.orders.map((order) => order.status)).toEqual(["filled"]);
  });

  it("shrinks an amount-based buy as well", () => {
    const scenario = makeScenario({ bars: { X: [20, 20] }, startingCashEur: 300 });
    const { state, events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", amountEur: 5_000 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.qty, fill.cashDeltaEur])).toEqual([[15, -300]]);
    expect(state.account.cashEur).toBe(0);
  });

  it("gives the bracket children the shrunk quantity", () => {
    const scenario = makeScenario({ bars: { X: [20, 20] }, startingCashEur: 300 });
    const { events } = play(scenario, [place(buyMarket(100, { stopLoss: 18, takeProfit: 25 })), advance()]);
    expect(placedOf(events).map((order) => order.qty)).toEqual([100, 15, 15]);
  });

  it("cancels a buy when less than 1 EUR of notional is affordable", () => {
    const scenario = makeScenario({ bars: { X: [20, 20] }, feeRate: 0.01, startingCashEur: 1.005 });
    const { state, events } = play(scenario, [place(buyMarket(10)), advance()]);
    expect(fillsOf(events)).toEqual([]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o1", reason: "insufficient_cash" }]);
    expect(orderOf(state.account, "o1")).toMatchObject({ status: "cancelled", cancelReason: "insufficient_cash" });
    expect(state.account.cashEur).toBe(1.005);
  });

  it("still fills when exactly 1 EUR of notional is affordable", () => {
    const scenario = makeScenario({ bars: { X: [20, 20] }, startingCashEur: 1 });
    const { state, events } = play(scenario, [place(buyMarket(10)), advance()]);
    expect(fillsOf(events).map((fill) => [fill.qty, fill.cashDeltaEur])).toEqual([[0.05, -1]]);
    expect(state.account.cashEur).toBe(0);
  });

  it("cancels the second all-in buy once the first one has taken the cash", () => {
    const scenario = makeScenario({ bars: { X: [100, 100], Y: [100, 100] }, startingCashEur: 1_000 });
    const { events } = play(scenario, [
      place({ instrumentId: "X", side: "buy", type: "market", amountEur: 1_000 }),
      place({ instrumentId: "Y", side: "buy", type: "market", amountEur: 1_000 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => fill.orderId)).toEqual(["o1"]);
    expect(cancellationsOf(events)).toEqual([{ orderId: "o2", reason: "insufficient_cash" }]);
  });

  it("sizes from the budget without ever exceeding it", () => {
    expect(sizeBuy({ amountEur: 1_000 }, 50, 0.001, 5_000)).toMatchObject({ totalEur: 1_000, qty: 1_000 / (50 * 1.001) });
    expect(sizeBuy({ qty: 10 }, 50, 0.01, 505)).toEqual({ qty: 10, notionalEur: 500, feeEur: 5, totalEur: 505 });
    expect(sizeBuy({ qty: 10 }, 50, 0.01, 504.99)?.totalEur).toBe(504.99);
    expect(sizeBuy({ qty: 10 }, 50, 0, 0.99)).toBeNull();
    expect(sizeBuy({ qty: 10 }, 50, 0, 0)).toBeNull();
    expect(sizeBuy({ qty: 10 }, 50, 0, -5)).toBeNull();
  });
});

describe("long only", () => {
  it("clamps the remaining sells to the position after a sell fill", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100, [100, 125, 100, 120]] } });
    const first = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 10, limitPrice: 120 }),
      place(sellMarket(6)),
      advance(),
    ]);
    expect(fillsOf(first.events).map((fill) => [fill.orderId, fill.qty])).toEqual([
      ["o1", 10],
      ["o3", 6],
    ]);
    expect(first.state.account.positions.X?.qty).toBe(4);
    expect(orderOf(first.state.account, "o2")).toMatchObject({ status: "open", qty: 4 });

    const second = play(scenario, [advance()], first.state);
    expect(fillsOf(second.events).map((fill) => [fill.orderId, fill.qty, fill.price])).toEqual([["o2", 4, 120]]);
    expect(second.state.account.positions).toEqual({});
  });

  it("sells at most the position at fill time", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] } });
    // Hand-built books: an open sell larger than the position, which placement would have refused.
    const account: Account = {
      ...createAccount(0),
      positions: { X: { instrumentId: "X", qty: 10, avgPriceNative: 80, costEur: 800 } },
      orders: [{ id: "o1", instrumentId: "X", side: "sell", type: "market", qty: 15, createdDay: 0, status: "open" }],
      nextOrderSeq: 2,
    };
    const result = processDay(scenario, account, 1);
    expect(fillsOf(result.events).map((fill) => [fill.qty, fill.cashDeltaEur, fill.realizedPnlEur])).toEqual([[10, 1_000, 200]]);
    expect(result.account.positions).toEqual({});
  });

  it("cancels the remaining sells when the position is gone", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100, 100] } });
    const { state, events } = play(scenario, [
      place(buyMarket(10)),
      advance(),
      place({ instrumentId: "X", side: "sell", type: "stop", qty: 10, stopPrice: 90 }),
      place({ instrumentId: "X", side: "sell", type: "limit", qty: 4, limitPrice: 130 }),
      place({ instrumentId: "X", side: "buy", type: "limit", qty: 1, limitPrice: 50 }),
      place(sellMarket(10)),
      advance(),
    ]);
    expect(cancellationsOf(events)).toEqual([
      { orderId: "o2", reason: "position_closed" },
      { orderId: "o3", reason: "position_closed" },
    ]);
    // The pending buy is not concerned.
    expect(orderOf(state.account, "o4")?.status).toBe("open");
    expect(state.account.positions).toEqual({});
  });

  it("cancels bracket children when the player closes the position by hand", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 100] } });
    const { events } = play(scenario, [
      place(buyMarket(10, { stopLoss: 90, takeProfit: 120 })),
      advance(),
      place(sellMarket(10)),
      advance(),
    ]);
    expect(cancellationsOf(events)).toEqual([
      { orderId: "o2", reason: "position_closed" },
      { orderId: "o3", reason: "position_closed" },
    ]);
  });

  it("removes a position whose quantity reaches zero and keeps the average price on partial sells", () => {
    const scenario = makeScenario({ bars: { X: [100, 100, 120, 130] } });
    const partial = play(scenario, [place(buyMarket(10)), advance(), place(sellMarket(4)), advance()]);
    expect(partial.state.account.positions.X).toEqual({ instrumentId: "X", qty: 6, avgPriceNative: 100, costEur: 600 });
    expect(partial.state.account.realizedPnlEur).toBeCloseTo(80, 9);

    const closed = play(scenario, [place(sellMarket(6)), advance()], partial.state);
    expect(closed.state.account.positions).toEqual({});
    expect(closed.state.account.realizedPnlEur).toBeCloseTo(80 + 180, 9);
  });

  it("sells the whole position when the remainder would be floating-point dust", () => {
    const scenario = makeScenario({ bars: { X: [100, 100] } });
    const account: Account = {
      ...createAccount(0),
      positions: { X: { instrumentId: "X", qty: 0.1 + 0.2, avgPriceNative: 100, costEur: 30 } },
      orders: [{ id: "o1", instrumentId: "X", side: "sell", type: "market", qty: 0.3, createdDay: 0, status: "open" }],
      nextOrderSeq: 2,
    };
    const result = processDay(scenario, account, 1);
    expect(result.account.positions).toEqual({});
    expect(fillsOf(result.events).map((fill) => fill.qty)).toEqual([0.1 + 0.2]);
  });
});

describe("multi-currency fills", () => {
  it("debits a USD buy in EUR at the fixing of the fill day", () => {
    const scenario = makeScenario({
      bars: { US: [100, [100, 101, 99, 100], [110, 111, 109, 110]] },
      quoteCcy: { US: "USD" },
      fx: [0.9, 0.8, 0.85],
      feeRate: 0.01,
    });
    const { state, events } = play(scenario, [
      place({ instrumentId: "US", side: "buy", type: "market", qty: 10 }),
      advance(),
    ]);
    const [fill] = fillsOf(events);
    // 10 x 100 USD at 0.8 EUR per USD (the fixing of day 1, not 0.9 from the order day).
    expect(fill).toMatchObject({ day: 1, price: 100, fx: 0.8, feeEur: 8, cashDeltaEur: -808 });
    expect(state.account.cashEur).toBe(10_000 - 808);
    expect(state.account.positions.US).toEqual({ instrumentId: "US", qty: 10, avgPriceNative: 100, costEur: 800 });
  });

  it("credits a USD sell at the fixing of its own fill day and splits the realized gain correctly", () => {
    const scenario = makeScenario({
      bars: { US: [100, 100, 110] },
      quoteCcy: { US: "USD" },
      fx: [0.9, 0.8, 0.85],
    });
    const { state, events } = play(scenario, [
      place({ instrumentId: "US", side: "buy", type: "market", qty: 10 }),
      advance(),
      place({ instrumentId: "US", side: "sell", type: "market", qty: 10 }),
      advance(),
    ]);
    const sell = fillsOf(events)[1];
    expect(sell).toMatchObject({ day: 2, price: 110, fx: 0.85 });
    expect(sell?.cashDeltaEur).toBeCloseTo(935, 9);
    expect(sell?.realizedPnlEur).toBeCloseTo(135, 9);
    expect(state.account.cashEur).toBeCloseTo(10_135, 9);
  });

  it("sizes an amount-based USD buy with the fixing of the fill day", () => {
    const scenario = makeScenario({ bars: { US: [100, 100] }, quoteCcy: { US: "USD" }, fx: [0.9, 0.8] });
    const { events } = play(scenario, [
      place({ instrumentId: "US", side: "buy", type: "market", amountEur: 1_600 }),
      advance(),
    ]);
    expect(fillsOf(events).map((fill) => [fill.qty, fill.cashDeltaEur])).toEqual([[20, -1_600]]);
  });

  it("triggers orders on native prices, whatever the exchange rate does", () => {
    // The EUR value collapses with the dollar, but the USD low never reaches the stop.
    const scenario = makeScenario({
      bars: { US: [100, 100, [100, 101, 96, 100]] },
      quoteCcy: { US: "USD" },
      fx: [0.9, 0.9, 0.5],
    });
    const { state, events } = play(scenario, [
      place({ instrumentId: "US", side: "buy", type: "market", qty: 10, stopLoss: 95 }),
      advance(2),
    ]);
    expect(fillsOf(events).map((fill) => fill.side)).toEqual(["buy"]);
    expect(valuation(scenario, state.account, 2).equityEur).toBe(10_000 - 900 + 500);
  });
});
