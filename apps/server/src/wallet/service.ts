/**
 * The player's single fictional EUR account. Its only stored form is the ledger: the balance and
 * every other figure are derived from the lines with the engine's helpers, on each request.
 */
import type { TopUpRefusal, WalletEntry } from "@portfolio-game/engine";
import { openStakes, walletBalance, walletTopUp } from "@portfolio-game/engine";
import type { WalletResponse } from "@portfolio-game/protocol";
import type { Db } from "../db/db.ts";
import { withTransaction } from "../db/db.ts";
import type { SessionRepo } from "../db/repos/sessionRepo.ts";
import type { WalletRepo } from "../db/repos/walletRepo.ts";
import { ApiFailure } from "../http/errors.ts";

/** Offered once, when the wallet is created (docs/plan-v1.md, "Choix par défaut"). */
export const WELCOME_GIFT_EUR = 10_000;

export interface WalletService {
  /** Gives the welcome gift when the ledger is empty. Returns whether it did. */
  ensureWelcome(): boolean;
  view(): WalletResponse;
  /** Credits the wallet and returns its new state. Throws an ApiFailure when the top-up is refused. */
  topUp(amountEur: number): WalletResponse;
}

export interface WalletServiceDeps {
  db: Db;
  ledger: WalletRepo;
  sessions: SessionRepo;
  now: () => Date;
}

const TOP_UP_REFUSALS: Record<TopUpRefusal, () => ApiFailure> = {
  invalid_amount: () => new ApiFailure(400, "invalid_amount", "Le montant de la recharge est invalide."),
  // Narrow no-break spaces between thousands and a no-break space before the unit, as everywhere an amount is written.
  amount_too_large: () => new ApiFailure(400, "amount_too_large", "Une recharge ne peut pas dépasser 1 000 000 €."),
  game_active: () =>
    new ApiFailure(409, "game_active", "Tu ne peux pas recharger ton porte-monnaie pendant une partie. Termine-la d'abord."),
};

/** Sum of the lines, computed in whole cents. With `sign` -1, debits come out as a positive total. */
function totalOf(entries: readonly WalletEntry[], sign: 1 | -1 = 1): number {
  return walletBalance(entries.map((entry) => ({ ...entry, amountEur: sign * entry.amountEur })));
}

export function createWalletService({ db, ledger, sessions, now }: WalletServiceDeps): WalletService {
  function view(): WalletResponse {
    const entries = ledger.entries();
    const staked = openStakes(entries);
    return {
      balanceEur: walletBalance(entries),
      committedEur: totalOf(staked, -1),
      depositedEur: totalOf(entries.filter((entry) => entry.kind === "welcome" || entry.kind === "topup")),
      canTopUp: staked.length === 0 && sessions.findActive() === undefined,
      entries: entries.reverse(),
    };
  }

  return {
    view,
    ensureWelcome() {
      return withTransaction(db, () => {
        if (ledger.entries().length > 0) return false;
        ledger.append({ kind: "welcome", amountEur: WELCOME_GIFT_EUR, at: now().toISOString() });
        return true;
      });
    },
    topUp(amountEur) {
      return withTransaction(db, () => {
        const result = walletTopUp(ledger.entries(), {
          amountEur,
          at: now().toISOString(),
          replayActive: sessions.findActive() !== undefined,
        });
        if (!result.ok) throw TOP_UP_REFUSALS[result.reason]();
        ledger.append(result.entry);
        return view();
      });
    },
  };
}
