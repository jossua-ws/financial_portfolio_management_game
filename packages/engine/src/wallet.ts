import type { WalletEntry } from "./types.ts";

/**
 * Pure helpers over the wallet ledger. The ledger is append-only; the balance is the sum of its lines.
 * This is the only place where amounts are rounded to cents. Nothing here throws for a player error:
 * every operation returns a typed result.
 */

export const WALLET_MAX_TOPUP_EUR = 1_000_000;
export const WALLET_MIN_STAKE_EUR = 100;

export type TopUpRefusal = "invalid_amount" | "amount_too_large" | "game_active";
export type StakeRefusal = "invalid_amount" | "below_minimum" | "insufficient_balance" | "already_staked";
export type PayoutRefusal = "invalid_amount" | "unknown_session" | "already_paid" | "already_refunded";
export type RefundRefusal = "unknown_session" | "already_paid" | "already_refunded";

export type WalletResult<Refusal extends string> =
  | {
      ok: true;
      /** The line to append to the ledger. */
      entry: WalletEntry;
      /** The ledger with that line appended (a new array). */
      entries: WalletEntry[];
      /** Balance after the operation. */
      balanceEur: number;
    }
  | { ok: false; reason: Refusal };

function toCents(amountEur: number): number {
  return Math.round(amountEur * 100);
}

/** Rounds an EUR amount to the cent. */
export function roundToCents(amountEur: number): number {
  // "+ 0" turns a negative zero into a plain zero.
  return toCents(amountEur) / 100 + 0;
}

/** Wallet balance in EUR: the sum of the ledger, computed in whole cents. */
export function walletBalance(entries: readonly WalletEntry[]): number {
  let cents = 0;
  for (const entry of entries) cents += toCents(entry.amountEur);
  return cents / 100 + 0;
}

/** Whether the ledger holds a line of that kind for that game. */
function hasLine(entries: readonly WalletEntry[], kind: WalletEntry["kind"], sessionId: string): boolean {
  return entries.some((entry) => entry.kind === kind && entry.sessionId === sessionId);
}

/**
 * Stakes that are still open: the money currently engaged in replay games.
 * A stake is closed by the payout of its game, or by its refund when the game was erased.
 */
export function openStakes(entries: readonly WalletEntry[]): WalletEntry[] {
  const closed = new Set<string>();
  for (const entry of entries) {
    if ((entry.kind === "payout" || entry.kind === "refund") && entry.sessionId !== undefined) closed.add(entry.sessionId);
  }
  return entries.filter(
    (entry) => entry.kind === "stake" && entry.sessionId !== undefined && !closed.has(entry.sessionId),
  );
}

function append(entries: readonly WalletEntry[], entry: WalletEntry): WalletResult<never> {
  const next = [...entries, entry];
  return { ok: true, entry, entries: next, balanceEur: walletBalance(next) };
}

export interface TopUpRequest {
  amountEur: number;
  /** ISO timestamp supplied by the caller. */
  at: string;
  /** Set by the caller when it knows a replay game is in progress. An open stake in the ledger counts as well. */
  replayActive?: boolean;
}

/**
 * Credits the wallet. The amount must be finite, at least one cent and at most 1 000 000 EUR.
 * Refused while a replay game is active, so that the comparison with the bot stays fair.
 */
export function walletTopUp(entries: readonly WalletEntry[], request: TopUpRequest): WalletResult<TopUpRefusal> {
  if (!Number.isFinite(request.amountEur) || request.amountEur <= 0) return { ok: false, reason: "invalid_amount" };
  if (request.amountEur > WALLET_MAX_TOPUP_EUR) return { ok: false, reason: "amount_too_large" };
  const amountEur = roundToCents(request.amountEur);
  if (amountEur <= 0) return { ok: false, reason: "invalid_amount" };
  if (request.replayActive === true || openStakes(entries).length > 0) return { ok: false, reason: "game_active" };
  return append(entries, { kind: "topup", amountEur, at: request.at });
}

export interface StakeRequest {
  amountEur: number;
  at: string;
  /** The replay game this stake funds. */
  sessionId: string;
}

/** Debits the stake of a replay game: at least 100 EUR, at most the balance, once per game. */
export function walletStake(entries: readonly WalletEntry[], request: StakeRequest): WalletResult<StakeRefusal> {
  if (!Number.isFinite(request.amountEur) || request.amountEur <= 0) return { ok: false, reason: "invalid_amount" };
  const amountEur = roundToCents(request.amountEur);
  if (amountEur < WALLET_MIN_STAKE_EUR) return { ok: false, reason: "below_minimum" };
  if (toCents(amountEur) > toCents(walletBalance(entries))) return { ok: false, reason: "insufficient_balance" };
  if (hasLine(entries, "stake", request.sessionId)) return { ok: false, reason: "already_staked" };
  return append(entries, { kind: "stake", amountEur: -amountEur, at: request.at, sessionId: request.sessionId });
}

export interface PayoutRequest {
  /** Final equity of the finished game, at full precision. */
  equityEur: number;
  at: string;
  sessionId: string;
}

/**
 * Credits the final equity of a finished game, rounded to the cent (stake and result come back together).
 * Refused when the game was never staked, was already paid out, or was erased and its stake refunded.
 */
export function walletPayout(entries: readonly WalletEntry[], request: PayoutRequest): WalletResult<PayoutRefusal> {
  if (!Number.isFinite(request.equityEur) || request.equityEur < 0) return { ok: false, reason: "invalid_amount" };
  if (!hasLine(entries, "stake", request.sessionId)) return { ok: false, reason: "unknown_session" };
  if (hasLine(entries, "payout", request.sessionId)) return { ok: false, reason: "already_paid" };
  if (hasLine(entries, "refund", request.sessionId)) return { ok: false, reason: "already_refunded" };
  return append(entries, {
    kind: "payout",
    amountEur: roundToCents(request.equityEur),
    at: request.at,
    sessionId: request.sessionId,
  });
}

export interface RefundRequest {
  at: string;
  /** The erased game whose stake goes back to the wallet. */
  sessionId: string;
}

/**
 * Gives the stake of a game back in full: the game was erased before its end and nothing of it counts.
 * The ledger stays append-only: the stake line is kept, and the refund is a line of the opposite amount.
 * Refused when the game was never staked, was already paid out, or was already refunded.
 */
export function walletRefund(entries: readonly WalletEntry[], request: RefundRequest): WalletResult<RefundRefusal> {
  const stake = entries.find((entry) => entry.kind === "stake" && entry.sessionId === request.sessionId);
  if (!stake) return { ok: false, reason: "unknown_session" };
  if (hasLine(entries, "payout", request.sessionId)) return { ok: false, reason: "already_paid" };
  if (hasLine(entries, "refund", request.sessionId)) return { ok: false, reason: "already_refunded" };
  // A stake is stored as a debit already rounded to the cent: its opposite is the exact amount to give back.
  return append(entries, {
    kind: "refund",
    amountEur: roundToCents(-stake.amountEur),
    at: request.at,
    sessionId: request.sessionId,
  });
}
