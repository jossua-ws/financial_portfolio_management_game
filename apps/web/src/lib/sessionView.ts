/**
 * Pure helpers over the SessionView the server sends: merging a tick, and reading prices out of it.
 */
import type { Bar, Currency, DecisionCard, Scenario } from "@portfolio-game/engine";
import type { AccountView, InstrumentView, ServerMessage, SessionView } from "@portfolio-game/protocol";

export type TickMessage = Extract<ServerMessage, { t: "tick" }>;

/**
 * The cards of a demonstration that has just ended, without the purchases and the sales that never
 * took place. The end of a game cancels the orders still waiting for their next bar: the bot
 * "bought" an asset it never held, or "sold" one it still holds. The server leaves those decisions
 * out of the picture of a finished demonstration (the engine's `settledCards`); a tick only adds
 * cards, so the same rule is applied here to the tick that ends the demonstration, from the orders it
 * says were cancelled. Everything else is kept: a stop that was moved was moved, an outcome is a fill.
 */
function settledOnFinish(cards: DecisionCard[], tick: TickMessage): DecisionCard[] {
  const cancelled = new Set<string>();
  for (const event of tick.events) if (event.type === "order_cancelled") cancelled.add(event.orderId);
  for (const order of tick.account.closedOrders) if (order.status === "cancelled") cancelled.add(order.id);
  return cards.filter((card) => {
    if (card.kind !== "decision" || (card.action !== "buy" && card.action !== "sell")) return true;
    return card.orderIds.length === 0 || !card.orderIds.every((orderId) => cancelled.has(orderId));
  });
}

/**
 * Applies a tick to the view: what became visible is appended.
 *
 * `tick.day` is an absolute index into `days`. A tick must start exactly where the view stands;
 * when it does not (the game was moved from another tab), null is returned and the caller asks for
 * a fresh snapshot instead of guessing.
 */
export function applyTick(view: SessionView, tick: TickMessage): SessionView | null {
  const added = tick.newDays.length;
  if (tick.day - added !== view.day) return null;
  if (tick.newFxUsd.length !== added || tick.newEquity.length !== added) return null;
  // The opponent's curve is aligned on the player's: a tick that breaks that is not applied.
  const hasOpponent = view.opponentEquityByDay !== null;
  if (hasOpponent !== (tick.newOpponentEquity !== null) || (tick.newOpponentEquity !== null && tick.newOpponentEquity.length !== added)) return null;

  const bars: Record<string, (Bar | null)[]> = {};
  for (const instrument of view.instruments) {
    const series = tick.newBars[instrument.id];
    if (!series || series.length !== added) return null;
    bars[instrument.id] = [...(view.bars[instrument.id] ?? []), ...series];
  }

  // A demonstration only: the cards that appeared on the new days.
  const cards = view.cards !== null ? [...view.cards, ...(tick.newCards ?? [])] : null;

  return {
    ...view,
    status: tick.status,
    day: tick.day,
    days: [...view.days, ...tick.newDays],
    bars,
    fxUsd: [...view.fxUsd, ...tick.newFxUsd],
    equityByDay: [...view.equityByDay, ...tick.newEquity],
    opponentEquityByDay: view.opponentEquityByDay !== null && tick.newOpponentEquity !== null ? [...view.opponentEquityByDay, ...tick.newOpponentEquity] : null,
    cards: cards !== null && tick.status === "finished" ? settledOnFinish(cards, tick) : cards,
    fills: [...view.fills, ...tick.newFills],
    account: tick.account,
  };
}

export function withAccount(view: SessionView, account: AccountView): SessionView {
  return { ...view, account };
}

/* ------------------------------------------------------------------------------------------- reading */

/**
 * What the view shows of the game, shaped as the engine's own scenario: the days reached so far and
 * nothing after them. The engine's rules then run on the client exactly as they do on the server
 * (the validation of an order, buy-and-hold over the days played).
 */
export function visibleScenario(view: SessionView): Scenario {
  return {
    id: view.sessionId,
    instruments: view.instruments,
    days: view.days,
    startIndex: view.startIndex,
    bars: view.bars,
    fx: { USD: view.fxUsd },
    feeRate: view.feeRate,
    startingCashEur: view.stakeEur,
  };
}

export function instrumentOf(view: SessionView, instrumentId: string): InstrumentView | undefined {
  return view.instruments.find((instrument) => instrument.id === instrumentId);
}

export function currencyOf(view: SessionView, instrumentId: string): Currency {
  return instrumentOf(view, instrumentId)?.quoteCcy ?? "EUR";
}

/** Number of playable days played so far: 0 before the first advance. */
export function daysPlayed(view: SessionView): number {
  return Math.max(0, view.day - view.startIndex + 1);
}

/** "Jour N" of a day index: 1 for the first playable day, 0 or less for the warm-up history. */
export function gameDayNumber(view: Pick<SessionView, "startIndex">, dayIndex: number): number {
  return dayIndex - view.startIndex + 1;
}

export interface Quote {
  /** Last close at or before the current day. */
  price: number;
  /** Day index of that close. */
  barDay: number;
  /** Change of that close against the previous close, in percent; null when there is no earlier bar. */
  changePct: number | null;
  /** False when the market has no bar on the current day: the price is then carried over. */
  openToday: boolean;
}

/** The latest quote of an instrument, or null when it has not traded yet. */
export function quoteOf(view: SessionView, instrumentId: string): Quote | null {
  const series = view.bars[instrumentId];
  if (!series) return null;
  let barDay = -1;
  for (let index = Math.min(view.day, series.length - 1); index >= 0; index--) {
    if (series[index]) {
      barDay = index;
      break;
    }
  }
  const bar = barDay >= 0 ? series[barDay] : null;
  if (!bar) return null;
  let previous: Bar | null = null;
  for (let index = barDay - 1; index >= 0; index--) {
    const candidate = series[index];
    if (candidate) {
      previous = candidate;
      break;
    }
  }
  return {
    price: bar.c,
    barDay,
    changePct: previous ? (bar.c / previous.c - 1) * 100 : null,
    openToday: barDay === view.day,
  };
}

/** EUR per 1 unit of the currency on the current day. */
export function fxToday(view: SessionView, currency: Currency): number {
  if (currency === "EUR") return 1;
  return view.fxUsd[view.day] ?? view.fxUsd.at(-1) ?? 1;
}
