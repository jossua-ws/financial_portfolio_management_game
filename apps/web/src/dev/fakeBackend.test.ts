/**
 * The development backend against the protocol: what it serves for a game against a bot, a
 * demonstration, a result, the analysis in each of its AI states, and the settings. The screens are
 * built and checked on it, so it must keep the promises of the server: nothing of the opponent but
 * its curve, nothing beyond the day reached, a key that never comes back.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FINDING_EVIDENCE_KEYS, runBot, stepBot } from "@portfolio-game/engine";
import type { BotRun, DecisionCard, Finding } from "@portfolio-game/engine";
import { DebriefContent } from "@portfolio-game/protocol";
import type { ClientMessage, ServerMessage, SessionView } from "@portfolio-game/protocol";
import { RESET_WORD } from "../lib/api.ts";
import { applyTick } from "../lib/sessionView.ts";
import { FakeBackend, SAMPLE_GAME_IDS } from "./fakeBackend.ts";
import type { SampleOptions } from "./fakeBackend.ts";
import { sampleRulesDebrief } from "./sampleDebrief.ts";
import { SAMPLE_DEMOS, SAMPLE_PRESET, sampleScenario } from "./sampleMarket.ts";

type Tick = Extract<ServerMessage, { t: "tick" }>;

/** Awaits a request of the sample backend, letting its artificial delay elapse. */
async function settled<T>(request: Promise<T>, ms = 200): Promise<T> {
  const [result] = await Promise.allSettled([request, vi.advanceTimersByTimeAsync(ms)]);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

let commandSeq = 0;

/** A raw connection to a game: every message sent is answered by exactly one message. */
async function connect(backend: FakeBackend, sessionId: string): Promise<{ view: SessionView; send: (message: Record<string, unknown>) => Promise<ServerMessage> }> {
  const socket = backend.socketFactory(sessionId);
  const received: ServerMessage[] = [];
  socket.onmessage = (data) => received.push(JSON.parse(String(data)) as ServerMessage);
  const exchange = async (message: ClientMessage | Record<string, unknown>): Promise<ServerMessage> => {
    const before = received.length;
    socket.send(JSON.stringify(message));
    await vi.advanceTimersByTimeAsync(100);
    const answer = received[before];
    if (!answer) throw new Error("the backend did not answer");
    return answer;
  };
  await vi.advanceTimersByTimeAsync(100);
  const hello = await exchange({ t: "hello", sessionId });
  if (hello.t !== "snapshot") throw new Error(`no snapshot: ${JSON.stringify(hello)}`);
  return { view: hello.view, send: (message) => exchange({ cmdId: `commande-${++commandSeq}`, ...message }) };
}

function asTick(message: ServerMessage): Tick {
  if (message.t !== "tick") throw new Error(`not a tick: ${JSON.stringify(message)}`);
  return message;
}

function sample(options: SampleOptions = {}, profile: "joueur" | "nouveau" = "joueur"): FakeBackend {
  const backend = new FakeBackend(profile, 5, options);
  backend.aiDelayMs = 1000;
  backend.testDelayMs = 50;
  return backend;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("a game against a bot", () => {
  it("shows the opponent's curve up to the day reached, and nothing else of it", async () => {
    const backend = sample();
    const { view, send } = await connect(backend, SAMPLE_GAME_IDS.active);
    expect(view.kind).toBe("preset");
    expect(view.bot).toEqual({ profile: "balanced" });
    expect(view.cards).toBeNull();
    expect(view.opponentEquityByDay).toHaveLength(view.equityByDay.length);
    expect(view.opponentEquityByDay?.[0]).toBe(view.stakeEur);
    // The two curves differ: the bot plays its own game.
    expect(view.opponentEquityByDay?.at(-1)).not.toBe(view.equityByDay.at(-1));

    const tick = asTick(await send({ t: "advance", days: 3 }));
    expect(tick.newEquity).toHaveLength(3);
    expect(tick.newOpponentEquity).toHaveLength(3);
    expect(tick.newCards).toBeNull();
    expect(tick.pause).toBe(false);
    // Nothing in the message tells what the bot did: no order, no fill, no card of its own.
    expect(tick.newFills.every((fill) => view.account.openOrders.some((order) => order.id === fill.orderId))).toBe(true);
    expect(JSON.stringify(tick)).not.toContain('"cards"');
  });

  it("plays alone when no opponent is asked for", async () => {
    const backend = sample({ opponent: "none" });
    const { view, send } = await connect(backend, SAMPLE_GAME_IDS.active);
    expect(view.bot).toBeNull();
    expect(view.opponentEquityByDay).toBeNull();
    expect(asTick(await send({ t: "advance", days: 1 })).newOpponentEquity).toBeNull();
    const games = (await settled(backend.api.getSessions())).sessions;
    expect(games.find((game) => game.sessionId === SAMPLE_GAME_IDS.active)).toMatchObject({ opponent: "none", opponentReturnPct: null });
  });

  it("starts a game with the opponent chosen at launch, each of the three bots", async () => {
    for (const opponent of ["prudent", "balanced", "aggressive"] as const) {
      const backend = sample({}, "nouveau");
      const created = await settled(backend.api.createSession({ kind: "preset", presetId: "exemple-printemps", stakeEur: 1000, opponent }));
      const { view } = await connect(backend, created.sessionId);
      expect(view.bot).toEqual({ profile: opponent });
      expect(view.opponentEquityByDay).toEqual([1000]);
      expect(view.shortTitle).toBe(view.title);
    }
  });

  it("gives a free and a quick game a title without their dates", async () => {
    const backend = sample({}, "nouveau");
    const created = await settled(backend.api.createSession({ kind: "quick", stakeEur: 500 }));
    const { view } = await connect(backend, created.sessionId);
    expect(view.kind).toBe("quick");
    expect(view.title).toMatch(/^Partie rapide · .+ – .+/);
    expect(view.shortTitle).toBe("Partie rapide");
    expect(view.bot).toBeNull();
  });

  it("keeps the orders that left the pending list, with the reason of a cancellation", async () => {
    const backend = sample();
    const { view, send } = await connect(backend, SAMPLE_GAME_IDS.active);
    expect(view.account.closedOrders.length).toBeGreaterThan(0);
    expect(view.account.closedOrders.every((order) => order.status !== "open")).toBe(true);
    const pending = view.account.openOrders[0];
    if (!pending) throw new Error("the sample game needs a pending order");
    const ack = await send({ t: "cancel", orderId: pending.id });
    if (ack.t !== "ack") throw new Error("no ack");
    expect(ack.account.openOrders.some((order) => order.id === pending.id)).toBe(false);
    expect(ack.account.closedOrders[0]).toMatchObject({ id: pending.id, status: "cancelled", cancelReason: "user" });
    expect(ack.account.closedOrders.length).toBeLessThanOrEqual(20);
  });

  it("tells who won once the game is finished, and not before", async () => {
    const backend = sample();
    const games = (await settled(backend.api.getSessions())).sessions;
    const byId = (id: string) => games.find((game) => game.sessionId === id);
    expect(byId(SAMPLE_GAME_IDS.active)).toMatchObject({ opponent: "balanced", opponentReturnPct: null });
    expect(byId(SAMPLE_GAME_IDS.finishedAlone)).toMatchObject({ opponent: "none", opponentReturnPct: null });
    // One game won and one game lost, so that both can be looked at.
    const won = byId(SAMPLE_GAME_IDS.finished);
    const lost = byId(SAMPLE_GAME_IDS.finishedQuick);
    expect(won?.opponent).toBe("prudent");
    expect(won?.returnPct).toBeGreaterThan(won?.opponentReturnPct ?? Number.POSITIVE_INFINITY);
    expect(lost?.opponent).toBe("balanced");
    expect(lost?.returnPct).toBeLessThan(lost?.opponentReturnPct ?? Number.NEGATIVE_INFINITY);
  });
});

describe("the result of a game", () => {
  it("reveals the opponent, the benchmark and the findings, all on the same days", async () => {
    const backend = sample();
    const result = await settled(backend.api.getResult(SAMPLE_GAME_IDS.finished));
    const points = result.equityByDay.length;
    expect(result.summary).toMatchObject({ opponent: "prudent", status: "finished" });
    expect(result.benchmark?.equityByDay).toHaveLength(points);
    expect(result.opponent?.profile).toBe("prudent");
    expect(result.opponent?.equityByDay).toHaveLength(points);
    expect(result.opponent?.fills.length).toBeGreaterThan(0);
    expect(result.opponent?.cards.some((card) => card.action === "buy")).toBe(true);
    expect(result.opponent?.metrics.totalReturnPct).toBeCloseTo(result.summary.opponentReturnPct ?? Number.NaN, 8);
    expect(result.finalPositions.length).toBeGreaterThan(0);
    expect(result.orders.length).toBeGreaterThanOrEqual(result.fills.length);
    expect(result.orders.every((order) => order.status !== "open")).toBe(true);
    expect(result.findings.length).toBeGreaterThan(0);
    expect(result.findings.some((finding) => finding.polarity === "negative")).toBe(true);
    // What was still held and the cash add up to the final equity.
    const held = result.finalPositions.reduce((sum, position) => sum + position.valueEur, 0);
    expect(held).toBeLessThanOrEqual(result.summary.equityEur + 1e-6);
  });

  it("has no opponent for a game played alone", async () => {
    const result = await settled(sample().api.getResult(SAMPLE_GAME_IDS.finishedAlone));
    expect(result.opponent).toBeNull();
    expect(result.benchmark).not.toBeNull();
  });

  it("never reveals what the bot did after the day an abandoned game ended on", async () => {
    const backend = sample();
    const { view, send } = await connect(backend, SAMPLE_GAME_IDS.active);
    expect(asTick(await send({ t: "finish" })).status).toBe("finished");
    const result = await settled(backend.api.getResult(SAMPLE_GAME_IDS.active));
    expect(result.days).toHaveLength(view.days.length);
    expect(result.opponent?.equityByDay).toHaveLength(view.equityByDay.length);
    expect(result.benchmark?.equityByDay).toHaveLength(view.equityByDay.length);
    expect(result.opponent?.fills.every((fill) => fill.day <= view.day)).toBe(true);
    expect(result.opponent?.cards.every((card) => card.day <= view.day)).toBe(true);
    expect(result.summary.opponentReturnPct).not.toBeNull();
  });

  it("leaves out of the opponent's cards a purchase or a sale that the end of the game cancelled unexecuted", async () => {
    const backend = sample({}, "nouveau");
    const created = await settled(backend.api.createSession({ kind: "preset", presetId: SAMPLE_PRESET.id, stakeEur: 1000, opponent: "balanced" }));
    const { view, send } = await connect(backend, created.sessionId);
    // The same bot on the same scenario, day by day until one of its purchases or sales is still
    // waiting for its market to open (decided on a Friday about a stock: a weekend follows).
    const scenario = sampleScenario({
      id: created.sessionId,
      instrumentIds: view.instruments.map((instrument) => instrument.id),
      start: SAMPLE_PRESET.start,
      end: SAMPLE_PRESET.end,
      stakeEur: view.stakeEur,
    });
    const waiting = (run: BotRun): DecisionCard[] => {
      const open = new Set(run.state.account.orders.filter((order) => order.status === "open").map((order) => order.id));
      return run.cards.filter(
        (card) => card.kind === "decision" && (card.action === "buy" || card.action === "sell") && card.orderIds.length > 0 && card.orderIds.every((id) => open.has(id)),
      );
    };
    let run = runBot(scenario, "balanced", view.day);
    while (run.state.status === "active" && waiting(run).length === 0) run = stepBot(scenario, run).run;
    const unexecuted = waiting(run);
    expect(run.state.status).toBe("active");
    expect(unexecuted.length).toBeGreaterThan(0);

    // The player stops the game on that very day.
    for (let left = run.state.day - view.day; left > 0; left -= 30) await send({ t: "advance", days: Math.min(left, 30) });
    expect(asTick(await send({ t: "finish" }))).toMatchObject({ status: "finished", day: run.state.day });
    const result = await settled(backend.api.getResult(created.sessionId));
    const served = result.opponent?.cards ?? [];
    expect(served.map((card) => card.id)).toEqual(run.cards.filter((card) => !unexecuted.includes(card)).map((card) => card.id));
    // Every purchase and every sale the result tells was executed, and what the bot still holds says the same.
    for (const card of served) {
      if (card.action === "buy" || card.action === "sell") expect(result.opponent?.fills.some((fill) => card.orderIds.includes(fill.orderId))).toBe(true);
    }
    for (const card of unexecuted) {
      const held = result.opponent?.finalPositions.some((position) => position.instrumentId === card.instrumentId) ?? false;
      // "Bought" and never held, or "sold" and still held: that is what the result must not tell.
      expect(held).toBe(card.action === "sell");
    }
    // The analysis is written from the same cards.
    expect(DebriefContent.safeParse((await settled(backend.api.getDebrief(created.sessionId))).content).success).toBe(true);
  });
});

describe("a demonstration", () => {
  it("runs beside a game in progress, stakes nothing and is never listed", async () => {
    const backend = sample();
    const before = await settled(backend.api.getWallet());
    const demos = (await settled(backend.api.getDemos())).demos;
    expect(demos).toEqual(SAMPLE_DEMOS);
    expect(demos.length).toBeGreaterThanOrEqual(1);
    for (const demo of demos) expect(demo.instruments).toHaveLength(3);

    const demo = demos[0];
    if (!demo) throw new Error("no demo");
    const created = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "prudent" }));
    const after = await settled(backend.api.getWallet());
    expect(after).toEqual(before);
    const games = (await settled(backend.api.getSessions())).sessions;
    expect(games.some((game) => game.sessionId === created.sessionId || game.kind === "demo")).toBe(false);
    expect(await settled(backend.api.getSession(created.sessionId))).toMatchObject({ kind: "demo", opponent: "none", stakeEur: 10_000, status: "active", title: demo.title });
    await expect(settled(backend.api.createSession({ kind: "demo", demoId: "inconnue", profile: "prudent" }))).rejects.toMatchObject({ code: "unknown_demo" });
  });

  it("shows the bot's own books and its cards, and stops the clock on each decision worth reading", async () => {
    const backend = sample();
    const demo = SAMPLE_DEMOS[0];
    if (!demo) throw new Error("no demo");
    const created = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "balanced" }));
    const { view, send } = await connect(backend, created.sessionId);
    expect(view.kind).toBe("demo");
    expect(view.bot).toEqual({ profile: "balanced" });
    expect(view.opponentEquityByDay).toBeNull();
    expect(view.stakeEur).toBe(10_000);
    expect(view.equityByDay).toEqual([10_000]);
    // The bot decides after the close of the last warm-up day: its first cards are already there.
    expect(view.cards).not.toBeNull();
    for (const card of view.cards ?? []) expect(card.day).toBe(view.startIndex - 1);

    // The player cannot trade in a demonstration.
    const refused = await send({ t: "place", order: { instrumentId: view.instruments[0]?.id, side: "buy", type: "market", amountEur: 100 } });
    expect(refused).toMatchObject({ t: "error", error: "invalid_message" });
    expect(await send({ t: "cancel", orderId: "o1" })).toMatchObject({ t: "error", error: "invalid_message" });

    // An advance of several days stops on the first day that shows a major card.
    let day = view.day;
    let cards = view.cards?.length ?? 0;
    let pauses = 0;
    let kinds = new Set<string>();
    for (let guard = 0; guard < 200; guard++) {
      const tick = asTick(await send({ t: "advance", days: 30 }));
      expect(tick.newOpponentEquity).toBeNull();
      expect(tick.newCards).not.toBeNull();
      const added = tick.newCards ?? [];
      for (const card of added) {
        expect(card.day).toBeGreaterThan(day);
        expect(card.day).toBeLessThanOrEqual(tick.day);
        kinds = kinds.add(card.action);
      }
      const major = added.filter((card) => card.importance === "major");
      if (tick.pause) {
        pauses += 1;
        // It stopped on that very day, and on the first one.
        expect(major.length).toBeGreaterThan(0);
        expect(major.every((card) => card.day === tick.day)).toBe(true);
      } else {
        expect(major.filter((card) => tick.status === "active").length).toBe(0);
      }
      expect(tick.newEquity).toHaveLength(tick.day - day);
      day = tick.day;
      cards += added.length;
      if (tick.status === "finished") break;
    }
    expect(pauses).toBeGreaterThanOrEqual(3);
    expect(kinds.has("buy")).toBe(true);
    expect(kinds.size).toBeGreaterThanOrEqual(3);
    expect(day).toBe(view.startIndex + view.totalDays - 1);

    // A reload gives the same story back in one picture.
    const again = await connect(backend, created.sessionId);
    expect(again.view.status).toBe("finished");
    expect(again.view.cards).toHaveLength(cards);
    expect(again.view.fills.length).toBeGreaterThan(0);
    expect(again.view.account.closedOrders.length).toBeGreaterThan(0);
  });

  it("leaves out, once it is over, the decisions that were never executed", async () => {
    const backend = sample();
    const demo = SAMPLE_DEMOS[0];
    if (!demo) throw new Error("no demo");

    // Stopped before the first open: the purchases decided on the eve of the first day never took place.
    const early = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "prudent" }));
    const start = await connect(backend, early.sessionId);
    expect(start.view.cards?.some((card) => card.action === "buy")).toBe(true);
    const stopped = asTick(await start.send({ t: "finish" }));
    const reloaded = await connect(backend, early.sessionId);
    expect(reloaded.view).toMatchObject({ status: "finished", fills: [], cards: [] });
    expect(reloaded.view.account.positions).toEqual([]);
    // The screen that watched it end reaches the same cards from the tick, without a reload.
    expect(applyTick(start.view, stopped)?.cards).toEqual([]);

    // Stopped on the day of a new decision: what was executed stays, what was only decided goes.
    const later = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "prudent" }));
    const { view, send } = await connect(backend, later.sessionId);
    let seen: SessionView = view;
    // The purchases and the sales whose order is still waiting: in a demonstration the books on screen are the bot's.
    const waiting = (): DecisionCard[] => {
      const open = new Set(seen.account.openOrders.map((order) => order.id));
      return (seen.cards ?? []).filter((card) => (card.action === "buy" || card.action === "sell") && card.orderIds.length > 0 && card.orderIds.every((id) => open.has(id)));
    };
    const executedBuys = (): DecisionCard[] => (seen.cards ?? []).filter((card) => card.action === "buy" && seen.fills.some((fill) => card.orderIds.includes(fill.orderId)));
    for (let guard = 0; guard < 40 && (waiting().length === 0 || executedBuys().length === 0); guard++) {
      const tick = asTick(await send({ t: "advance", days: 30 }));
      expect(tick.status).toBe("active");
      const next = applyTick(seen, tick);
      if (!next) throw new Error("the tick does not follow the view");
      seen = next;
    }
    const pending = waiting();
    const executed = executedBuys();
    expect(pending.length).toBeGreaterThan(0);
    expect(executed.length).toBeGreaterThan(0);

    const end = asTick(await send({ t: "finish" }));
    const after = (await connect(backend, later.sessionId)).view;
    const ids = after.cards?.map((card) => card.id) ?? [];
    for (const card of pending) expect(ids).not.toContain(card.id);
    for (const card of executed) expect(ids).toContain(card.id);
    expect(ids).toHaveLength((seen.cards?.length ?? 0) - pending.length);
    expect(applyTick(seen, end)?.cards).toEqual(after.cards);
  });

  it("ends where it stands, has neither result nor analysis, and gives way to the next one", async () => {
    const backend = sample();
    const [first, second] = SAMPLE_DEMOS;
    if (!first || !second) throw new Error("two demos are needed");
    const created = await settled(backend.api.createSession({ kind: "demo", demoId: first.id, profile: "aggressive" }));
    const { send } = await connect(backend, created.sessionId);
    await send({ t: "advance", days: 1 });
    expect(asTick(await send({ t: "finish" }))).toMatchObject({ status: "finished", newDays: [], pause: false });
    await expect(settled(backend.api.getResult(created.sessionId))).rejects.toMatchObject({ code: "not_found", status: 404 });
    await expect(settled(backend.api.getDebrief(created.sessionId))).rejects.toMatchObject({ code: "not_found", status: 404 });

    const next = await settled(backend.api.createSession({ kind: "demo", demoId: second.id, profile: "prudent" }));
    await expect(settled(backend.api.getSession(created.sessionId))).rejects.toMatchObject({ code: "unknown_session" });
    // Erasing a demonstration gives nothing back: nothing was staked.
    const wallet = await settled(backend.api.getWallet());
    expect(await settled(backend.api.discardSession(next.sessionId))).toEqual({ refundedEur: 0, wallet });
    await expect(settled(backend.api.getSession(next.sessionId))).rejects.toMatchObject({ code: "unknown_session" });
  });
});

describe("the analysis of a finished game", () => {
  const id = SAMPLE_GAME_IDS.finished;

  it("is written by the rules, in a shape the protocol accepts, for every finished game", async () => {
    const backend = sample();
    for (const sessionId of [SAMPLE_GAME_IDS.finished, SAMPLE_GAME_IDS.finishedQuick, SAMPLE_GAME_IDS.finishedAlone]) {
      const debrief = await settled(backend.api.getDebrief(sessionId));
      expect(debrief).toMatchObject({ sessionId, source: "rules", ai: { state: "off", provider: null, model: null, failure: null, message: null } });
      expect(DebriefContent.safeParse(debrief.content).success).toBe(true);
    }
    // Without an opponent there is nothing to learn from a bot.
    expect((await settled(backend.api.getDebrief(SAMPLE_GAME_IDS.finishedAlone))).content.botLessons).toEqual([]);
    expect((await settled(backend.api.getDebrief(id))).content.botLessons.length).toBeGreaterThan(0);
  });

  it("words a finding with the figures of what it names: a total is never told as the named asset's, and an amount can be absent", async () => {
    const result = await settled(sample().api.getResult(SAMPLE_GAME_IDS.finishedQuick));
    const mistake = (code: Finding["code"], evidence: Record<string, number>, amountEur: number | null): string => {
      const finding: Finding = { code, polarity: "negative", severity: "high", instrumentId: "BTCUSDT", day: result.startIndex, evidence, amountEur, score: 300 };
      const written = sampleRulesDebrief({ ...result, findings: [finding] }).mistakes[0];
      // Amounts are written with non-breaking spaces (thousands, unit): compare with ordinary ones.
      return `${written?.title} | ${written?.detail}`.replace(/[  ]/g, " ");
    };

    // The fall is the named position's own; the amount is a total over every unprotected position.
    expect(mistake("no_stop_loss", { positions: 3, unprotected: 2, worstAdversePct: 18.2 }, 143.5)).toBe(
      "Des positions sans stop-loss | 2 de tes 3 positions n'avaient aucun stop-loss. Celle qui a le plus reculé, Bitcoin, est descendue jusqu'à 18,2 % sous ton prix d'achat moyen. Sur l'ensemble de ces positions, des stop-loss placés à l'achat t'auraient laissé environ 143,50 € de plus à la fin.",
    );
    // No amount (the stops would not have left more in the end): nothing is said of one.
    expect(mistake("no_stop_loss", { positions: 2, unprotected: 2, worstAdversePct: 18.2 }, null)).toBe(
      "Des positions sans stop-loss | Aucune de tes 2 positions n'avait de stop-loss. Celle qui a le plus reculé, Bitcoin, est descendue jusqu'à 18,2 % sous ton prix d'achat moyen.",
    );
    expect(mistake("no_stop_loss", { positions: 2, unprotected: 1, worstAdversePct: 0 }, null)).toBe("Une position sans stop-loss | Une de tes 2 positions n'avait aucun stop-loss.");
    expect(mistake("no_stop_loss", { positions: 1, unprotected: 1, worstAdversePct: 31 }, 62)).toBe(
      "Une position sans stop-loss | Ta seule position n'avait aucun stop-loss. Elle a reculé jusqu'à 31,0 % sous ton prix d'achat moyen. Un stop-loss placé à l'achat t'aurait laissé environ 62,00 € de plus à la fin.",
    );

    // One asset throughout: its own days and its own highest weight.
    expect(mistake("concentration", { maxWeightPct: 93.4, daysConcentrated: 61, shareOfDaysPct: 95, daysConcentratedAnyInstrument: 61 }, null)).toBe(
      "Un portefeuille concentré sur Bitcoin | Bitcoin a pesé au moins 60 % de ton portefeuille pendant 61 jours, et jusqu'à 93 % : sa moindre baisse entraînait tout le reste.",
    );
    // All-in on one asset, then on another: the days of the whole game are not the named asset's.
    expect(mistake("concentration", { maxWeightPct: 88, daysConcentrated: 9, shareOfDaysPct: 15, daysConcentratedAnyInstrument: 21 }, null)).toBe(
      "Un portefeuille porté par un seul actif à la fois | Pendant 21 jours, un seul actif a pesé au moins 60 % de ton portefeuille. Le plus souvent, c'était Bitcoin : 9 jours, et jusqu'à 88 %. Ces jours-là, tout ton portefeuille dépendait d'un seul cours.",
    );
  });

  it("writes the real findings of the sample games with every figure the engine gives them", async () => {
    const backend = sample();
    for (const sessionId of [SAMPLE_GAME_IDS.finished, SAMPLE_GAME_IDS.finishedQuick, SAMPLE_GAME_IDS.finishedAlone, SAMPLE_GAME_IDS.finishedEarly]) {
      const result = await settled(backend.api.getResult(sessionId));
      for (const finding of result.findings) expect(Object.keys(finding.evidence).sort()).toEqual([...FINDING_EVIDENCE_KEYS[finding.code]].sort());
      const content = sampleRulesDebrief(result);
      for (const point of [...content.strengths, ...content.mistakes]) expect(`${point.title} ${point.detail}`).not.toMatch(/undefined|NaN|null|Infinity/);
    }
  });

  it("refuses a game that is not finished, and an AI that is not ready", async () => {
    const backend = sample();
    await expect(settled(backend.api.getDebrief(SAMPLE_GAME_IDS.active))).rejects.toMatchObject({ code: "session_not_finished", status: 409 });
    await expect(settled(backend.api.getDebrief("inconnue"))).rejects.toMatchObject({ code: "unknown_session", status: 404 });
    await expect(settled(backend.api.requestAiDebrief(id))).rejects.toMatchObject({ code: "ai_not_ready", status: 409 });
  });

  it("waits to be asked, then is being written, then is the AI's (?ia=demande)", async () => {
    const backend = sample({ ai: "demande" });
    expect((await settled(backend.api.getDebrief(id))).ai.state).toBe("idle");
    const asked = await settled(backend.api.requestAiDebrief(id));
    expect(asked).toMatchObject({ source: "rules", ai: { state: "pending", provider: "anthropic", failure: null } });
    expect(asked.ai.model).not.toBeNull();
    expect((await settled(backend.api.getDebrief(id))).ai.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1000);
    const done = await settled(backend.api.getDebrief(id));
    expect(done).toMatchObject({ source: "ai", ai: { state: "done", provider: "anthropic" } });
    expect(DebriefContent.safeParse(done.content).success).toBe(true);
    expect(done.content.summary).not.toBe(asked.content.summary);
    // Asking again does not write it again.
    expect((await settled(backend.api.requestAiDebrief(id))).ai.state).toBe("done");
    // Another game has not been asked for.
    expect((await settled(backend.api.getDebrief(SAMPLE_GAME_IDS.finishedQuick))).ai.state).toBe("idle");
  });

  it("is asked for at the end of the game when the settings say so (?ia=auto)", async () => {
    const backend = sample({ ai: "auto" });
    expect((await settled(backend.api.getDebrief(id))).ai.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1000);
    expect(await settled(backend.api.getDebrief(id))).toMatchObject({ source: "ai", ai: { state: "done" } });
  });

  it("keeps the rules' text when the provider fails, and can be asked again (?ia=echec, ?ia=panne)", async () => {
    const backend = sample({ ai: "echec" });
    await settled(backend.api.getDebrief(id));
    await vi.advanceTimersByTimeAsync(1000);
    const failed = await settled(backend.api.getDebrief(id));
    expect(failed).toMatchObject({ source: "rules", ai: { state: "failed", failure: "rate_limited", provider: "anthropic" } });
    expect(failed.ai.message).toContain("Réessaie");
    expect(DebriefContent.safeParse(failed.content).success).toBe(true);
    expect((await settled(backend.api.requestAiDebrief(id))).ai.state).toBe("pending");
    await vi.advanceTimersByTimeAsync(1000);
    expect((await settled(backend.api.getDebrief(id))).ai.state).toBe("done");

    const down = sample({ ai: "panne" });
    await settled(down.api.getDebrief(id));
    await vi.advanceTimersByTimeAsync(1000);
    expect((await settled(down.api.getDebrief(id))).ai.state).toBe("failed");
    await settled(down.api.requestAiDebrief(id));
    await vi.advanceTimersByTimeAsync(1000);
    expect((await settled(down.api.getDebrief(id))).ai.state).toBe("failed");
  });

  it("stays off while the AI is on but has no key", async () => {
    const backend = sample({ ai: "auto", key: "aucune" });
    expect((await settled(backend.api.getSettings())).ai).toMatchObject({ enabled: true, ready: false });
    expect((await settled(backend.api.getDebrief(id))).ai.state).toBe("off");
  });
});

describe("the settings", () => {
  it("start as the server's: the AI off, the balanced bot, speed 1, pause on", async () => {
    const settings = await settled(sample().api.getSettings());
    expect(settings.ai).toMatchObject({ enabled: false, ready: false, provider: "anthropic", trigger: "auto" });
    expect(settings.ai.anthropic.key).toEqual({ source: "none", hint: null });
    expect(settings.ai.openaiCompatible).toEqual({ baseUrl: null, model: null, key: { source: "none", hint: null } });
    expect(settings.game).toEqual({ defaultOpponent: "balanced", defaultSpeed: 1, pauseOnFill: true });
  });

  it("change only the fields that are sent", async () => {
    const backend = sample();
    const changed = await settled(backend.api.patchSettings({ game: { defaultSpeed: 5 } }));
    expect(changed.game).toEqual({ defaultOpponent: "balanced", defaultSpeed: 5, pauseOnFill: true });
    const again = await settled(backend.api.patchSettings({ game: { defaultOpponent: "none", pauseOnFill: false }, ai: { trigger: "on_demand" } }));
    expect(again.game).toEqual({ defaultOpponent: "none", defaultSpeed: 5, pauseOnFill: false });
    expect(again.ai).toMatchObject({ enabled: false, trigger: "on_demand" });
    expect(await settled(backend.api.getSettings())).toEqual(again);
  });

  it("never give a key back: only where it comes from and its last four characters", async () => {
    const backend = sample({ key: "environnement" });
    const inherited = await settled(backend.api.getSettings());
    expect(inherited.ai.anthropic.key.source).toBe("environment");
    expect(inherited.ai.anthropic.key.hint).toHaveLength(4);
    // A key found in the environment turns nothing on.
    expect(inherited.ai).toMatchObject({ enabled: false, ready: false });

    const key = "une-cle-de-test-assez-longue-wxyz";
    const stored = await settled(backend.api.setAiKey("anthropic", key));
    expect(stored.ai.anthropic.key).toEqual({ source: "settings", hint: "wxyz" });
    expect(JSON.stringify(stored)).not.toContain(key);
    // Without the one of the settings, the one of the environment is used again.
    expect((await settled(backend.api.deleteAiKey("anthropic"))).ai.anthropic.key.source).toBe("environment");
    // A short key has no hint: four characters would be too large a share of it.
    expect((await settled(backend.api.setAiKey("anthropic", "courte-cle"))).ai.anthropic.key).toEqual({ source: "settings", hint: null });
    await expect(settled(backend.api.setAiKey("anthropic", "avec espace dedans"))).rejects.toMatchObject({ code: "invalid_body" });

    expect((await settled(backend.api.patchSettings({ ai: { enabled: true } }))).ai.ready).toBe(true);
    expect((await settled(sample({ key: "reglages" }).api.getSettings())).ai.anthropic.key).toMatchObject({ source: "settings" });
  });

  it("keep the key of a compatible service for one address only", async () => {
    const backend = sample();
    await expect(settled(backend.api.setAiKey("openai_compatible", "une-cle-pour-nulle-part"))).rejects.toMatchObject({ code: "invalid_setting", status: 409 });
    await expect(settled(backend.api.patchSettings({ ai: { openaiCompatible: { baseUrl: "http://exemple.fr/v1" } } }))).rejects.toMatchObject({
      code: "invalid_setting",
      status: 400,
    });
    await expect(settled(backend.api.patchSettings({ ai: { openaiCompatible: { baseUrl: "pas une adresse" } } }))).rejects.toMatchObject({ code: "invalid_setting" });

    const first = await settled(backend.api.patchSettings({ ai: { provider: "openai_compatible", openaiCompatible: { baseUrl: "https://api.exemple.fr/v1/" } } }));
    expect(first.ai.openaiCompatible.baseUrl).toBe("https://api.exemple.fr/v1");
    const withKey = await settled(backend.api.setAiKey("openai_compatible", "une-cle-pour-cette-adresse-1234"));
    expect(withKey.ai.openaiCompatible.key).toEqual({ source: "settings", hint: "1234" });
    // The same address again keeps the key; another one erases it.
    expect((await settled(backend.api.patchSettings({ ai: { openaiCompatible: { baseUrl: "https://api.exemple.fr/v1" } } }))).ai.openaiCompatible.key.source).toBe("settings");
    const moved = await settled(backend.api.patchSettings({ ai: { openaiCompatible: { baseUrl: "http://localhost:11434/v1" } } }));
    expect(moved.ai.openaiCompatible).toMatchObject({ baseUrl: "http://localhost:11434/v1", key: { source: "none", hint: null } });
    // A local model needs no key: an address and a model are enough.
    expect(moved.ai.ready).toBe(false);
    const ready = await settled(backend.api.patchSettings({ ai: { enabled: true, openaiCompatible: { model: "modele-local" } } }));
    expect(ready.ai.ready).toBe(true);
  });

  it("test the connection with what is stored (?test=)", async () => {
    await expect(settled(sample().api.testAi("openai_compatible"))).rejects.toMatchObject({ code: "ai_not_ready", status: 409 });
    expect(await settled(sample().api.testAi("anthropic"))).toMatchObject({ ok: false, models: [], failure: "no_key" });
    const listed = await settled(sample({ key: "reglages" }).api.testAi("anthropic"));
    expect(listed.ok).toBe(true);
    expect(listed.models.length).toBeGreaterThan(1);
    expect(await settled(sample({ key: "reglages", test: "vide" }).api.testAi("anthropic"))).toEqual({ ok: true, models: [] });
    const refused = await settled(sample({ key: "reglages", test: "refus" }).api.testAi("anthropic"));
    expect(refused).toMatchObject({ ok: false, models: [], failure: "auth" });
    expect(refused.message).toContain("clé");
    expect(await settled(sample({ key: "reglages", test: "reseau" }).api.testAi("anthropic"))).toMatchObject({ ok: false, failure: "network" });
  });

  it("erase every game and the wallet, and keep the settings", async () => {
    expect(RESET_WORD).toBe("EFFACER");
    const backend = sample();
    await settled(backend.api.patchSettings({ game: { defaultSpeed: 2 } }));
    const { send } = await connect(backend, SAMPLE_GAME_IDS.active);
    const { wallet } = await settled(backend.api.resetAll());
    expect(wallet).toMatchObject({ balanceEur: 10_000, committedEur: 0, depositedEur: 10_000, canTopUp: true });
    expect(wallet.entries).toHaveLength(1);
    expect(wallet.entries[0]).toMatchObject({ kind: "welcome", amountEur: 10_000 });
    expect((await settled(backend.api.getSessions())).sessions).toEqual([]);
    expect((await settled(backend.api.getSettings())).game.defaultSpeed).toBe(2);
    // The game that was on screen is gone for its socket too.
    expect(await send({ t: "advance", days: 1 })).toMatchObject({ t: "error", error: "not_connected_to_session" });
  });
});
