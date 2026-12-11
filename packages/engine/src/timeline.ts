/**
 * What an account held day by day, rebuilt from its fills. A SessionState only keeps the daily
 * equity; the detectors and the calibration also need the positions behind it.
 */
import { lastCloseAtOrBefore } from "./calendar.ts";
import { fxRate } from "./fx.ts";
import type { Fill, Scenario, SessionState } from "./types.ts";

/** One position, from its first buy to the sale that closed it (or to the last fill while it is still held). */
export interface PositionEpisode {
  instrumentId: string;
  /** Day index of its first buy. */
  startDay: number;
  /** Day index of the sale that closed it; null while any of it is still held. */
  endDay: number | null;
  /** Its fills, in order: the buys that built it and the sales that reduced it. */
  fills: Fill[];
}

/**
 * The positions an account went through, rebuilt from its fills (in the order the books recorded
 * them): an instrument sold out and bought again later makes two. Listed by first buy.
 */
export function positionEpisodes(fills: readonly Fill[]): PositionEpisode[] {
  const episodes: PositionEpisode[] = [];
  const open = new Map<string, { episode: PositionEpisode; qty: number }>();
  for (const fill of fills) {
    let current = open.get(fill.instrumentId);
    if (!current) {
      // Long only: a position always starts with a buy.
      if (fill.side !== "buy") continue;
      current = { episode: { instrumentId: fill.instrumentId, startDay: fill.day, endDay: null, fills: [] }, qty: 0 };
      open.set(fill.instrumentId, current);
      episodes.push(current.episode);
    }
    current.episode.fills.push(fill);
    // The same additions and subtractions as the books: a closed position is exactly 0.
    current.qty = fill.side === "buy" ? current.qty + fill.qty : current.qty - fill.qty;
    if (!(current.qty > 0)) {
      current.episode.endDay = fill.day;
      open.delete(fill.instrumentId);
    }
  }
  return episodes;
}

export interface TimelinePosition {
  instrumentId: string;
  qty: number;
  /** At the last known close and the FX fixing of the day. */
  valueEur: number;
}

export interface TimelinePoint {
  day: number;
  /** Equity at the close of the day, as recorded by the session. */
  equityEur: number;
  /** Sum of the positions' values. */
  investedEur: number;
  /** Positions held at the close of the day, in the scenario's instrument order. */
  positions: TimelinePosition[];
}

/**
 * One point per day reached by the game, from the last warm-up day (nothing held yet) to `state.day`.
 * Reads nothing after `state.day`.
 */
export function positionTimeline(scenario: Scenario, state: SessionState): TimelinePoint[] {
  const firstDay = scenario.startIndex - 1;
  const quantities = new Map<string, number>();
  const fills = state.account.fills;
  let next = 0;
  const points: TimelinePoint[] = [];

  for (let day = firstDay; day <= state.day; day++) {
    // Fills are recorded in chronological order.
    for (let fill = fills[next]; fill !== undefined && fill.day <= day; fill = fills[next]) {
      const held = quantities.get(fill.instrumentId) ?? 0;
      quantities.set(fill.instrumentId, fill.side === "buy" ? held + fill.qty : held - fill.qty);
      next++;
    }
    const positions: TimelinePosition[] = [];
    let investedEur = 0;
    for (const instrument of scenario.instruments) {
      // The running sum repeats the books' own additions and subtractions, so a closed position is exactly 0.
      const qty = quantities.get(instrument.id) ?? 0;
      if (!(qty > 0)) continue;
      const price = lastCloseAtOrBefore(scenario, instrument.id, day);
      if (price === null) continue;
      const valueEur = qty * price * fxRate(scenario, instrument.quoteCcy, day);
      positions.push({ instrumentId: instrument.id, qty, valueEur });
      investedEur += valueEur;
    }
    points.push({ day, equityEur: state.equityByDay[day - firstDay] ?? 0, investedEur, positions });
  }
  return points;
}

export interface ExposureStats {
  /** Days played so far: the first point (before the first day) is not one of them. */
  daysPlayed: number;
  /** Share of the played days that ended with at least one position, in percent. */
  daysInvestedPct: number;
  /** Average over the played days of invested value / equity, in percent. */
  averageExposurePct: number;
}

/** How much of the time, and how much of the money, was in the market. */
export function exposureStats(timeline: readonly TimelinePoint[]): ExposureStats {
  const played = timeline.slice(1);
  if (played.length === 0) return { daysPlayed: 0, daysInvestedPct: 0, averageExposurePct: 0 };
  let invested = 0;
  let exposure = 0;
  for (const point of played) {
    if (point.positions.length > 0) invested += 1;
    if (point.equityEur > 0) exposure += point.investedEur / point.equityEur;
  }
  return {
    daysPlayed: played.length,
    daysInvestedPct: (invested / played.length) * 100,
    averageExposurePct: (exposure / played.length) * 100,
  };
}
