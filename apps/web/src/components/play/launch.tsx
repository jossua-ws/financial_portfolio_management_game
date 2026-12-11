/**
 * What every way of launching a game shares: sending the request, the wait while the server
 * prepares the prices, the refusal shown next to the form, and the stake field.
 */
import { useState } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { TriangleAlert } from "lucide-react";
import type { CreateSessionBody, Opponent } from "@portfolio-game/protocol";
import { failureSentence, hasCode } from "../../lib/api.ts";
import { AGAINST_PARAM, againstProfile, useEnv, useGameSettings, usePaths, useWallet } from "../../lib/env.tsx";
import { formatEur, formatEurWhole, toMoneyInputText } from "../../lib/format.ts";
import { OPPONENT_DESCRIPTIONS, OPPONENT_ORDER, opponentLabel } from "../../lib/labels.ts";
import { MIN_STAKE_EUR } from "../../lib/newGame.ts";
import { Button, ChoiceList, Field, ICON } from "../ui.tsx";
import type { ChoiceOption } from "../ui.tsx";

const SUGGESTED_STAKES_EUR = [1_000, 5_000, 10_000];

export interface Launch {
  /** Creates the game and opens it. Resolves false when the server refused: `failure` then says why. */
  start: (body: CreateSessionBody) => Promise<boolean>;
  busy: boolean;
  /** The refusal of the last attempt, as a sentence for the player. */
  failure: string | null;
  clearFailure: () => void;
}

/** `onConflict` is called when the server says a game is already in progress (started in another tab). */
export function useLaunch(onConflict?: () => void): Launch {
  const { api } = useEnv();
  const paths = usePaths();
  const navigate = useNavigate();
  const wallet = useWallet();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);

  const start = async (body: CreateSessionBody): Promise<boolean> => {
    setBusy(true);
    setFailure(null);
    try {
      const created = await api.createSession(body);
      wallet.reload();
      await navigate(paths.game(created.sessionId));
      return true;
    } catch (caught) {
      setFailure(failureSentence(caught));
      setBusy(false);
      // The balance on screen was stale, or a game started elsewhere: show the truth next to the refusal.
      if (hasCode(caught, "insufficient_balance")) wallet.reload();
      if (hasCode(caught, "session_already_active")) onConflict?.();
      return false;
    }
  };

  return { start, busy, failure, clearFailure: () => setFailure(null) };
}

export function LaunchFailure({ text }: { text: string | null }) {
  if (text === null) return null;
  return (
    <p role="alert" className="flex gap-2 text-ink">
      <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
      <span>{text}</span>
    </p>
  );
}

/* --------------------------------------------------------------------------------------- opponent */

const OPPONENT_OPTIONS: ReadonlyArray<ChoiceOption<Opponent>> = OPPONENT_ORDER.map((value) => ({
  value,
  label: opponentLabel(value),
  description: OPPONENT_DESCRIPTIONS[value],
}));

/** What a bot is and what the player will see of it: said once, wherever the opponent is chosen. */
export const OPPONENT_HELP =
  "Un bot est un programme qui suit des règles. Il joue la même période que toi, avec la même mise et les mêmes frais : tu vois sa courbe pendant la partie, et ses ordres à la fin.";

/**
 * The opponent of the game about to start. Until the player picks one, it is the one of the
 * settings (which may still be loading when the form appears).
 */
export function useOpponentChoice(): { opponent: Opponent; choose: (opponent: Opponent) => void } {
  const { defaultOpponent } = useGameSettings();
  // Coming from a demonstration, the bot just watched is proposed first (`?contre=`).
  const [searchParams] = useSearchParams();
  const asked = againstProfile(searchParams.get(AGAINST_PARAM));
  const [picked, setPicked] = useState<Opponent | null>(null);
  return { opponent: picked ?? asked ?? defaultOpponent, choose: setPicked };
}

/** "Sans adversaire" or one of the three bots, each with one line on its character. */
export function OpponentChoice({ value, onChange, disabled = false }: { value: Opponent; onChange: (opponent: Opponent) => void; disabled?: boolean }) {
  return (
    <div className="max-w-[34rem]">
      <ChoiceList legend="Ton adversaire" options={OPPONENT_OPTIONS} value={value} onChange={onChange} disabled={disabled} />
      <p className="mt-1.5 text-xs text-ink-2">{OPPONENT_HELP}</p>
    </div>
  );
}

/** The stake of a game: a field, the amounts most often wanted, and the bounds under it. */
export function StakeField({
  value,
  onChange,
  balanceEur,
  error,
  disabled = false,
}: {
  value: string;
  onChange: (text: string) => void;
  /** Null while the wallet is not known. */
  balanceEur: number | null;
  error: string | undefined;
  disabled?: boolean;
}) {
  const suggestions = SUGGESTED_STAKES_EUR.filter((amount) => balanceEur === null || amount <= balanceEur);
  return (
    <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
      <Field
        className="w-full sm:w-60"
        label="Ta mise"
        unit="€"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        error={error}
        hint={balanceEur !== null ? `Entre ${formatEurWhole(MIN_STAKE_EUR)} et ${formatEur(balanceEur)}` : `Au moins ${formatEurWhole(MIN_STAKE_EUR)}`}
        disabled={disabled}
      />
      <div role="group" aria-label="Montants proposés" className="flex flex-wrap gap-2 sm:pt-[22px]">
        {suggestions.map((amount) => (
          <Button key={amount} variant="secondary" size="compact" onClick={() => onChange(toMoneyInputText(amount))} disabled={disabled} className="num font-medium">
            {formatEurWhole(amount)}
          </Button>
        ))}
        {balanceEur !== null && balanceEur >= MIN_STAKE_EUR && !suggestions.includes(balanceEur) ? (
          <Button variant="secondary" size="compact" onClick={() => onChange(toMoneyInputText(balanceEur))} disabled={disabled} className="num font-medium">
            Tout : {formatEur(balanceEur)}
          </Button>
        ) : null}
      </div>
    </div>
  );
}
