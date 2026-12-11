/**
 * The load of a new game's prices can be slow: a provider that does not answer is tried again for
 * minutes. One creation is in flight at a time, and it waits for its prices no longer than a deadline.
 * No real time passes here: the loader is held by the test, and the deadline expires when told to.
 */
import { ScenarioBuildError } from "@portfolio-game/engine";
import type { SessionsResponse, WalletResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { RestResponse, TestApp } from "../testing/harness.ts";
import { cleanup, startApp } from "../testing/harness.ts";
import { SCENARIO_LOAD_DEADLINE_MS } from "./manager.ts";

afterEach(cleanup);

const trio = { kind: "preset", presetId: "trio", stakeEur: 1_000 };
const solo = { kind: "preset", presetId: "solo", stakeEur: 500 };
const quick = { kind: "quick", stakeEur: 1_000 };
const demo = { kind: "demo", demoId: "vagues", profile: "balanced" };

function create(test: TestApp, body: Record<string, unknown>): Promise<RestResponse> {
  return test.rest("POST", "/api/sessions", { body });
}

/** Lets the requests in flight run until `condition` holds. Fails after a bounded number of turns of the loop. */
async function until(condition: () => boolean): Promise<void> {
  for (let turn = 0; turn < 200; turn++) {
    if (condition()) return;
    await new Promise((resolve) => setImmediate(resolve));
  }
  throw new Error("the condition never came true");
}

async function wallet(test: TestApp): Promise<WalletResponse> {
  return (await test.rest("GET", "/api/wallet")).body as WalletResponse;
}

async function gameCount(test: TestApp): Promise<number> {
  return ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions.length;
}

describe("one creation in flight", () => {
  it("refuses a second creation at once while the prices of the first are loading", async () => {
    const test = await startApp();
    const release = test.loader.hold();
    const first = create(test, trio);
    await until(() => test.loader.requests.length === 1);

    // Answered while the first is still waiting for its prices: not queued behind it.
    for (const body of [solo, quick, demo, trio]) {
      const second = await create(test, body);
      expect(second.status).toBe(409);
      expect(second.body).toEqual({ error: "session_already_active", message: expect.stringContaining("préparation") });
    }
    expect(test.loader.requests).toHaveLength(1);

    release();
    expect((await first).status).toBe(201);
    expect(await gameCount(test)).toBe(1);
    // The way is free again: a demonstration needs no stake and can run beside the game.
    expect((await create(test, demo)).status).toBe(201);
  });

  it("still tells a request that could never be accepted what is wrong with it", async () => {
    const test = await startApp();
    const release = test.loader.hold();
    const first = create(test, trio);
    await until(() => test.loader.requests.length === 1);

    expect((await create(test, { kind: "preset", presetId: "nope", stakeEur: 500 })).status).toBe(404);
    expect((await create(test, { kind: "demo", demoId: "nope", profile: "balanced" })).status).toBe(404);
    expect((await create(test, { kind: "custom", start: "1987-10-19", months: 1, instrumentIds: ["AAPL"], stakeEur: 500 })).status).toBe(400);

    release();
    expect((await first).status).toBe(201);
  });

  it("holds a demonstration to the same rule: its prices are loaded like a game's", async () => {
    const test = await startApp();
    const release = test.loader.hold();
    const first = create(test, demo);
    await until(() => test.loader.requests.length === 1);

    expect((await create(test, trio)).status).toBe(409);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0 });

    release();
    expect((await first).status).toBe(201);
    expect((await create(test, trio)).status).toBe(201);
  });
});

describe("the deadline of a load", () => {
  it("answers scenario_unavailable when the prices take too long, and takes no stake", async () => {
    const test = await startApp();
    const release = test.loader.hold();
    const pending = create(test, trio);
    await until(() => test.loader.requests.length === 1);
    expect(test.deadlines.pending()).toEqual([SCENARIO_LOAD_DEADLINE_MS]);
    expect(SCENARIO_LOAD_DEADLINE_MS).toBe(75_000);

    test.deadlines.expire();
    const response = await pending;

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("trop de temps") });
    expect(await gameCount(test)).toBe(0);
    expect(await wallet(test)).toMatchObject({ balanceEur: 10_000, committedEur: 0, canTopUp: true });

    // The load goes on by itself: until it is over, nothing new is started behind it.
    const tooSoon = await create(test, solo);
    expect(tooSoon.status).toBe(409);
    expect(tooSoon.body).toEqual({ error: "session_already_active", message: expect.stringContaining("préparation") });
    expect(test.loader.requests).toHaveLength(1);

    // Its late answer creates nothing and stakes nothing: the player was already told no.
    release();
    await until(() => test.loader.scenarios.length === 1);
    await new Promise((resolve) => setImmediate(resolve));
    expect(await gameCount(test)).toBe(0);
    expect((await wallet(test)).entries.map((entry) => entry.kind)).toEqual(["welcome"]);

    // And the next attempt goes through.
    expect((await create(test, trio)).status).toBe(201);
    expect(test.loader.requests).toHaveLength(2);
  });

  it("is not left running once the game is created, and never fires on a creation that was refused", async () => {
    const test = await startApp();

    expect((await create(test, trio)).status).toBe(201);
    expect((await create(test, solo)).status).toBe(409);
    expect((await create(test, { kind: "preset", presetId: "nope", stakeEur: 500 })).status).toBe(404);

    expect(test.deadlines.pending()).toEqual([]);
    // A deadline that would pass now has nothing to give up.
    test.deadlines.expire();
    expect(await gameCount(test)).toBe(1);
  });

  it("is not left running when the load fails either", async () => {
    const test = await startApp();
    test.loader.failWith(new Error("fetch failed"));

    expect((await create(test, trio)).status).toBe(503);

    expect(test.deadlines.pending()).toEqual([]);
    test.loader.failWith(undefined);
    expect((await create(test, trio)).status).toBe(201);
  });

  it("stops drawing a quick game once it has passed: no load is started for a creation that gave up", async () => {
    const test = await startApp({ random: () => 0.4 });
    // Every draw would fail on its history and be followed by another one.
    test.loader.failWith(new ScenarioBuildError("no_bar_in_period", "Instrument X has no bar"));
    const release = test.loader.hold();
    const pending = create(test, quick);
    await until(() => test.loader.requests.length === 1);

    test.deadlines.expire();
    expect((await pending).status).toBe(503);
    release();
    // The way is free again once the draw in flight has failed, and it was the last one.
    await until(() => test.deadlines.pending().length === 0);
    test.loader.failWith(undefined);
    await until(() => test.loader.requests.length === 1);
    expect((await create(test, trio)).status).toBe(201);

    expect(test.loader.requests.map((request) => request.id)).toEqual(["quick", "trio"]);
  });

  it("covers a demonstration too", async () => {
    const test = await startApp();
    const release = test.loader.hold();
    const pending = create(test, demo);
    await until(() => test.loader.requests.length === 1);

    test.deadlines.expire();
    const response = await pending;
    release();

    expect(response.status).toBe(503);
    expect(response.body).toEqual({ error: "scenario_unavailable", message: expect.stringContaining("trop de temps") });
    expect(Number(test.db.prepare("SELECT COUNT(*) AS n FROM demos").get()?.n)).toBe(0);
  });
});
