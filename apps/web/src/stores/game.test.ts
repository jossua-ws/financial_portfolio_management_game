/**
 * The clock and the reconnection, exercised against the development backend (the real engine
 * reducer behind the protocol's own schemas), with fake timers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FakeBackend, SAMPLE_GAME_IDS } from "../dev/fakeBackend.ts";
import { SAMPLE_DEMOS } from "../dev/sampleMarket.ts";
import { cashHint, cashOutlook, checkTicket, EMPTY_DRAFT, fieldErrorShown, replacedProtections, ticketContext } from "../lib/orders.ts";
import { applyTick } from "../lib/sessionView.ts";
import type { SocketFactory, SocketLike } from "../lib/socket.ts";
import type { Fill, Order } from "@portfolio-game/engine";
import type { InstrumentView } from "@portfolio-game/protocol";
import { hasCode } from "../lib/api.ts";
import { fillSentence, orderKindLabel, pauseReasonText, saleResult, unitsLabel } from "../lib/labels.ts";
import {
  cancelOrder,
  discardGame,
  finishGame,
  openGame,
  pause,
  placeOrder,
  placeReplacing,
  play,
  resetGameForTests,
  selectInstrument,
  setGamePreferences,
  setSpeed,
  setTicketDirty,
  startProtecting,
  stepOneDay,
  useGame,
} from "./game.ts";

/** The seeded game in progress, played against the balanced bot. */
const ACTIVE = SAMPLE_GAME_IDS.active;

interface Traffic {
  /** Messages sent by the client, in order. */
  sent: Array<{ t: string; cmdId?: string }>;
  /** Highest number of `advance` commands waiting for their answer at the same time. */
  maxAdvancesInFlight: number;
}

/** Wraps the backend's sockets to record what the client sends and how many advances overlap. */
function recording(backend: FakeBackend): { factory: SocketFactory; traffic: Traffic } {
  const traffic: Traffic = { sent: [], maxAdvancesInFlight: 0 };
  const factory: SocketFactory = (sessionId) => {
    const socket = backend.socketFactory(sessionId);
    const inFlight = new Set<string>();
    const wrapper: SocketLike = {
      send(data) {
        const message = JSON.parse(data) as { t: string; cmdId?: string };
        traffic.sent.push(message);
        if (message.t === "advance" && message.cmdId !== undefined) {
          inFlight.add(message.cmdId);
          traffic.maxAdvancesInFlight = Math.max(traffic.maxAdvancesInFlight, inFlight.size);
        }
        socket.send(data);
      },
      close: () => socket.close(),
      onopen: null,
      onmessage: null,
      onclose: null,
    };
    socket.onopen = () => wrapper.onopen?.();
    socket.onclose = () => wrapper.onclose?.();
    socket.onmessage = (data) => {
      const message = JSON.parse(String(data)) as { t: string; cmdId?: string };
      if (message.cmdId !== undefined) inFlight.delete(message.cmdId);
      if (message.t === "snapshot") inFlight.clear();
      wrapper.onmessage?.(data);
    };
    return wrapper;
  };
  return { factory, traffic };
}

async function connect(backend: FakeBackend, sessionId: string = ACTIVE): Promise<Traffic> {
  const { factory, traffic } = recording(backend);
  openGame(sessionId, factory);
  await vi.advanceTimersByTimeAsync(backend.latencyMs * 2 + 100);
  return traffic;
}

/** A new game without any order, on the short sample period: nothing in it can pause the clock. */
async function freshGame(backend: FakeBackend): Promise<string> {
  const created = backend.api.createSession({ kind: "preset", presetId: "exemple-printemps", stakeEur: 1000 });
  await vi.advanceTimersByTimeAsync(backend.latencyMs + 10);
  return (await created).sessionId;
}

/** Awaits a request of the sample backend, letting its artificial delay elapse. */
async function settled<T>(request: Promise<T>): Promise<T> {
  const [result] = await Promise.allSettled([request, vi.advanceTimersByTimeAsync(200)]);
  if (result.status === "rejected") throw result.reason;
  return result.value;
}

function dayNow(): number {
  return useGame.getState().view?.day ?? -1;
}

beforeEach(() => {
  vi.useFakeTimers();
  // The development backend reports invalid client messages on the console: a test must never trigger it.
  vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
    throw new Error(`Unexpected console.error: ${args.map(String).join(" ")}`);
  });
});

afterEach(() => {
  resetGameForTests();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("connection", () => {
  it("says hello and shows the snapshot", async () => {
    const traffic = await connect(new FakeBackend("joueur", 20));
    const state = useGame.getState();
    expect(traffic.sent).toEqual([{ t: "hello", sessionId: ACTIVE }]);
    expect(state.synced).toBe(true);
    expect(state.view?.title).toContain("2020");
    expect(state.selectedId).toBe(state.view?.instruments[0]?.id);
  });

  it("flags a game the server does not know and stops reconnecting", async () => {
    const traffic = await connect(new FakeBackend("joueur", 20), "nope");
    expect(useGame.getState().unknown).toBe(true);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(traffic.sent).toHaveLength(1);
  });
});

describe("clock", () => {
  it("advances one day per step and gives every command its own id", async () => {
    const traffic = await connect(new FakeBackend("joueur", 20));
    const start = dayNow();
    stepOneDay();
    await vi.advanceTimersByTimeAsync(100);
    stepOneDay();
    await vi.advanceTimersByTimeAsync(100);
    expect(dayNow()).toBe(start + 2);
    const ids = traffic.sent.filter((message) => message.t === "advance").map((message) => message.cmdId);
    expect(new Set(ids).size).toBe(2);
    expect(useGame.getState().playing).toBe(false);
  });

  it("paces the days by the speed", async () => {
    await connect(new FakeBackend("joueur", 20));
    const start = dayNow();
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(2400);
    pause();
    await vi.advanceTimersByTimeAsync(500);
    // One day at once, then one every 240 ms.
    expect(dayNow() - start).toBeGreaterThanOrEqual(10);
    expect(dayNow() - start).toBeLessThanOrEqual(11);
    const paused = dayNow();
    await vi.advanceTimersByTimeAsync(3000);
    expect(dayNow()).toBe(paused);
  });

  it("never lets commands pile up when the server is slower than the clock", async () => {
    const backend = new FakeBackend("joueur", 20);
    const traffic = await connect(backend);
    const start = dayNow();
    backend.latencyMs = 700;
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(7000);
    pause();
    await vi.advanceTimersByTimeAsync(1500);
    expect(traffic.maxAdvancesInFlight).toBe(1);
    // About one day per 700 ms answer, not one per 240 ms tick of the clock.
    expect(dayNow() - start).toBeGreaterThanOrEqual(9);
    expect(dayNow() - start).toBeLessThanOrEqual(11);
    // A step asked while an advance is in flight is not queued behind it.
    stepOneDay();
    stepOneDay();
    await vi.advanceTimersByTimeAsync(1500);
    expect(traffic.maxAdvancesInFlight).toBe(1);
  });

  it("stops at the end of the game", async () => {
    const backend = new FakeBackend("nouveau", 5);
    await connect(backend, await freshGame(backend));
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(240 * 200);
    const state = useGame.getState();
    expect(state.view?.status).toBe("finished");
    expect(state.playing).toBe(false);
    expect(state.view?.equityByDay).toHaveLength((state.view?.totalDays ?? 0) + 1);
  });

  it("pauses by itself when a stop-loss or a limit order executes", async () => {
    // The seeded game holds a stop-loss on LVMH and a limit buy on Apple, and the sample market falls.
    await connect(new FakeBackend("joueur", 5));
    const fillsBefore = useGame.getState().view?.fills.length ?? 0;
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(240 * 120);
    const state = useGame.getState();
    expect(state.view?.status).toBe("active");
    expect(state.playing).toBe(false);
    expect(state.autoPaused).toBe(true);
    const newFills = state.view?.fills.slice(fillsBefore) ?? [];
    expect(newFills.length).toBeGreaterThan(0);
    expect(newFills.at(-1)?.trigger).not.toBe("market");
    // The pause names the order that executed, and the chart shows the asset it happened on.
    const executed = newFills.filter((fill) => fill.day === state.view?.day && fill.trigger !== "market");
    const first = executed[0];
    if (!first) throw new Error("the clock stopped without an execution");
    const name = state.view?.instruments.find((instrument) => instrument.id === first.instrumentId)?.name ?? "";
    expect(state.pauseReason?.instrumentId).toBe(first.instrumentId);
    expect(state.pauseReason?.text).toContain(name);
    expect(state.pauseReason?.text).toMatch(/ton stop-loss sur .+ s'est déclenché|ton achat à prix limite sur .+ s'est exécuté|ton objectif de gain sur .+ est atteint/);
    expect(state.selectedId).toBe(first.instrumentId);
    // The player starts the clock again: the notice goes away.
    play();
    expect(useGame.getState().autoPaused).toBe(false);
    expect(useGame.getState().pauseReason).toBeNull();
    pause();
  });

  it("leaves the asset on screen alone when it pauses while an order is being typed", async () => {
    await connect(new FakeBackend("joueur", 5));
    // The player is filling the ticket of Bitcoin: nothing waits on it, the stop-loss is on LVMH and the limit buy on Apple.
    selectInstrument("BTCUSDT");
    setTicketDirty(true);
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(240 * 120);
    const state = useGame.getState();
    expect(state.autoPaused).toBe(true);
    // The pause still says where it happened, and the ticket keeps its asset and what was typed in it.
    expect(state.pauseReason?.instrumentId).not.toBe("BTCUSDT");
    expect(state.selectedId).toBe("BTCUSDT");
  });

  it("words the pause from the orders that executed", () => {
    const nameOf = (id: string): string => ({ AAPL: "Apple", BTCUSDT: "Bitcoin", "MC.PA": "LVMH" })[id] ?? id;
    const stop = { side: "sell", trigger: "stop", instrumentId: "AAPL" } as const;
    const target = { side: "sell", trigger: "limit", instrumentId: "BTCUSDT" } as const;
    const buy = { side: "buy", trigger: "limit", instrumentId: "MC.PA" } as const;
    expect(pauseReasonText([stop], nameOf)).toBe("ton stop-loss sur Apple s'est déclenché");
    expect(pauseReasonText([target], nameOf)).toBe("ton objectif de gain sur Bitcoin est atteint");
    expect(pauseReasonText([buy], nameOf)).toBe("ton achat à prix limite sur LVMH s'est exécuté");
    expect(pauseReasonText([stop, target], nameOf)).toBe("ton stop-loss sur Apple s'est déclenché et ton objectif de gain sur Bitcoin est atteint");
    expect(pauseReasonText([stop, target, buy], nameOf)).toBe("3 de tes ordres en attente se sont exécutés (Apple, Bitcoin, LVMH)");
  });
});

describe("settings", () => {
  it("starts a game at the default speed, until the player sets one", async () => {
    setGamePreferences({ defaultSpeed: 5, pauseOnFill: true });
    await connect(new FakeBackend("joueur", 20));
    expect(useGame.getState().speed).toBe(5);
    // The settings change while the game is open: nobody chose a speed for it, so it follows.
    setGamePreferences({ defaultSpeed: 2, pauseOnFill: true });
    expect(useGame.getState().speed).toBe(2);
    // Once the player has set the speed of this game, the default no longer applies to it.
    setSpeed(1);
    setGamePreferences({ defaultSpeed: 5, pauseOnFill: true });
    expect(useGame.getState().speed).toBe(1);
  });

  it("takes the settings when they arrive after the game", async () => {
    await connect(new FakeBackend("joueur", 20));
    expect(useGame.getState().speed).toBe(1);
    setGamePreferences({ defaultSpeed: 2, pauseOnFill: true });
    expect(useGame.getState().speed).toBe(2);
  });

  it("remembers the speed chosen in a game across a reload, and not for another game", async () => {
    const storage = new Map<string, string>();
    vi.stubGlobal("window", { localStorage: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value) } });
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    setSpeed(5);
    pause();

    // A reload: an empty store, the same game. The settings say ×2, the player had said ×5.
    resetGameForTests();
    setGamePreferences({ defaultSpeed: 2, pauseOnFill: true });
    await connect(backend);
    expect(useGame.getState().speed).toBe(5);
    setGamePreferences({ defaultSpeed: 1, pauseOnFill: true });
    expect(useGame.getState().speed).toBe(5);

    // Another game starts at the speed of the settings.
    resetGameForTests();
    setGamePreferences({ defaultSpeed: 2, pauseOnFill: true });
    await connect(backend, SAMPLE_GAME_IDS.finished);
    expect(useGame.getState().speed).toBe(2);

    // What an earlier version stored (a bare number) is ignored.
    storage.set("portfolio-game.speed", "5");
    resetGameForTests();
    await connect(backend);
    expect(useGame.getState().speed).toBe(1);
  });

  it("lets the clock run through an execution when the settings say not to pause", async () => {
    // The same game as "pauses by itself": a stop-loss and a limit buy wait for their price.
    setGamePreferences({ defaultSpeed: 5, pauseOnFill: false });
    await connect(new FakeBackend("joueur", 5));
    const fillsBefore = useGame.getState().view?.fills.length ?? 0;
    play();
    await vi.advanceTimersByTimeAsync(240 * 60);
    const state = useGame.getState();
    const newFills = state.view?.fills.slice(fillsBefore) ?? [];
    expect(newFills.some((fill) => fill.trigger !== "market")).toBe(true);
    expect(state.autoPaused).toBe(false);
    expect(state.playing).toBe(true);
    pause();
  });
});

describe("a game against a bot", () => {
  it("draws the opponent's curve day by day, in step with the player's", async () => {
    await connect(new FakeBackend("joueur", 20));
    const before = useGame.getState().view;
    expect(before?.bot).toEqual({ profile: "balanced" });
    expect(before?.opponentEquityByDay).toHaveLength(before?.equityByDay.length ?? -1);
    stepOneDay();
    await vi.advanceTimersByTimeAsync(100);
    stepOneDay();
    await vi.advanceTimersByTimeAsync(100);
    const after = useGame.getState().view;
    expect(after?.equityByDay).toHaveLength((before?.equityByDay.length ?? 0) + 2);
    expect(after?.opponentEquityByDay).toHaveLength(after?.equityByDay.length ?? -1);
    // Nothing else of the bot reaches the screen.
    expect(after?.cards).toBeNull();
  });

  it("keeps the two curves in step through a reconnection", async () => {
    const backend = new FakeBackend("joueur", 50);
    await connect(backend);
    stepOneDay();
    backend.dropConnections(1000);
    await vi.advanceTimersByTimeAsync(6000);
    const view = useGame.getState().view;
    expect(useGame.getState().synced).toBe(true);
    expect(view?.opponentEquityByDay).toHaveLength(view?.equityByDay.length ?? -1);
  });
});

describe("a demonstration", () => {
  it("stops the clock on each decision of the bot worth reading, and keeps its cards", async () => {
    const backend = new FakeBackend("joueur", 5);
    const demo = SAMPLE_DEMOS[0];
    if (!demo) throw new Error("no demo");
    const created = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "balanced" }));
    await connect(backend, created.sessionId);
    const first = useGame.getState().view;
    expect(first?.kind).toBe("demo");
    const cardsAtStart = first?.cards?.length ?? 0;

    setSpeed(5);
    let stops = 0;
    for (let round = 0; round < 3; round++) {
      play();
      await vi.advanceTimersByTimeAsync(240 * 100);
      const state = useGame.getState();
      if (state.view?.status !== "active") break;
      // The clock stopped by itself, on a day that shows a major card.
      expect(state.playing).toBe(false);
      expect(state.view.cards?.some((card) => card.importance === "major" && card.day === state.view?.day)).toBe(true);
      stops += 1;
    }
    expect(stops).toBeGreaterThanOrEqual(2);
    const state = useGame.getState();
    expect(state.view?.cards?.length).toBeGreaterThan(cardsAtStart);
    // The bot's executions are not told as the player's: no "ton stop-loss", no automatic pause notice.
    expect(state.feed).toEqual([]);
    expect(state.autoPaused).toBe(false);
  });

  it("forgets, when the demonstration ends, the purchases the bot decided and never made", async () => {
    const backend = new FakeBackend("joueur", 5);
    const demo = SAMPLE_DEMOS[0];
    if (!demo) throw new Error("no demo");
    const created = await settled(backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "prudent" }));
    await connect(backend, created.sessionId);
    // Decided on the eve of the first day, to be executed at the first open.
    expect(useGame.getState().view?.cards?.some((card) => card.action === "buy")).toBe(true);
    // The player asks for the summary before that open: the end of the demonstration cancels the orders.
    void finishGame();
    await vi.advanceTimersByTimeAsync(100);
    const view = useGame.getState().view;
    expect(view?.status).toBe("finished");
    expect(view?.fills).toEqual([]);
    expect(view?.account.positions).toEqual([]);
    // The summary counts the cards on screen: none of them may tell a purchase that did not take place.
    expect(view?.cards).toEqual([]);
  });
});

describe("orders", () => {
  it("warns when an objective is set under the purchase price", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    const position = view?.account.positions[0];
    const instrument = view?.instruments.find((candidate) => candidate.id === position?.instrumentId);
    if (!view || !position || !instrument) throw new Error("the sample game needs a position");
    const held = ticketContext(view, instrument);
    expect(held.avgPrice).toBe(position.avgPriceNative);
    const lastClose = held.lastClose ?? 0;
    // The same position, bought 20 % above today's price: it is losing money.
    const context = { ...held, avgPrice: lastClose * 1.2 };
    const price = (factor: number): string => String(Math.round(lastClose * factor * 100) / 100).replace(".", ",");
    const draft = { ...EMPTY_DRAFT, side: "sell" as const, type: "limit" as const, sellAll: true };

    // An objective between today's price and the purchase price: allowed (selling on a rebound is a choice), but said.
    const under = checkTicket({ ...draft, limitPrice: price(1.1) }, context, view);
    expect(under.request?.limitPrice).toBeCloseTo(lastClose * 1.1, 1);
    expect(under.warnings).toHaveLength(1);
    expect(under.warnings[0]).toContain("sous ton prix d'achat moyen");
    expect(under.warnings[0]).toContain("à perte");

    // Above the purchase price it is a gain: nothing to say.
    expect(checkTicket({ ...draft, limitPrice: price(1.3) }, context, view).warnings).toEqual([]);
    // Under today's price the sale is made at the market at once: that is what is said, and only that.
    const passed = checkTicket({ ...draft, limitPrice: price(0.9) }, context, view).warnings;
    expect(passed).toHaveLength(1);
    expect(passed[0]).toContain("sous le dernier cours");
    // A stop-loss under the purchase price is what a stop-loss is for: no such warning.
    const stop = checkTicket({ ...draft, type: "stop" as const, stopPrice: price(0.9) }, context, view);
    expect(stop.warnings.join(" ")).not.toContain("prix d'achat moyen");
  });

  it("places, shows and cancels an order", async () => {
    await connect(new FakeBackend("joueur", 20));
    const before = useGame.getState().view?.account.openOrders.length ?? 0;
    const placed = placeOrder({ instrumentId: "MC.PA", side: "buy", type: "limit", amountEur: 500, limitPrice: 100 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(placed).resolves.toEqual({ ok: true, replayed: false });
    const orders = useGame.getState().view?.account.openOrders ?? [];
    expect(orders).toHaveLength(before + 1);
    const created = orders.at(-1);
    const cancelled = cancelOrder(created?.id ?? "");
    await vi.advanceTimersByTimeAsync(100);
    await expect(cancelled).resolves.toEqual({ ok: true, replayed: false });
    expect(useGame.getState().view?.account.openOrders).toHaveLength(before);
    expect(useGame.getState().cancelling).toEqual([]);
  });

  it("replaces the stop-loss of a position instead of adding a second one, the new one first", async () => {
    const backend = new FakeBackend("joueur", 20);
    const traffic = await connect(backend);
    const view = useGame.getState().view;
    const instrument = view?.instruments.find((candidate) => candidate.id === "MC.PA");
    if (!view || !instrument) throw new Error("no view");
    // The seeded game holds LVMH with a stop-loss on the whole position.
    const context = ticketContext(view, instrument);
    const old = view.account.openOrders.find((order) => order.instrumentId === "MC.PA" && order.type === "stop");
    if (!old || old.stopPrice === undefined) throw new Error("the sample game needs a stop-loss on LVMH");
    expect(old.qty).toBeCloseTo(context.heldQty, 9);
    const level = String(Math.round(old.stopPrice * 1.02 * 100) / 100).replace(".", ",");
    const stopDraft = { ...EMPTY_DRAFT, side: "sell" as const, type: "stop" as const, stopPrice: level };

    // Protecting the whole position again: the ticket says, before anything is sent, which stop it replaces.
    const whole = checkTicket({ ...stopDraft, sellAll: true, qty: "1" }, context, view);
    expect(whole.replaces.map((order) => order.id)).toEqual([old.id]);
    expect(whole.replaceNotice?.replace(/\s/g, " ")).toBe(`Ce stop-loss remplace ton stop-loss actuel à ${old.stopPrice.toFixed(2).replace(".", ",")} €.`);
    // A stop on a part only also takes its place, and the ticket says what the rest loses.
    const half = checkTicket({ ...stopDraft, qty: String(context.heldQty / 2).replace(".", ",") }, context, view);
    expect(half.replaces).toHaveLength(1);
    expect(half.replaceNotice).toContain("Il ne porte que sur");
    expect(half.replaceNotice).toContain("n'aura plus de stop-loss");
    // An objective on the same shares is another protection: it replaces no stop-loss.
    const target = checkTicket({ ...EMPTY_DRAFT, side: "sell", type: "limit", sellAll: true, qty: "1", limitPrice: String(Math.round((context.lastClose ?? 0) * 1.2)) }, context, view);
    expect(target.replaces).toEqual([]);
    expect(target.replaceNotice).toBeNull();
    // Stops on distinct parts of a position are left alone.
    expect(replacedProtections([{ ...old, qty: context.heldQty / 2 }], { ...old, qty: context.heldQty / 2 }, context.heldQty)).toEqual([]);

    if (!whole.request) throw new Error("the ticket should be valid");
    const sentBefore = traffic.sent.length;
    const replaced = placeReplacing(whole.request, whole.replaces.map((order) => order.id));
    await vi.advanceTimersByTimeAsync(200);
    await expect(replaced).resolves.toEqual({ placed: { ok: true, replayed: false }, kept: [] });
    // The new order went first, and the old one was cancelled only after it was confirmed.
    expect(traffic.sent.slice(sentBefore).map((message) => message.t)).toEqual(["place", "cancel"]);
    const stops = (useGame.getState().view?.account.openOrders ?? []).filter((order) => order.instrumentId === "MC.PA" && order.type === "stop");
    expect(stops).toHaveLength(1);
    expect(stops[0]?.id).not.toBe(old.id);
    expect(stops[0]?.stopPrice).toBeCloseTo(old.stopPrice * 1.02, 1);
  });

  it("keeps the old stop-loss when the new one is not placed", async () => {
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    const old = useGame.getState().view?.account.openOrders.find((order) => order.instrumentId === "MC.PA" && order.type === "stop");
    if (!old) throw new Error("the sample game needs a stop-loss on LVMH");
    // Refused by the engine (more than is held): nothing is cancelled.
    const refused = placeReplacing({ instrumentId: "MC.PA", side: "sell", type: "stop", qty: 1_000_000, stopPrice: 100 }, [old.id]);
    await vi.advanceTimersByTimeAsync(200);
    await expect(refused).resolves.toEqual({ placed: { ok: false, reason: "exceeds_position" }, kept: [old.id] });
    // The link is down: nothing is sent, nothing is cancelled.
    backend.dropConnections(3000);
    await expect(placeReplacing({ instrumentId: "MC.PA", side: "sell", type: "stop", qty: 1, stopPrice: 100 }, [old.id])).resolves.toEqual({
      placed: { ok: false, reason: "offline" },
      kept: [old.id],
    });
    await vi.advanceTimersByTimeAsync(6000);
    expect(useGame.getState().view?.account.openOrders.some((order) => order.id === old.id)).toBe(true);
  });

  it("does not report an empty field before the ticket is sent", () => {
    // After an order sent with the Enter key the ticket is empty and the cursor still in the amount:
    // leaving that field must not turn it red.
    expect(fieldErrorShown("", { submitted: false, touched: true })).toBe(false);
    expect(fieldErrorShown("  ", { submitted: false, touched: true })).toBe(false);
    // A field filled and left is checked at once; any field is, after an attempt to send.
    expect(fieldErrorShown("abc", { submitted: false, touched: true })).toBe(true);
    expect(fieldErrorShown("abc", { submitted: false, touched: false })).toBe(false);
    expect(fieldErrorShown("", { submitted: true, touched: false })).toBe(true);
  });

  it("says what the pending buys will take of the cash", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    if (!view) throw new Error("no view");
    // The seeded game holds a pending limit buy of 800 €.
    const outlook = cashOutlook(view);
    expect(outlook.pendingEur).toBe(800);
    expect(outlook.freeEur).toBeCloseTo(view.account.cashEur - 800, 6);
    const hint = cashHint(outlook).replace(/\s/g, " ");
    expect(hint).toContain("Tes achats en attente en prendront environ 800,00 €");
    expect(hint).toContain("pour un nouvel achat");
    // Without a pending buy the line is the plain one; with more pending than cash, it says so.
    expect(cashHint({ cashEur: 5000, pendingEur: 0, freeEur: 5000 }).replace(/\s/g, " ")).toBe("Liquidités disponibles (ton argent non investi) : 5 000,00 €");
    expect(cashHint({ cashEur: 500, pendingEur: 800, freeEur: 0 })).toContain("en prendront déjà la totalité");
  });

  it("hands back the engine's reason when an order is refused", async () => {
    await connect(new FakeBackend("joueur", 20));
    const refused = placeOrder({ instrumentId: "MC.PA", side: "sell", type: "market", qty: 1_000_000 });
    await vi.advanceTimersByTimeAsync(100);
    await expect(refused).resolves.toEqual({ ok: false, reason: "exceeds_position" });
    expect(useGame.getState().placing).toBe(false);
  });

  it("refuses on the client what the server would refuse, with a sentence for the player", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    if (!view) throw new Error("no view");
    const instrument = view.instruments[0];
    if (!instrument) throw new Error("no instrument");
    const context = ticketContext(view, instrument);
    const lastClose = context.lastClose ?? 0;

    const tooHigh = checkTicket({ ...EMPTY_DRAFT, amount: "500", stopLoss: String(lastClose * 2) }, context, view);
    expect(tooHigh.request).toBeNull();
    expect(tooHigh.errors.stopLoss).toContain("sous le dernier cours");

    const tooMuch = checkTicket({ ...EMPTY_DRAFT, side: "sell", qty: "100000" }, context, view);
    expect(tooMuch.errors.qty).toContain("Tu ne détiens que");

    const fine = checkTicket({ ...EMPTY_DRAFT, amount: "500,50" }, context, view);
    expect(fine.request).toEqual({ instrumentId: instrument.id, side: "buy", type: "market", amountEur: 500.5 });
    expect(fine.estimate?.totalEur).toBe(500.5);
    expect(fine.estimate?.feeEur).toBeCloseTo(500.5 - 500.5 / (1 + view.feeRate), 10);

    const everything = checkTicket({ ...EMPTY_DRAFT, side: "sell", sellAll: true, qty: "7,9" }, context, view);
    expect(everything.request?.qty).toBe(context.heldQty);
  });

  it("follows the engine on small purchases and on the protections of a limit buy", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    const instrument = view?.instruments[0];
    if (!view || !instrument) throw new Error("no view");
    const context = ticketContext(view, instrument);
    const lastClose = context.lastClose ?? 0;
    const limit = Math.round(lastClose * 0.9 * 100) / 100;
    const between = String(Math.round(lastClose * 0.95 * 100) / 100).replace(".", ",");
    const limitDraft = { ...EMPTY_DRAFT, type: "limit" as const, amount: "500", limitPrice: String(limit).replace(".", ",") };

    // A purchase under one euro is refused, by amount or by quantity.
    expect(checkTicket({ ...EMPTY_DRAFT, amount: "0,5" }, context, view).errors.amount).toContain("au moins");
    expect(checkTicket({ ...EMPTY_DRAFT, sizing: "qty", qty: "0,000001" }, context, view).errors.qty).toContain("au moins");

    // A limit buy under the market may take its gain between its limit and the last close...
    const withTarget = checkTicket({ ...limitDraft, takeProfit: between }, context, view);
    expect(withTarget.errors).toEqual({});
    expect(withTarget.formError).toBeNull();
    expect(withTarget.request?.takeProfit).toBeCloseTo(lastClose * 0.95, 1);

    // ...but its stop-loss must be under the limit, and a take-profit under the limit is refused.
    expect(checkTicket({ ...limitDraft, stopLoss: between }, context, view).errors.stopLoss).toContain("ton prix limite");
    const low = String(Math.round(lastClose * 0.8 * 100) / 100).replace(".", ",");
    expect(checkTicket({ ...limitDraft, takeProfit: low }, context, view).errors.takeProfit).toContain("de ton prix limite");
  });
});

describe("what a beginner reads", () => {
  const apple: InstrumentView = { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" };
  const sell: Fill = {
    orderId: "o9",
    instrumentId: "AAPL",
    side: "sell",
    day: 300,
    qty: 10,
    price: 74.32,
    fx: 0.9,
    feeEur: 0.66888,
    cashDeltaEur: 668.88 - 0.66888,
    realizedPnlEur: -31.12,
    trigger: "stop",
  };

  it("computes the result of a sale as received minus paid, fees included", () => {
    const result = saleResult(sell);
    // Sold 668,88 € of shares that had cost 700,00 €; the fee rate is 0,1 % on both sides.
    expect(result?.paidEur).toBeCloseTo(700 * 1.001, 6);
    expect(result?.resultEur).toBeCloseTo(668.88 - 0.66888 - 700.7, 6);
  });

  it("says why a stop-loss sold under its threshold", () => {
    const order: Order = { id: "o9", instrumentId: "AAPL", side: "sell", type: "stop", qty: 10, stopPrice: 76, createdDay: 290, status: "open" };
    const sentence = fillSentence(sell, apple, order);
    expect(sentence).toContain("sous ton seuil de 76,00 $");
    expect(sentence).toContain("car le cours a ouvert plus bas");
    // The result is the one after every fee, and the sentence says which fees.
    expect(sentence).toMatch(/Résultat : perte de 32,49\s€, frais d'achat et de vente compris\./);
    // At the threshold itself there is nothing to explain.
    expect(fillSentence({ ...sell, price: 76 }, apple, order)).not.toContain("sous ton seuil");
  });

  it("says that a buy was reduced for lack of cash", () => {
    const buy: Fill = { orderId: "o3", instrumentId: "AAPL", side: "buy", day: 300, qty: 4, price: 78, fx: 1, feeEur: 0.312, cashDeltaEur: -312.4, trigger: "market" };
    const order: Order = { id: "o3", instrumentId: "AAPL", side: "buy", type: "market", amountEur: 500, createdDay: 299, status: "open" };
    const sentence = fillSentence(buy, apple, order);
    expect(sentence).toContain("Achat réduit, faute de liquidités");
    expect(sentence).toContain("500,00 €");
    expect(sentence).toContain("312,40 €");
    expect(fillSentence({ ...buy, cashDeltaEur: -500 }, apple, order)).toContain("Achat exécuté");
  });

  it("counts shares as shares and a cryptocurrency in its own name", () => {
    expect(unitsLabel(1.673, apple)).toBe("1,673 action");
    expect(unitsLabel(2, apple)).toBe("2 actions");
    expect(unitsLabel(0.07, { name: "Bitcoin", assetClass: "crypto" })).toBe("0,07 Bitcoin");
    expect(orderKindLabel({ side: "sell", type: "limit" })).toBe("Objectif de gain");
  });

  it("estimates a stop-loss above the market at the last price, and warns", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    const instrument = view?.instruments[0];
    if (!view || !instrument) throw new Error("no view");
    const context = ticketContext(view, instrument);
    const lastClose = context.lastClose ?? 0;
    const above = String(Math.round(lastClose * 1.1 * 100) / 100).replace(".", ",");
    const check = checkTicket({ ...EMPTY_DRAFT, side: "sell", type: "stop", sellAll: true, qty: "1", stopPrice: above }, context, view);
    expect(check.request?.stopPrice).toBeGreaterThan(lastClose);
    expect(check.estimate?.basis).toBe("last_close");
    expect(check.estimate?.price).toBe(lastClose);
    expect(check.warnings.join(" ")).toContain("pas à ton seuil");
  });

  it("warns when the pending buys and this one exceed the cash", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    const instrument = view?.instruments[0];
    if (!view || !instrument) throw new Error("no view");
    // The seeded game holds 4 300 € of cash and a pending limit buy of 800 €.
    const context = ticketContext(view, instrument);
    expect(checkTicket({ ...EMPTY_DRAFT, amount: "1000" }, context, view).warnings).toEqual([]);
    const warnings = checkTicket({ ...EMPTY_DRAFT, amount: "4000" }, context, view).warnings.join(" ");
    expect(warnings).toContain("achats déjà en attente");
    expect(warnings).toContain("800,00 €");
  });

  it("goes back to buying when the player opens an asset they do not hold", async () => {
    const backend = new FakeBackend("nouveau", 20);
    await connect(backend, await freshGame(backend));
    startProtecting("MC.PA");
    expect(useGame.getState().ticketType).toBe("stop");
    selectInstrument("AAPL");
    expect(useGame.getState().ticketSide).toBe("buy");
    expect(useGame.getState().ticketType).toBe("market");
  });

  it("rebuilds what just happened from the snapshot after a reload", async () => {
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    const placed = placeOrder({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 300 });
    await vi.advanceTimersByTimeAsync(100);
    await placed;
    stepOneDay();
    await vi.advanceTimersByTimeAsync(100);
    expect(useGame.getState().feed[0]?.text).toContain("Achat exécuté");
    // A reload: a new page, an empty store, the same game.
    resetGameForTests();
    await connect(backend);
    const feed = useGame.getState().feed;
    expect(feed).toHaveLength(1);
    expect(feed[0]?.text).toContain("Bitcoin");
  });
});

describe("reconnection", () => {
  it("sends an unanswered command again under the same id, and the day moves exactly once", async () => {
    const backend = new FakeBackend("joueur", 50);
    const traffic = await connect(backend);
    const start = dayNow();

    stepOneDay();
    // The server has applied the command; the link drops before its answer leaves.
    backend.dropConnections(1000);
    expect(useGame.getState().synced).toBe(false);
    expect(useGame.getState().advancing).toBe(true);

    await vi.advanceTimersByTimeAsync(6000);
    const state = useGame.getState();
    expect(state.synced).toBe(true);
    expect(state.advancing).toBe(false);
    expect(dayNow()).toBe(start + 1);

    const advances = traffic.sent.filter((message) => message.t === "advance");
    expect(advances.length).toBe(2);
    expect(advances[0]?.cmdId).toBe(advances[1]?.cmdId);
    expect(traffic.sent.filter((message) => message.t === "hello").length).toBeGreaterThanOrEqual(2);
  });

  it("resumes the clock after a drop", async () => {
    const backend = new FakeBackend("nouveau", 20);
    await connect(backend, await freshGame(backend));
    setSpeed(5);
    play();
    await vi.advanceTimersByTimeAsync(1000);
    backend.dropConnections(800);
    const dropped = dayNow();
    await vi.advanceTimersByTimeAsync(5000);
    expect(useGame.getState().playing).toBe(true);
    expect(dayNow()).toBeGreaterThan(dropped + 5);
    pause();
  });

  it("tells the caller when the link is down instead of queueing an order", async () => {
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    backend.dropConnections(3000);
    await expect(placeOrder({ instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 100 })).resolves.toEqual({
      ok: false,
      reason: "offline",
    });
  });
});

describe("end of a game", () => {
  it("finishes on demand and leaves the view finished", async () => {
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    const finished = finishGame();
    await vi.advanceTimersByTimeAsync(100);
    await expect(finished).resolves.toEqual({ ok: true, replayed: false });
    expect(useGame.getState().view?.status).toBe("finished");
    const wallet = await Promise.all([backend.api.getWallet(), vi.advanceTimersByTimeAsync(50)]).then(([value]) => value);
    expect(wallet.canTopUp).toBe(true);
    expect(wallet.committedEur).toBe(0);
  });
});

describe("stopping and erasing a game", () => {
  it("gives the whole stake back, forgets the game and lets go of its connection", async () => {
    const backend = new FakeBackend("joueur", 20);
    const traffic = await connect(backend);
    const before = await settled(backend.api.getWallet());
    expect(before.committedEur).toBe(10_000);
    play();

    const outcome = await settled(discardGame(backend.api, ACTIVE));
    if (!outcome.ok) throw new Error("the game was not erased");
    expect(outcome.refundedEur).toBe(10_000);
    expect(outcome.wallet.balanceEur).toBeCloseTo(before.balanceEur + 10_000, 6);
    expect(outcome.wallet.committedEur).toBe(0);
    expect(outcome.wallet.canTopUp).toBe(true);
    expect(outcome.wallet.entries[0]).toMatchObject({ kind: "refund", amountEur: 10_000 });

    // Nothing of the game is left on screen, and the client stops talking to it.
    const state = useGame.getState();
    expect(state.view).toBeNull();
    expect(state.sessionId).toBeNull();
    expect(state.playing).toBe(false);
    const sent = traffic.sent.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(traffic.sent).toHaveLength(sent);
    expect(useGame.getState().unknown).toBe(false);

    const sessions = await settled(backend.api.getSessions());
    expect(sessions.sessions.some((game) => game.sessionId === ACTIVE)).toBe(false);
    expect(sessions.sessions.every((game) => game.status === "finished")).toBe(true);
  });

  it("reports the refusal and keeps the game when the server says no", async () => {
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    const outcome = await settled(discardGame(backend.api, "partie-terminee"));
    expect(outcome.ok).toBe(false);
    if (!outcome.ok) expect(hasCode(outcome.error, "session_not_active")).toBe(true);
    expect(useGame.getState().view?.sessionId).toBe(ACTIVE);
    expect(useGame.getState().synced).toBe(true);
  });

  it("starts the three kinds of game the server offers", async () => {
    const backend = new FakeBackend("nouveau", 5);
    const quick = await settled(backend.api.createSession({ kind: "quick", stakeEur: 500 }));
    let games = (await settled(backend.api.getSessions())).sessions;
    expect(games[0]).toMatchObject({ sessionId: quick.sessionId, kind: "quick", presetId: null, status: "active" });
    expect(games[0]?.instruments).toHaveLength(3);
    await expect(settled(backend.api.createSession({ kind: "quick", stakeEur: 500 }))).rejects.toMatchObject({ code: "session_already_active" });
    await settled(backend.api.discardSession(quick.sessionId));
    const preset = await settled(backend.api.createSession({ kind: "preset", presetId: "exemple-printemps", stakeEur: 500 }));
    games = (await settled(backend.api.getSessions())).sessions;
    expect(games.find((game) => game.sessionId === preset.sessionId)).toMatchObject({ kind: "preset", presetId: "exemple-printemps", start: "2020-04-01" });
  });

  it("starts a custom game and refuses an asset that is not playable yet", async () => {
    const backend = new FakeBackend("nouveau", 5);
    let games = (await settled(backend.api.getSessions())).sessions;
    const universe = await settled(backend.api.getUniverse());
    const late = universe.instruments.find((instrument) => instrument.playableFrom > universe.earliestStart);
    if (!late) throw new Error("the sample universe needs a late asset");
    await expect(
      settled(backend.api.createSession({ kind: "custom", start: universe.earliestStart, months: 3, instrumentIds: [late.id], stakeEur: 500 })),
    ).rejects.toMatchObject({ code: "instrument_unavailable" });
    const custom = await settled(
      backend.api.createSession({ kind: "custom", start: "2019-06-03", months: 3, instrumentIds: ["MC.PA", "AAPL"], stakeEur: 500 }),
    );
    games = (await settled(backend.api.getSessions())).sessions;
    expect(games.find((game) => game.sessionId === custom.sessionId)).toMatchObject({ kind: "custom", start: "2019-06-03", end: "2019-09-02" });
  });

  it("never shows the game as missing while the player's own erasure is on its way", async () => {
    // The server tells the socket that the game is gone before it answers the request.
    const backend = new FakeBackend("joueur", 20);
    await connect(backend);
    let shownMissing = false;
    const stop = useGame.subscribe((state) => {
      if (state.unknown) shownMissing = true;
    });
    const outcome = await settled(discardGame(backend.api, ACTIVE));
    stop();
    expect(outcome.ok).toBe(true);
    expect(shownMissing).toBe(false);
  });

  it("says the game is missing when it was erased from somewhere else", async () => {
    const backend = new FakeBackend("joueur", 20);
    const traffic = await connect(backend);
    play();
    // Another tab erases the game: this one only hears of it on its socket.
    await settled(backend.api.discardSession(ACTIVE));
    const state = useGame.getState();
    expect(state.unknown).toBe(true);
    expect(state.playing).toBe(false);
    const sent = traffic.sent.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(traffic.sent).toHaveLength(sent);
  });
});

describe("ticks", () => {
  it("refuses a tick that does not start where the view stands", async () => {
    await connect(new FakeBackend("joueur", 20));
    const view = useGame.getState().view;
    if (!view) throw new Error("no view");
    const bars: Record<string, null[]> = {};
    for (const instrument of view.instruments) bars[instrument.id] = [null];
    const tick = {
      t: "tick" as const,
      cmdId: "x".repeat(8),
      status: "active" as const,
      day: view.day + 2,
      newDays: ["2099-01-01"],
      newBars: bars,
      newFxUsd: [1],
      newEquity: [1],
      newOpponentEquity: [2],
      newCards: null,
      pause: false,
      newFills: [],
      account: view.account,
      events: [],
    };
    expect(applyTick(view, tick)).toBeNull();
    const next = applyTick(view, { ...tick, day: view.day + 1 });
    expect(next?.days).toHaveLength(view.days.length + 1);
    expect(next?.day).toBe(view.day + 1);
    // The opponent's curve grows with the player's, point for point.
    expect(next?.opponentEquityByDay).toHaveLength(view.equityByDay.length + 1);
    expect(next?.opponentEquityByDay?.at(-1)).toBe(2);
    // A tick that would leave the two curves out of step is refused: a snapshot is asked for instead.
    expect(applyTick(view, { ...tick, day: view.day + 1, newOpponentEquity: null })).toBeNull();
    expect(applyTick(view, { ...tick, day: view.day + 1, newOpponentEquity: [2, 3] })).toBeNull();
  });
});
