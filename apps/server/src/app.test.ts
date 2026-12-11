import type { SessionResultResponse, SessionsResponse, SessionSummary, UniverseResponse, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { buildApp } from "./app.ts";
import { openDb } from "./db/db.ts";
import type { TestApp } from "./testing/harness.ts";
import { cleanup, createGame, finishGame, startApp, testAvailability } from "./testing/harness.ts";

afterEach(cleanup);

const NOW = "2026-12-08T12:00:00.000Z";

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

async function sessions(test: TestApp): Promise<SessionSummary[]> {
  return ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions;
}

function count(test: TestApp, table: "sessions" | "session_scenarios" | "wallet_ledger" | "commands" | "results"): number {
  return Number(test.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()?.n);
}

describe("read-only catalogue", () => {
  it("answers the health check", async () => {
    const test = await startApp();

    const response = await test.rest("GET", "/api/health");

    expect(response.status).toBe(200);
    expect(response.body).toEqual({ status: "ok" });
  });

  it("lists the universe with the dates a game can cover, and without any provider detail", async () => {
    const test = await startApp();

    const { status, body } = await test.rest("GET", "/api/universe");
    const { instruments, ...dates } = body as UniverseResponse;

    expect(status).toBe(200);
    expect(dates).toEqual({ earliestStart: "2005-01-03", latestEnd: "2026-12-07" });
    expect(instruments).toHaveLength(25);
    expect(instruments[0]).toEqual({ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR", playableFrom: "2005-01-03" });
    expect(instruments.find((instrument) => instrument.id === "SOLUSDT")?.playableFrom).toBe("2021-04-18");
    for (const instrument of instruments) {
      expect(Object.keys(instrument).sort()).toEqual(["assetClass", "id", "name", "playableFrom", "quoteCcy"]);
    }
  });

  it("leaves out of the universe an instrument that has no history to play on", async () => {
    const test = await startApp({ availability: testAvailability({ TSLA: null, "MC.PA": "2004-11-22" }) });

    const { instruments, earliestStart } = (await test.rest("GET", "/api/universe")).body as UniverseResponse;

    expect(instruments).toHaveLength(24);
    expect(instruments.map((instrument) => instrument.id)).not.toContain("TSLA");
    expect(earliestStart).toBe("2004-11-22");
  });

  it("answers 503 when no history at all is loaded: nothing can be composed", async () => {
    const test = await startApp({ availability: { playableFrom: new Map(), earliestStart: undefined, latestEnd: "2026-12-07" } });

    const universe = await test.rest("GET", "/api/universe");
    const custom = await test.rest("POST", "/api/sessions", {
      body: { kind: "custom", start: "2015-03-03", months: 6, instrumentIds: ["AAPL"], stakeEur: 1_000 },
    });
    const quick = await test.rest("POST", "/api/sessions", { body: { kind: "quick", stakeEur: 1_000 } });

    for (const response of [universe, custom, quick]) {
      expect(response.status).toBe(503);
      expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("cours") });
    }
    expect(test.loader.requests).toEqual([]);
    expect(count(test, "sessions")).toBe(0);
    // The presets do not depend on it: their prices are fetched when the game is created.
    expect((await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 } })).status).toBe(201);
  });

  it("offers the three sandbox presets of milestone 1", async () => {
    const db = openDb({ path: ":memory:" });
    const app = await buildApp({ db, now: () => new Date(NOW), loadScenario: () => Promise.reject(new Error("not used")) });

    const response = await app.inject({ method: "GET", url: "/api/presets" });
    const { presets } = response.json() as { presets: Array<{ instruments: Array<{ id: string }> } & Record<string, unknown>> };
    await app.close();
    db.close();

    expect(
      presets.map((preset) => ({
        id: preset.id,
        title: preset.title,
        start: preset.start,
        end: preset.end,
        instruments: preset.instruments.map((instrument) => instrument.id),
      })),
    ).toEqual([
      { id: "krach-covid-2020", title: "Krach Covid 2020", start: "2020-01-02", end: "2020-06-30", instruments: ["AAPL", "MC.PA", "BTCUSDT"] },
      {
        id: "marche-baissier-2022",
        title: "Marché baissier 2022",
        start: "2022-01-03",
        end: "2022-12-30",
        instruments: ["TSLA", "META", "TTE.PA", "BNP.PA", "BTCUSDT"],
      },
      {
        id: "rallye-ia-2023",
        title: "Rallye de l'IA 2023",
        start: "2023-01-02",
        end: "2023-12-29",
        instruments: ["NVDA", "MSFT", "RMS.PA", "AIR.PA", "ETHUSDT"],
      },
    ]);
    for (const preset of presets) {
      expect(String(preset.description)).toMatch(/^[^.]+\.$/);
      expect(preset.instruments[0]).toEqual(expect.objectContaining({ name: expect.any(String), quoteCcy: expect.any(String) }));
    }
  });

  it("answers an unknown address with an ApiError", async () => {
    const test = await startApp();

    const response = await test.rest("GET", "/api/nope");

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "not_found", message: expect.any(String) });
  });
});

describe("wallet", () => {
  it("starts with the welcome gift of 10 000 EUR", async () => {
    const test = await startApp({ now: NOW });

    expect(await wallet(test)).toEqual({
      balanceEur: 10_000,
      committedEur: 0,
      depositedEur: 10_000,
      canTopUp: true,
      entries: [{ kind: "welcome", amountEur: 10_000, at: NOW }],
    });
  });

  it("gives the welcome gift once, not at every start", async () => {
    const first = await startApp();
    await first.rest("POST", "/api/wallet/topup", { body: { amountEur: 50 } });
    await first.stop();

    const second = await startApp({ dbPath: first.dbPath });

    const state = await wallet(second);
    expect(state.balanceEur).toBe(10_050);
    expect(state.entries.map((entry) => entry.kind)).toEqual(["topup", "welcome"]);
  });

  it("tops up, rounds to the cent, and lists the most recent line first", async () => {
    const test = await startApp({ now: NOW });
    test.clock.advance(60_000);

    const response = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 250.504 } });

    expect(response.status).toBe(200);
    const expected: WalletResponse = {
      balanceEur: 10_250.5,
      committedEur: 0,
      depositedEur: 10_250.5,
      canTopUp: true,
      entries: [
        { kind: "topup", amountEur: 250.5, at: "2026-12-08T12:01:00.000Z" },
        { kind: "welcome", amountEur: 10_000, at: NOW },
      ],
    };
    expect(response.body).toEqual(expected);
    expect(await wallet(test)).toEqual(expected);
  });

  it.each([
    ["a negative amount", { amountEur: -5 }],
    ["zero", { amountEur: 0 }],
    ["more than a million", { amountEur: 1_000_000.01 }],
    ["a string", { amountEur: "100" }],
    ["no amount", {}],
    ["an array", [100]],
  ])("refuses %s and leaves the ledger alone", async (_label, body) => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/wallet/topup", { body });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: expect.any(String) });
    expect(count(test, "wallet_ledger")).toBe(1);
  });

  it("refuses an amount that rounds to nothing", async () => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 0.001 } });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_amount", message: expect.any(String) });
    expect(count(test, "wallet_ledger")).toBe(1);
  });

  it("locks the stake during a game, refuses a top-up, and allows it again once the game is over", async () => {
    const test = await startApp();
    const sessionId = await createGame(test, "trio", 1_000);

    const during = await wallet(test);
    expect(during).toMatchObject({ balanceEur: 9_000, committedEur: 1_000, depositedEur: 10_000, canTopUp: false });
    expect(during.entries[0]).toEqual({ kind: "stake", amountEur: -1_000, at: expect.any(String), sessionId });

    const refused = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 500 } });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ error: "game_active", message: expect.stringContaining("partie") });
    expect((await wallet(test)).balanceEur).toBe(9_000);

    await finishGame(test, sessionId);

    const accepted = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 500 } });
    expect(accepted.status).toBe(200);
    // Nothing was traded: the stake came back whole.
    expect(accepted.body).toMatchObject({ balanceEur: 10_500, committedEur: 0, depositedEur: 10_500, canTopUp: true });
  });
});

describe("creating a game", () => {
  it("stakes the wallet and stores a game that has not started yet", async () => {
    const test = await startApp({ now: NOW });

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 2_500 } });

    expect(response.status).toBe(201);
    const { sessionId } = response.body as { sessionId: string };
    expect(sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(test.loader.requests).toEqual([
      {
        id: "trio",
        instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"],
        start: "2021-01-18",
        end: "2021-02-12",
        feeRate: 0.001,
        startingCashEur: 2_500,
      },
    ]);
    const summary: SessionSummary = {
      sessionId,
      kind: "preset",
      presetId: "trio",
      title: "Trio de test",
      start: "2021-01-18",
      end: "2021-02-12",
      instruments: [
        { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
        { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
        { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
      ],
      status: "active",
      stakeEur: 2_500,
      daysPlayed: 0,
      // Every day from 2021-01-18 to 2021-02-12: the crypto trades at the weekend.
      totalDays: 26,
      equityEur: 2_500,
      returnPct: 0,
      opponent: "none",
      opponentReturnPct: null,
      createdAt: NOW,
      finishedAt: null,
    };
    expect(await sessions(test)).toEqual([summary]);
    expect((await test.rest("GET", `/api/sessions/${sessionId}`)).body).toEqual(summary);
    expect((await wallet(test)).entries[0]).toEqual({ kind: "stake", amountEur: -2_500, at: NOW, sessionId });
  });

  it("accepts a stake equal to the whole balance, and rounds the stake to the cent", async () => {
    const test = await startApp();
    await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 0.55 } });

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 10_000.554 } });

    expect(response.status).toBe(201);
    expect(test.loader.requests[0]?.startingCashEur).toBe(10_000.55);
    expect(await wallet(test)).toMatchObject({ balanceEur: 0, committedEur: 10_000.55 });
  });

  it.each([
    ["a stake under 100 EUR", { kind: "preset", presetId: "trio", stakeEur: 99.99 }, 400, "invalid_body"],
    ["a stake that is not a number", { kind: "preset", presetId: "trio", stakeEur: "1000" }, 400, "invalid_body"],
    ["no stake", { kind: "preset", presetId: "trio" }, 400, "invalid_body"],
    ["no preset", { kind: "preset", stakeEur: 1_000 }, 400, "invalid_body"],
    ["no kind of game", { presetId: "trio", stakeEur: 1_000 }, 400, "invalid_body"],
    ["an unknown kind of game", { kind: "tournament", presetId: "trio", stakeEur: 1_000 }, 400, "invalid_body"],
    ["a quick game without a stake", { kind: "quick" }, 400, "invalid_body"],
    ["a quick game with a stake under 100 EUR", { kind: "quick", stakeEur: 50 }, 400, "invalid_body"],
    ["a preset name that is too long", { kind: "preset", presetId: "x".repeat(65), stakeEur: 1_000 }, 400, "invalid_body"],
    ["an unknown preset", { kind: "preset", presetId: "nope", stakeEur: 1_000 }, 404, "unknown_preset"],
    ["a stake above the balance", { kind: "preset", presetId: "trio", stakeEur: 10_000.01 }, 409, "insufficient_balance"],
  ])("refuses %s without touching the wallet", async (_label, body, status, error) => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", { body });

    expect(response.status).toBe(status);
    expect(response.body).toEqual({ error, message: expect.any(String) });
    expect(test.loader.requests).toEqual([]);
    expect(count(test, "sessions")).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
  });

  it("allows one game at a time", async () => {
    const test = await startApp();
    const first = await createGame(test, "trio", 1_000);

    const second = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 500 } });

    expect(second.status).toBe(409);
    expect(second.body).toEqual({ error: "session_already_active", message: expect.stringContaining("partie") });
    expect((await sessions(test)).map((session) => session.sessionId)).toEqual([first]);
    expect((await wallet(test)).balanceEur).toBe(9_000);

    await finishGame(test, first);
    expect((await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 500 } })).status).toBe(201);
  });

  it("lets only one of two simultaneous requests through", async () => {
    const test = await startApp();

    const responses = await Promise.all([
      test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 6_000 } }),
      test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "solo", stakeEur: 6_000 } }),
    ]);

    expect(responses.map((response) => response.status).sort()).toEqual([201, 409]);
    expect(count(test, "sessions")).toBe(1);
    expect(await wallet(test)).toMatchObject({ balanceEur: 4_000, committedEur: 6_000 });
    expect((await wallet(test)).entries.filter((entry) => entry.kind === "stake")).toHaveLength(1);
  });

  it("leaves no stake and no game behind when the scenario cannot be loaded", async () => {
    const test = await startApp();
    test.loader.failWith(new Error("provider down: https://query1.finance.example/secret"));

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 } });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.any(String) });
    // The cause is logged, never sent.
    expect(response.raw).not.toContain("provider down");
    expect(test.loader.requests).toHaveLength(1);
    expect(count(test, "sessions")).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);

    test.loader.failWith(undefined);
    expect((await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 } })).status).toBe(201);
  });

  it.each([
    [
      "a price that would overflow any portfolio",
      { bars: (_id: string, dates: readonly string[]) => dates.map((date) => ({ date, o: 100, h: 1e308, l: 100, c: 1e308 })) },
    ],
    [
      "a price above the plausible range on a single day",
      {
        bars: (_id: string, dates: readonly string[]) =>
          dates.map((date) => ({ date, o: 100, h: date === "2021-02-01" ? 2e9 : 100, l: 100, c: 100 })),
      },
    ],
    ["an exchange rate that would overflow any conversion", { fx: () => 1e308 }],
    ["an exchange rate under the plausible range", { fx: () => 1e-9 }],
  ])("refuses to start a game on data that holds %s: no stake is taken", async (_label, scenario) => {
    const test = await startApp({ scenario });

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 } });

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.any(String) });
    // The builder's reason names the instrument, the day and the bounds: it is logged, never sent.
    for (const detail of ["1e", "AAPL", "2021", "fixing"]) expect(response.raw).not.toContain(detail);
    expect(test.loader.requests).toHaveLength(1);
    expect(test.loader.scenarios).toEqual([]);
    expect(count(test, "sessions")).toBe(0);
    expect(count(test, "session_scenarios")).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);
  });

  it("writes the game and its stake together or not at all", async () => {
    const test = await startApp();
    // The stake line cannot be written: the insert of the session before it must be undone.
    test.db.exec(
      "CREATE TRIGGER refuse_stake BEFORE INSERT ON wallet_ledger WHEN NEW.kind = 'stake' BEGIN SELECT RAISE(ABORT, 'ledger is read-only'); END",
    );

    const response = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 } });

    expect(response.status).toBe(500);
    expect(response.body).toEqual({ error: "internal_error", message: expect.any(String) });
    expect(response.raw).not.toContain("read-only");
    expect(count(test, "sessions")).toBe(0);
    expect(count(test, "session_scenarios")).toBe(0);
    expect(count(test, "wallet_ledger")).toBe(1);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });
  });
});

describe("listing games and reading results", () => {
  it("lists the most recent game first", async () => {
    const test = await startApp({ now: NOW });
    const first = await createGame(test, "solo", 500);
    await finishGame(test, first);
    test.clock.advance(1_000);
    const second = await createGame(test, "trio", 700);
    await finishGame(test, second);
    test.clock.advance(1_000);
    const third = await createGame(test, "solo", 900);

    const listed = await sessions(test);

    expect(listed.map((session) => [session.sessionId, session.status, session.stakeEur])).toEqual([
      [third, "active", 900],
      [second, "finished", 700],
      [first, "finished", 500],
    ]);
    expect(listed[2]).toMatchObject({ createdAt: NOW, finishedAt: NOW, equityEur: 500, returnPct: 0, daysPlayed: 0, totalDays: 5 });
  });

  it("refuses the result of a game in progress and of an unknown game", async () => {
    const test = await startApp();
    const sessionId = await createGame(test);

    const active = await test.rest("GET", `/api/sessions/${sessionId}/result`);
    expect(active.status).toBe(409);
    expect(active.body).toEqual({ error: "session_active", message: expect.any(String) });

    for (const url of ["/api/sessions/nope/result", "/api/sessions/nope"]) {
      const unknown = await test.rest("GET", url);
      expect(unknown.status).toBe(404);
      expect(unknown.body).toEqual({ error: "unknown_session", message: expect.any(String) });
    }
  });

  it("serves the result of a finished game", async () => {
    const test = await startApp({ now: NOW });
    const sessionId = await createGame(test, "solo", 800);
    await finishGame(test, sessionId);

    const response = await test.rest("GET", `/api/sessions/${sessionId}/result`);

    expect(response.status).toBe(200);
    const expected: Omit<SessionResultResponse, "payoutEur" | "instruments" | "days" | "startIndex"> = {
      summary: {
        sessionId,
        kind: "preset",
        presetId: "solo",
        title: "Solo de test",
        start: "2021-01-06",
        end: "2021-01-12",
        instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
        status: "finished",
        stakeEur: 800,
        daysPlayed: 0,
        totalDays: 5,
        equityEur: 800,
        returnPct: 0,
        opponent: "none",
        opponentReturnPct: null,
        createdAt: NOW,
        finishedAt: NOW,
      },
      metrics: {
        totalReturnPct: 0,
        maxDrawdownPct: 0,
        feesEur: 0,
        fillCount: 0,
        winRatePct: null,
        bestTradeEur: null,
        worstTradeEur: null,
      },
      equityByDay: [800],
      fills: [],
      // Nothing was played: nothing held, nothing ordered, nothing noticed, and a benchmark that has not moved either.
      finalPositions: [],
      orders: [],
      benchmark: { totalReturnPct: 0, maxDrawdownPct: 0, equityByDay: [800] },
      opponent: null,
      findings: [],
    };
    const { payoutEur, instruments, days, startIndex, ...rest } = response.body as SessionResultResponse;
    expect(rest).toEqual(expected);
    expect(payoutEur).toBe(800);
    expect(instruments).toHaveLength(1);
    expect(Object.keys(instruments[0] ?? {}).sort()).toEqual(["assetClass", "id", "name", "quoteCcy"]);
    // The game was ended before its first playable day: only the warm-up history is dated.
    expect(startIndex).toBe(days.length);
  });
});

describe("security of the REST API", () => {
  const topUp = { amountEur: 100 };

  it.each(["https://evil.example", "http://evil.example:5173", "http://localhost.evil.example", "null"])(
    "refuses a state-changing request from the origin %s",
    async (origin) => {
      const test = await startApp();

      const response = await test.rest("POST", "/api/wallet/topup", { body: topUp, headers: { origin } });

      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: "forbidden_origin", message: expect.any(String) });
      expect(response.raw).not.toContain("evil");
      expect((await wallet(test)).balanceEur).toBe(10_000);
    },
  );

  it("refuses to start a game for a foreign page", async () => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/sessions", {
      body: { kind: "preset", presetId: "trio", stakeEur: 1_000 },
      headers: { origin: "https://evil.example" },
    });

    expect(response.status).toBe(403);
    expect(count(test, "sessions")).toBe(0);
    expect(test.loader.requests).toEqual([]);
  });

  it.each(["http://127.0.0.1:5173", "http://localhost:5173"])(
    "accepts a state-changing request from the interface's origin %s",
    async (origin) => {
      const test = await startApp();

      const response = await test.rest("POST", "/api/wallet/topup", { body: topUp, headers: { origin } });

      expect(response.status).toBe(200);
      expect((await wallet(test)).balanceEur).toBe(10_100);
    },
  );

  it.each([
    ["this server's own port", "http://127.0.0.1:3001"],
    ["another local server", "http://localhost:8080"],
    ["the port next to the interface's", "http://127.0.0.1:5174"],
    ["a local page on the default port", "http://localhost"],
    ["the interface's port over https", "https://127.0.0.1:5173"],
  ])("refuses a state-changing request from a page of this machine that is not the interface: %s", async (_label, origin) => {
    const test = await startApp();

    const topUpAnswer = await test.rest("POST", "/api/wallet/topup", { body: topUp, headers: { origin } });
    const game = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "trio", stakeEur: 1_000 }, headers: { origin } });

    for (const response of [topUpAnswer, game]) {
      expect(response.status).toBe(403);
      expect(response.body).toEqual({ error: "forbidden_origin", message: expect.any(String) });
    }
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0 });
    expect(count(test, "sessions")).toBe(0);
    // Reading stays open to it: the answer carries no CORS header, so the page cannot read it anyway.
    expect((await test.rest("GET", "/api/wallet", { headers: { origin } })).status).toBe(200);
  });

  it("accepts the extra origins it is configured with, and still nothing else", async () => {
    const test = await startApp({ allowedOrigins: ["http://127.0.0.1:5173", "http://localhost:5173", "http://localhost:4173"] });
    const post = (origin: string) => test.rest("POST", "/api/wallet/topup", { body: topUp, headers: { origin } });

    expect((await post("http://localhost:4173")).status).toBe(200);
    expect((await post("http://127.0.0.1:5173")).status).toBe(200);
    expect((await post("http://127.0.0.1:4173")).status).toBe(403);
    expect((await post("http://localhost:4174")).status).toBe(403);
    expect((await wallet(test)).balanceEur).toBe(10_200);
  });

  it("refuses to start with an allowed origin that is not an http:// origin of this machine", async () => {
    for (const origin of ["https://evil.example", "http://evil.example:5173", "https://localhost:5173", "http://localhost:5173/", "*"]) {
      const db = openDb({ path: ":memory:" });
      const starting = buildApp({ db, now: () => new Date(NOW), loadScenario: () => Promise.reject(new Error("not used")), allowedOrigins: [origin] });

      await expect(starting).rejects.toThrow("cannot be an allowed origin");
      db.close();
    }
  });

  it("checks the origin of every method that is not read-only, even on an unknown address", async () => {
    const test = await startApp();

    for (const method of ["PUT", "DELETE"] as const) {
      const response = await test.rest(method, "/api/wallet", { body: {}, headers: { origin: "https://evil.example" } });
      expect(response.status).toBe(403);
    }
  });

  it("sends no CORS header, so a foreign page can never read an answer", async () => {
    const test = await startApp();
    const headers = { origin: "https://evil.example", "access-control-request-method": "POST" };

    const read = await test.rest("GET", "/api/wallet", { headers });
    const preflight = await test.rest("OPTIONS", "/api/wallet/topup", { headers });

    expect(read.status).toBe(200);
    expect(preflight.status).toBe(404);
    for (const response of [read, preflight]) {
      expect(Object.keys(response.headers).filter((name) => name.startsWith("access-control"))).toEqual([]);
    }
  });

  it.each([
    ["text/plain, which a cross-site form can send", "text/plain"],
    ["a form", "application/x-www-form-urlencoded"],
    ["nothing", undefined],
  ])("requires a JSON content type: refuses %s", async (_label, contentType) => {
    const test = await startApp();
    const headers: Record<string, string> = contentType === undefined ? {} : { "content-type": contentType };

    const response = await test.rest("POST", "/api/wallet/topup", { body: JSON.stringify(topUp), headers });

    expect(response.status).toBe(415);
    expect(response.body).toEqual({ error: "unsupported_media_type", message: expect.any(String) });
    expect((await wallet(test)).balanceEur).toBe(10_000);
  });

  it("accepts a JSON content type that carries a charset", async () => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/wallet/topup", {
      body: JSON.stringify(topUp),
      headers: { "content-type": "application/json; charset=utf-8" },
    });

    expect(response.status).toBe(200);
  });

  it("refuses a request addressed to a foreign host name (DNS rebinding)", async () => {
    const test = await startApp();

    const response = await test.rest("GET", "/api/wallet", { headers: { host: "evil.example:3001" } });

    expect(response.status).toBe(403);
    expect(response.body).toEqual({ error: "forbidden_host", message: expect.any(String) });
  });

  it("never sends back what it could not read", async () => {
    const test = await startApp();
    const json = { "content-type": "application/json" };

    const broken = await test.rest("POST", "/api/wallet/topup", { body: '{"amountEur": <script>alert(1)</script>', headers: json });
    const empty = await test.rest("POST", "/api/wallet/topup", { body: "", headers: json });
    const invalid = await test.rest("POST", "/api/sessions", { body: { kind: "preset", presetId: "<img src=x onerror=alert(1)>", stakeEur: 1_000 } });

    expect(broken.status).toBe(400);
    expect(broken.body).toEqual({ error: "invalid_body", message: expect.any(String) });
    expect(broken.raw).not.toContain("script");
    expect(empty.status).toBe(400);
    expect(empty.body).toEqual({ error: "invalid_body", message: expect.any(String) });
    expect(invalid.status).toBe(404);
    expect(invalid.raw).not.toContain("onerror");
  });

  it.each([
    ["broken percent-encoding in a game id", "GET", "/api/sessions/secret-marker-%E0%A4%A"],
    ["a lone percent sign", "GET", "/api/sessions/secret-marker-%/result"],
    ["broken percent-encoding on an unknown address", "GET", "/secret-marker-%zz"],
    ["broken percent-encoding on a state-changing request", "POST", "/api/wallet/topup/secret-marker-%E0%A4%A"],
    ["a game id longer than the router accepts", "GET", `/api/sessions/secret-marker-${"x".repeat(101)}`],
    ["a game id longer than the router accepts, on the result", "GET", `/api/sessions/secret-marker-${"x".repeat(500)}/result`],
  ] as const)("answers an address it cannot read with the generic error, and sends nothing of it back: %s", async (_label, method, url) => {
    const test = await startApp();

    const response = await test.rest(method, url, method === "POST" ? { body: topUp } : {});

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: "La requête est invalide." });
    expect(String(response.headers["content-type"])).toContain("application/json");
    for (const marker of ["secret-marker", "xxx", "%", "sessions", "url", "FST_"]) expect(response.raw).not.toContain(marker);
    expect((await wallet(test)).balanceEur).toBe(10_000);
  });

  it("still reads the longest game id the router accepts", async () => {
    const test = await startApp();

    const response = await test.rest("GET", `/api/sessions/${"x".repeat(100)}`);

    expect(response.status).toBe(404);
    expect(response.body).toEqual({ error: "unknown_session", message: expect.any(String) });
    expect(response.raw).not.toContain("xxx");
  });

  it("refuses a body that is too large", async () => {
    const test = await startApp();

    const response = await test.rest("POST", "/api/wallet/topup", { body: { amountEur: 100, padding: "x".repeat(20_000) } });

    expect(response.status).toBe(413);
    expect(response.body).toEqual({ error: "payload_too_large", message: expect.any(String) });
    expect((await wallet(test)).balanceEur).toBe(10_000);
  });
});
