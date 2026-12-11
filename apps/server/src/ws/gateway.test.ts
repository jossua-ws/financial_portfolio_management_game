import type { DatedBar, Scenario } from "@portfolio-game/engine";
import type { ServerMessage, SessionResultResponse, SessionSummary, SessionView, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { TestApp, TestSocket } from "../testing/harness.ts";
import { cleanup, cmdId, createGame, startApp } from "../testing/harness.ts";

afterEach(cleanup);

const NOW = "2026-12-08T12:00:00.000Z";

/** Narrows a server message to the expected kind, or fails the test with what was received. */
function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

async function open(test: TestApp, sessionId: string): Promise<{ socket: TestSocket; view: Extract<ServerMessage, { t: "snapshot" }>["view"] }> {
  const socket = await test.connect();
  const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
  return { socket, view };
}

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

function count(test: TestApp, table: "commands" | "wallet_ledger" | "results"): number {
  return Number(test.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
}

/**
 * LVMH alone, flat bars: 100 until 2021-01-07, 110 on the 8th, 120 on the 11th and the 12th.
 * Eight weekdays of history, then five playable days from 2021-01-06 to 2021-01-12.
 */
const SOLO_PRICES: Record<string, number> = { "2021-01-08": 110, "2021-01-11": 120, "2021-01-12": 120 };
function soloBars(_instrumentId: string, dates: readonly string[]): DatedBar[] {
  return dates.map((date) => {
    const price = SOLO_PRICES[date] ?? 100;
    return { date, o: price, h: price, l: price, c: price };
  });
}
const flat = (price: number) => ({ o: price, h: price, l: price, c: price });

describe("hello", () => {
  it("answers with the game as it stands: the history is visible, nothing has been played", async () => {
    const test = await startApp();
    const sessionId = await createGame(test, "trio", 2_000);

    const { view } = await open(test, sessionId);

    const scenario = test.loader.scenarios[0];
    if (!scenario) throw new Error("no scenario was loaded");
    expect(view).toEqual({
      sessionId,
      kind: "preset",
      title: "Trio de test",
      shortTitle: "Trio de test",
      status: "active",
      // Played alone: no bot, no curve of an opponent, and the cards are for demonstrations only.
      bot: null,
      opponentEquityByDay: null,
      cards: null,
      instruments: [
        { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
        { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
        { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
      ],
      days: scenario.days.slice(0, scenario.startIndex),
      startIndex: scenario.startIndex,
      totalDays: 26,
      day: scenario.startIndex - 1,
      bars: {
        AAPL: scenario.bars.AAPL?.slice(0, scenario.startIndex),
        "MC.PA": scenario.bars["MC.PA"]?.slice(0, scenario.startIndex),
        BTCUSDT: scenario.bars.BTCUSDT?.slice(0, scenario.startIndex),
      },
      fxUsd: scenario.fx.USD.slice(0, scenario.startIndex),
      account: { cashEur: 2_000, equityEur: 2_000, feesPaidEur: 0, realizedPnlEur: 0, positions: [], openOrders: [], closedOrders: [] },
      equityByDay: [2_000],
      fills: [],
      feeRate: 0.001,
      stakeEur: 2_000,
    });
    // The last visible day is the eve of the first playable one.
    expect(view.days.at(-1)).toBe("2021-01-17");
    expect(scenario.days[scenario.startIndex]).toBe("2021-01-18");
  });

  it("refuses an unknown game, and a command sent before any game was opened", async () => {
    const test = await startApp();
    await createGame(test);
    const socket = await test.connect();
    const id = cmdId();

    expect(await socket.ask({ t: "advance", cmdId: id, days: 1 })).toEqual({
      t: "error",
      cmdId: id,
      error: "not_connected_to_session",
      message: expect.any(String),
    });
    expect(await socket.ask({ t: "hello", sessionId: "nope" })).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    // A failed hello opens nothing.
    expect(as(await socket.ask({ t: "finish", cmdId: cmdId() }), "error").error).toBe("not_connected_to_session");
    expect(count(test, "commands")).toBe(0);
  });
});

describe("invalid messages", () => {
  it.each([
    ["text that is not JSON", "advance please <script>alert(1)</script>"],
    ["a JSON value that is not an object", '"hello"'],
    ["an unknown kind of message", { t: "teleport", cmdId: "secret-marker-0001", day: 99 }],
    ["a command without an id", { t: "advance", days: 1 }],
    ["a command id that is too short", { t: "advance", cmdId: "short", days: 1 }],
    ["a command id that is too long", { t: "advance", cmdId: "x".repeat(65), days: 1 }],
    ["zero days", { t: "advance", cmdId: "secret-marker-0002", days: 0 }],
    ["more than thirty days", { t: "advance", cmdId: "secret-marker-0003", days: 31 }],
    ["a fraction of a day", { t: "advance", cmdId: "secret-marker-0004", days: 1.5 }],
    ["a negative quantity", { t: "place", cmdId: "secret-marker-0005", order: { instrumentId: "AAPL", side: "buy", type: "market", qty: -1 } }],
    ["an unknown order type", { t: "place", cmdId: "secret-marker-0006", order: { instrumentId: "AAPL", side: "buy", type: "iceberg", qty: 1 } }],
    ["an instrument name that is too long", { t: "place", cmdId: "secret-marker-0007", order: { instrumentId: "A".repeat(33), side: "buy", type: "market", qty: 1 } }],
    ["a price given as text", { t: "place", cmdId: "secret-marker-0008", order: { instrumentId: "AAPL", side: "buy", type: "limit", qty: 1, limitPrice: "12" } }],
    ["a hello without a game", { t: "hello" }],
  ])("refuses %s, sends nothing of it back, and keeps the connection usable", async (_label, frame) => {
    const test = await startApp();
    const sessionId = await createGame(test);
    const { socket, view } = await open(test, sessionId);
    const before = test.outbound.length;

    const answer = await socket.ask(frame);

    expect(answer).toEqual({ t: "error", error: "invalid_message", message: expect.any(String) });
    const raw = test.outbound[before]?.raw ?? "";
    for (const marker of ["script", "secret-marker", "teleport", "iceberg", "AAAA", "xxxx"]) expect(raw).not.toContain(marker);
    expect(count(test, "commands")).toBe(0);
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view).toEqual(view);
  });

  it("refuses a binary frame", async () => {
    const test = await startApp();
    const { socket } = await open(test, await createGame(test));

    socket.sendBinary(new TextEncoder().encode(JSON.stringify({ t: "finish", cmdId: cmdId() })));

    expect(as(await socket.next(), "error").error).toBe("invalid_message");
    expect(count(test, "commands")).toBe(0);
  });

  it("closes the connection on a frame larger than the cap, without applying it", async () => {
    const test = await startApp();
    const { socket } = await open(test, await createGame(test));

    socket.send(JSON.stringify({ t: "finish", cmdId: cmdId(), padding: "x".repeat(20_000) }));

    // 1009: message too big.
    expect(await socket.closed).toBe(1009);
    expect(count(test, "commands")).toBe(0);
    expect((await wallet(test)).canTopUp).toBe(false);
  });
});

describe("a whole game", () => {
  it("plays to the last day and pays the final equity back to the wallet", async () => {
    const test = await startApp({ now: NOW, scenario: { bars: soloBars } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket, view } = await open(test, sessionId);
    expect(view).toMatchObject({ day: 7, startIndex: 8, totalDays: 5, status: "active" });
    expect(view.days.at(-1)).toBe("2021-01-05");

    // Buy 5 at the market: nothing happens before the next open.
    const buy = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", qty: 5 } }), "ack");
    expect(buy.rejected).toBeUndefined();
    expect(buy.events).toEqual([{ type: "order_placed", order: expect.objectContaining({ id: "o1", status: "open", createdDay: 7 }) }]);
    expect(buy.account).toMatchObject({ cashEur: 1_000, equityEur: 1_000, positions: [] });
    expect(buy.account.openOrders).toHaveLength(1);

    // 2021-01-06: filled at the open, 100. 500 EUR of shares and 0.50 EUR of fees leave the cash.
    const first = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick");
    expect(first).toMatchObject({
      status: "active",
      day: 8,
      newDays: ["2021-01-06"],
      newBars: { "MC.PA": [flat(100)] },
      newFxUsd: [expect.any(Number)],
      newEquity: [999.5],
      newFills: [{ orderId: "o1", instrumentId: "MC.PA", side: "buy", day: 8, qty: 5, price: 100, fx: 1, feeEur: 0.5, cashDeltaEur: -500.5 }],
    });
    expect(first.account).toMatchObject({ cashEur: 499.5, equityEur: 999.5, feesPaidEur: 0.5, openOrders: [] });
    expect(first.account.positions).toEqual([
      {
        instrumentId: "MC.PA",
        qty: 5,
        price: 100,
        fx: 1,
        valueEur: 500,
        priceEffectEur: 0,
        fxEffectEur: 0,
        unrealizedPnlEur: 0,
        avgPriceNative: 100,
        costEur: 500,
      },
    ]);
    expect(first.events.map((event) => event.type)).toEqual(["fill", "day"]);

    // Two days at once: 2021-01-07 at 100, 2021-01-08 at 110.
    const second = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 2 }), "tick");
    expect(second).toMatchObject({
      status: "active",
      day: 10,
      newDays: ["2021-01-07", "2021-01-08"],
      newBars: { "MC.PA": [flat(100), flat(110)] },
      newEquity: [999.5, 1_049.5],
      newFills: [],
    });

    // The engine refuses what the player cannot do; the game goes on.
    const tooMuch = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "sell", type: "market", qty: 6 } }), "ack");
    expect(tooMuch.rejected).toBe("exceeds_position");
    expect(tooMuch.account.openOrders).toEqual([]);
    const nothing = as(await socket.ask({ t: "cancel", cmdId: cmdId(), orderId: "o99" }), "ack");
    expect(nothing).toMatchObject({ events: [] });
    expect(nothing.rejected).toBeUndefined();

    // Sell 2 at the market: filled on 2021-01-11 at 120, a gain of 40 EUR before 0.24 EUR of fees.
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "sell", type: "market", qty: 2 } }), "ack");
    test.clock.advance(90_000);
    const last = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 30 }), "tick");
    expect(last).toMatchObject({
      status: "finished",
      day: 12,
      newDays: ["2021-01-11", "2021-01-12"],
      newBars: { "MC.PA": [flat(120), flat(120)] },
      newFills: [{ orderId: "o2", side: "sell", day: 11, qty: 2, price: 120 }],
    });
    expect(last.newEquity).toHaveLength(2);
    expect(last.newEquity[1]).toBeCloseTo(1_099.26, 9);
    expect(last.newFills[0]?.realizedPnlEur).toBeCloseTo(40, 9);
    expect(last.account.cashEur).toBeCloseTo(739.26, 9);
    expect(last.events.at(-1)).toEqual({ type: "finished", equityEur: last.newEquity[1] });

    // Stake and result are back: 10 000 - 1 000 + 1 099.26.
    const finishedAt = "2026-12-08T12:01:30.000Z";
    expect(await wallet(test)).toEqual({
      balanceEur: 10_099.26,
      committedEur: 0,
      depositedEur: 10_000,
      canTopUp: true,
      entries: [
        { kind: "payout", amountEur: 1_099.26, at: finishedAt, sessionId },
        { kind: "stake", amountEur: -1_000, at: NOW, sessionId },
        { kind: "welcome", amountEur: 10_000, at: NOW },
      ],
    });

    const result = (await test.rest("GET", `/api/sessions/${sessionId}/result`)).body as SessionResultResponse;
    expect(result.summary).toMatchObject({ status: "finished", daysPlayed: 5, totalDays: 5, stakeEur: 1_000, createdAt: NOW, finishedAt });
    expect(result.summary.equityEur).toBeCloseTo(1_099.26, 9);
    expect(result.summary.returnPct).toBeCloseTo(9.926, 9);
    expect(result.metrics).toMatchObject({ fillCount: 2, winRatePct: 100 });
    expect(result.metrics.totalReturnPct).toBeCloseTo(9.926, 9);
    expect(result.metrics.maxDrawdownPct).toBeCloseTo(0.05, 9);
    expect(result.metrics.feesEur).toBeCloseTo(0.74, 9);
    expect(result.metrics.bestTradeEur).toBeCloseTo(40, 9);
    expect(result.metrics.worstTradeEur).toBeCloseTo(40, 9);
    expect(result.equityByDay).toHaveLength(6);
    expect(result.equityByDay.slice(0, 4)).toEqual([1_000, 999.5, 999.5, 1_049.5]);
    expect(result.fills.map((fill) => [fill.side, fill.day, fill.qty, fill.price])).toEqual([
      ["buy", 8, 5, 100],
      ["sell", 11, 2, 120],
    ]);

    // A finished game is closed for good, and can still be looked at.
    const late = cmdId();
    expect(await socket.ask({ t: "advance", cmdId: late, days: 1 })).toEqual({
      t: "error",
      cmdId: late,
      error: "session_finished",
      message: expect.any(String),
    });
    const after = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(after).toMatchObject({ status: "finished", day: 12, totalDays: 5 });
    expect(after.days).toHaveLength(13);
    expect((await wallet(test)).entries).toHaveLength(3);
  });

  it("ends on an explicit finish: open orders are cancelled and the equity of that day is paid", async () => {
    const test = await startApp({ scenario: { bars: soloBars } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 1_000 } });
    await socket.ask({ t: "advance", cmdId: cmdId(), days: 3 });
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "sell", type: "limit", qty: 1, limitPrice: 500 } });

    const tick = as(await socket.ask({ t: "finish", cmdId: cmdId() }), "tick");

    // 1 000 EUR all in at 100, fees included: 9.99 shares, worth 110 each on 2021-01-08.
    const equity = (1_000 / 1.001 / 100) * 110;
    expect(tick).toMatchObject({ status: "finished", day: 10, newDays: [], newBars: { "MC.PA": [] }, newFxUsd: [], newEquity: [], newFills: [] });
    expect(tick.events).toEqual([
      { type: "order_cancelled", orderId: "o2", reason: "session_finished" },
      { type: "finished", equityEur: expect.closeTo(equity, 9) },
    ]);
    expect(tick.account.openOrders).toEqual([]);
    expect(await wallet(test)).toMatchObject({ balanceEur: 9_000 + Math.round(equity * 100) / 100, committedEur: 0, canTopUp: true });
    const summary = (await test.rest("GET", `/api/sessions/${sessionId}`)).body as SessionSummary;
    expect(summary).toMatchObject({ status: "finished", daysPlayed: 3, totalDays: 5 });
  });
});

describe("a game that can no longer be valued", () => {
  /** A valid number, and an absurd price: five shares at this price are worth more than any number. */
  const ABSURD = 1e308;
  const BUY_FIVE = { instrumentId: "MC.PA", side: "buy", type: "market", qty: 5 };

  /**
   * Gives LVMH an absurd close on a day of a scenario the builder has accepted: what a scenario
   * frozen before the builder refused such prices may hold. Day 8 is 2021-01-06, day 12 is 2021-01-12.
   */
  function absurdCloseOn(day: number, price = ABSURD): (scenario: Scenario) => void {
    return (scenario) => {
      const bar = scenario.bars["MC.PA"]?.[day];
      if (!bar) throw new Error(`LVMH has no bar on day ${day}`);
      bar.h = price;
      bar.c = price;
    };
  }

  /** Rewrites a JSON document of a game in the database, as a server without this rule would have left it. */
  function rewrite<T>(test: TestApp, document: "scenario" | "state", sessionId: string, change: (value: T) => void): void {
    const [table, column, key] = document === "scenario" ? ["session_scenarios", "scenario_json", "session_id"] : ["sessions", "state_json", "id"];
    const row = test.db.prepare(`SELECT ${column} AS json FROM ${table} WHERE ${key} = ?`).get(sessionId);
    const value = JSON.parse(String(row?.json)) as T;
    change(value);
    test.db.prepare(`UPDATE ${table} SET ${column} = ? WHERE ${key} = ?`).run(JSON.stringify(value), sessionId);
  }

  /** The game is over and stands as if nothing had been played: the warm-up history, the stake, no position. */
  function expectVoid(view: SessionView, sessionId: string): void {
    expect(view).toMatchObject({
      sessionId,
      status: "finished",
      startIndex: 8,
      day: 7,
      totalDays: 5,
      account: { cashEur: 1_000, equityEur: 1_000, feesPaidEur: 0, realizedPnlEur: 0, positions: [], openOrders: [] },
      equityByDay: [1_000],
      fills: [],
      stakeEur: 1_000,
    });
    expect(view.days).toHaveLength(8);
    expect(view.bars["MC.PA"]).toEqual(Array.from({ length: 8 }, () => flat(100)));
  }

  /** The stake is back, once, and the result is served with nothing in it that is not a number. */
  async function expectRefund(test: TestApp, sessionId: string): Promise<void> {
    const state = await wallet(test);
    expect(state).toMatchObject({ balanceEur: 10_000, committedEur: 0, depositedEur: 10_000, canTopUp: true });
    expect(state.entries.map((entry) => [entry.kind, entry.amountEur])).toEqual([
      ["payout", 1_000],
      ["stake", -1_000],
      ["welcome", 10_000],
    ]);
    expect(count(test, "results")).toBe(1);

    const response = await test.rest("GET", `/api/sessions/${sessionId}/result`);
    expect(response.status).toBe(200);
    const result = response.body as SessionResultResponse;
    expect(result).toEqual({
      summary: {
        sessionId,
        kind: "preset",
        presetId: "solo",
        title: "Solo de test",
        start: "2021-01-06",
        end: "2021-01-12",
        instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
        status: "finished",
        stakeEur: 1_000,
        daysPlayed: 0,
        totalDays: 5,
        equityEur: 1_000,
        returnPct: 0,
        opponent: "none",
        opponentReturnPct: null,
        createdAt: expect.any(String),
        finishedAt: expect.any(String),
      },
      metrics: { totalReturnPct: 0, maxDrawdownPct: 0, feesEur: 0, fillCount: 0, winRatePct: null, bestTradeEur: null, worstTradeEur: null },
      payoutEur: 1_000,
      voided: true,
      instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
      days: expect.any(Array),
      startIndex: 8,
      equityByDay: [1_000],
      fills: [],
      // A void game reveals nothing: not what was held, not what was ordered, and nothing to compare it with.
      finalPositions: [],
      orders: [],
      benchmark: null,
      opponent: null,
      findings: [],
    });
    expect(result.days).toHaveLength(8);
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).body).toEqual(result.summary);

    // LVMH trades every day of this calendar: a `null` in a frame could only be a number JSON could not
    // write, once the fields that are null by contract in a game played alone are set aside.
    for (const frame of test.outbound.filter((sent) => sent.channel === "ws")) {
      const withoutBot = frame.raw.replace(/"(bot|opponentEquityByDay|cards|newOpponentEquity|newCards)":null/g, '"$1":0');
      expect(withoutBot).not.toContain("null");
    }
  }

  it("ends the game on the day its equity stops being a number, and gives the stake back", async () => {
    const test = await startApp({ scenario: { bars: soloBars, afterBuild: absurdCloseOn(10) } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");
    // Two ordinary days: bought on 2021-01-06 at 100, still 100 on the 7th.
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 2 }), "tick")).toMatchObject({ status: "active", day: 9, newEquity: [999.5, 999.5] });

    // 2021-01-08 closes at 1e308. The answer is not a tick with an equity of `null`: it is the game, over.
    const advance = { t: "advance", cmdId: cmdId("advance"), days: 1 };
    const { view } = as(await socket.ask(advance), "snapshot");

    expectVoid(view, sessionId);
    await expectRefund(test, sessionId);

    // Over for good: the same command again, another one, and a new connection all find it finished.
    expect(as(await socket.ask(advance), "snapshot").view).toEqual(view);
    expect(as(await socket.ask({ t: "finish", cmdId: cmdId() }), "error").error).toBe("session_finished");
    expect((await open(test, sessionId)).view).toEqual(view);
    await expectRefund(test, sessionId);
    // The wallet is free again.
    expect((await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 500 } })).status).toBe(201);
  });

  it("ends the game when a single day of a longer advance cannot be valued, even though the last one can", async () => {
    const test = await startApp({ scenario: { bars: soloBars, afterBuild: absurdCloseOn(10) } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");

    // To the last day in one go: the equity is infinite on 2021-01-08 and 1 099.50 EUR on the 12th.
    const { view } = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 30 }), "snapshot");

    expectVoid(view, sessionId);
    await expectRefund(test, sessionId);
  });

  it("ends the game when the equity is still a number but too large to be an amount in cents", async () => {
    // Five shares at 1e306 are worth 5e306 EUR: a finite number, and infinity once counted in cents.
    const test = await startApp({ scenario: { bars: soloBars, afterBuild: absurdCloseOn(10, 1e306) } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");

    const { view } = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 3 }), "snapshot");

    expectVoid(view, sessionId);
    await expectRefund(test, sessionId);
  });

  it("ends on the last day of the period when the final equity is not a number", async () => {
    const test = await startApp({ scenario: { bars: soloBars, afterBuild: absurdCloseOn(12) } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 4 }), "tick")).toMatchObject({ status: "active", day: 11 });

    // 2021-01-12 is the last day: the engine ends the game there, with an infinite equity.
    const { view } = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "snapshot");

    expectVoid(view, sessionId);
    await expectRefund(test, sessionId);
  });

  it.each([
    ["finish", { t: "finish" }],
    ["a new order", { t: "place", order: { instrumentId: "MC.PA", side: "sell", type: "market", qty: 1 } }],
    ["a cancellation", { t: "cancel", orderId: "o1" }],
  ])("ends a game that already sits on such a day, whatever the command: %s", async (_label, command) => {
    const test = await startApp({ scenario: { bars: soloBars } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    as(await socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick")).toMatchObject({ day: 8, newEquity: [999.5] });
    // The server keeps the scenario object its loader returned: this changes the scenario of the game
    // in progress, as if the day the game stands on had been frozen with that close.
    const scenario = test.loader.scenarios[0];
    if (!scenario) throw new Error("no scenario was loaded");
    absurdCloseOn(8)(scenario);

    const sent = { ...command, cmdId: cmdId() };
    const { view } = as(await socket.ask(sent), "snapshot");

    expectVoid(view, sessionId);
    await expectRefund(test, sessionId);
    // Sent again, the command changes nothing: one payout, one result.
    expect(as(await socket.ask(sent), "snapshot").view).toEqual(view);
    await expectRefund(test, sessionId);
  });

  it.each([
    [
      "the scenario froze an absurd close for the day the game stands on",
      (test: TestApp, sessionId: string) => rewrite<Scenario>(test, "scenario", sessionId, absurdCloseOn(8)),
    ],
    [
      "the state was stored with the null JSON writes for an infinite equity",
      (test: TestApp, sessionId: string) =>
        rewrite<{ equityByDay: (number | null)[] }>(test, "state", sessionId, (state) => {
          state.equityByDay[1] = null;
        }),
    ],
    [
      "the state was stored with the null JSON writes for an infinite cash balance",
      (test: TestApp, sessionId: string) =>
        rewrite<{ account: { cashEur: number | null } }>(test, "state", sessionId, (state) => {
          state.account.cashEur = null;
        }),
    ],
  ])("ends a game left stuck by an earlier version as soon as it is opened: %s", async (_label, damage) => {
    const first = await startApp({ scenario: { bars: soloBars } });
    const sessionId = await createGame(first, "solo", 1_000);
    const before = await open(first, sessionId);
    as(await before.socket.ask({ t: "place", cmdId: cmdId(), order: BUY_FIVE }), "ack");
    as(await before.socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick");
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });
    damage(second, sessionId);
    // The stake is locked and no other game can start.
    expect(await wallet(second)).toMatchObject({ balanceEur: 9_000, committedEur: 1_000, canTopUp: false });

    const { view } = await open(second, sessionId);

    expectVoid(view, sessionId);
    await expectRefund(second, sessionId);
    expect((await second.rest("POST", "/api/wallet/topup", { body: { amountEur: 50 } })).status).toBe(200);
  });
});

describe("command ids", () => {
  it("applies a command once: a repeat is answered with the current snapshot", async () => {
    const test = await startApp({ scenario: { bars: soloBars } });
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    const place = { t: "place", cmdId: cmdId("place"), order: { instrumentId: "MC.PA", side: "buy", type: "market", qty: 1 } };
    const advance = { t: "advance", cmdId: cmdId("advance"), days: 1 };

    as(await socket.ask(place), "ack");
    const placedAgain = as(await socket.ask(place), "snapshot").view;
    expect(placedAgain.account.openOrders.map((order) => order.id)).toEqual(["o1"]);

    expect(as(await socket.ask(advance), "tick").day).toBe(8);
    const advancedAgain = as(await socket.ask(advance), "snapshot").view;
    expect(advancedAgain).toMatchObject({ day: 8, equityByDay: [1_000, 999.9] });
    expect(advancedAgain.fills).toHaveLength(1);
    expect(advancedAgain.days).toHaveLength(9);

    // The same id with another content is still the same command.
    const disguised = as(await socket.ask({ t: "advance", cmdId: place.cmdId, days: 3 }), "snapshot").view;
    expect(disguised.day).toBe(8);
    expect(count(test, "commands")).toBe(2);
  });

  it("pays a game once, even when the finish is sent again", async () => {
    const test = await startApp();
    const sessionId = await createGame(test, "solo", 1_000);
    const { socket } = await open(test, sessionId);
    const finish = { t: "finish", cmdId: cmdId("finish") };

    expect(as(await socket.ask(finish), "tick").status).toBe("finished");
    expect(as(await socket.ask(finish), "snapshot").view.status).toBe("finished");

    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["payout", "stake", "welcome"]);
    expect((await wallet(test)).balanceEur).toBe(10_000);
    expect(count(test, "results")).toBe(1);
  });

  it("keeps command ids apart from one game to the next", async () => {
    const test = await startApp();
    const shared = cmdId("shared");
    const first = await open(test, await createGame(test, "solo", 1_000));
    expect(as(await first.socket.ask({ t: "finish", cmdId: shared }), "tick").status).toBe("finished");

    const second = await open(test, await createGame(test, "solo", 1_000));

    expect(as(await second.socket.ask({ t: "advance", cmdId: shared, days: 1 }), "tick").day).toBe(8);
  });
});

describe("resume", () => {
  it("returns the same snapshot after a restart, from the database alone", async () => {
    const first = await startApp();
    const sessionId = await createGame(first, "trio", 3_000);
    const before = await open(first, sessionId);
    const buy = { t: "place", cmdId: cmdId("buy"), order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 1_200, stopLoss: 1 } };
    as(await before.socket.ask(buy), "ack");
    as(await before.socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", qty: 3 } }), "ack");
    const lastTick = { t: "advance", cmdId: cmdId("advance"), days: 4 };
    as(await before.socket.ask(lastTick), "tick");
    as(await before.socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "limit", qty: 2, limitPrice: 1 } }), "ack");
    const snapshot = as(await before.socket.ask({ t: "hello", sessionId }), "snapshot").view;
    const walletBefore = await wallet(first);
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });
    // The scenario is the one frozen at creation: the loader must not be needed again.
    second.loader.failWith(new Error("the loader must not be called on resume"));
    const after = await open(second, sessionId);

    expect(after.view).toEqual(snapshot);
    expect(after.view.fills.length).toBeGreaterThan(0);
    expect(after.view.account.openOrders.length).toBeGreaterThan(0);
    expect(second.loader.requests).toEqual([]);
    expect(await wallet(second)).toEqual(walletBefore);

    // Commands sent before the restart are still known; the game goes on from the same day.
    expect(as(await after.socket.ask(lastTick), "snapshot").view).toEqual(snapshot);
    expect(as(await after.socket.ask(buy), "snapshot").view).toEqual(snapshot);
    const next = as(await after.socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick");
    expect(next.day).toBe(snapshot.day + 1);
    expect(next.newDays).toHaveLength(1);
  });
});

describe("origin of the upgrade request", () => {
  it.each(["https://evil.example", "http://evil.example:5173", "null"])("refuses a connection from the origin %s", async (origin) => {
    const test = await startApp();
    await createGame(test);

    await expect(test.connect({ origin })).rejects.toThrow("handshake failed");
  });

  it.each([
    ["this server's own port", "http://127.0.0.1:3001"],
    ["another local server", "http://localhost:8080"],
    ["the port next to the interface's", "http://127.0.0.1:5174"],
    ["a local page on the default port", "http://localhost"],
    ["the interface's port over https", "https://localhost:5173"],
  ])("refuses a connection from a page of this machine that is not the interface: %s", async (_label, origin) => {
    const test = await startApp();
    await createGame(test);

    await expect(test.connect({ origin })).rejects.toThrow("handshake failed");
  });

  it.each(["http://127.0.0.1:5173", "http://localhost:5173"])("accepts a connection from the interface's origin %s", async (origin) => {
    const test = await startApp();
    const sessionId = await createGame(test);

    const socket = await test.connect({ origin });

    expect((await socket.ask({ t: "hello", sessionId })).t).toBe("snapshot");
  });

  it("accepts a connection without an Origin header: it does not come from a web page", async () => {
    const test = await startApp();
    const sessionId = await createGame(test);

    const socket = await test.connect();

    expect((await socket.ask({ t: "hello", sessionId })).t).toBe("snapshot");
  });

  it("accepts the extra origins it is configured with, and still nothing else", async () => {
    const test = await startApp({ allowedOrigins: ["http://127.0.0.1:5173", "http://localhost:4173"] });
    const sessionId = await createGame(test);

    const socket = await test.connect({ origin: "http://localhost:4173" });

    expect((await socket.ask({ t: "hello", sessionId })).t).toBe("snapshot");
    await expect(test.connect({ origin: "http://127.0.0.1:4173" })).rejects.toThrow("handshake failed");
    await expect(test.connect({ origin: "http://localhost:5173" })).rejects.toThrow("handshake failed");
  });
});
