/**
 * The three ways to start a game, and the way to stop and erase one, through the HTTP API and the
 * WebSocket. The loader is the made-up one: what it is asked is what the server decided.
 */
import { ScenarioBuildError } from "@portfolio-game/engine";
import type { DiscardSessionResponse, ServerMessage, SessionsResponse, SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { UNIVERSE } from "../data/universe.ts";
import type { TestApp, TestSocket } from "../testing/harness.ts";
import { cleanup, cmdId, createGame, createGameFrom, finishGame, fixedRandom, startApp, testAvailability } from "../testing/harness.ts";
import { QUICK_GAME_DRAWS, QUICK_GAME_FETCH_FAILURES } from "./manager.ts";
import { formatPeriod, periodEnd } from "./period.ts";

afterEach(cleanup);

const NOW = "2026-12-08T12:00:00.000Z";

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

async function sessions(test: TestApp): Promise<SessionSummary[]> {
  return ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions;
}

async function summaryOf(test: TestApp, sessionId: string): Promise<SessionSummary> {
  return (await test.rest("GET", `/api/sessions/${sessionId}`)).body as SessionSummary;
}

function count(test: TestApp, table: "sessions" | "session_scenarios" | "wallet_ledger" | "commands" | "results"): number {
  return Number(test.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
}

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

async function open(test: TestApp, sessionId: string): Promise<TestSocket> {
  const socket = await test.connect();
  as(await socket.ask({ t: "hello", sessionId }), "snapshot");
  return socket;
}

/** Nothing was loaded, nothing was staked, no game exists. */
async function expectNothingStarted(test: TestApp): Promise<void> {
  expect(test.loader.requests).toEqual([]);
  expect(count(test, "sessions")).toBe(0);
  expect(count(test, "session_scenarios")).toBe(0);
  expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
}

const custom = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "custom",
  start: "2015-03-03",
  months: 6,
  instrumentIds: ["AAPL", "MC.PA"],
  stakeEur: 1_500,
  ...overrides,
});

describe("a custom game", () => {
  it("runs from the chosen day to the eve of the same day, months later, on the chosen instruments", async () => {
    const test = await startApp({ now: NOW });

    const response = await test.rest("POST", "/api/sessions", { body: custom() });

    expect(response.status).toBe(201);
    const { sessionId } = response.body as { sessionId: string };
    expect(test.loader.requests).toEqual([
      { id: "custom", instrumentIds: ["AAPL", "MC.PA"], start: "2015-03-03", end: "2015-09-02", feeRate: 0.001, startingCashEur: 1_500 },
    ]);
    const summary: SessionSummary = {
      sessionId,
      kind: "custom",
      presetId: null,
      title: "Partie libre · 3 mars 2015 – 2 sept. 2015",
      start: "2015-03-03",
      end: "2015-09-02",
      instruments: [
        { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
        { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
      ],
      status: "active",
      stakeEur: 1_500,
      daysPlayed: 0,
      // The weekdays from 2015-03-03 to 2015-09-02: neither asset trades at the weekend.
      totalDays: 132,
      equityEur: 1_500,
      returnPct: 0,
      opponent: "none",
      opponentReturnPct: null,
      createdAt: NOW,
      finishedAt: null,
    };
    expect(await sessions(test)).toEqual([summary]);
    expect(await summaryOf(test, sessionId)).toEqual(summary);
    expect((await wallet(test)).entries[0]).toEqual({ kind: "stake", amountEur: -1_500, at: NOW, sessionId });

    const socket = await test.connect();
    const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    expect(view).toMatchObject({ title: summary.title, status: "active", totalDays: 132, stakeEur: 1_500 });
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").newDays).toEqual(["2015-03-03"]);
  });

  it.each([
    [1, "2015-04-02"],
    [3, "2015-06-02"],
    [6, "2015-09-02"],
    [12, "2016-03-02"],
  ])("lasts %i month(s): until %s", async (months, end) => {
    const test = await startApp();

    const sessionId = await createGameFrom(test, custom({ months }));

    expect(test.loader.requests[0]).toMatchObject({ start: "2015-03-03", end });
    expect(await summaryOf(test, sessionId)).toMatchObject({ start: "2015-03-03", end, title: `Partie libre · ${formatPeriod("2015-03-03", end)}` });
  });

  it("accepts up to six instruments, and a period that touches both ends of the known history", async () => {
    const test = await startApp();
    const six = ["MC.PA", "TTE.PA", "AIR.PA", "AAPL", "MSFT", "KO"];

    const first = await createGameFrom(test, custom({ start: "2005-01-03", months: 1, instrumentIds: six }));
    expect((await summaryOf(test, first)).instruments.map((instrument) => instrument.id)).toEqual(six);
    await finishGame(test, first);

    // 2026-06-08 plus six months ends on 2026-12-07, the last day whose prices are final.
    const last = await createGameFrom(test, custom({ start: "2026-06-08", months: 6 }));
    expect(await summaryOf(test, last)).toMatchObject({ start: "2026-06-08", end: "2026-12-07" });
  });

  it.each([
    ["a duration that is not offered", custom({ months: 2 })],
    ["a duration given as text", custom({ months: "6" })],
    ["a start that is not written as a date", custom({ start: "03/03/2015" })],
    ["a start that is not a day of the calendar", custom({ start: "2015-02-30" })],
    ["a start that carries a time", custom({ start: "2015-03-03T00:00:00Z" })],
    ["no start", custom({ start: undefined })],
    ["no instrument", custom({ instrumentIds: [] })],
    ["seven instruments", custom({ instrumentIds: ["MC.PA", "TTE.PA", "AIR.PA", "AAPL", "MSFT", "KO", "DIS"] })],
    ["instruments that are not a list", custom({ instrumentIds: "AAPL" })],
    ["an instrument id that is too long", custom({ instrumentIds: ["A".repeat(33)] })],
    ["a stake under 100 EUR", custom({ stakeEur: 99 })],
    ["no stake", custom({ stakeEur: undefined })],
  ])("refuses %s as an invalid request", async (_label, body) => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", { body });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: expect.any(String) });
    await expectNothingStarted(test);
  });

  it.each([
    ["a start before the known history", custom({ start: "2005-01-02", months: 1 })],
    ["a start long before the known history", custom({ start: "1987-10-19" })],
    ["a period that ends one day after the last final prices", custom({ start: "2026-06-09", months: 6 })],
    ["a period that ends in the future", custom({ start: "2026-11-01", months: 12 })],
    ["a start in the future", custom({ start: "2031-01-01", months: 1 })],
    // Its end falls in the year 10000, which is not written as a date any more and sorts before every date.
    ["a start in the last month of the year 9999", custom({ start: "9999-12-15", months: 1 })],
    ["a start in the year 9999 for a game of a year", custom({ start: "9999-06-01", months: 12 })],
    ["the last day a date can name", custom({ start: "9999-12-31", months: 6 })],
  ])("refuses %s, and says between which dates a game can be played", async (_label, body) => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", { body });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({
      error: "invalid_period",
      message: "Choisis une période comprise entre le 3 janv. 2005 et le 7 déc. 2026 : les cours ne sont connus qu'entre ces deux dates.",
    });
    await expectNothingStarted(test);
  });

  it("refuses an instrument that cannot be played yet at that start, naming it and the first date it can", async () => {
    const test = await startApp();

    const tooEarly = await test.rest("POST", "/api/sessions", { body: custom({ start: "2011-06-23", instrumentIds: ["AAPL", "TSLA"] }) });

    expect(tooEarly.status).toBe(400);
    expect(tooEarly.body).toEqual({
      error: "instrument_unavailable",
      message: "Tesla ne peut pas être joué avant le 24 juin 2011 : son historique de cours est trop court avant cette date.",
    });
    await expectNothingStarted(test);

    // On the very first date it can be played, it is accepted.
    expect((await test.rest("POST", "/api/sessions", { body: custom({ start: "2011-06-24", instrumentIds: ["AAPL", "TSLA"] }) })).status).toBe(201);
  });

  it.each([
    ["an instrument chosen twice", ["AAPL", "MC.PA", "AAPL"], "Apple figure deux fois dans ta sélection : garde chaque actif une seule fois."],
    ["an instrument that does not exist", ["AAPL", "<script>alert(1)</script>"], "Un des actifs choisis n'existe pas."],
    ["the EUR/USD series, which is not an asset of the game", ["EURUSD=X"], "Un des actifs choisis n'existe pas."],
  ])("refuses %s", async (_label, instrumentIds, message) => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", { body: custom({ instrumentIds }) });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "instrument_unavailable", message });
    expect(response.raw).not.toContain("script");
    await expectNothingStarted(test);
  });

  it("refuses an instrument whose prices are not on this machine", async () => {
    const test = await startApp({ availability: testAvailability({ KO: null }) });

    const response = await test.rest("POST", "/api/sessions", { body: custom({ instrumentIds: ["AAPL", "KO"] }) });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "instrument_unavailable", message: "Les cours de Coca-Cola ne sont pas disponibles pour le moment." });
    await expectNothingStarted(test);
  });

  it("checks what is asked before it looks at the wallet, and the wallet before it loads anything", async () => {
    const test = await startApp();

    const period = await test.rest("POST", "/api/sessions", { body: custom({ start: "1999-01-04", stakeEur: 50_000 }) });
    const balance = await test.rest("POST", "/api/sessions", { body: custom({ stakeEur: 50_000 }) });

    expect(period.status).toBe(400);
    expect(balance.status).toBe(409);
    expect(balance.body).toEqual({ error: "insufficient_balance", message: expect.any(String) });
    await expectNothingStarted(test);

    await createGame(test, "solo", 1_000);
    const second = await test.rest("POST", "/api/sessions", { body: custom() });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: "session_already_active", message: expect.any(String) });
    expect(test.loader.requests).toHaveLength(1);
  });

  it.each([
    ["when the prices cannot be fetched", new Error("getaddrinfo ENOTFOUND query1.finance.yahoo.com"), "connexion"],
    ["when the prices fetched cannot make a scenario", new ScenarioBuildError("fx_stale", "The EUR/USD fixing of 2015-03-02 would be carried 9 days"), "incomplets"],
  ])("answers 503 and takes no stake %s", async (_label, failure, hint) => {
    const test = await startApp();
    test.loader.failWith(failure);

    const response = await test.rest("POST", "/api/sessions", { body: custom() });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining(hint) });
    // What went wrong is for the log: neither the host name nor the engine's words are sent.
    for (const detail of ["ENOTFOUND", "yahoo", "fixing", "2015-03-02"]) expect(response.raw).not.toContain(detail);
    expect(test.loader.requests).toHaveLength(1);
    expect(count(test, "sessions")).toBe(0);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);

    test.loader.failWith(undefined);
    expect((await test.rest("POST", "/api/sessions", { body: custom() })).status).toBe(201);
  });

  it.each([
    ["whose period covers August 2008", custom({ start: "2008-07-15", months: 3 }), 17],
    ["whose warm-up history reaches back to August 2008", custom({ start: "2009-10-04", months: 1 }), 17],
    ["that begins a day too late to reach August 2008", custom({ start: "2009-10-05", months: 1 }), undefined],
    ["that ends just before August 2008", custom({ start: "2008-01-31", months: 6 }), undefined],
  ])("asks for a longer carry of the EUR/USD fixing only for a game %s", async (_label, body, maxFxCarryDays) => {
    const test = await startApp();

    await createGameFrom(test, body);

    expect(test.loader.requests[0]?.maxFxCarryDays).toBe(maxFxCarryDays);
    expect("maxFxCarryDays" in (test.loader.requests[0] ?? {})).toBe(maxFxCarryDays !== undefined);
  });
});

describe("a quick game", () => {
  const quick = { kind: "quick", stakeEur: 2_000 };

  it("draws six months and three instruments: a French stock, a US stock and, when none can be played, a second stock instead of a crypto", async () => {
    // Every draw takes the first choice: the earliest start, the first asset of each family.
    const test = await startApp({ now: NOW, random: fixedRandom(0) });

    const sessionId = await createGameFrom(test, quick);

    expect(test.loader.requests).toEqual([
      { id: "quick", instrumentIds: ["MC.PA", "AAPL", "TTE.PA"], start: "2005-01-03", end: "2005-07-02", feeRate: 0.001, startingCashEur: 2_000 },
    ]);
    expect(await summaryOf(test, sessionId)).toMatchObject({
      kind: "quick",
      presetId: null,
      title: "Partie rapide · 3 janv. 2005 – 2 juil. 2005",
      start: "2005-01-03",
      end: "2005-07-02",
      status: "active",
      stakeEur: 2_000,
      daysPlayed: 0,
    });
    expect((await summaryOf(test, sessionId)).instruments.map((instrument) => instrument.assetClass)).toEqual(["stock_fr", "stock_us", "stock_fr"]);
    expect((await wallet(test)).entries[0]).toEqual({ kind: "stake", amountEur: -2_000, at: NOW, sessionId });
  });

  it("draws a crypto as soon as one can be played at that start, up to the last start that fits", async () => {
    // The last possible start, then the tenth French stock, the fourth US stock and the third crypto.
    const test = await startApp({ random: fixedRandom(0.999999, 0.95, 0.35, 0.5) });

    const sessionId = await createGameFrom(test, quick);

    expect(test.loader.requests[0]).toMatchObject({ instrumentIds: ["CAP.PA", "AMZN", "SOLUSDT"], start: "2026-06-08", end: "2026-12-07" });
    expect(await summaryOf(test, sessionId)).toMatchObject({ title: "Partie rapide · 8 juin 2026 – 7 déc. 2026" });
  });

  it("gives the same game for the same draws", async () => {
    const draws = [0.4123, 0.77, 0.12, 0.6];
    const first = await startApp({ random: fixedRandom(...draws) });
    const second = await startApp({ random: fixedRandom(...draws) });

    await createGameFrom(first, quick);
    await createGameFrom(second, quick);

    expect(second.loader.requests).toEqual(first.loader.requests);
    const request = first.loader.requests[0];
    expect(request?.end).toBe(periodEnd(request?.start ?? "", 6));
    expect(request?.instrumentIds).toHaveLength(3);
    expect(new Set(request?.instrumentIds).size).toBe(3);
  });

  it("draws again when the history cannot make the game that came out", async () => {
    const test = await startApp({ random: fixedRandom(0, 0, 0, 0, 0.999999, 0.95, 0.35, 0.5) });
    test.loader.failWith(new ScenarioBuildError("insufficient_warmup", "Instrument MC.PA has 249 bars before 2005-01-03, 250 are required"), 1);

    const sessionId = await createGameFrom(test, quick);

    expect(test.loader.requests.map((request) => request.start)).toEqual(["2005-01-03", "2026-06-08"]);
    expect(await summaryOf(test, sessionId)).toMatchObject({ kind: "quick", start: "2026-06-08", end: "2026-12-07" });
    expect((await sessions(test)).length).toBe(1);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["stake", "welcome"]);
  });

  it("draws again when no stock of a family can be played yet at the start that came out", async () => {
    const americans = Object.fromEntries(UNIVERSE.filter((instrument) => instrument.assetClass === "stock_us").map((instrument) => [instrument.id, "2012-01-02"]));
    // First draw: the earliest start, where no US stock is playable. Second draw: the middle of the range.
    const test = await startApp({ availability: testAvailability(americans), random: fixedRandom(0, 0, 0.5, 0, 0, 0.99) });

    const sessionId = await createGameFrom(test, quick);

    expect(test.loader.requests).toHaveLength(1);
    const summary = await summaryOf(test, sessionId);
    expect(summary.start > "2012-01-02" && summary.start < "2018-04-24").toBe(true);
    expect(summary.end).toBe(periodEnd(summary.start, 6));
    expect(summary.title).toBe(`Partie rapide · ${formatPeriod(summary.start, summary.end)}`);
    // No crypto is playable before 2018: the third asset is the last of the other stocks.
    expect(summary.instruments.map((instrument) => instrument.id)).toEqual(["MC.PA", "AAPL", "DIS"]);
  });

  it("gives up after a bounded number of draws, without staking anything", async () => {
    const noAmerican = Object.fromEntries(UNIVERSE.filter((instrument) => instrument.assetClass === "stock_us").map((instrument) => [instrument.id, null]));
    let drawn = 0;
    const test = await startApp({
      availability: testAvailability(noAmerican),
      random: () => {
        drawn += 1;
        return 0.5;
      },
    });

    const response = await test.rest("POST", "/api/sessions", { body: quick });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("tirage") });
    // Each draw takes a start and a French stock, then finds no US stock.
    expect(drawn).toBe(2 * QUICK_GAME_DRAWS);
    await expectNothingStarted(test);
  });

  it("gives up after as many draws when the history can make none of the games drawn", async () => {
    const test = await startApp({ random: fixedRandom(0.31, 0.52, 0.73, 0.94) });
    test.loader.failWith(new ScenarioBuildError("no_bar_in_period", "Instrument X has no bar"));

    const response = await test.rest("POST", "/api/sessions", { body: quick });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("tirage") });
    expect(test.loader.requests).toHaveLength(QUICK_GAME_DRAWS);
    expect(count(test, "sessions")).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
  });

  it("draws again when the prices of the game that came out cannot be fetched: the next one may need no download", async () => {
    // The first draw reaches past what the cache holds on a machine that is offline; the second does not.
    const test = await startApp({ random: fixedRandom(0.999999, 0.95, 0.35, 0.5, 0, 0, 0, 0) });
    test.loader.failWith(new Error("fetch failed"), 1);

    const sessionId = await createGameFrom(test, quick);

    expect(test.loader.requests.map((request) => request.start)).toEqual(["2026-06-08", "2005-01-03"]);
    expect(await summaryOf(test, sessionId)).toMatchObject({ kind: "quick", start: "2005-01-03" });
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["stake", "welcome"]);
  });

  it("gives up at the second draw whose prices cannot be fetched: the cache will not do without a connection", async () => {
    const test = await startApp({ random: fixedRandom(0.31, 0.52, 0.73, 0.94) });
    test.loader.failWith(new Error("fetch failed"));

    const response = await test.rest("POST", "/api/sessions", { body: quick });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("connexion") });
    expect(test.loader.requests).toHaveLength(QUICK_GAME_FETCH_FAILURES);
    expect(count(test, "sessions")).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
  });

  it("obeys the rules of every game: one at a time, and a stake the wallet can pay", async () => {
    const test = await startApp();

    const tooMuch = await test.rest("POST", "/api/sessions", { body: { kind: "quick", stakeEur: 10_000.01 } });
    expect(tooMuch.status).toBe(409);
    expect(tooMuch.body).toEqual({ error: "insufficient_balance", message: expect.any(String) });
    await expectNothingStarted(test);

    await createGameFrom(test, quick);
    const second = await test.rest("POST", "/api/sessions", { body: quick });
    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: "session_already_active", message: expect.any(String) });
    expect(test.loader.requests).toHaveLength(1);
  });
});

describe("stopping and erasing an active game", () => {
  it("gives the stake back in full, whatever the portfolio is worth, and erases the game", async () => {
    const test = await startApp({ now: NOW });
    const sessionId = await createGame(test, "trio", 1_234.56);
    const socket = await open(test, sessionId);
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_000 } });
    const tick = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 5 }), "tick");
    // Fees were paid and prices moved: the portfolio is no longer worth the stake.
    expect(tick.account.equityEur).not.toBe(1_234.56);
    expect(tick.newFills).toHaveLength(1);
    test.clock.advance(120_000);

    const response = await test.rest("DELETE", `/api/sessions/${sessionId}`);

    expect(response.status).toBe(200);
    const expected: DiscardSessionResponse = {
      refundedEur: 1_234.56,
      wallet: {
        balanceEur: 10_000,
        committedEur: 0,
        depositedEur: 10_000,
        canTopUp: true,
        entries: [
          // The ledger keeps both lines: the stake that was taken, and the same amount given back.
          { kind: "refund", amountEur: 1_234.56, at: "2026-12-08T12:02:00.000Z", sessionId },
          { kind: "stake", amountEur: -1_234.56, at: NOW, sessionId },
          { kind: "welcome", amountEur: 10_000, at: NOW },
        ],
      },
    };
    expect(response.body).toEqual(expected);
    expect(await wallet(test)).toEqual(expected.wallet);

    // Nothing of the game is kept.
    for (const table of ["sessions", "session_scenarios", "commands", "results"] as const) expect(count(test, table)).toBe(0);
    expect(count(test, "wallet_ledger")).toBe(3);
  });

  it("takes the game out of the history: it is not listed, and neither it nor its result can be read", async () => {
    const test = await startApp();
    const kept = await createGame(test, "solo", 500);
    await finishGame(test, kept);
    const erased = await createGame(test, "trio", 700);

    expect((await test.rest("DELETE", `/api/sessions/${erased}`)).status).toBe(200);

    expect((await sessions(test)).map((session) => session.sessionId)).toEqual([kept]);
    for (const url of [`/api/sessions/${erased}`, `/api/sessions/${erased}/result`]) {
      const response = await test.rest("GET", url);
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "unknown_session", message: expect.any(String) });
    }
    const socket = await test.connect();
    expect(await socket.ask({ t: "hello", sessionId: erased })).toEqual({ t: "error", error: "unknown_session", message: expect.any(String) });
    // The game that was played to its end is untouched.
    expect((await test.rest("GET", `/api/sessions/${kept}/result`)).status).toBe(200);
    expect((await wallet(test)).entries.map((entry) => [entry.kind, entry.amountEur])).toEqual([
      ["refund", 700],
      ["stake", -700],
      ["payout", 500],
      ["stake", -500],
      ["welcome", 10_000],
    ]);
  });

  it("tells every socket that follows the game, and lets none of them act on it any more", async () => {
    const test = await startApp();
    const finished = await createGame(test, "solo", 500);
    await finishGame(test, finished);
    const sessionId = await createGame(test, "trio", 1_000);
    const first = await open(test, sessionId);
    const second = await open(test, sessionId);
    const elsewhere = await open(test, finished);
    const idle = await test.connect();
    const gone = await open(test, sessionId);
    await gone.close();

    expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);

    // Told without having asked: the notice carries no command id.
    const notice = { t: "error", error: "unknown_session", message: "Cette partie a été arrêtée et effacée." };
    expect(await first.next()).toEqual(notice);
    expect(await second.next()).toEqual(notice);

    // From then on, every command for that game is refused, with its id.
    const late = cmdId();
    expect(await first.ask({ t: "advance", cmdId: late, days: 1 })).toEqual({ t: "error", cmdId: late, error: "unknown_session", message: expect.any(String) });
    expect(as(await second.ask({ t: "finish", cmdId: cmdId() }), "error").error).toBe("unknown_session");
    expect(as(await second.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "buy", type: "market", qty: 1 } }), "error").error).toBe(
      "unknown_session",
    );
    expect(as(await first.ask({ t: "hello", sessionId }), "error").error).toBe("unknown_session");
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0 });

    // The sockets that follow another game, or none, were told nothing: their next frame answers their next message.
    expect(as(await elsewhere.ask({ t: "hello", sessionId: finished }), "snapshot").view.status).toBe("finished");
    expect(as(await idle.ask({ t: "hello", sessionId }), "error").error).toBe("unknown_session");

    // A socket that was told can go on with another game.
    const next = await createGame(test, "solo", 800);
    expect(as(await first.ask({ t: "hello", sessionId: next }), "snapshot").view.sessionId).toBe(next);
    expect(as(await first.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").day).toBe(8);
  });

  it("does not tell a socket that has moved on to another game", async () => {
    const test = await startApp();
    const finished = await createGame(test, "solo", 500);
    await finishGame(test, finished);
    const sessionId = await createGame(test, "trio", 1_000);
    const socket = await open(test, sessionId);
    as(await socket.ask({ t: "hello", sessionId: finished }), "snapshot");

    expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);

    expect(as(await socket.ask({ t: "hello", sessionId: finished }), "snapshot").view.sessionId).toBe(finished);
  });

  it("frees the wallet: a new game can be started and the wallet topped up", async () => {
    const test = await startApp();
    const erased = await createGame(test, "trio", 10_000);
    expect(await wallet(test)).toMatchObject({ balanceEur: 0, committedEur: 10_000, canTopUp: false });

    await test.rest("DELETE", `/api/sessions/${erased}`);

    const topUp = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 250 } });
    expect(topUp.status).toBe(200);
    expect(topUp.body).toMatchObject({ balanceEur: 10_250, committedEur: 0, depositedEur: 10_250, canTopUp: true });
    const next = await createGameFrom(test, { kind: "quick", stakeEur: 10_250 });
    expect(await wallet(test)).toMatchObject({ balanceEur: 0, committedEur: 10_250, canTopUp: false });
    expect((await sessions(test)).map((session) => session.sessionId)).toEqual([next]);

    // And that one can be erased in turn: each game is refunded once, for its own stake.
    const second = (await test.rest("DELETE", `/api/sessions/${next}`)).body as DiscardSessionResponse;
    expect(second.refundedEur).toBe(10_250);
    expect(second.wallet).toMatchObject({ balanceEur: 10_250, committedEur: 0, canTopUp: true });
    expect(second.wallet.entries.map((entry) => entry.kind)).toEqual(["refund", "stake", "topup", "refund", "stake", "welcome"]);
  });

  it("refuses to erase a game twice, a game that never existed, and a game that is already finished", async () => {
    const test = await startApp();
    const finished = await createGame(test, "solo", 500);
    await finishGame(test, finished);
    const active = await createGame(test, "trio", 700);
    expect((await test.rest("DELETE", `/api/sessions/${active}`)).status).toBe(200);
    const ledger = (await wallet(test)).entries;

    const twice = await test.rest("DELETE", `/api/sessions/${active}`);
    const unknown = await test.rest("DELETE", "/api/sessions/nope");
    const over = await test.rest("DELETE", `/api/sessions/${finished}`);

    for (const response of [twice, unknown]) {
      expect(response.status).toBe(404);
      expect(response.body).toEqual({ error: "unknown_session", message: expect.any(String) });
    }
    expect(over.status).toBe(409);
    expect(over.body).toEqual({ error: "session_not_active", message: expect.stringContaining("terminée") });
    // Nothing moved: no second refund, and the finished game keeps its place and its result.
    expect((await wallet(test)).entries).toEqual(ledger);
    expect((await sessions(test)).map((session) => [session.sessionId, session.status])).toEqual([[finished, "finished"]]);
    expect((await test.rest("GET", `/api/sessions/${finished}/result`)).status).toBe(200);
  });

  it("erases and refunds together or not at all", async () => {
    const test = await startApp();
    const sessionId = await createGame(test, "trio", 1_000);
    const socket = await open(test, sessionId);
    await socket.ask({ t: "advance", cmdId: cmdId(), days: 2 });
    // The session cannot be deleted: the refund written just before must be undone.
    test.db.exec("CREATE TRIGGER keep_sessions BEFORE DELETE ON sessions BEGIN SELECT RAISE(ABORT, 'sessions are kept'); END");

    const response = await test.rest("DELETE", `/api/sessions/${sessionId}`);

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "internal_error", message: expect.any(String) });
    expect(response.raw).not.toContain("kept");
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["stake", "welcome"]);
    expect(await wallet(test)).toMatchObject({ balanceEur: 9_000, committedEur: 1_000, canTopUp: false });
    for (const table of ["sessions", "session_scenarios", "commands"] as const) expect(count(test, table)).toBeGreaterThan(0);
    // The game goes on, and its socket was told nothing.
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").day).toBe(14);
  });

  it("is a state-changing request: only the interface may ask for it, and it needs no body", async () => {
    const test = await startApp();
    const sessionId = await createGame(test, "trio", 1_000);

    for (const origin of ["https://evil.example", "http://localhost:8080", "null"]) {
      const refused = await test.rest("DELETE", `/api/sessions/${sessionId}`, { headers: { origin } });
      expect(refused.status).toBe(403);
      expect(refused.body).toEqual({ error: "forbidden_origin", message: expect.any(String) });
    }
    const rebound = await test.rest("DELETE", `/api/sessions/${sessionId}`, { headers: { host: "evil.example:3001" } });
    expect(rebound.status).toBe(403);
    expect(await sessions(test)).toHaveLength(1);
    expect(await wallet(test)).toMatchObject({ balanceEur: 9_000, committedEur: 1_000 });

    // From the interface, without a body and without a content type.
    const accepted = await test.rest("DELETE", `/api/sessions/${sessionId}`, { headers: { origin: "http://127.0.0.1:5173" } });
    expect(accepted.status).toBe(200);
    expect(Object.keys(accepted.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
    expect(await sessions(test)).toEqual([]);
  });

  it("still requires JSON of the requests that carry a body", async () => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", { body: JSON.stringify({ kind: "quick", stakeEur: 1_000 }), headers: { "content-type": "text/plain" } });

    expect(response.status).toBe(415);
    await expectNothingStarted(test);
  });
});
