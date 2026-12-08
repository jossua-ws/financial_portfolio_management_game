import { positionOf } from "./account.ts";
import { lastCloseAtOrBefore } from "./calendar.ts";
import { fxRate } from "./fx.ts";
import type { Account, Position, PositionValuation, Scenario, Valuation } from "./types.ts";

/**
 * Position after buying `qty` units at `priceNative`, for `notionalEur` (fees excluded).
 * The average price is quantity-weighted in the quote currency; the EUR cost accumulates.
 */
export function increasePosition(
  position: Position | undefined,
  instrumentId: string,
  qty: number,
  priceNative: number,
  notionalEur: number,
): Position {
  if (!position) {
    return { instrumentId, qty, avgPriceNative: priceNative, costEur: notionalEur };
  }
  const totalQty = position.qty + qty;
  return {
    instrumentId,
    qty: totalQty,
    avgPriceNative: (position.qty * position.avgPriceNative + qty * priceNative) / totalQty,
    costEur: position.costEur + notionalEur,
  };
}

/**
 * Position after selling `qty` units (qty <= position.qty), and the EUR cost of the units sold.
 * The cost is released pro rata; the average price does not change. Selling everything returns null.
 */
export function decreasePosition(position: Position, qty: number): { position: Position | null; costSoldEur: number } {
  if (qty >= position.qty) {
    return { position: null, costSoldEur: position.costEur };
  }
  const costSoldEur = position.costEur * (qty / position.qty);
  return {
    position: { ...position, qty: position.qty - qty, costEur: position.costEur - costSoldEur },
    costSoldEur,
  };
}

/**
 * Values one position at the last known close at or before `day`, converted at the fixing of `day`.
 * The unrealized gain splits exactly into a price effect and an FX effect.
 */
export function valuePosition(scenario: Scenario, position: Position, day: number): PositionValuation {
  const instrument = scenario.instruments.find((candidate) => candidate.id === position.instrumentId);
  const fx = fxRate(scenario, instrument?.quoteCcy ?? "EUR", day);
  // A position can only exist after a fill, hence after a bar; the average price is a mere safety net.
  const price = lastCloseAtOrBefore(scenario, position.instrumentId, day) ?? position.avgPriceNative;
  const priceEffectEur = position.qty * (price - position.avgPriceNative) * fx;
  const fxEffectEur = position.qty * position.avgPriceNative * fx - position.costEur;
  return {
    instrumentId: position.instrumentId,
    qty: position.qty,
    price,
    fx,
    valueEur: position.qty * price * fx,
    priceEffectEur,
    fxEffectEur,
    unrealizedPnlEur: priceEffectEur + fxEffectEur,
  };
}

/** Marks the account to market at the close of `day`. Positions are listed in the scenario's instrument order. */
export function valuation(scenario: Scenario, account: Account, day: number): Valuation {
  const positions: PositionValuation[] = [];
  let equityEur = account.cashEur;
  for (const instrument of scenario.instruments) {
    const position = positionOf(account, instrument.id);
    if (!position) continue;
    const valued = valuePosition(scenario, position, day);
    positions.push(valued);
    equityEur += valued.valueEur;
  }
  return { day, cashEur: account.cashEur, positions, equityEur };
}
