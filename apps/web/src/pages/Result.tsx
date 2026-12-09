/**
 * Résultat: what the game ended at, what went back to the wallet, the figures that explain it,
 * the curve and every execution. The bot's debrief joins this screen in milestone 2.
 */
import { useCallback, useEffect, useMemo } from "react";
import type { ReactNode } from "react";
import { Wallet } from "lucide-react";
import { Link, useParams } from "react-router";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { useTitle } from "../components/AppShell.tsx";
import { EquityChart } from "../components/EquityChart.tsx";
import type { EquitySeries } from "../components/EquityChart.tsx";
import { FillsList } from "../components/FillsList.tsx";
import { ButtonLink, Delta, ErrorState, ICON, Loading, Skeleton } from "../components/ui.tsx";
import { hasCode } from "../lib/api.ts";
import { useEnv, usePaths, useResource, useWallet } from "../lib/env.tsx";
import { formatDay, formatEur, formatNumber, formatPct, tieSeparators } from "../lib/format.ts";
import { saleResult } from "../lib/labels.ts";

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
          <Skeleton className="h-24" />
          <Skeleton className="h-52" />
        </div>
      </Loading>
    );
  }
  if (result.resource.status === "error") {
    const error = result.resource.error;
    const stillActive = hasCode(error, "session_active");
    return (
      <div className="flex flex-col gap-6">
        <h1 className="text-title text-ink">Résultat de la partie</h1>
        {stillActive ? (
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

  return <ResultContent data={result.resource.data} />;
}

function ResultContent({ data }: { data: SessionResultResponse }) {
  const paths = usePaths();
  const { summary, metrics } = data;
  const gain = summary.equityEur - summary.stakeEur;
  const endedEarly = summary.daysPlayed < summary.totalDays;

  // The result of each sale as the game screen showed it: received minus paid, fees included. The
  // server's own trade figures are before fees, so the three "ventes" tiles are computed from the fills.
  const sales = useMemo(() => data.fills.flatMap((fill) => saleResult(fill)?.resultEur ?? []), [data.fills]);
  const series = useMemo<EquitySeries[]>(() => [{ id: "player", name: "Toi", values: data.equityByDay }], [data.equityByDay]);
  // equityByDay[0] is the day before the first playable day.
  const labels = useMemo(() => data.days.slice(Math.max(0, data.startIndex - 1)), [data.days, data.startIndex]);

  return (
    <div className="flex flex-col gap-10">
      <div>
        <h1 className="text-title text-ink">Partie terminée : {tieSeparators(summary.title)}</h1>
        <p className="mt-3 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-heading font-normal text-ink">
          <span>
            Tu termines avec <strong className="font-semibold">{formatEur(summary.equityEur)}</strong>
          </span>
          <Delta value={metrics.totalReturnPct} digits={1}>
            {formatPct(metrics.totalReturnPct)}
          </Delta>
        </p>
        <p className="mt-2 max-w-[68ch] text-ink-2">
          Tu avais misé {formatEur(summary.stakeEur)}.{" "}
          {gain > 0.004
            ? `Tu as gagné ${formatEur(gain)}.`
            : gain < -0.004
              ? `Tu as perdu ${formatEur(Math.abs(gain))}.`
              : "Tu retrouves exactement ta mise."}{" "}
          {data.voided
            ? "Cette partie a été annulée : les cours reçus pour cette période étaient incohérents. Rien de ce qui s'y est passé ne compte, et ta mise t'a été rendue en entier."
            : endedEarly
              ? `Tu as arrêté la partie au jour ${summary.daysPlayed} sur ${summary.totalDays}.`
              : `Tu as joué les ${summary.totalDays} jours de la période.`}
        </p>
        <p className="mt-4 flex max-w-[68ch] items-start gap-2 rounded-card border border-line bg-card px-4 py-3 text-ink">
          <Wallet {...ICON} size={18} className="mt-0.5 flex-none text-accent-soft" />
          <span>
            <strong className="num font-semibold">{formatEur(data.payoutEur)}</strong> sont revenus dans ton porte-monnaie : ta mise et
            ton résultat ensemble.{" "}
            <Link to={paths.wallet()} className="text-accent-soft">
              Voir le porte-monnaie
            </Link>
          </span>
        </p>
      </div>

      <Breakdown data={data} />

      <section aria-labelledby="titre-chiffres">
        <h2 id="titre-chiffres" className="text-heading text-ink">
          Ta partie en chiffres
        </h2>
        <dl className="m-0 mt-3 grid grid-cols-1 gap-px overflow-hidden rounded-card border border-line bg-line/55 sm:grid-cols-2 lg:grid-cols-3">
          <Metric label="Perte maximale" help="La plus forte baisse de ton portefeuille entre un sommet et le creux qui a suivi.">
            {metrics.maxDrawdownPct > 0.05 ? formatPct(-metrics.maxDrawdownPct) : formatPct(0, { signed: false })}
          </Metric>
          <Metric label="Frais payés" help="Prélevés sur chaque ordre exécuté, à l'achat comme à la vente.">
            {formatEur(metrics.feesEur)}
          </Metric>
          <Metric label="Ordres exécutés" help="Achats et ventes confondus.">
            {formatNumber(metrics.fillCount, { digits: 0 })}
          </Metric>
          <Metric
            label="Ventes gagnantes"
            help={sales.length === 0 ? "Tu n'as rien vendu pendant la partie." : "La part de tes ventes où tu as reçu plus que tu n'avais payé, frais compris."}
          >
            {sales.length === 0 ? "Aucune vente" : formatPct((sales.filter((result) => result > 0).length / sales.length) * 100, { digits: 0, signed: false })}
          </Metric>
          <Metric label="Meilleure vente" help="Reçu moins payé, frais compris, pour ta vente la plus réussie.">
            {sales.length === 0 ? "Aucune vente" : <Delta value={Math.max(...sales)}>{formatEur(Math.max(...sales), { signed: true })}</Delta>}
          </Metric>
          <Metric label="Moins bonne vente" help="Reçu moins payé, frais compris, pour ta vente la moins réussie.">
            {sales.length === 0 ? "Aucune vente" : <Delta value={Math.min(...sales)}>{formatEur(Math.min(...sales), { signed: true })}</Delta>}
          </Metric>
        </dl>
      </section>

      <section aria-labelledby="titre-courbe">
        <h2 id="titre-courbe" className="text-heading text-ink">
          Valeur du portefeuille
        </h2>
        <p className="mt-1 text-ink-2">Jour après jour, à la clôture, comparée à ta mise de départ.</p>
        <div className="mt-3 rounded-card border border-line bg-card p-3 sm:p-4">
          <EquityChart
            series={series}
            labels={labels}
            baseline={summary.stakeEur}
            emptyHint="Tu as terminé la partie avant de jouer le premier jour : il n'y a pas de courbe à tracer."
          />
          <EquityTable values={data.equityByDay} labels={labels} baseline={summary.stakeEur} />
        </div>
      </section>

      <section aria-labelledby="titre-executions">
        <h2 id="titre-executions" className="text-heading text-ink">
          Tes ordres exécutés
        </h2>
        <div className="mt-2 max-w-[720px]">
          <FillsList
            fills={data.fills}
            context={data}
            headingId="titre-executions"
            emptyText="Tu as gardé toute ta mise en liquidités : ton portefeuille n'a ni gagné ni perdu."
          />
        </div>
      </section>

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
    </div>
  );
}

/**
 * Where the gain or the loss comes from: what was sold, what was still held at the end, and the fees.
 * The three add up to the result, so that no part of it is left unexplained.
 */
function Breakdown({ data }: { data: SessionResultResponse }) {
  const { summary, metrics, fills, instruments } = data;
  if (fills.length === 0) return null;

  const gain = summary.equityEur - summary.stakeEur;
  let fromSales = 0;
  let sales = 0;
  const held = new Map<string, number>();
  for (const fill of fills) {
    held.set(fill.instrumentId, (held.get(fill.instrumentId) ?? 0) + (fill.side === "buy" ? fill.qty : -fill.qty));
    const sale = saleResult(fill);
    if (sale) {
      fromSales += sale.resultEur;
      sales += 1;
    }
  }
  const heldNames = instruments.filter((instrument) => (held.get(instrument.id) ?? 0) > 1e-9).map((instrument) => instrument.name);
  // Every figure counts its fees: a sale is "received minus paid". The result does not list the final
  // positions, so their part is what the sales do not explain (their value minus what they had cost).
  // It is taken from the amounts as they are shown, to the cent: the lines then add up exactly on screen.
  const toCents = (value: number): number => Math.round(value * 100) / 100;
  const fromHeld = toCents(toCents(gain) - toCents(fromSales));

  return (
    <section aria-labelledby="titre-origine">
      <h2 id="titre-origine" className="text-heading text-ink">
        D'où vient ce résultat
      </h2>
      <dl className="num m-0 mt-3 max-w-[720px] rounded-card border border-line bg-card">
        {sales > 0 ? (
          <BreakdownRow label={sales > 1 ? `Tes ${sales} ventes` : "Ta vente"} detail="Ce que tu as reçu, moins ce que tu avais payé pour acheter, frais compris.">
            <Delta value={fromSales}>{formatEur(fromSales, { signed: true })}</Delta>
          </BreakdownRow>
        ) : null}
        {heldNames.length > 0 ? (
          <BreakdownRow
            label="Ce que tu détenais encore à la fin"
            detail={`${heldNames.join(", ")} : la valeur au dernier cours de la partie, moins ce que tu avais payé, frais compris.`}
          >
            <Delta value={fromHeld}>{formatEur(fromHeld, { signed: true })}</Delta>
          </BreakdownRow>
        ) : null}
        <BreakdownRow label="Ton résultat" strong>
          <Delta value={gain}>{formatEur(gain, { signed: true })}</Delta>
        </BreakdownRow>
      </dl>
      <p className="mt-2 max-w-[720px] text-xs text-ink-2">
        Les frais ({formatEur(metrics.feesEur)} en tout) sont déjà comptés dans chaque ligne : tu n'as rien à retrancher.
      </p>
    </section>
  );
}

function BreakdownRow({ label, detail, strong = false, children }: { label: string; detail?: string; strong?: boolean; children: ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-t border-line/55 px-4 py-3 first:border-t-0">
      <dt className="min-w-0">
        <span className={strong ? "font-semibold text-ink" : "text-ink"}>{label}</span>
        {detail ? <span className="block text-xs text-ink-2 [font-variant-numeric:normal]">{detail}</span> : null}
      </dt>
      <dd className="m-0 flex-none">{children}</dd>
    </div>
  );
}

function Metric({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return (
    <div className="bg-card p-4">
      <dt className="text-xs text-ink-2">{label}</dt>
      {/* Proportional figures: tabular digits look loose at this size and nothing aligns in a column here. */}
      <dd className="m-0 mt-1 text-price text-ink [&_.num]:[font-variant-numeric:normal]">{children}</dd>
      <dd className="m-0 mt-1 text-xs text-ink-2">{help}</dd>
    </div>
  );
}

/** The curve as a table: every value the chart shows, readable without hovering. */
function EquityTable({
  values,
  labels,
  baseline,
}: {
  values: readonly number[];
  labels: readonly string[] | undefined;
  baseline: number;
}) {
  if (values.length <= 1) return null;
  return (
    <details className="mt-3 border-t border-line/55 pt-3">
      <summary className="inline-flex min-h-11 items-center text-accent-soft desk:min-h-0">Voir les valeurs jour par jour</summary>
      <div className="mt-2 max-h-80 overflow-y-auto">
        <table className="num w-full max-w-[560px] border-collapse text-left">
          <thead>
            <tr className="text-xs text-ink-2">
              <th scope="col" className="sticky top-0 bg-card py-1.5 pr-4 font-medium">
                Jour
              </th>
              <th scope="col" className="sticky top-0 bg-card py-1.5 pr-4 text-right font-medium">
                Valeur
              </th>
              <th scope="col" className="sticky top-0 bg-card py-1.5 text-right font-medium">
                Écart avec la mise
              </th>
            </tr>
          </thead>
          <tbody>
            {values.map((value, index) => {
              const label = labels?.[index];
              const changePct = (value / baseline - 1) * 100;
              return (
                <tr key={index} className="border-t border-line/55">
                  <th scope="row" className="py-1.5 pr-4 font-normal text-ink">
                    {index === 0 ? "Départ" : `Jour ${index}`}
                    {label !== undefined ? <span className="text-ink-2"> · {formatDay(label, "short")}</span> : null}
                  </th>
                  <td className="py-1.5 pr-4 text-right text-ink">{formatEur(value)}</td>
                  <td className="py-1.5 text-right text-ink">{formatPct(changePct)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
