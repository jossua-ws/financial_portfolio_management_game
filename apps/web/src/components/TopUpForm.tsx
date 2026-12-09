/**
 * Adding fictional money to the wallet: suggested amounts and a free amount. Unavailable while a
 * game is active, with the reason. Shared by the wallet page and the wallet overlay.
 */
import { useId, useRef, useState } from "react";
import type { FormEvent } from "react";
import { Link } from "react-router";
import { CircleCheck, Lock, TriangleAlert } from "lucide-react";
import type { SessionSummary, WalletResponse } from "@portfolio-game/protocol";
import { failureSentence, hasCode } from "../lib/api.ts";
import { useEnv, usePaths, useWallet } from "../lib/env.tsx";
import { formatEur, formatEurWhole, moneyProblemText, parseMoney, toInputText } from "../lib/format.ts";
import type { MoneyInput } from "../lib/format.ts";
import { Button, Field, ICON } from "./ui.tsx";

const SUGGESTED_TOPUPS_EUR = [1_000, 5_000, 10_000];
const MAX_TOPUP_EUR = 1_000_000;

function topUpError(parsed: MoneyInput): string | undefined {
  if (!parsed.ok) return parsed.problem === "empty" ? "Indique le montant à ajouter." : moneyProblemText(parsed.problem, "2500");
  if (parsed.value > MAX_TOPUP_EUR) return `Une recharge ne peut pas dépasser ${formatEurWhole(MAX_TOPUP_EUR)}.`;
  return undefined;
}

export function TopUpForm({
  wallet,
  activeGame,
  onChange,
  bare = false,
  onNavigate,
}: {
  wallet: WalletResponse;
  activeGame: SessionSummary | undefined;
  onChange: (wallet: WalletResponse) => void;
  /** Without the card around it, for the wallet overlay. */
  bare?: boolean;
  /** Called when a link of the form is followed (the overlay closes itself). */
  onNavigate?: () => void;
}) {
  const { api } = useEnv();
  const paths = usePaths();
  const reloadWallet = useWallet().reload;
  const formRef = useRef<HTMLFormElement | null>(null);
  const headingId = useId();
  const [text, setText] = useState("");
  const [showError, setShowError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<unknown>(null);
  const [done, setDone] = useState<number | null>(null);

  const locked = !wallet.canTopUp;
  const parsed = parseMoney(text);
  const amount = parsed.ok ? parsed.value : null;
  const error = topUpError(parsed);

  const onSubmit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    setShowError(true);
    setFailure(null);
    setDone(null);
    if (error !== undefined || amount === null) {
      formRef.current?.querySelector<HTMLInputElement>("input")?.focus();
      return;
    }
    const amountEur = Math.round(amount * 100) / 100;
    setBusy(true);
    try {
      onChange(await api.topUp({ amountEur }));
      setDone(amountEur);
      setText("");
      setShowError(false);
    } catch (caught) {
      setFailure(caught);
      // A game was started elsewhere since this screen loaded: show the form as it really is.
      if (hasCode(caught, "game_active")) reloadWallet();
    } finally {
      setBusy(false);
    }
  };

  const failureText = failure !== null ? failureSentence(failure) : null;

  return (
    <section
      aria-labelledby={headingId}
      className={bare ? "min-w-0" : "min-w-0 self-start rounded-card border border-line bg-card p-4 sm:p-5 lg:sticky lg:top-6 lg:[grid-area:recharge]"}
    >
      <h2 id={headingId} className={bare ? "text-sm font-semibold text-ink" : "text-heading text-ink"}>
        Recharger
      </h2>
      {locked ? (
        <div className="mt-3 flex gap-2 rounded-control bg-raised px-3 py-2.5 text-ink">
          <Lock {...ICON} className="mt-0.5 flex-none text-ink-2" />
          <p className="min-w-0">
            Recharge suspendue pendant une partie : la mise est fixée au départ, pour que le résultat reste comparable. Tu pourras
            recharger dès que ta partie sera terminée.{" "}
            {activeGame ? (
              <Link to={paths.game(activeGame.sessionId)} className="text-accent-soft" {...(onNavigate ? { onClick: onNavigate } : {})}>
                Reprendre la partie
              </Link>
            ) : null}
          </p>
        </div>
      ) : (
        <p className="mt-1 text-ink-2">Ajoute de l'argent fictif à ton porte-monnaie, autant de fois que tu veux.</p>
      )}

      <form ref={formRef} onSubmit={(event) => void onSubmit(event)} noValidate className="mt-4">
        <fieldset disabled={locked || busy} className="m-0 min-w-0 border-0 p-0">
          <legend className="sr-only">Montant de la recharge</legend>
          <div role="group" aria-label="Montants proposés" className="flex flex-wrap gap-2">
            {SUGGESTED_TOPUPS_EUR.map((value) => (
              <Button
                key={value}
                variant="secondary"
                size="compact"
                className="num font-medium"
                onClick={() => {
                  setText(toInputText(value));
                  setDone(null);
                }}
              >
                {formatEurWhole(value)}
              </Button>
            ))}
          </div>
          <Field
            className="mt-3"
            label="Autre montant"
            unit="€"
            placeholder="Ex. : 2500"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setFailure(null);
              setDone(null);
            }}
            onBlur={() => setShowError(text.trim() !== "")}
            error={showError && !locked ? error : undefined}
          />
          <Button type="submit" busy={busy} className="mt-4 w-full">
            {amount !== null && error === undefined ? `Recharger de ${formatEur(amount)}` : "Recharger"}
          </Button>
        </fieldset>
      </form>

      <div aria-live="polite">
        {done !== null ? (
          <p className="mt-3 flex gap-2 text-ink">
            <CircleCheck {...ICON} className="mt-0.5 flex-none" />
            <span>
              {formatEur(done)} ajoutés. Ton solde est maintenant de {formatEur(wallet.balanceEur)}.
            </span>
          </p>
        ) : null}
      </div>
      {failureText ? (
        <p role="alert" className="mt-3 flex gap-2 text-ink">
          <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
          <span>{failureText}</span>
        </p>
      ) : null}
    </section>
  );
}
