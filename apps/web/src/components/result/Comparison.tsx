/**
 * The player against the bot (when there was one) and against simply holding the assets, on return
 * and on risk: two sentences, a table, and the chart of the curves that carries the same numbers.
 * Every figure of the chart is in the table under it, day by day, for whoever cannot hover.
 */
import { useMemo } from "react";
import type { ReactNode } from "react";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { DRAWDOWN_EXPLANATION, HOLD_EXPLANATION, comparisonRows, comparisonSentence, formatDrawdown } from "../../lib/debrief.ts";
import type { ComparisonRow } from "../../lib/debrief.ts";
import { formatDay, formatEur, formatPct } from "../../lib/format.ts";
import { EquityChart, LineKey } from "../EquityChart.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { Delta } from "../ui.tsx";

const COLUMNS = ["Valeur finale", "Résultat", "Plus forte baisse"] as const;

/** At the end of a line of the chart, where room is short. */
const SHORT_NAMES: Record<ComparisonRow["id"], string> = { player: "Toi", bot: "Bot", hold: "Garder" };

export function Comparison({ data }: { data: SessionResultResponse }) {
  const { summary, opponent } = data;
  const rows = useMemo(() => comparisonRows(data), [data]);
  const series = useMemo<EquitySeries[]>(() => rows.map((row) => ({ id: row.id, name: row.name, shortName: SHORT_NAMES[row.id], values: row.values })), [rows]);
  // equityByDay[0] is the day before the first playable day.
  const labels = useMemo(() => data.days.slice(Math.max(0, data.startIndex - 1)), [data.days, data.startIndex]);
  const player = rows[0];
  const others = rows.slice(1);
  if (!player) return null;

  return (
    <section id="comparaison" tabIndex={-1} aria-labelledby="titre-comparaison" className="scroll-mt-4 outline-none">
      <h2 id="titre-comparaison" className="text-heading text-ink">
        {opponent ? "Toi, le bot et le marché" : "Toi et le marché"}
      </h2>
      <div className="mt-2 flex max-w-[30rem] flex-col gap-2 text-ink">
        {others.length === 0 ? (
          <p>Cette partie n'a pas de point de comparaison.</p>
        ) : (
          others.map((other) => <p key={other.id}>{comparisonSentence(player, other, opponent?.profile ?? null)}</p>)
        )}
      </div>

      {/* A table from 640px. On a phone four columns do not hold: each row becomes a block, its name on a
          line and its three figures under their labels. The roles are written out because a table laid
          out as blocks loses them. */}
      <div className="mt-4 max-w-[760px] rounded-card border border-line bg-card">
        <table role="table" className="num block w-full border-collapse text-left sm:table">
          <caption className="sr-only">Valeur finale, résultat et plus forte baisse de chaque portefeuille</caption>
          <thead role="rowgroup" className="sr-only sm:not-sr-only sm:table-header-group">
            <tr role="row" className="text-xs text-ink-2">
              <th role="columnheader" scope="col" className="px-4 py-2 font-medium">
                <span className="sr-only">Portefeuille</span>
              </th>
              {COLUMNS.map((column) => (
                <th key={column} role="columnheader" scope="col" className="px-2 py-2 text-right font-medium last:pr-4">
                  {column}
                </th>
              ))}
            </tr>
          </thead>
          <tbody role="rowgroup" className="block sm:table-row-group">
            {rows.map((row) => (
              <tr key={row.id} role="row" className="grid grid-cols-3 gap-x-2 border-t border-line/55 px-3 py-2.5 first:border-t-0 sm:table-row sm:first:border-t">
                <th role="rowheader" scope="row" className="col-span-3 mb-1.5 p-0 font-normal sm:mb-0 sm:table-cell sm:px-4 sm:py-2.5">
                  {/* The same stroke as on the chart: the row and its line are tied by more than a colour. */}
                  <span className="flex items-center gap-2">
                    <LineKey id={row.id} width={22} />
                    <span className={row.id === "player" ? "font-semibold text-ink" : "text-ink"}>{row.name}</span>
                  </span>
                </th>
                <Cell label={COLUMNS[0]}>{formatEur(row.finalEur)}</Cell>
                <Cell label={COLUMNS[1]}>
                  <span className="inline-flex sm:justify-end">
                    <Delta value={row.returnPct} digits={1}>
                      {formatPct(row.returnPct)}
                    </Delta>
                  </span>
                </Cell>
                <Cell label={COLUMNS[2]}>{formatDrawdown(row.maxDrawdownPct)}</Cell>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="mt-2 flex max-w-[30rem] flex-col gap-1 text-xs text-ink-2">
        <p>{DRAWDOWN_EXPLANATION}</p>
        {rows.some((row) => row.id === "hold") ? <p>{HOLD_EXPLANATION}</p> : null}
      </div>

      <div className="mt-4 max-w-[760px] rounded-card border border-line bg-card p-3 sm:p-4">
        <h3 className="mb-2 text-sm font-semibold text-ink">Valeur des portefeuilles, jour après jour</h3>
        <EquityChart
          series={series}
          labels={labels}
          baseline={summary.stakeEur}
          emptyHint="La partie s'est terminée avant le premier jour : il n'y a pas de courbe à tracer."
        />
        <EquityTable rows={rows} labels={labels} />
      </div>
    </section>
  );
}

/** One figure of the comparison: a cell of the table, and on a phone a value under its own label. */
function Cell({ label, children }: { label: string; children: ReactNode }) {
  return (
    <td role="cell" className="p-0 text-ink sm:table-cell sm:px-2 sm:py-2.5 sm:text-right sm:last:pr-4">
      {/* The column headers are out of sight on a phone: each value carries its label instead. */}
      <span aria-hidden="true" className="block text-xs text-ink-2 [font-variant-numeric:normal] sm:hidden">
        {label}
      </span>
      {children}
    </td>
  );
}

/** The curves as a table: every value the chart shows, readable without hovering. */
function EquityTable({ rows, labels }: { rows: readonly ComparisonRow[]; labels: readonly string[] }) {
  const count = Math.max(0, ...rows.map((row) => row.values.length));
  if (count <= 1) return null;
  return (
    <details className="mt-3 border-t border-line/55 pt-3">
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-accent-soft desk:min-h-0">Voir les valeurs jour par jour</summary>
      <div className="mt-2 max-h-80 overflow-auto">
        <table className="num w-full border-collapse text-left">
          <thead>
            <tr className="text-xs text-ink-2">
              <th scope="col" className="sticky top-0 bg-card py-1.5 pr-4 font-medium">
                Jour
              </th>
              {rows.map((row) => (
                <th key={row.id} scope="col" className="sticky top-0 bg-card py-1.5 pl-3 text-right font-medium">
                  {row.name}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {Array.from({ length: count }, (_, index) => {
              const label = labels[index];
              return (
                <tr key={index} className="border-t border-line/55">
                  <th scope="row" className="whitespace-nowrap py-1.5 pr-4 font-normal text-ink">
                    {index === 0 ? "Départ" : `Jour ${index}`}
                    {/* On a phone the three amounts need the room: the day keeps its number. */}
                    {label !== undefined ? <span className="hidden text-ink-2 sm:inline"> · {formatDay(label, "short")}</span> : null}
                  </th>
                  {rows.map((row) => {
                    const value = row.values[index];
                    return (
                      <td key={row.id} className="whitespace-nowrap py-1.5 pl-3 text-right text-ink">
                        {value !== undefined ? formatEur(value) : "–"}
                      </td>
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </details>
  );
}
