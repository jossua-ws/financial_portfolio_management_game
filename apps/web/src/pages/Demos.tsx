/**
 * "Regarder le bot jouer": where a commented demonstration is chosen. Which of the three bots to
 * watch, then which period: the button of a period starts it. Nothing is staked and the wallet is
 * not touched, so there is no stake step and no confirmation.
 */
import { useCallback, useEffect, useState } from "react";
import { CalendarDays, Eye, Play } from "lucide-react";
import type { BotProfileId } from "@portfolio-game/engine";
import type { SessionSummary } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { LaunchFailure, useLaunch } from "../components/play/launch.tsx";
import { Button, ButtonLink, ChoiceList, EmptyState, ErrorState, ICON, Loading, Skeleton } from "../components/ui.tsx";
import type { ChoiceOption } from "../components/ui.tsx";
import { forgetDemo, rememberedDemo } from "../lib/demoMemory.ts";
import { useEnv, useGameSettings, usePaths, useResource } from "../lib/env.tsx";
import { formatDay, formatEurWhole, tieSeparators } from "../lib/format.ts";
import { BOT_PROFILE_ORDER, OPPONENT_DESCRIPTIONS, botName, opponentLabel } from "../lib/labels.ts";
import { AssetChips } from "./Play.tsx";

/** What the bot of a demonstration starts with (the server's own figure: nothing is taken from the wallet). */
const DEMO_STAKE_EUR = 10_000;

const BOT_OPTIONS: ReadonlyArray<ChoiceOption<BotProfileId>> = BOT_PROFILE_ORDER.map((profile) => ({
  value: profile,
  label: opponentLabel(profile),
  description: OPPONENT_DESCRIPTIONS[profile],
}));

export function DemosPage() {
  useTitle("Regarder le bot jouer");
  const { api, base } = useEnv();
  const paths = usePaths();
  const load = useCallback(() => api.getDemos(), [api]);
  const demos = useResource(load);
  const launch = useLaunch();
  // The bot proposed first is the opponent of the settings, when it is one.
  const { defaultOpponent } = useGameSettings();
  const [picked, setPicked] = useState<BotProfileId | null>(null);
  const profile: BotProfileId = picked ?? (defaultOpponent === "none" ? "balanced" : defaultOpponent);
  const [startedId, setStartedId] = useState<string | null>(null);

  // A demonstration left running (by the home button) is offered again: the server keeps it until
  // another one replaces it, but never lists it, so its id is the one this browser remembers.
  const [rememberedId] = useState(() => rememberedDemo(base));
  const loadRunning = useCallback(async (): Promise<SessionSummary | null> => {
    if (rememberedId === null) return null;
    try {
      const summary = await api.getSession(rememberedId);
      return summary.kind === "demo" && summary.status === "active" ? summary : null;
    } catch {
      // Gone (replaced, erased, or a server that started afresh): there is nothing to resume.
      return null;
    }
  }, [api, rememberedId]);
  const running = useResource(loadRunning);
  const runningDemo = running.resource.status === "ready" ? running.resource.data : null;
  const lookedUp = running.resource.status === "ready";
  useEffect(() => {
    if (lookedUp && runningDemo === null) forgetDemo(base);
  }, [lookedUp, runningDemo, base]);

  return (
    <div className="flex flex-col gap-8">
      <div>
        <h1 className="text-title text-ink">Regarder le bot jouer</h1>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Une démonstration commentée : le bot joue une courte période sous tes yeux. La lecture s'arrête à chacun de ses achats, à chacune de ses
          ventes et chaque fois qu'un de ses stop-loss ou de ses objectifs de gain s'exécute, pour te l'expliquer. Tu ne mises rien : il part avec{" "}
          <span className="num">{formatEurWhole(DEMO_STAKE_EUR)}</span> fictifs, qui ne viennent pas de ton porte-monnaie.
        </p>
      </div>

      {runningDemo ? (
        <section aria-labelledby="titre-demo-en-cours" className="flex flex-wrap items-center justify-between gap-x-6 gap-y-4 rounded-card border border-line bg-card p-4 sm:p-5">
          <div className="min-w-0">
            <h2 id="titre-demo-en-cours" className="text-heading text-ink">
              Ta démonstration en cours
            </h2>
            <p className="mt-1 font-semibold text-ink">{tieSeparators(runningDemo.title)}</p>
            <p className="num text-ink-2">
              {runningDemo.daysPlayed === 0
                ? `Pas encore commencée, ${runningDemo.totalDays} jours à regarder`
                : `Jour ${runningDemo.daysPlayed} sur ${runningDemo.totalDays} : elle t'attend là où tu l'as laissée`}
              . En lancer une autre la remplace.
            </p>
          </div>
          <ButtonLink to={paths.game(runningDemo.sessionId)}>
            <Play {...ICON} />
            Reprendre la démonstration
          </ButtonLink>
        </section>
      ) : null}

      <section aria-labelledby="titre-quel-bot" className="max-w-[34rem]">
        <h2 id="titre-quel-bot" className="text-heading text-ink">
          Quel bot veux-tu regarder ?
        </h2>
        <p className="mb-2 mt-1 text-ink-2">
          Un bot est un programme qui suit des règles. Les trois appliquent la même méthode, suivre la tendance, mais pas avec les mêmes réglages : la
          vitesse à laquelle ils réagissent, ce qu'ils risquent à chaque achat, leur stop-loss et, pour l'un d'eux, un objectif de gain.
        </p>
        <ChoiceList
          legend="Le bot à regarder"
          hideLegend
          options={BOT_OPTIONS}
          value={profile}
          onChange={(value) => {
            setPicked(value);
            launch.clearFailure();
          }}
          disabled={launch.busy}
        />
      </section>

      <section aria-labelledby="titre-quelle-periode">
        <h2 id="titre-quelle-periode" className="text-heading text-ink">
          Sur quelle période ?
        </h2>
        {demos.resource.status === "loading" ? (
          <Loading label="Chargement des démonstrations">
            <div className="mt-3 flex flex-col gap-3">
              <Skeleton className="h-28" />
              <Skeleton className="h-28" />
            </div>
          </Loading>
        ) : demos.resource.status === "error" ? (
          <ErrorState className="mt-3" error={demos.resource.error} title="Les démonstrations n'ont pas pu être chargées" onRetry={demos.reload} />
        ) : demos.resource.data.demos.length === 0 ? (
          <div className="mt-3">
            <EmptyState title="Aucune démonstration n'est disponible pour l'instant.">
              Les cours de ces périodes ne sont pas encore sur cet ordinateur. Réessaie plus tard, ou lance une partie contre un bot : ses décisions te sont
              montrées à la fin.
            </EmptyState>
          </div>
        ) : (
          <ul className="m-0 mt-3 list-none rounded-card border border-line bg-card p-0">
            {demos.resource.data.demos.map((demo) => (
              <li key={demo.id} className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3 border-t border-line p-4 first:border-t-0">
                <div className="min-w-0 flex-1 basis-72">
                  <h3 className="text-sm font-semibold text-ink">{demo.title}</h3>
                  <p className="mt-0.5 max-w-[68ch] text-ink-2">{demo.description}</p>
                  <p className="num mt-2 flex items-center gap-1.5 text-xs text-ink-2">
                    <CalendarDays {...ICON} size={14} className="flex-none" />
                    Du {formatDay(demo.start, "medium")} au {formatDay(demo.end, "medium")}
                  </p>
                  <AssetChips names={demo.instruments.map((instrument) => instrument.name)} />
                </div>
                <Button
                  busy={launch.busy && startedId === demo.id}
                  disabled={launch.busy}
                  onClick={() => {
                    setStartedId(demo.id);
                    void launch.start({ kind: "demo", demoId: demo.id, profile });
                  }}
                  aria-label={`Regarder le ${botName(profile)} jouer : ${demo.title}`}
                >
                  {launch.busy && startedId === demo.id ? null : <Eye {...ICON} />}
                  Regarder le {botName(profile)}
                </Button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-3">
          <LaunchFailure text={launch.failure} />
        </div>
      </section>
    </div>
  );
}
