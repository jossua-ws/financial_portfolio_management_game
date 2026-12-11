/**
 * Custom and quick games on the real loader: a bar cache in SQLite, fed by providers that serve
 * made-up histories from memory. What can be played is read from that cache, the missing prices are
 * fetched from the providers, and the scenario is built by the engine with its real warm-up.
 */
import { ScenarioBuildError } from "@portfolio-game/engine";
import type { ServerMessage, SessionsResponse, SessionSummary, UniverseResponse, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { loadScenario } from "../data/barCache.ts";
import { addDays, daysInRange } from "../data/dates.ts";
import type { TestApp, TestMarket } from "../testing/harness.ts";
import { cleanup, cmdId, createGameFrom, fixedRandom, madeUpHistories, MARKET_LAST_DAY, startApp } from "../testing/harness.ts";
import { latestStart, periodEnd } from "./period.ts";

afterEach(cleanup);

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

async function sessions(test: TestApp): Promise<SessionSummary[]> {
  return ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions;
}

function marketOf(test: TestApp): TestMarket {
  if (!test.market) throw new Error("the app was not started with a market");
  return test.market;
}

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

const custom = (start: string, months: number, instrumentIds: string[], stakeEur = 1_000): Record<string, unknown> => ({
  kind: "custom",
  start,
  months,
  instrumentIds,
  stakeEur,
});

describe("the universe, read from the cache", () => {
  it("lists the instruments that have a history, with the dates a game can cover, without fetching anything", async () => {
    const test = await startApp({ market: true });

    const response = await test.rest("GET", "/api/universe");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({
      instruments: [
        { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR", playableFrom: "2004-11-13" },
        { id: "AIR.PA", name: "Airbus", assetClass: "stock_fr", quoteCcy: "EUR", playableFrom: "2007-05-17" },
        { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD", playableFrom: "2004-11-13" },
        { id: "MSFT", name: "Microsoft", assetClass: "stock_us", quoteCcy: "USD", playableFrom: "2004-11-13" },
        { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD", playableFrom: "2008-09-07" },
      ],
      earliestStart: "2004-11-13",
      latestEnd: MARKET_LAST_DAY,
    });
    expect(marketOf(test).calls).toEqual([]);
  });

  it("offers nothing the loader would refuse: a game starts on the first date given for each instrument, and on the last period that fits", async () => {
    const test = await startApp({ market: true });
    const { instruments, latestEnd } = (await test.rest("GET", "/api/universe")).body as UniverseResponse;

    for (const { id, playableFrom } of instruments) {
      const sessionId = await createGameFrom(test, custom(playableFrom, 1, [id]));
      expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);
    }
    // Every instrument together, on the last twelve months, six months and month the history holds.
    const everything = instruments.map((instrument) => instrument.id);
    for (const months of [12, 6, 1]) {
      const sessionId = await createGameFrom(test, custom(latestStart(latestEnd, months), months, everything));
      expect((await sessions(test))[0]).toMatchObject({ end: latestEnd, totalDays: daysInRange({ from: latestStart(latestEnd, months), to: latestEnd }) });
      expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);
    }
    expect(marketOf(test).calls).toEqual([]);
    // Each scenario was really built, with the full warm-up of every instrument.
    expect(test.loader.scenarios).toHaveLength(instruments.length + 3);
    for (const scenario of test.loader.scenarios) expect(scenario.startIndex).toBeGreaterThanOrEqual(250);
  });

  it("refuses the day before, as a request the interface would not have offered, not as missing data", async () => {
    const test = await startApp({ market: true });

    const beforeHistory = await test.rest("POST", "/api/sessions", { body: custom("2004-11-12", 1, ["MC.PA"]) });
    const beforeListing = await test.rest("POST", "/api/sessions", { body: custom("2007-05-16", 1, ["MC.PA", "AIR.PA"]) });
    const afterHistory = await test.rest("POST", "/api/sessions", { body: custom(addDays(latestStart(MARKET_LAST_DAY, 3), 1), 3, ["MC.PA"]) });

    expect(beforeHistory.status).toBe(400);
    expect(beforeHistory.body).toEqual({
      error: "invalid_period",
      message: "Choisis une période comprise entre le 13 nov. 2004 et le 9 mars 2010 : les cours ne sont connus qu'entre ces deux dates.",
    });
    expect(afterHistory.body).toEqual(beforeHistory.body);
    expect(beforeListing.status).toBe(400);
    expect(beforeListing.body).toEqual({
      error: "instrument_unavailable",
      message: "Airbus ne peut pas être joué avant le 17 mai 2007 : son historique de cours est trop court avant cette date.",
    });
    expect(test.loader.requests).toEqual([]);
    expect(await sessions(test)).toEqual([]);

    // The loader would indeed have refused them.
    const market = marketOf(test);
    const probe = (instrumentId: string, start: string) =>
      loadScenario(market.cache, { id: "probe", instrumentIds: [instrumentId], start, end: periodEnd(start, 1), feeRate: 0.001, startingCashEur: 1_000 });
    await expect(probe("MC.PA", "2004-11-12")).rejects.toBeInstanceOf(ScenarioBuildError);
    await expect(probe("AIR.PA", "2007-05-16")).rejects.toBeInstanceOf(ScenarioBuildError);
  });
});

describe("prices that are not in the cache", () => {
  it("are fetched from the providers when the game is created, once", async () => {
    // The cache stops on 31 January 2010; the game runs from 5 February to 4 March.
    const test = await startApp({ market: { cachedUntil: "2010-01-31" } });
    const market = marketOf(test);
    expect(((await test.rest("GET", "/api/universe")).body as UniverseResponse).latestEnd).toBe(MARKET_LAST_DAY);
    expect(market.calls).toEqual([]);

    const sessionId = await createGameFrom(test, custom("2010-02-05", 1, ["MC.PA", "AAPL", "BTCUSDT"]));

    const missing = { from: "2010-02-01", to: "2010-03-04" };
    expect(market.calls).toEqual([
      { provider: "yahoo", symbol: "MC.PA", ...missing },
      { provider: "yahoo", symbol: "AAPL", ...missing },
      { provider: "binance", symbol: "BTCUSDT", ...missing },
      { provider: "yahoo", symbol: "EURUSD=X", ...missing },
    ]);

    // The game is played on what the providers answered.
    const socket = await test.connect();
    as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    const tick = as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 30 }), "tick");
    expect(tick).toMatchObject({ status: "finished" });
    expect(tick.newDays[0]).toBe("2010-02-05");
    expect(tick.newDays.at(-1)).toBe("2010-03-04");
    const { volume: _volume, date: _date, ...lastBitcoinBar } = market.histories.BTCUSDT?.find((bar) => bar.date === "2010-03-04") ?? { volume: 0, date: "" };
    expect(tick.newBars.BTCUSDT?.at(-1)).toEqual(lastBitcoinBar);
    const lastFixing = market.histories["EURUSD=X"]?.find((bar) => bar.date === "2010-03-04")?.c ?? 0;
    expect(tick.newFxUsd.at(-1)).toBe(1 / lastFixing);

    // Fetched once: the same period again asks the providers for nothing.
    market.calls.length = 0;
    await createGameFrom(test, custom("2010-02-05", 1, ["MC.PA", "AAPL", "BTCUSDT"]));
    expect(market.calls).toEqual([]);
  });

  it("make a clean 503 when the providers cannot be reached: no game, no stake, and it works once they answer", async () => {
    const test = await startApp({ market: { cachedUntil: "2010-01-31" } });
    const market = marketOf(test);
    market.failWith(new Error("getaddrinfo ENOTFOUND query1.finance.yahoo.com"));

    const response = await test.rest("POST", "/api/sessions", { body: custom("2010-02-05", 1, ["MC.PA", "AAPL"]) });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({
      error: "scenario_unavailable",
      message: "Impossible de récupérer les cours de cette période pour le moment. Vérifie ta connexion à Internet, puis réessaie.",
    });
    expect(market.calls).toEqual([{ provider: "yahoo", symbol: "MC.PA", from: "2010-02-01", to: "2010-03-04" }]);
    expect(await sessions(test)).toEqual([]);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);
    // The failure is on record in the cache's log, and nothing was stored for that range.
    expect(test.db.prepare("SELECT ok, error FROM fetch_log ORDER BY id DESC LIMIT 1").get()).toEqual({ ok: 0, error: expect.stringContaining("ENOTFOUND") });
    expect(test.db.prepare("SELECT COUNT(*) AS n FROM bars_daily WHERE date > '2010-01-31'").get()).toEqual({ n: 0 });

    // A period that is in the cache needs no provider: it is still playable offline.
    const cached = await test.rest("POST", "/api/sessions", { body: custom("2009-06-01", 6, ["MC.PA", "AAPL", "BTCUSDT"]) });
    expect(cached.status).toBe(201);
    expect(market.calls).toHaveLength(1);
    await test.rest("DELETE", `/api/sessions/${(cached.body as { sessionId: string }).sessionId}`);

    market.failWith(undefined);
    market.calls.length = 0;
    expect((await test.rest("POST", "/api/sessions", { body: custom("2010-02-05", 1, ["MC.PA", "AAPL"]) })).status).toBe(201);
    expect(market.calls.map((call) => call.symbol)).toEqual(["MC.PA", "AAPL", "EURUSD=X"]);
    expect(await wallet(test)).toMatchObject({ balanceEur: 9_000, committedEur: 1_000 });
  });

  it("do not stop a quick game when the providers cannot be reached: the next draw is played from the cache", async () => {
    // The first draw is the last period the history holds: its last weeks are not in the cache.
    // The second falls in the middle of the history, which is.
    const test = await startApp({ market: { cachedUntil: "2010-01-31" }, random: fixedRandom(0.999999, 0, 0, 0, 0.5, 0, 0, 0) });
    const market = marketOf(test);
    market.failWith(new Error("fetch failed"));

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "quick", stakeEur: 1_000 } });

    expect(response.status).toBe(201);
    expect(test.loader.requests).toHaveLength(2);
    expect(test.loader.requests[0]).toMatchObject({ start: "2009-09-10", end: MARKET_LAST_DAY });
    // One provider was asked once, for the first draw, and did not answer: the second draw asked for nothing.
    expect(market.calls).toHaveLength(1);
    const [game] = await sessions(test);
    expect(game).toMatchObject({ kind: "quick", status: "active" });
    expect((game?.end ?? "") <= "2010-01-31").toBe(true);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["stake", "welcome"]);
  });

  it("stop a quick game at the second draw that the providers do not answer: the cache will not do without them", async () => {
    // Both draws are the last period the history holds.
    const test = await startApp({ market: { cachedUntil: "2010-01-31" }, random: fixedRandom(0.999999, 0, 0, 0) });
    const market = marketOf(test);
    market.failWith(new Error("fetch failed"));

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "quick", stakeEur: 1_000 } });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("connexion") });
    expect(test.loader.requests).toHaveLength(2);
    expect(await sessions(test)).toEqual([]);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);
  });

  it("are fetched from the day after the last one the cache holds, however far the game is: the stored history keeps no hole", async () => {
    // The cache stops at the end of 2006. A game of February 2010 reads its history from January 2009:
    // fetched from there, it would leave two years that nobody asked for, and nothing tells them from
    // two years of closed markets.
    const histories = madeUpHistories();
    // Bitcoin has no price before 2008: there would be nothing of it to put in a cache that stops in 2006.
    delete histories.BTCUSDT;
    const test = await startApp({ market: { cachedUntil: "2006-12-31", histories } });
    const market = marketOf(test);
    const before = (await test.rest("GET", "/api/universe")).body as UniverseResponse;
    expect(before.instruments.map((instrument) => instrument.id)).toEqual(["MC.PA", "AAPL", "MSFT"]);

    await createGameFrom(test, custom("2010-02-05", 1, ["AAPL"]));

    expect(market.calls).toEqual([
      { provider: "yahoo", symbol: "AAPL", from: "2007-01-01", to: "2010-03-04" },
      { provider: "yahoo", symbol: "EURUSD=X", from: "2007-01-01", to: "2010-03-04" },
    ]);
    // Nothing disappeared from the universe: LVMH and Microsoft, whose prices stop in 2006, are
    // still playable from the same day as before, and so is Apple.
    const after = (await test.rest("GET", "/api/universe")).body as UniverseResponse;
    expect(after.instruments).toEqual(before.instruments);
    expect(after.earliestStart).toBe(before.earliestStart);
    const fixingsBetween = test.db.prepare("SELECT COUNT(*) AS n FROM bars_daily WHERE instrument_id = 'EURUSD=X' AND date BETWEEN '2007-01-01' AND '2008-12-31'").get();
    expect(Number(fixingsBetween?.n)).toBeGreaterThan(450);
  });

  it("are fetched up to the day before the first one the cache holds when the game is earlier than all of it: played backwards, the stored history keeps no hole either", async () => {
    // A thin cache, as a first game on a recent period leaves it: it begins in 2009. A period proposed
    // by the game then reads its history from January 2005 to March 2006: fetched as asked, it would
    // leave three years that nobody asked for between the two, and nothing tells them from three
    // years of closed markets, nor from a break in the EUR/USD fixings.
    const early = { id: "early", title: "Printemps 2006", description: "Deux actifs sur un mois.", instrumentIds: ["AAPL", "MC.PA"], start: "2006-03-01", end: "2006-03-31" };
    const histories = madeUpHistories();
    const test = await startApp({ market: { cachedFrom: "2009-01-01", histories }, presets: [early] });
    const market = marketOf(test);
    const before = (await test.rest("GET", "/api/universe")).body as UniverseResponse;
    const playableFrom = (universe: UniverseResponse, id: string): string => universe.instruments.find((instrument) => instrument.id === id)?.playableFrom ?? "never";
    // Nothing can be played before the end of 2009: the stocks need 250 bars of their own first.
    expect(before.earliestStart >= "2009-09-01").toBe(true);
    expect(playableFrom(before, "AAPL") >= "2009-12-01").toBe(true);

    await createGameFrom(test, { kind: "preset", presetId: "early", stakeEur: 1_000 });

    const historyFrom = addDays("2006-03-01", -405);
    expect(market.calls).toEqual([
      { provider: "yahoo", symbol: "AAPL", from: historyFrom, to: "2008-12-31" },
      { provider: "yahoo", symbol: "MC.PA", from: historyFrom, to: "2008-12-31" },
      { provider: "yahoo", symbol: "EURUSD=X", from: addDays(historyFrom, -7), to: "2008-12-31" },
    ]);
    // The history of both assets now runs from 2005 to 2010 in one piece: they can be played from
    // the first weeks of 2006 on, and nothing became playable later than it was.
    const after = (await test.rest("GET", "/api/universe")).body as UniverseResponse;
    expect(playableFrom(after, "AAPL") < "2006-03-01").toBe(true);
    expect(playableFrom(after, "MC.PA")).toBe(playableFrom(after, "AAPL"));
    expect(after.earliestStart).toBe(playableFrom(after, "AAPL"));
    for (const { id } of before.instruments) expect(playableFrom(after, id) <= playableFrom(before, id), id).toBe(true);
    expect(after.instruments.map((instrument) => instrument.id)).toEqual(before.instruments.map((instrument) => instrument.id));
    const between = (seriesId: string): number =>
      Number(test.db.prepare("SELECT COUNT(*) AS n FROM bars_daily WHERE instrument_id = ? AND date BETWEEN '2006-04-01' AND '2008-12-31'").get(seriesId)?.n);
    for (const seriesId of ["AAPL", "MC.PA", "EURUSD=X"]) expect(between(seriesId), seriesId).toBeGreaterThan(650);

    // What lies in between is played without asking the providers for anything.
    await test.rest("DELETE", `/api/sessions/${(await sessions(test))[0]?.sessionId}`);
    market.calls.length = 0;
    await createGameFrom(test, custom("2007-06-01", 6, ["AAPL", "MC.PA"]));
    expect(market.calls).toEqual([]);
  });

  it("make a clean 503 when a provider fails half-way: what was fetched is kept, nothing is staked", async () => {
    const test = await startApp({ market: { cachedUntil: "2010-01-31" } });
    const market = marketOf(test);
    // Binance does not know the symbol any more; Yahoo answers.
    const bitcoin = market.histories.BTCUSDT ?? [];
    market.histories.BTCUSDT = bitcoin.filter((bar) => bar.date <= "2010-01-31");

    const response = await test.rest("POST", "/api/sessions", { body: custom("2010-02-05", 1, ["MC.PA", "BTCUSDT"]) });

    // An empty answer over a month cannot be the truth: the cache refuses it, and the game is not created.
    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("connexion") });
    expect(await sessions(test)).toEqual([]);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);

    market.histories.BTCUSDT = bitcoin;
    market.calls.length = 0;
    expect((await test.rest("POST", "/api/sessions", { body: custom("2010-02-05", 1, ["MC.PA", "BTCUSDT"]) })).status).toBe(201);
    // LVMH was stored the first time: only what was still missing is asked again.
    expect(market.calls.map((call) => call.symbol)).toEqual(["BTCUSDT", "EURUSD=X"]);
  });
});

describe("the hole of August 2008 in EUR/USD", () => {
  it("is played through by a custom game: the last fixing is carried, as over a weekend", async () => {
    const test = await startApp({ market: true });
    const market = marketOf(test);

    const sessionId = await createGameFrom(test, custom("2008-07-15", 3, ["AAPL", "MC.PA"]));

    expect(test.loader.requests[0]).toMatchObject({ start: "2008-07-15", end: "2008-10-14", maxFxCarryDays: 17 });
    const socket = await test.connect();
    as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 500 } });
    for (let step = 0; step < 3; step++) as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 20 }), "tick");
    const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    const fixingOn = (date: string): number | undefined => view.fxUsd[view.days.indexOf(date)];
    const published = (date: string): number => 1 / (market.histories["EURUSD=X"]?.find((bar) => bar.date === date)?.c ?? Number.NaN);

    // The fixing of 31 July stands until that of 8 August, which stands until that of 26 August.
    expect(fixingOn("2008-07-31")).toBe(published("2008-07-31"));
    for (const date of ["2008-08-01", "2008-08-04", "2008-08-07"]) expect(fixingOn(date)).toBe(published("2008-07-31"));
    expect(fixingOn("2008-08-08")).toBe(published("2008-08-08"));
    for (const date of ["2008-08-11", "2008-08-18", "2008-08-25"]) expect(fixingOn(date)).toBe(published("2008-08-08"));
    expect(fixingOn("2008-08-26")).toBe(published("2008-08-26"));
    expect(new Set([published("2008-07-31"), published("2008-08-08"), published("2008-08-26")]).size).toBe(3);
    // The dollar position was valued on every one of those days.
    expect(view.equityByDay.every((equity) => Number.isFinite(equity) && equity > 0)).toBe(true);
    expect(view.fills).toHaveLength(1);

    // Without the longer carry, the engine refuses the same game: this is the hole, and nothing else.
    const request = test.loader.requests[0];
    if (!request) throw new Error("no request");
    const { maxFxCarryDays: _carry, ...plain } = request;
    await expect(loadScenario(market.cache, plain)).rejects.toMatchObject({ code: "fx_stale" });
  });

  it("is crossed by the warm-up of a game that starts a year later", async () => {
    const test = await startApp({ market: true });

    // Bitcoin trades every day: its 250 days of warm-up before 2009-02-02 include every day of the hole.
    const sessionId = await createGameFrom(test, custom("2009-02-02", 1, ["BTCUSDT", "MC.PA"]));

    expect(test.loader.requests[0]?.maxFxCarryDays).toBe(17);
    const socket = await test.connect();
    const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    expect(view.days).toContain("2008-08-16");
    expect(view.fxUsd[view.days.indexOf("2008-08-16")]).toBe(view.fxUsd[view.days.indexOf("2008-08-08")]);
    expect(as(await socket.ask({ t: "advance", cmdId: cmdId(), days: 1 }), "tick").newDays).toEqual(["2009-02-02"]);
  });

  it("is crossed by a quick game too", async () => {
    // The start drawn is 2008-07-01: the six months that follow cover the hole.
    const first = "2004-11-13";
    const count = daysInRange({ from: first, to: latestStart(MARKET_LAST_DAY, 6) });
    const toward = (date: string): number => (daysInRange({ from: first, to: date }) - 0.5) / count;
    const test = await startApp({ market: true, random: fixedRandom(toward("2008-07-01"), 0, 0, 0) });

    const sessionId = await createGameFrom(test, { kind: "quick", stakeEur: 1_000 });

    expect(test.loader.requests).toHaveLength(1);
    expect(test.loader.requests[0]).toMatchObject({ start: "2008-07-01", end: "2008-12-31", maxFxCarryDays: 17 });
    // Bitcoin cannot be played before 2008-09-07: the third asset is a second stock.
    expect((await sessions(test))[0]).toMatchObject({
      sessionId,
      kind: "quick",
      title: "Partie rapide · 1 juil. 2008 – 31 déc. 2008",
      instruments: [expect.objectContaining({ id: "MC.PA" }), expect.objectContaining({ id: "AAPL" }), expect.objectContaining({ id: "AIR.PA" })],
    });
  });
});

describe("quick games on the real loader", () => {
  it("can always be built: whatever is drawn within the known history loads at the first draw", async () => {
    // A fixed sequence that spreads the starts over the whole range, and the picks over every asset.
    let seed = 20_081_015;
    const random = (): number => {
      seed = (Math.imul(seed, 1_664_525) + 1_013_904_223) >>> 0;
      return seed / 4_294_967_296;
    };
    const test = await startApp({ market: true, random });
    const starts: string[] = [];

    for (let game = 0; game < 25; game++) {
      const sessionId = await createGameFrom(test, { kind: "quick", stakeEur: 1_000 });
      const [summary] = await sessions(test);
      if (!summary) throw new Error("the game is not listed");
      expect(summary).toMatchObject({ sessionId, kind: "quick", presetId: null, end: periodEnd(summary.start, 6) });
      expect(summary.start >= "2004-11-13" && summary.end <= MARKET_LAST_DAY).toBe(true);
      const classes = summary.instruments.map((instrument) => instrument.assetClass);
      expect(classes.slice(0, 2)).toEqual(["stock_fr", "stock_us"]);
      // A crypto whenever one can be played at that start, a stock otherwise.
      if (summary.start >= "2008-09-07") expect(classes[2]).toBe("crypto");
      else expect(classes[2]).toMatch(/^stock_/);
      expect(new Set(summary.instruments.map((instrument) => instrument.id)).size).toBe(3);
      starts.push(summary.start);
      expect((await test.rest("DELETE", `/api/sessions/${sessionId}`)).status).toBe(200);
    }

    // One request to the loader per game: no draw had to be thrown away.
    expect(test.loader.requests).toHaveLength(25);
    expect(test.loader.scenarios).toHaveLength(25);
    // Both sides of the first crypto listing, and of the hole of 2008, were drawn.
    expect(starts.some((start) => start < "2008-02-01")).toBe(true);
    expect(starts.some((start) => start >= "2008-09-07")).toBe(true);
    expect(new Set(starts).size).toBeGreaterThan(20);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect(marketOf(test).calls).toEqual([]);
  });
});
