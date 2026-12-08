import type { Currency, Scenario } from "./types.ts";

/**
 * EUR per 1 unit of `ccy` on `day`: the single fixing of that day.
 * The scenario already carries fixings forward over days when the FX market is closed.
 *
 * Throws a RangeError when the scenario has no usable fixing for that day: that is corrupt
 * scenario data or an out-of-range day, never a player error.
 */
export function fxRate(scenario: Scenario, ccy: Currency, day: number): number {
  if (ccy === "EUR") return 1;
  const rate = scenario.fx.USD[day];
  if (rate === undefined || !Number.isFinite(rate) || rate <= 0) {
    throw new RangeError(`Scenario ${scenario.id} has no USD fixing for day ${day}`);
  }
  return rate;
}

/** Converts an amount in the quote currency to EUR at the fixing of `day`. */
export function toEur(scenario: Scenario, amount: number, ccy: Currency, day: number): number {
  return amount * fxRate(scenario, ccy, day);
}
