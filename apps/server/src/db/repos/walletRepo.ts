import type { WalletEntry, WalletEntryKind } from "@portfolio-game/engine";
import type { Db } from "../db.ts";

export interface WalletRepo {
  /** Every line of the ledger, oldest first. */
  entries(): WalletEntry[];
  append(entry: WalletEntry): void;
}

export function createWalletRepo(db: Db): WalletRepo {
  const selectAll = db.prepare("SELECT kind, amount_eur, at, session_id FROM wallet_ledger ORDER BY id");
  const insert = db.prepare("INSERT INTO wallet_ledger (kind, amount_eur, at, session_id) VALUES (?, ?, ?, ?)");

  return {
    entries() {
      return selectAll.all().map((row) => {
        const entry: WalletEntry = {
          kind: String(row.kind) as WalletEntryKind,
          amountEur: Number(row.amount_eur),
          at: String(row.at),
        };
        if (row.session_id !== null) entry.sessionId = String(row.session_id);
        return entry;
      });
    },
    append(entry) {
      insert.run(entry.kind, entry.amountEur, entry.at, entry.sessionId ?? null);
    },
  };
}
