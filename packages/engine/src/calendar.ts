import type { Bar, Instrument, Scenario } from "./types.ts";

/** Index of the last day of the scenario calendar. Reaching it ends the game. */
export function lastDayIndex(scenario: Scenario): number {
  return scenario.days.length - 1;
}

/** The instrument with this id, provided the scenario also carries a bar series for it. */
export function findInstrument(scenario: Scenario, instrumentId: string): Instrument | undefined {
  if (!Object.hasOwn(scenario.bars, instrumentId)) return undefined;
  return scenario.instruments.find((instrument) => instrument.id === instrumentId);
}

/** The bar of an instrument on a day, or null when its market is closed that day (or the day is out of range). */
export function barAt(scenario: Scenario, instrumentId: string, day: number): Bar | null {
  if (!Object.hasOwn(scenario.bars, instrumentId)) return null;
  return scenario.bars[instrumentId]?.[day] ?? null;
}

/** Whether the instrument trades on that day. */
export function isMarketOpen(scenario: Scenario, instrumentId: string, day: number): boolean {
  return barAt(scenario, instrumentId, day) !== null;
}

/** Day index of the most recent bar at or before `day`, or null when the instrument has not traded yet. */
export function lastBarDayAtOrBefore(scenario: Scenario, instrumentId: string, day: number): number | null {
  const last = Math.min(day, lastDayIndex(scenario));
  for (let d = last; d >= 0; d--) {
    if (barAt(scenario, instrumentId, d) !== null) return d;
  }
  return null;
}

/** Last known close at or before `day` (carried forward over closed days), or null when there is none. */
export function lastCloseAtOrBefore(scenario: Scenario, instrumentId: string, day: number): number | null {
  const barDay = lastBarDayAtOrBefore(scenario, instrumentId, day);
  if (barDay === null) return null;
  return barAt(scenario, instrumentId, barDay)?.c ?? null;
}
