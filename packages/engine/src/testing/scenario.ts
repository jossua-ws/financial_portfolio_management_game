/**
 * Test helpers: hand-written scenarios, a seeded generator for random ones, and small event readers.
 * Not exported from the package index.
 */
import { lastCloseAtOrBefore } from "../calendar.ts";
import { applyCommand, createSession } from "../session.ts";
import type {
  Bar,
  CancelReason,
  Command,
  Currency,
  Fill,
  Instrument,
  Order,
  OrderRequest,
  RejectReason,
  Scenario,
  SessionEvent,
  SessionState,
} from "../types.ts";

/** A bar, a flat price (o = h = l = c), an [o, h, l, c] tuple, or null for a closed market. */
export type BarInput = Bar | number | [number, number, number, number] | null;

export function bar(o: number, h: number, l: number, c: number): Bar {
  return { o, h, l, c };
}

export function toBar(input: BarInput): Bar | null {
  if (input === null) return null;
  if (typeof input === "number") return bar(input, input, input, input);
  if ("o" in input) return input;
  const [o, h, l, c] = input;
  return bar(o, h, l, c);
}

/** `count` consecutive ISO dates. Pure date arithmetic, no clock. */
export function isoDays(count: number, start = "2021-01-04"): string[] {
  const base = Date.parse(`${start}T00:00:00Z`);
  return Array.from({ length: count }, (_, index) => new Date(base + index * 86_400_000).toISOString().slice(0, 10));
}

export interface ScenarioInput {
  /** One series per instrument; all series must have the same length. */
  bars: Record<string, BarInput[]>;
  /** Quote currency per instrument; EUR when omitted. */
  quoteCcy?: Record<string, Currency>;
  /** EUR per USD: one value for every day, or one per day. Defaults to 1. */
  fx?: number | number[];
  /** Defaults to 1: day 0 is warm-up history, the game starts on day 1. */
  startIndex?: number;
  /** Defaults to 0 so that fill tables read without fee noise. */
  feeRate?: number;
  /** Defaults to 10 000. */
  startingCashEur?: number;
}

export function makeScenario(input: ScenarioInput): Scenario {
  const ids = Object.keys(input.bars);
  const length = input.bars[ids[0] ?? ""]?.length ?? 0;
  const bars: Scenario["bars"] = {};
  for (const id of ids) {
    const series = (input.bars[id] ?? []).map(toBar);
    if (series.length !== length) throw new Error(`Series ${id} has ${series.length} bars, expected ${length}`);
    bars[id] = series;
  }
  const fxInput = input.fx ?? 1;
  const usd = typeof fxInput === "number" ? Array.from({ length }, () => fxInput) : [...fxInput];
  if (usd.length !== length) throw new Error(`FX series has ${usd.length} fixings, expected ${length}`);
  const instruments: Instrument[] = ids.map((id) => {
    const quoteCcy = input.quoteCcy?.[id] ?? "EUR";
    return { id, name: `Instrument ${id}`, assetClass: quoteCcy === "USD" ? "stock_us" : "stock_fr", quoteCcy };
  });
  return {
    id: "test",
    instruments,
    days: isoDays(length),
    startIndex: input.startIndex ?? 1,
    bars,
    fx: { USD: usd },
    feeRate: input.feeRate ?? 0,
    startingCashEur: input.startingCashEur ?? 10_000,
  };
}

/* ----------------------------------------------------------------------------------------------- commands */

export function place(order: OrderRequest): Command {
  return { type: "place", order };
}

export function advance(days = 1): Command {
  return { type: "advance", days };
}

export function cancel(orderId: string): Command {
  return { type: "cancel", orderId };
}

export const FINISH: Command = { type: "finish" };

export interface Playthrough {
  state: SessionState;
  /** Every event emitted, in order. */
  events: SessionEvent[];
}

/** Applies the commands in order, from a fresh session unless `from` is given. */
export function play(scenario: Scenario, commands: readonly Command[], from?: SessionState): Playthrough {
  let state = from ?? createSession(scenario);
  const events: SessionEvent[] = [];
  for (const command of commands) {
    const result = applyCommand(scenario, state, command);
    state = result.state;
    events.push(...result.events);
  }
  return { state, events };
}

/* ------------------------------------------------------------------------------------------- event readers */

export function fillsOf(events: readonly SessionEvent[]): Fill[] {
  return events.flatMap((event) => (event.type === "fill" ? [event.fill] : []));
}

export function placedOf(events: readonly SessionEvent[]): Order[] {
  return events.flatMap((event) => (event.type === "order_placed" ? [event.order] : []));
}

export function rejectionsOf(events: readonly SessionEvent[]): RejectReason[] {
  return events.flatMap((event) => (event.type === "order_rejected" ? [event.reason] : []));
}

export function cancellationsOf(events: readonly SessionEvent[]): Array<{ orderId: string; reason: CancelReason }> {
  return events.flatMap((event) =>
    event.type === "order_cancelled" ? [{ orderId: event.orderId, reason: event.reason }] : [],
  );
}

/* -------------------------------------------------------------------------------------- seeded randomness */

/** A pseudo-random generator returning numbers in [0, 1). */
export type Rng = () => number;

/** mulberry32: small, fast, fully determined by its 32-bit seed. */
export function createRng(seed: number): Rng {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function randomInt(rng: Rng, maxExclusive: number): number {
  return Math.floor(rng() * maxExclusive);
}

export function pick<T>(rng: Rng, items: readonly [T, ...T[]]): T {
  return items[randomInt(rng, items.length)] ?? items[0];
}

/**
 * A random scenario: 1 to 4 instruments in EUR or USD, random walks with opening gaps,
 * closed-market days, a moving EUR/USD fixing, and sometimes no warm-up history at all.
 */
export function randomScenario(rng: Rng): Scenario {
  const dayCount = 20 + randomInt(rng, 45);
  const instrumentCount = 1 + randomInt(rng, 4);
  const instruments: Instrument[] = [];
  const bars: Scenario["bars"] = {};

  for (let index = 0; index < instrumentCount; index++) {
    const id = `I${index}`;
    const quoteCcy: Currency = rng() < 0.5 ? "USD" : "EUR";
    instruments.push({ id, name: `Instrument ${index}`, assetClass: quoteCcy === "USD" ? "stock_us" : "stock_fr", quoteCcy });
    const closedShare = pick(rng, [0, 0.1, 0.3]);
    const series: (Bar | null)[] = [];
    let previousClose = 2 + rng() * 400;
    for (let day = 0; day < dayCount; day++) {
      if (rng() < closedShare) {
        series.push(null);
        continue;
      }
      const o = previousClose * (1 + (rng() - 0.5) * 0.12);
      const c = o * (1 + (rng() - 0.5) * 0.12);
      const h = Math.max(o, c) * (1 + rng() * 0.04);
      const l = Math.min(o, c) * (1 - rng() * 0.04);
      series.push(bar(o, h, l, c));
      previousClose = c;
    }
    bars[id] = series;
  }

  const usd: number[] = [];
  let fixing = 0.7 + rng() * 0.4;
  for (let day = 0; day < dayCount; day++) {
    // Two days out of seven the fixing is carried forward, like a weekend.
    if (day % 7 < 5) fixing *= 1 + (rng() - 0.5) * 0.03;
    usd.push(fixing);
  }

  return {
    id: "random",
    instruments,
    days: isoDays(dayCount),
    startIndex: randomInt(rng, 6),
    bars,
    fx: { USD: usd },
    feeRate: pick(rng, [0, 0.001, 0.0025, 0.01]),
    startingCashEur: pick(rng, [150, 1_000, 10_000, 123_456.78]),
  };
}

/** A random order request, mostly sensible, sometimes deliberately invalid or out of reach. */
export function randomOrderRequest(rng: Rng, scenario: Scenario, state: SessionState): OrderRequest {
  const instrument = pick(rng, scenario.instruments as [Instrument, ...Instrument[]]);
  const instrumentId = rng() < 0.03 ? "UNKNOWN" : instrument.id;
  const reference = lastCloseAtOrBefore(scenario, instrument.id, state.day) ?? 100;
  const held = state.account.positions[instrument.id];
  const side = held && rng() < 0.5 ? "sell" : rng() < 0.92 ? "buy" : "sell";

  if (side === "sell") {
    const type = pick(rng, ["market", "limit", "stop"] as const);
    const heldQty = held?.qty ?? 1;
    const request: OrderRequest = {
      instrumentId,
      side,
      type,
      qty: rng() < 0.4 ? heldQty : heldQty * rng() * 1.05,
    };
    if (type === "limit") request.limitPrice = reference * (0.95 + rng() * 0.15);
    if (type === "stop") request.stopPrice = reference * (0.85 + rng() * 0.2);
    if (rng() < 0.03) request.amountEur = 100;
    return request;
  }

  const type = rng() < 0.05 ? "stop" : pick(rng, ["market", "limit"] as const);
  const request: OrderRequest = { instrumentId, side, type };
  // Even without cash an order is attempted: it must then be cancelled at fill time, not rejected here.
  const budget = Math.max(state.account.cashEur, 40) * (0.02 + rng() * 1.2);
  if (rng() < 0.6) request.amountEur = budget;
  else request.qty = budget / (reference * 0.9);
  if (type === "limit") request.limitPrice = reference * (0.9 + rng() * 0.15);
  if (type === "stop") request.stopPrice = reference * 0.9;
  if (rng() < 0.45) {
    const floor = type === "limit" ? Math.min(reference, request.limitPrice ?? reference) : reference;
    if (rng() < 0.8) request.stopLoss = floor * (0.86 + rng() * 0.15);
    if (rng() < 0.8) request.takeProfit = reference * (0.99 + rng() * 0.15);
  }
  if (rng() < 0.03) request.qty = pick(rng, [0, -1, Number.NaN, Number.POSITIVE_INFINITY]);
  return request;
}

/** A random command chosen from the current state: mostly orders and day advances, some cancellations. */
export function randomCommand(rng: Rng, scenario: Scenario, state: SessionState): Command {
  const roll = rng();
  if (roll < 0.56) return place(randomOrderRequest(rng, scenario, state));
  if (roll < 0.66) {
    const open = state.account.orders.filter((order) => order.status === "open");
    const target = open[randomInt(rng, open.length)];
    return cancel(target && rng() < 0.9 ? target.id : "o0");
  }
  if (roll < 0.995) return advance(1 + randomInt(rng, 2));
  return FINISH;
}

/* ------------------------------------------------------------------------------------------------- freezing */

/** Freezes a value and everything reachable from it. Any later write throws in strict mode. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  Object.freeze(value);
  for (const key of Object.keys(value)) {
    deepFreeze((value as Record<string, unknown>)[key]);
  }
  return value;
}
