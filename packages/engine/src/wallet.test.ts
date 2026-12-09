import { describe, expect, it } from "vitest";
import { deepFreeze } from "./testing/scenario.ts";
import type { WalletEntry } from "./types.ts";
import {
  WALLET_MAX_TOPUP_EUR,
  WALLET_MIN_STAKE_EUR,
  openStakes,
  roundToCents,
  walletBalance,
  walletPayout,
  walletRefund,
  walletStake,
  walletTopUp,
} from "./wallet.ts";
import type { WalletResult } from "./wallet.ts";

const AT = "2026-12-08T10:00:00.000Z";
const welcome: WalletEntry = { kind: "welcome", amountEur: 10_000, at: AT };

/** Unwraps an accepted operation, failing the test with the refusal reason otherwise. */
function accepted<R extends string>(result: WalletResult<R>) {
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result;
}

describe("walletBalance", () => {
  it("is zero for an empty ledger", () => {
    expect(walletBalance([])).toBe(0);
  });

  it("is the sum of the signed amounts", () => {
    const ledger: WalletEntry[] = [
      welcome,
      { kind: "topup", amountEur: 250.5, at: AT },
      { kind: "stake", amountEur: -1_000, at: AT, sessionId: "s1" },
      { kind: "payout", amountEur: 1_123.45, at: AT, sessionId: "s1" },
      { kind: "live_buy", amountEur: -99.99, at: AT },
      { kind: "live_sell", amountEur: 10.01, at: AT },
    ];
    expect(walletBalance(ledger)).toBe(10_283.97);
  });

  it("does not accumulate floating-point dust", () => {
    const ledger: WalletEntry[] = Array.from({ length: 10 }, () => ({ kind: "topup", amountEur: 0.1, at: AT }));
    expect(walletBalance(ledger)).toBe(1);
    expect(walletBalance([{ kind: "topup", amountEur: 0.1, at: AT }, { kind: "topup", amountEur: 0.2, at: AT }])).toBe(0.3);
  });
});

describe("roundToCents", () => {
  it.each([
    [1_234.5678, 1_234.57],
    [1_234.5612, 1_234.56],
    [99.994, 99.99],
    [99.996, 100],
    [0.005, 0.01],
    [0.004, 0],
    [0, 0],
    [12, 12],
  ])("rounds %s to %s", (input, expected) => {
    expect(roundToCents(input)).toBe(expected);
  });

  it("never returns a negative zero", () => {
    expect(Object.is(roundToCents(-0.001), 0)).toBe(true);
  });
});

describe("walletTopUp", () => {
  it("appends a credit and returns the new balance without touching the ledger", () => {
    const ledger = deepFreeze([welcome]);
    const result = accepted(walletTopUp(ledger, { amountEur: 500, at: AT }));
    expect(result.entry).toEqual({ kind: "topup", amountEur: 500, at: AT });
    expect(result.entries).toEqual([welcome, result.entry]);
    expect(result.balanceEur).toBe(10_500);
    expect(ledger).toHaveLength(1);
  });

  it("works on an empty ledger and rounds the amount to cents", () => {
    const result = accepted(walletTopUp([], { amountEur: 19.999, at: AT }));
    expect(result.entry.amountEur).toBe(20);
    expect(result.balanceEur).toBe(20);
  });

  it("accepts up to the maximum and refuses beyond it", () => {
    expect(WALLET_MAX_TOPUP_EUR).toBe(1_000_000);
    expect(accepted(walletTopUp([], { amountEur: 1_000_000, at: AT })).balanceEur).toBe(1_000_000);
    expect(walletTopUp([], { amountEur: 1_000_000.01, at: AT })).toEqual({ ok: false, reason: "amount_too_large" });
    expect(walletTopUp([], { amountEur: 5e9, at: AT })).toEqual({ ok: false, reason: "amount_too_large" });
  });

  it.each([0, -1, -0.01, 0.004, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY])(
    "refuses the amount %s",
    (amountEur) => {
      expect(walletTopUp([welcome], { amountEur, at: AT })).toEqual({ ok: false, reason: "invalid_amount" });
    },
  );

  it("is refused while a replay game is active, as told by the caller", () => {
    expect(walletTopUp([welcome], { amountEur: 100, at: AT, replayActive: true })).toEqual({ ok: false, reason: "game_active" });
    expect(walletTopUp([welcome], { amountEur: 100, at: AT, replayActive: false }).ok).toBe(true);
  });

  it("is refused while a stake is open in the ledger, and allowed again after the payout", () => {
    const staked = accepted(walletStake([welcome], { amountEur: 1_000, at: AT, sessionId: "s1" })).entries;
    expect(walletTopUp(staked, { amountEur: 100, at: AT })).toEqual({ ok: false, reason: "game_active" });
    expect(walletTopUp(staked, { amountEur: 100, at: AT, replayActive: false })).toEqual({ ok: false, reason: "game_active" });

    const paid = accepted(walletPayout(staked, { equityEur: 1_050, at: AT, sessionId: "s1" })).entries;
    expect(accepted(walletTopUp(paid, { amountEur: 100, at: AT })).balanceEur).toBe(10_150);
  });
});

describe("walletStake", () => {
  it("debits the stake and tags it with the game", () => {
    const ledger = deepFreeze([welcome]);
    const result = accepted(walletStake(ledger, { amountEur: 2_500, at: AT, sessionId: "s1" }));
    expect(result.entry).toEqual({ kind: "stake", amountEur: -2_500, at: AT, sessionId: "s1" });
    expect(result.balanceEur).toBe(7_500);
    expect(openStakes(result.entries)).toEqual([result.entry]);
    expect(ledger).toHaveLength(1);
  });

  it("accepts exactly the minimum and exactly the balance", () => {
    expect(WALLET_MIN_STAKE_EUR).toBe(100);
    expect(accepted(walletStake([welcome], { amountEur: 100, at: AT, sessionId: "s1" })).balanceEur).toBe(9_900);
    expect(accepted(walletStake([welcome], { amountEur: 10_000, at: AT, sessionId: "s1" })).balanceEur).toBe(0);
  });

  it("refuses less than the minimum", () => {
    expect(walletStake([welcome], { amountEur: 99.99, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "below_minimum" });
    expect(walletStake([welcome], { amountEur: 1, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "below_minimum" });
  });

  it("refuses more than the balance", () => {
    expect(walletStake([welcome], { amountEur: 10_000.01, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "insufficient_balance" });
    expect(walletStake([], { amountEur: 100, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "insufficient_balance" });
  });

  it.each([0, -100, Number.NaN, Number.POSITIVE_INFINITY])("refuses the amount %s", (amountEur) => {
    expect(walletStake([welcome], { amountEur, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "invalid_amount" });
  });

  it("refuses to stake the same game twice", () => {
    const staked = accepted(walletStake([welcome], { amountEur: 100, at: AT, sessionId: "s1" })).entries;
    expect(walletStake(staked, { amountEur: 100, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "already_staked" });
  });
});

describe("walletPayout", () => {
  const staked = accepted(walletStake([welcome], { amountEur: 1_000, at: AT, sessionId: "s1" })).entries;

  it("credits the final equity of the game, rounded to cents", () => {
    const result = accepted(walletPayout(staked, { equityEur: 1_234.5678, at: AT, sessionId: "s1" }));
    expect(result.entry).toEqual({ kind: "payout", amountEur: 1_234.57, at: AT, sessionId: "s1" });
    expect(result.balanceEur).toBe(10_234.57);
    expect(openStakes(result.entries)).toEqual([]);
  });

  it("rounds down as well as up", () => {
    expect(accepted(walletPayout(staked, { equityEur: 987.654321, at: AT, sessionId: "s1" })).entry.amountEur).toBe(987.65);
    expect(accepted(walletPayout(staked, { equityEur: 999.999, at: AT, sessionId: "s1" })).entry.amountEur).toBe(1_000);
  });

  it("returns stake and result together: a loss leaves less than before, a gain more", () => {
    expect(accepted(walletPayout(staked, { equityEur: 800, at: AT, sessionId: "s1" })).balanceEur).toBe(9_800);
    expect(accepted(walletPayout(staked, { equityEur: 1_300, at: AT, sessionId: "s1" })).balanceEur).toBe(10_300);
  });

  it("records a payout of zero so that the stake is closed", () => {
    const result = accepted(walletPayout(staked, { equityEur: 0, at: AT, sessionId: "s1" }));
    expect(result.entry.amountEur).toBe(0);
    expect(result.balanceEur).toBe(9_000);
    expect(openStakes(result.entries)).toEqual([]);
  });

  it("refuses to pay the same game twice", () => {
    const paid = accepted(walletPayout(staked, { equityEur: 1_100, at: AT, sessionId: "s1" })).entries;
    expect(walletPayout(paid, { equityEur: 1_100, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "already_paid" });
  });

  it("refuses a game that was never staked", () => {
    expect(walletPayout(staked, { equityEur: 1_100, at: AT, sessionId: "other" })).toEqual({ ok: false, reason: "unknown_session" });
    expect(walletPayout([welcome], { equityEur: 1_100, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "unknown_session" });
  });

  it.each([-0.01, Number.NaN, Number.POSITIVE_INFINITY])("refuses the equity %s", (equityEur) => {
    expect(walletPayout(staked, { equityEur, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "invalid_amount" });
  });

  it("refuses to pay a game that was erased and refunded", () => {
    const refunded = accepted(walletRefund(staked, { at: AT, sessionId: "s1" })).entries;
    expect(walletPayout(refunded, { equityEur: 1_100, at: AT, sessionId: "s1" })).toEqual({ ok: false, reason: "already_refunded" });
  });
});

describe("walletRefund", () => {
  const LATER = "2026-12-08T11:30:00.000Z";
  const staked = accepted(walletStake([welcome], { amountEur: 1_234.56, at: AT, sessionId: "s1" })).entries;

  it("gives the stake back in full with a new line, and keeps the stake line", () => {
    const ledger = deepFreeze([...staked]);
    const result = accepted(walletRefund(ledger, { at: LATER, sessionId: "s1" }));
    expect(result.entry).toEqual({ kind: "refund", amountEur: 1_234.56, at: LATER, sessionId: "s1" });
    expect(result.entries).toEqual([...staked, result.entry]);
    expect(result.balanceEur).toBe(10_000);
    expect(ledger).toHaveLength(2);
  });

  it("gives back exactly what was debited, to the cent, whatever was asked for", () => {
    const rounded = accepted(walletStake([welcome], { amountEur: 333.335, at: AT, sessionId: "s1" }));
    expect(rounded.entry.amountEur).toBe(-333.34);
    const result = accepted(walletRefund(rounded.entries, { at: LATER, sessionId: "s1" }));
    expect(result.entry.amountEur).toBe(333.34);
    expect(result.balanceEur).toBe(10_000);
  });

  it("closes the stake: nothing is engaged any more, and the wallet can be topped up and staked again", () => {
    const refunded = accepted(walletRefund(staked, { at: LATER, sessionId: "s1" })).entries;
    expect(openStakes(refunded)).toEqual([]);
    expect(accepted(walletTopUp(refunded, { amountEur: 100, at: LATER })).balanceEur).toBe(10_100);
    expect(accepted(walletStake(refunded, { amountEur: 10_000, at: LATER, sessionId: "s2" })).balanceEur).toBe(0);
  });

  it("refuses a game that was never staked", () => {
    expect(walletRefund(staked, { at: LATER, sessionId: "other" })).toEqual({ ok: false, reason: "unknown_session" });
    expect(walletRefund([welcome], { at: LATER, sessionId: "s1" })).toEqual({ ok: false, reason: "unknown_session" });
  });

  it("refuses to refund the same game twice", () => {
    const refunded = accepted(walletRefund(staked, { at: LATER, sessionId: "s1" })).entries;
    expect(walletRefund(refunded, { at: LATER, sessionId: "s1" })).toEqual({ ok: false, reason: "already_refunded" });
  });

  it("refuses to refund a game that was played to its end and paid out", () => {
    const paid = accepted(walletPayout(staked, { equityEur: 900, at: LATER, sessionId: "s1" })).entries;
    expect(walletRefund(paid, { at: LATER, sessionId: "s1" })).toEqual({ ok: false, reason: "already_paid" });
  });

  it("does not let an erased game be staked again under the same id", () => {
    const refunded = accepted(walletRefund(staked, { at: LATER, sessionId: "s1" })).entries;
    expect(walletStake(refunded, { amountEur: 100, at: LATER, sessionId: "s1" })).toEqual({ ok: false, reason: "already_staked" });
  });
});

describe("openStakes", () => {
  it("lists the stakes of the games still running", () => {
    const first = accepted(walletStake([welcome], { amountEur: 1_000, at: AT, sessionId: "s1" }));
    const second = accepted(walletStake(first.entries, { amountEur: 500, at: AT, sessionId: "s2" }));
    const paid = accepted(walletPayout(second.entries, { equityEur: 900, at: AT, sessionId: "s1" }));
    expect(openStakes(paid.entries)).toEqual([second.entry]);
    expect(walletBalance(paid.entries)).toBe(10_000 - 1_000 - 500 + 900);
  });

  it("leaves out a stake that was refunded, and keeps the others", () => {
    const first = accepted(walletStake([welcome], { amountEur: 1_000, at: AT, sessionId: "s1" }));
    const second = accepted(walletStake(first.entries, { amountEur: 500, at: AT, sessionId: "s2" }));
    const refunded = accepted(walletRefund(second.entries, { at: AT, sessionId: "s1" }));
    expect(openStakes(refunded.entries)).toEqual([second.entry]);
    expect(walletBalance(refunded.entries)).toBe(10_000 - 500);
    expect(walletTopUp(refunded.entries, { amountEur: 100, at: AT })).toEqual({ ok: false, reason: "game_active" });
  });
});
