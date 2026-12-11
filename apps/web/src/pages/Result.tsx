/**
 * Résultat: a reading page inside a tool. The verdict first (who won, with how much), then the
 * evidence in the order a reader asks for it: the comparison with the bot and with simply holding
 * the assets, the analysis of the game, what the bot did (revealed here, never before), and the
 * player's own books. One column: the prose keeps a measure of about 70 characters (30rem at 14px), the tables and
 * the charts go a little wider.
 *
 * The same page serves every finished game: against a bot or alone, played to the end or left
 * early, and the game the server had to cancel, which has a verdict and nothing else.
 */
import { useCallback, useEffect } from "react";
import { Wallet } from "lucide-react";
import { Link, useParams } from "react-router";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { Analysis } from "../components/result/Analysis.tsx";
import { BotReveal } from "../components/result/BotReveal.tsx";
import { Comparison } from "../components/result/Comparison.tsx";
import { Breakdown, Figures, FinalPositions, OrdersList } from "../components/result/Ledger.tsx";
import { ButtonLink, Delta, ErrorState, ICON, Loading, Skeleton } from "../components/ui.tsx";
import { ApiFailure, hasCode } from "../lib/api.ts";
import { verdictTitle } from "../lib/debrief.ts";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { sectionLink } from "../lib/scroll.ts";
import { formatEur, formatPct, tieSeparators } from "../lib/format.ts";
import { botName } from "../lib/labels.ts";

export function ResultPage() {
  const { sessionId = "" } = useParams();
  const { api } = useEnv();
  const paths = usePaths();
  const wallet = useWallet();

  const load = useCallback(() => api.getResult(sessionId), [api, sessionId]);
  const result = useResource(load);

  // The payout has just been credited: the header and the wallet screen must show it.
  const reloadWallet = wallet.reload;
  useEffect(() => reloadWallet(), [reloadWallet]);

  const title = result.resource.status === "ready" ? result.resource.data.summary.title : "";
  useTitle(title === "" ? "Résultat" : `Résultat : ${title}`);

  if (result.resource.status === "loading") {
    return (
      <Loading label="Chargement du résultat">
        <div className="flex flex-col gap-6">
          <Skeleton className="h-10 w-2/3" />
          <Skeleton className="h-24 max-w-[30rem]" />
          <Skeleton className="h-52 max-w-[760px]" />
        </div>
      </Loading>
    );
  }
  if (result.resource.status === "error") {
    const error = result.resource.error;
    const stillActive = hasCode(error, "session_active");
    // The server no longer has this game: asking again would get the same answer.
    const gone = hasCode(error, "unknown_session") || (error instanceof ApiFailure && error.status === 404);
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-title text-ink">Résultat de la partie</h1>
        {gone ? (
          <ErrorState
            title="Cette partie est introuvable"
            detail="Elle n'existe pas, ou elle a été effacée : une partie effacée n'a pas de résultat. Tes parties terminées sont dans « Mes parties »."
            action={
              <>
                <ButtonLink to={paths.games()} size="compact">
                  Mes parties
                </ButtonLink>
                <ButtonLink to={paths.home()} variant="secondary" size="compact">
                  Retour à l'accueil
                </ButtonLink>
              </>
            }
          />
        ) : stillActive ? (
          <ErrorState
            title="Cette partie n'est pas terminée"
            detail="Son résultat s'affichera ici quand elle sera finie."
            action={
              <ButtonLink to={paths.game(sessionId)} size="compact">
                Reprendre la partie
              </ButtonLink>
            }
          />
        ) : (
          <ErrorState
            error={error}
            onRetry={result.reload}
            action={
              <ButtonLink to={paths.home()} variant="secondary" size="compact">
                Retour à l'accueil
              </ButtonLink>
            }
          />
        )}
      </div>
    );
  }

  // Keyed by the game: nothing of another game's analysis survives a change of page.
  return <ResultContent key={sessionId} data={result.resource.data} sessionId={sessionId} />;
}

function ResultContent({ data, sessionId }: { data: SessionResultResponse; sessionId: string }) {
  const paths = usePaths();
  const { summary, metrics, opponent } = data;
  const gain = summary.equityEur - summary.stakeEur;
  const endedEarly = summary.daysPlayed < summary.totalDays;
  const voided = data.voided === true;

  const actions = (
    <div className="flex flex-wrap gap-3">
      {summary.presetId !== null ? (
        <ButtonLink to={paths.playPreset(summary.presetId)}>Rejouer cette période</ButtonLink>
      ) : (
        <ButtonLink to={paths.play()}>Lancer une autre partie</ButtonLink>
      )}
      <ButtonLink to={paths.games()} variant="secondary">
        Mes parties
      </ButtonLink>
      <ButtonLink to={paths.home()} variant="secondary">
        Retour à l'accueil
      </ButtonLink>
    </div>
  );

  const payout = (
    <p className="mt-4 flex max-w-[30rem] items-start gap-2 rounded-card border border-line bg-card px-4 py-3 text-ink">
      <Wallet {...ICON} size={18} className="mt-0.5 flex-none text-accent-soft" />
      <span>
        <strong className="num font-semibold">{formatEur(data.payoutEur)}</strong>{" "}
        {voided ? "sont revenus dans ton porte-monnaie : ta mise, en entier." : "sont revenus dans ton porte-monnaie : ta mise et ton résultat ensemble."}{" "}
        <Link to={paths.wallet()} className="text-accent-soft">
          Voir le porte-monnaie
        </Link>
      </span>
    </p>
  );

  if (voided) {
    // A void game has a verdict and nothing else: nothing was played, so there is nothing to compare or to analyse.
    return (
      <div className="flex flex-col gap-8">
        <div>
          <h1 className="text-title text-ink">{verdictTitle(data)}</h1>
          <p className="mt-2 text-ink-2">{tieSeparators(summary.title)}</p>
          <p className="mt-3 max-w-[30rem] text-ink">
            Le jeu a arrêté cette partie lui-même : les cours reçus pour cette période étaient incohérents, et ton portefeuille ne pouvait plus être évalué.
            Rien de ce qui s'y est passé ne compte, ni en gain ni en perte.
          </p>
          {payout}
        </div>
        {actions}
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-12">
      <div>
        {/* The verdict is the title; the name of the game comes under it, never above. */}
        <h1 className="text-title text-ink">{verdictTitle(data)}</h1>
        <p className="mt-2 text-ink-2">
          {tieSeparators(summary.title)} ·{" "}
          {endedEarly ? `arrêtée au jour ${summary.daysPlayed} sur ${summary.totalDays}` : `les ${summary.totalDays} jours joués`}
        </p>
        <p className="mt-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-heading font-normal text-ink">
          <span>
            Tu termines avec <strong className="font-semibold">{formatEur(summary.equityEur)}</strong>
          </span>
          <Delta value={metrics.totalReturnPct} digits={1}>
            {formatPct(metrics.totalReturnPct)}
          </Delta>
        </p>
        <p className="num mt-2 max-w-[30rem] text-ink-2">
          Tu avais misé {formatEur(summary.stakeEur)}.{" "}
          {gain > 0.004 ? `Tu as gagné ${formatEur(gain)}.` : gain < -0.004 ? `Tu as perdu ${formatEur(Math.abs(gain))}.` : "Tu retrouves exactement ta mise."}{" "}
          {opponent
            ? `Le ${botName(opponent.profile)}, parti avec la même mise, termine avec ${formatEur(opponent.equityByDay.at(-1) ?? summary.stakeEur)} (${formatPct(opponent.metrics.totalReturnPct)}).`
            : null}{" "}
          {endedEarly
            ? `Tu as arrêté la partie au jour ${summary.daysPlayed} sur ${summary.totalDays} : tout ce qui suit s'arrête à ce jour-là${opponent ? ", pour le bot aussi" : ""}.`
            : null}
        </p>
        {payout}

        {/* The parts of this page, not places of their own: the links scroll to them without adding a
            step to the history, so that "back" leaves the result in one press. */}
        <nav aria-label="Sur cette page" className="mt-5 max-w-[30rem]">
          <ul className="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0">
            {[
              ["comparaison", "La comparaison"],
              ["analyse", "L'analyse"],
              ...(opponent ? [["bot", "Ce que le bot a fait"]] : []),
              ["detail", "Tes positions et tes ordres"],
            ].map(([id = "", label]) => (
              <li key={id}>
                <a {...sectionLink(id)} className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">
                  {label}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </div>

      <Comparison data={data} />
      <Analysis sessionId={sessionId} />
      {opponent ? <BotReveal data={data} opponent={opponent} /> : null}

      <section id="detail" tabIndex={-1} aria-labelledby="titre-detail" className="scroll-mt-4 outline-none">
        <h2 id="titre-detail" className="text-heading text-ink">
          Tes positions et tes ordres
        </h2>
        <div className="mt-4 flex flex-col gap-8">
          <Breakdown data={data} />
          <FinalPositions data={data} />
          <OrdersList data={data} />
          <Figures data={data} />
        </div>
      </section>

      {actions}
    </div>
  );
}
