/**
 * A game against a bot: the bot plays the same frozen scenario with the same stake, in step with the
 * player; its curve is shown as the game goes, the rest of its play when the game is over. And what a
 * finished game reveals: final positions, every order, the benchmark, the findings.
 */
import type { BotProfile, BotRun, DecisionCard, Scenario } from "@portfolio-game/engine";
import { applyCommand, BOT_PROFILES, computeMetrics, detectFindings, netSaleResultEur, runBot, runBuyAndHold, settledCards, topFindings } from "@portfolio-game/engine";
import type { ServerMessage, SessionResultResponse, SessionsResponse, SessionSummary, SessionView } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { promptFacts } from "../debrief/prompt.ts";
import { writeRulesDebrief } from "../debrief/rules.ts";
import type { TestApp, TestSocket } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, cmdId, createGameFrom, startApp } from "../testing/harness.ts";
import { RESULT_FINDINGS } from "./manager.ts";

/** The cards a result shows of a bot's run that the end of the game stopped where it stands: those of what took place. */
function cardsAtTheEnd(scenario: Scenario, run: BotRun): DecisionCard[] {
  const state = run.state.status === "active" ? applyCommand(scenario, run.state, { type: "finish" }).state : run.state;
  return settledCards({ state, cards: run.cards });
}

afterEach(cleanup);

function as<T extends ServerMessage["t"]>(message: ServerMessage, t: T): Extract<ServerMessage, { t: T }> {
  if (message.t !== t) throw new Error(`Expected "${t}", received ${JSON.stringify(message).slice(0, 300)}`);
  return message as Extract<ServerMessage, { t: T }>;
}

/** Three months on three assets, on the made-up market the bots have something to do in. */
const game = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: "custom",
  start: "2021-03-01",
  months: 3,
  instrumentIds: ["AAPL", "MC.PA", "BTCUSDT"],
  stakeEur: 10_000,
  opponent: "balanced",
  ...overrides,
});

interface Played {
  test: TestApp;
  sessionId: string;
  scenario: Scenario;
  socket: TestSocket;
  view: SessionView;
}

async function start(body: Record<string, unknown> = game(), options: Parameters<typeof startApp>[0] = {}): Promise<Played> {
  const test = await startApp({ scenario: BOT_MARKET, ...options });
  const sessionId = await createGameFrom(test, body);
  const scenario = test.loader.scenarios[0];
  if (!scenario) throw new Error("no scenario was loaded");
  const socket = await test.connect();
  const { view } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
  return { test, sessionId, scenario, socket, view };
}

async function advance(socket: TestSocket, days: number): Promise<Extract<ServerMessage, { t: "tick" }>> {
  return as(await socket.ask({ t: "advance", cmdId: cmdId("advance"), days }), "tick");
}

async function summaryOf(test: TestApp, sessionId: string): Promise<SessionSummary> {
  return (await test.rest("GET", `/api/sessions/${sessionId}`)).body as SessionSummary;
}

async function resultOf(test: TestApp, sessionId: string): Promise<SessionResultResponse> {
  const response = await test.rest("GET", `/api/sessions/${sessionId}/result`);
  if (response.status !== 200) throw new Error(`No result: ${response.status} ${response.raw}`);
  return response.body as SessionResultResponse;
}

function storedOpponent(test: TestApp, sessionId: string): unknown {
  const row = test.db.prepare("SELECT opponent_json FROM sessions WHERE id = ?").get(sessionId);
  return row?.opponent_json === null ? null : JSON.parse(String(row?.opponent_json));
}

describe("a game against a bot", () => {
  it.each(["prudent", "balanced", "aggressive"] as const)("gives the %s bot the same stake on the same scenario, and shows its curve day by day", async (profile) => {
    const { test, sessionId, scenario, socket, view } = await start(game({ opponent: profile }));

    // Before the first day both hold the stake and nothing else.
    expect(view).toMatchObject({ kind: "custom", bot: { profile }, equityByDay: [10_000], opponentEquityByDay: [10_000], cards: null });
    expect(await summaryOf(test, sessionId)).toMatchObject({ opponent: profile, opponentReturnPct: null });

    const first = await advance(socket, 1);
    expect(first.newOpponentEquity).toHaveLength(1);
    expect(first).toMatchObject({ pause: false, newCards: null });
    const later = await advance(socket, 30);
    expect(later.newOpponentEquity).toHaveLength(30);
    expect(later.newEquity).toHaveLength(30);

    // The curve is the engine's own run of that profile, cut at the day the player is on.
    const day = later.day;
    const run = runBot(scenario, profile, day);
    const { view: now } = as(await socket.ask({ t: "hello", sessionId }), "snapshot");
    expect(now.opponentEquityByDay).toEqual(run.state.equityByDay);
    expect(now.opponentEquityByDay).toHaveLength(now.equityByDay.length);
    expect([...(first.newOpponentEquity ?? []), ...(later.newOpponentEquity ?? [])]).toEqual(run.state.equityByDay.slice(1));
  });

  it("has really played: on this market the bot's curve leaves the stake", async () => {
    const { scenario, socket } = await start(game({ opponent: "aggressive" }));

    const tick = await advance(socket, 30);
    const second = await advance(socket, 30);

    const curve = [...(tick.newOpponentEquity ?? []), ...(second.newOpponentEquity ?? [])];
    expect(new Set(curve).size).toBeGreaterThan(20);
    expect(runBot(scenario, "aggressive", second.day).state.account.fills.length).toBeGreaterThan(2);
  });

  it("plays alone when no opponent is asked for, or \"none\"", async () => {
    for (const opponent of [undefined, "none"]) {
      const { test, sessionId, socket, view } = await start(game({ opponent }));

      expect(view).toMatchObject({ bot: null, opponentEquityByDay: null });
      expect((await advance(socket, 5)).newOpponentEquity).toBeNull();
      expect(await summaryOf(test, sessionId)).toMatchObject({ opponent: "none", opponentReturnPct: null });
      expect(storedOpponent(test, sessionId)).toBeNull();
      await cleanup();
    }
  });

  it.each([["an unknown bot", "reckless"], ["a bot that is not a name", 2]])("refuses %s as an invalid request", async (_label, opponent) => {
    const test = await startApp({ scenario: BOT_MARKET });

    const response = await test.rest("POST", "/api/sessions", { body: game({ opponent }) });

    expect(response.status).toBe(400);
    expect(response.body).toEqual({ error: "invalid_body", message: expect.any(String) });
    expect(test.loader.requests).toEqual([]);
  });

  it("is offered with every kind of game", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    for (const body of [
      { kind: "preset", presetId: "trio", stakeEur: 1_000, opponent: "prudent" },
      { kind: "quick", stakeEur: 1_000, opponent: "aggressive" },
    ]) {
      const sessionId = await createGameFrom(test, body);
      expect(await summaryOf(test, sessionId)).toMatchObject({ kind: body.kind, opponent: body.opponent });
      await test.rest("DELETE", `/api/sessions/${sessionId}`);
    }
  });

  it("gives the same curve after a reload, and after a restart of the server", async () => {
    const { test, sessionId, scenario, socket } = await start();
    await advance(socket, 30);
    const tick = await advance(socket, 12);
    const expected = runBot(scenario, "balanced", tick.day).state.equityByDay;

    // A reload: another connection, the same process.
    const reloaded = await test.connect();
    expect(as(await reloaded.ask({ t: "hello", sessionId }), "snapshot").view.opponentEquityByDay).toEqual(expected);

    // A restart: nothing of the run was stored, it is played again from the scenario and the profile.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    const again = await restarted.connect();
    const { view } = as(await again.ask({ t: "hello", sessionId }), "snapshot");
    expect(view.opponentEquityByDay).toEqual(expected);
    expect(view.bot).toEqual({ profile: "balanced" });
    // And it goes on in step with the player.
    const next = await advance(again, 3);
    expect(next.newOpponentEquity).toEqual(runBot(scenario, "balanced", next.day).state.equityByDay.slice(-3));
  });

  it("freezes the bot's parameters with the game: what plays is what was stored, not what the profile is today", async () => {
    const { test, sessionId, scenario, socket } = await start();
    // Every number of the profile is stored with the game.
    expect(storedOpponent(test, sessionId)).toEqual(BOT_PROFILES.balanced);
    await advance(socket, 30);
    await test.stop();

    // The game was created when the balanced profile had other numbers than today's.
    const formerly: BotProfile = { ...BOT_PROFILES.balanced, riskPerTrade: 0.004, maxPositionWeight: 0.12, stopAtrMultiple: 1.5 };
    const edit = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    edit.db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = ?").run(JSON.stringify(formerly), sessionId);
    const reopened = await edit.connect();
    const { view } = as(await reopened.ask({ t: "hello", sessionId }), "snapshot");

    const frozen = runBot(scenario, formerly, view.day).state.equityByDay;
    const today = runBot(scenario, "balanced", view.day).state.equityByDay;
    expect(frozen).not.toEqual(today);
    expect(view.opponentEquityByDay).toEqual(frozen);
    expect(view.bot).toEqual({ profile: "balanced" });
  });

  it("goes on alone when the stored parameters are not a profile any more", async () => {
    const { test, sessionId, socket } = await start();
    await advance(socket, 5);
    test.db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = ?").run(JSON.stringify({ ...BOT_PROFILES.balanced, atrPeriod: -3 }), sessionId);

    const tick = await advance(socket, 5);

    expect(tick.newOpponentEquity).toBeNull();
    expect(tick.newEquity).toHaveLength(5);
    expect(as(await socket.ask({ t: "hello", sessionId }), "snapshot").view).toMatchObject({ bot: null, opponentEquityByDay: null });
  });

  // That the bot's play is kept between two commands, and not played again from the first day at
  // each of them, is told by the engine's own calls: see opponentRun.test.ts.
  it("adds one point to the curve for each day played, day by day, as the interface plays", async () => {
    const { scenario, socket } = await start();
    let curve: number[] = [10_000];
    for (let step = 0; step < 40; step++) {
      const tick = await advance(socket, 1);
      expect(tick.newOpponentEquity).toHaveLength(1);
      curve = [...curve, ...(tick.newOpponentEquity ?? [])];
    }
    expect(curve).toEqual(runBot(scenario, "balanced", scenario.startIndex - 1 + 40).state.equityByDay);
  });
});

describe("the result of a game against a bot", () => {
  /** A game with a few orders of the player, ended by `finish` after `days` days. */
  async function playAndFinish(days: number, body = game()): Promise<Played & { result: SessionResultResponse }> {
    const played = await start(body);
    const { socket, scenario } = played;
    const close = (id: string, day: number): number => {
      for (let index = day; index >= 0; index--) {
        const bar = scenario.bars[id]?.[index];
        if (bar) return bar.c;
      }
      throw new Error(`no bar for ${id}`);
    };
    const day = scenario.startIndex - 1;
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "AAPL", side: "buy", type: "market", amountEur: 3_000, stopLoss: close("AAPL", day) * 0.4 } });
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 } });
    const limit = as(
      await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "limit", qty: 1, limitPrice: close("MC.PA", day) * 0.5 } }),
      "ack",
    );
    await advance(socket, Math.min(days, 10));
    const limitId = limit.events.flatMap((event) => (event.type === "order_placed" ? [event.order.id] : []))[0];
    await socket.ask({ t: "cancel", cmdId: cmdId(), orderId: limitId ?? "" });
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: 0.0001 } });
    // One command moves the clock by 30 days at most.
    for (let left = days - 10; left > 0; left -= 30) await advance(socket, Math.min(left, 30));
    as(await socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    return { ...played, result: await resultOf(played.test, played.sessionId) };
  }

  it("reveals what the bot did, and stops on the day the game ended on", async () => {
    const { test, sessionId, scenario, result } = await playAndFinish(45, game({ opponent: "aggressive" }));
    const endedOn = scenario.startIndex - 1 + 45;
    expect(scenario.days.length - 1 - endedOn).toBeGreaterThan(30);

    // The bot's whole play up to that day, as the engine computes it, and not a day more.
    const run = runBot(scenario, "aggressive", endedOn);
    const opponent = result.opponent;
    if (!opponent) throw new Error("the result has no opponent");
    expect(opponent.profile).toBe("aggressive");
    expect(opponent.equityByDay).toEqual(run.state.equityByDay);
    expect(opponent.equityByDay).toHaveLength(result.equityByDay.length);
    expect(opponent.fills).toEqual(run.state.account.fills);
    expect(opponent.cards).toEqual(cardsAtTheEnd(scenario, run));
    expect(opponent.cards.length).toBeGreaterThan(2);
    expect(opponent.metrics.totalReturnPct).toBeCloseTo(computeMetrics(scenario, run.state).totalReturnPct, 10);
    for (const card of opponent.cards) expect(card.day).toBeLessThanOrEqual(endedOn);
    for (const fill of opponent.fills) expect(fill.day).toBeLessThanOrEqual(endedOn);
    // The whole game would have gone differently: this is not the run to the last day, cut.
    expect(runBot(scenario, "aggressive").cards.length).toBeGreaterThan(opponent.cards.length);

    // The list of games and the summary now tell how the bot did.
    const summary = await summaryOf(test, sessionId);
    expect(summary).toMatchObject({ opponent: "aggressive", status: "finished" });
    expect(summary.opponentReturnPct).toBeCloseTo(opponent.metrics.totalReturnPct, 10);
    expect(result.summary).toEqual(summary);
    const listed = ((await test.rest("GET", "/api/sessions")).body as SessionsResponse).sessions;
    expect(listed[0]?.opponentReturnPct).toBe(summary.opponentReturnPct);
  });

  it("leaves out the decisions of the bot that the end of the game cancelled: a trade that never took place is neither shown nor counted", async () => {
    // The scenario of the game, to look for a day on which the bot has an order waiting for an open
    // that is yet to come (a stock, over a weekend): ended that day, the game cancels it. Six months,
    // for one of the bot's decisions to fall on a Friday.
    const sixMonths = (opponent: string): Record<string, unknown> => game({ months: 6, opponent });
    const probe = await start(sixMonths("none"));
    const { scenario } = probe;
    await cleanup();
    const endedLike = (profile: BotProfile["id"], day: number) => {
      const run = runBot(scenario, profile, day);
      const finished = applyCommand(scenario, run.state, { type: "finish" }).state;
      return { run, finished, settled: settledCards({ state: finished, cards: run.cards }) };
    };
    let found: { profile: BotProfile["id"]; day: number } | undefined;
    for (const profile of ["aggressive", "balanced", "prudent"] as const) {
      for (let day = scenario.startIndex; day < scenario.days.length - 1 && !found; day++) {
        const { run, settled } = endedLike(profile, day);
        if (settled.length < run.cards.length) found = { profile, day };
      }
    }
    if (!found) throw new Error("on this market no bot ever has an order waiting when a day ends");
    const { run, finished, settled } = endedLike(found.profile, found.day);
    const ghosts = run.cards.filter((card) => !settled.includes(card));
    expect(ghosts.length).toBeGreaterThan(0);
    for (const ghost of ghosts) {
      expect(ghost).toMatchObject({ kind: "decision" });
      expect(["buy", "sell"]).toContain(ghost.action);
      // Its order was still open when the game ended: nothing was ever bought or sold for it.
      expect(run.state.account.orders.filter((order) => ghost.orderIds.includes(order.id)).map((order) => order.status)).toContain("open");
      expect(run.state.account.fills.some((fill) => ghost.orderIds.includes(fill.orderId))).toBe(false);
    }

    // The same game, played to that day and ended there.
    const { test, sessionId, socket, scenario: played } = await start(sixMonths(found.profile));
    expect(played).toEqual(scenario);
    for (let left = found.day - (scenario.startIndex - 1); left > 0; left -= 30) await advance(socket, Math.min(left, 30));
    as(await socket.ask({ t: "finish", cmdId: cmdId("finish") }), "tick");
    const result = await resultOf(test, sessionId);

    const opponent = result.opponent;
    if (!opponent) throw new Error("the result has no opponent");
    expect(opponent.cards).toEqual(JSON.parse(JSON.stringify(settled)));
    expect(opponent.cards).toHaveLength(run.cards.length - ghosts.length);
    for (const ghost of ghosts) expect(opponent.cards.map((card) => card.id)).not.toContain(ghost.id);
    // The rest of the bot's play is untouched: its fills, its curve, its figures, what it still holds.
    expect(opponent.fills).toEqual(run.state.account.fills);
    expect(opponent.equityByDay).toEqual(run.state.equityByDay);
    expect(opponent.metrics.totalReturnPct).toBeCloseTo(computeMetrics(scenario, finished).totalReturnPct, 10);
    expect(opponent.metrics.fillCount).toBe(run.state.account.fills.length);

    // The analysis counts the purchases that happened, and the facts given to an AI do the same.
    const purchases = settled.filter((card) => card.action === "buy").length;
    expect(purchases).toBeLessThanOrEqual(run.cards.filter((card) => card.action === "buy").length);
    const facts = promptFacts(result) as { bot: { purchases: number; exitsOnTrendReversal: number; cards: unknown[] } };
    expect(facts.bot.purchases).toBe(purchases);
    expect(facts.bot.exitsOnTrendReversal).toBe(settled.filter((card) => card.action === "sell").length);
    expect(facts.bot.cards).toHaveLength(settled.length);
    const lessons = writeRulesDebrief(result).botLessons.map((lesson) => `${lesson.title} ${lesson.detail}`.replace(/[  ]/g, " ")).join("\n");
    if (purchases === 0) expect(lessons).toContain("Il n'a rien acheté");
    else expect(lessons).toContain(purchases < 2 ? "Son achat est parti avec un stop-loss" : `Chacun de ses ${purchases} achats est parti avec un stop-loss`);
  });

  it("carries the player's final positions, every order, the benchmark and the findings", async () => {
    const { scenario, result } = await playAndFinish(45);
    const endedOn = scenario.startIndex - 1 + 45;

    // What is still held, valued on the last day played.
    expect(result.finalPositions.map((position) => position.instrumentId).sort()).toEqual(["AAPL", "BTCUSDT"]);
    for (const position of result.finalPositions) {
      expect(position.qty).toBeGreaterThan(0);
      expect(position.costEur).toBeGreaterThan(0);
      expect(position.valueEur).toBeCloseTo(position.qty * position.price * position.fx, 6);
    }
    const heldEur = result.finalPositions.reduce((sum, position) => sum + position.valueEur, 0);
    expect(heldEur).toBeLessThan(result.summary.equityEur);

    // Every order, in creation order, with what became of it.
    expect(result.orders.map((order) => [order.instrumentId, order.side, order.type, order.status, order.cancelReason])).toEqual([
      ["AAPL", "buy", "market", "filled", undefined],
      ["BTCUSDT", "buy", "market", "filled", undefined],
      ["MC.PA", "buy", "limit", "cancelled", "user"],
      ["AAPL", "sell", "stop", "cancelled", "session_finished"],
      ["BTCUSDT", "sell", "market", "filled", undefined],
    ]);

    // Buy-and-hold over the same days.
    const hold = runBuyAndHold(scenario, endedOn);
    expect(result.benchmark?.equityByDay).toEqual(hold.equityByDay);
    expect(result.benchmark?.equityByDay).toHaveLength(result.equityByDay.length);
    expect(result.benchmark?.totalReturnPct).toBeCloseTo(computeMetrics(scenario, hold).totalReturnPct, 10);

    // The findings of the detectors on the player's own game.
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings.length).toBeLessThanOrEqual(RESULT_FINDINGS.negative + RESULT_FINDINGS.positive);
    for (const finding of result.findings) if (finding.day !== null) expect(finding.day).toBeLessThanOrEqual(endedOn);
  });

  it("is frozen with the game: a profile retuned afterwards changes nothing to it", async () => {
    const { test, sessionId, result } = await playAndFinish(30);

    test.db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = ?").run(JSON.stringify({ ...BOT_PROFILES.balanced, riskPerTrade: 0.2, maxPositionWeight: 1 }), sessionId);
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });

    expect(await resultOf(restarted, sessionId)).toEqual(result);
  });

  it("keeps its opponent when the stored parameters are not a profile any more: the summary, the list and the result still agree", async () => {
    const { test, sessionId, result } = await playAndFinish(30);
    const summary = await summaryOf(test, sessionId);
    expect(summary).toMatchObject({ status: "finished", opponent: "balanced", opponentReturnPct: result.opponent?.metrics.totalReturnPct });
    const listedGame = async (app: TestApp) => ((await app.rest("GET", "/api/sessions")).body as SessionsResponse).sessions[0];

    // What a later version of the game, or a hand in the file, makes of the stored parameters: the
    // game is over, the bot's play is in the result, and nothing is computed from them any more.
    test.db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = ?").run(JSON.stringify({ ...BOT_PROFILES.balanced, atrPeriod: -3 }), sessionId);

    expect(await summaryOf(test, sessionId)).toEqual(summary);
    expect(await listedGame(test)).toEqual(summary);
    expect(await resultOf(test, sessionId)).toEqual(result);
    // The same after a restart.
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    expect(await summaryOf(restarted, sessionId)).toEqual(summary);
    expect(await resultOf(restarted, sessionId)).toEqual(result);

    // Not even a name is left: nobody can say whom the game was played against, and nothing says so.
    for (const stored of [JSON.stringify({ ...BOT_PROFILES.balanced, id: "reckless" }), JSON.stringify({ fastPeriod: 10 }), null]) {
      restarted.db.prepare("UPDATE sessions SET opponent_json = ? WHERE id = ?").run(stored, sessionId);

      const alone = await summaryOf(restarted, sessionId);
      const shown = await resultOf(restarted, sessionId);
      expect(alone).toEqual({ ...summary, opponent: "none", opponentReturnPct: null });
      expect(await listedGame(restarted)).toEqual(alone);
      expect(shown).toEqual({ ...result, summary: alone, opponent: null });
    }
    // And the analysis of the game has nothing to say about a bot.
    const debrief = (await restarted.rest("GET", `/api/sessions/${sessionId}/debrief`)).body as { content: { botLessons: unknown[]; comparison: string } };
    expect(debrief.content.botLessons).toEqual([]);
    expect(debrief.content.comparison).not.toContain("bot");
  });

  it("is worked out from what the game left when it was finished before the details were stored", async () => {
    const { test, sessionId, scenario, result } = await playAndFinish(30, game({ opponent: "none" }));
    expect(result.opponent).toBeNull();

    // A game of milestone 1: its row has no details.
    test.db.prepare("UPDATE results SET details_json = NULL WHERE session_id = ?").run(sessionId);
    const legacy = await resultOf(test, sessionId);

    expect(legacy).toEqual(result);
    expect(legacy.benchmark?.equityByDay).toEqual(runBuyAndHold(scenario, scenario.startIndex - 1 + 30).equityByDay);
    expect(legacy.findings).toEqual(JSON.parse(JSON.stringify(topFindings(detectFindings(scenario, { ...stateOf(test, sessionId) }), RESULT_FINDINGS))));
  });

  it("is completed on the way out when it was stored before the bot's sales carried their result with fees, and the stored row is left as it is", async () => {
    const { test, sessionId, scenario, result } = await playAndFinish(80, game({ opponent: "prudent" }));
    const storedDetails = (): string => String(test.db.prepare("SELECT details_json FROM results WHERE session_id = ?").get(sessionId)?.details_json);
    const outcomesOf = (served: SessionResultResponse): DecisionCard[] => (served.opponent?.cards ?? []).filter((card) => card.outcome !== null);
    // The bot's stops and targets were hit, and each of today's cards tells its sale with every fee counted.
    expect(outcomesOf(result).length).toBeGreaterThan(0);
    for (const card of outcomesOf(result)) {
      const fill = result.opponent?.fills.find((candidate) => candidate.orderId === card.orderIds[0]);
      if (!fill) throw new Error(`card ${card.id} has no fill`);
      expect(card.outcome?.netPnlEur).toBe(netSaleResultEur(fill, scenario.feeRate));
      expect(card.outcome?.netPnlEur).toBeLessThan(card.outcome?.realizedPnlEur ?? Number.NaN);
    }

    // The same game as it was stored before: the outcome of a card has no `netPnlEur`.
    const details = JSON.parse(storedDetails()) as { opponent: { fills: unknown[]; cards: Array<{ outcome: Record<string, unknown> | null }> } };
    for (const card of details.opponent.cards) if (card.outcome) delete card.outcome.netPnlEur;
    const oldShape = JSON.stringify(details);
    expect(oldShape).not.toContain("netPnlEur");
    test.db.prepare("UPDATE results SET details_json = ? WHERE session_id = ?").run(oldShape, sessionId);

    // Whoever reads the result gets the shape and the figures of today...
    const served = await resultOf(test, sessionId);
    expect(served).toEqual(result);
    // ...the analysis reads it like any other, and so do the facts an AI would get...
    const debrief = await test.rest("GET", `/api/sessions/${sessionId}/debrief`);
    expect(debrief.status).toBe(200);
    expect(debrief.raw).not.toMatch(/NaN|undefined|null €/);
    expect(debrief.body).toEqual({ ...(debrief.body as object), content: writeRulesDebrief(result) });
    expect(promptFacts(served)).toEqual(promptFacts(result));
    // ...and nothing was written back: the row is as it was, here and after a restart.
    expect(storedDetails()).toBe(oldShape);
    await test.stop();
    const restarted = await startApp({ dbPath: test.dbPath, scenario: BOT_MARKET });
    expect(await resultOf(restarted, sessionId)).toEqual(result);

    // Even a row that lost the bot's fills gives the same figures: the outcome itself tells what the sale brought.
    restarted.db.prepare("UPDATE results SET details_json = ? WHERE session_id = ?").run(JSON.stringify({ ...details, opponent: { ...details.opponent, fills: [] } }), sessionId);
    const withoutFills = outcomesOf(await resultOf(restarted, sessionId));
    expect(withoutFills).toHaveLength(outcomesOf(result).length);
    withoutFills.forEach((card, index) => expect(card.outcome?.netPnlEur).toBeCloseTo(outcomesOf(result)[index]?.outcome?.netPnlEur ?? Number.NaN, 9));
  });

  it("is that of a whole game when the game is played to its last day", async () => {
    const { test, sessionId, scenario, socket } = await start(game({ months: 1, opponent: "aggressive" }));
    let status = "active";
    while (status === "active") status = (await advance(socket, 30)).status;

    const result = await resultOf(test, sessionId);

    const run = runBot(scenario, "aggressive");
    expect(run.state.status).toBe("finished");
    expect(result.opponent?.equityByDay).toEqual(run.state.equityByDay);
    expect(result.opponent?.cards).toEqual(cardsAtTheEnd(scenario, run));
    expect(result.days).toEqual(scenario.days);
    expect(result.summary.opponentReturnPct).toBeCloseTo(computeMetrics(scenario, run.state).totalReturnPct, 10);
  });
});

function stateOf(test: TestApp, sessionId: string): Parameters<typeof detectFindings>[1] {
  const row = test.db.prepare("SELECT state_json FROM sessions WHERE id = ?").get(sessionId);
  return JSON.parse(String(row?.state_json)) as Parameters<typeof detectFindings>[1];
}

describe("the orders that left the pending list", () => {
  it("are kept in the account view with what became of them, the most recent first", async () => {
    const { sessionId, scenario, socket, view } = await start(game({ opponent: "none" }));
    expect(view.account.closedOrders).toEqual([]);
    const day = scenario.startIndex - 1;
    const close = scenario.bars["MC.PA"]?.[day]?.c ?? scenario.bars["MC.PA"]?.[day - 1]?.c ?? scenario.bars["MC.PA"]?.[day - 2]?.c ?? 100;

    const bought = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 1_000 } }), "ack");
    expect(bought.account.closedOrders).toEqual([]);
    const limit = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "MC.PA", side: "buy", type: "limit", qty: 1, limitPrice: close * 0.5 } }), "ack");
    const limitId = limit.events.flatMap((event) => (event.type === "order_placed" ? [event.order.id] : []))[0] ?? "";

    const tick = await advance(socket, 2);
    expect(tick.account.closedOrders.map((order) => [order.instrumentId, order.status])).toEqual([["BTCUSDT", "filled"]]);
    expect(tick.account.openOrders.map((order) => order.id)).toEqual([limitId]);

    const cancelled = as(await socket.ask({ t: "cancel", cmdId: cmdId(), orderId: limitId }), "ack");
    expect(cancelled.account.openOrders).toEqual([]);
    expect(cancelled.account.closedOrders.map((order) => [order.id, order.status, order.cancelReason])).toContainEqual([limitId, "cancelled", "user"]);

    // The reason of a cancellation survives a reload: it is part of the view, not of one answer.
    const reloaded = as(await socket.ask({ t: "hello", sessionId }), "snapshot").view;
    expect(reloaded.account.closedOrders).toEqual(cancelled.account.closedOrders);

    // A sale filled later comes first.
    await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "sell", type: "market", qty: 0.0001 } });
    const later = await advance(socket, 3);
    expect(later.account.closedOrders[0]).toMatchObject({ instrumentId: "BTCUSDT", side: "sell", status: "filled" });
  });

  it("are the last twenty at most", async () => {
    const { socket } = await start(game({ opponent: "none" }));
    for (let index = 0; index < 23; index++) {
      const placed = as(await socket.ask({ t: "place", cmdId: cmdId(), order: { instrumentId: "BTCUSDT", side: "buy", type: "limit", qty: 1, limitPrice: 10 + index } }), "ack");
      const id = placed.events.flatMap((event) => (event.type === "order_placed" ? [event.order.id] : []))[0] ?? "";
      await socket.ask({ t: "cancel", cmdId: cmdId(), orderId: id });
    }

    const { account } = await advance(socket, 1);

    expect(account.closedOrders).toHaveLength(20);
    // The most recently created of them leads, the three oldest are gone.
    expect(account.closedOrders[0]?.limitPrice).toBe(32);
    expect(account.closedOrders.at(-1)?.limitPrice).toBe(13);
  });
});
