/**
 * "Arrêter et effacer": the confirmation that tells erasing from ending in plain words, then does
 * it. Shared by the game screen and "Mes parties". On success the wallet is updated and the caller
 * decides where the player goes next.
 */
import { useState } from "react";
import { failureSentence } from "../lib/api.ts";
import { useEnv, useWallet } from "../lib/env.tsx";
import { formatEur } from "../lib/format.ts";
import { discardGame } from "../stores/game.ts";
import { ConfirmDialog } from "./ConfirmDialog.tsx";

export function DiscardDialog({
  open,
  sessionId,
  stakeEur,
  onCancel,
  onDiscarded,
}: {
  open: boolean;
  sessionId: string;
  stakeEur: number;
  onCancel: () => void;
  /** Called once the game is erased, with what went back to the wallet. */
  onDiscarded: (refundedEur: number) => void;
}) {
  const { api } = useEnv();
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const confirm = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    const outcome = await discardGame(api, sessionId);
    setBusy(false);
    if (!outcome.ok) {
      setError(failureSentence(outcome.error));
      return;
    }
    wallet.set(outcome.wallet);
    onDiscarded(outcome.refundedEur);
  };

  return (
    <ConfirmDialog
      open={open}
      title="Arrêter et effacer cette partie ?"
      confirmLabel="Effacer la partie"
      cancelLabel="Garder la partie"
      busy={busy}
      error={error}
      onConfirm={() => void confirm()}
      onCancel={() => {
        setError(null);
        onCancel();
      }}
    >
      <p>
        <strong className="font-semibold text-ink">Effacer</strong> : ta mise de {formatEur(stakeEur)} te revient en entier. La partie disparaît de
        « Mes parties » et ne compte pour rien, ni en gain ni en perte.
      </p>
      <p>
        <strong className="font-semibold text-ink">Terminer</strong>, c'est autre chose : ton portefeuille est évalué au cours du jour, tu encaisses ton
        gain ou ta perte, et la partie reste dans ton historique.
      </p>
    </ConfirmDialog>
  );
}
