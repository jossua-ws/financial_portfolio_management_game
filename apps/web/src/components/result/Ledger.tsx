/**
 * The player's own books at the end of a game: where the gain or the loss comes from, what was
 * still held, every order with what became of it, and the figures of the game.
 */
import { useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { gameDayLabel, orderOutcome, orderSaleResult } from "../../lib/debrief.ts";
import { formatEur, formatNumber, formatPct, formatPrice } from "../../lib/format.ts";
import { orderConditionLabel, orderKindLabel, orderSizeLabel, saleResult, unitsLabel } from "../../lib/labels.ts";
import { Delta, EmptyState, TextButton } from "../ui.tsx";

/** The fee rate of the game, read from an execution: the result does not carry it. */
function feeRateOf(data: SessionResultResponse): number {
  for (const fill of data.fills) {
    const notionalEur = fill.qty * fill.price * fill.fx;
    if (notionalEur > 0) return fill.feeEur / notionalEur;
  }
  return 0;
}

/**
 * Where the gain or the loss comes from: what was sold, what was still held at the end, and the fees.
 * The lines add up to the result, so that no part of it is left unexplained.
 */
export function Breakdown({ data }: { data: SessionResultResponse }) {
  const { summary, metrics, fills, instruments, finalPositions } = data;
  if (fills.length === 0) return null;

  const gain = summary.equityEur - summary.stakeEur;
  let fromSales = 0;
  let sales = 0;
  for (const fill of fills) {
    const sale = saleResult(fill);
    if (sale) {
      fromSales += sale.resultEur;
      sales += 1;
    }
  }
  const heldNames = finalPositions.map((position) => instruments.find((instrument) => instrument.id === position.instrumentId)?.name ?? position.instrumentId);
  // Every figure counts its fees: a sale is "received minus paid". The part of what was still held is
  // what the sales do not explain (its value minus what it had cost). It is taken from the amounts as
  // they are shown, to the cent: the lines then add up exactly on screen.
  const toCents = (value: number): number => Math.round(value * 100) / 100;
  const fromHeld = toCents(toCents(gain) - toCents(fromSales));

  return (
    <section aria-labelledby="titre-origine">
      <h3 id="titre-origine" className="text-sm font-semibold text-ink">
        D'où vient ce résultat
      </h3>
      <dl className="num m-0 mt-2 max-w-[760px] rounded-card border border-line bg-card">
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
      <p className="mt-2 max-w-[30rem] text-xs text-ink-2">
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

/** What the player still held when the game ended, valued at the last known prices. */
export function FinalPositions({ data }: { data: SessionResultResponse }) {
  const feeRate = useMemo(() => feeRateOf(data), [data]);
  const endedEarly = data.summary.daysPlayed < data.summary.totalDays;
  return (
    <section aria-labelledby="titre-positions-finales">
      <h3 id="titre-positions-finales" className="text-sm font-semibold text-ink">
        Ce que tu détenais à la fin
      </h3>
      {data.finalPositions.length === 0 ? (
        <EmptyState title="Tu ne détenais plus aucun actif.">
          {data.fills.length === 0 ? "Toute ta mise est restée en liquidités du début à la fin." : "Tout ton portefeuille était en liquidités quand la partie s'est terminée."}
        </EmptyState>
      ) : (
        <>
          <ul className="m-0 mt-1 max-w-[760px] list-none p-0">
            {data.finalPositions.map((position) => {
              const instrument = data.instruments.find((candidate) => candidate.id === position.instrumentId);
              // What these units had cost, purchase fees included, as on the game screen.
              const paidEur = position.costEur * (1 + feeRate);
              const gainEur = position.valueEur - paidEur;
              const gainPct = paidEur > 0 ? (gainEur / paidEur) * 100 : 0;
              return (
                <li key={position.instrumentId} className="border-b border-line/55 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 font-medium text-ink">{instrument?.name ?? position.instrumentId}</p>
                    <span className="num flex-none font-medium text-ink">Valait {formatEur(position.valueEur)}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="num text-xs text-ink-2">
                      {unitsLabel(position.qty, instrument)} · payé {formatEur(paidEur)}, frais compris · dernier cours{" "}
                      {formatPrice(position.price, instrument?.quoteCcy ?? "EUR")}
                    </span>
                    <Delta value={gainEur} className="text-xs">
                      {formatEur(gainEur, { signed: true })} ({formatPct(gainPct)})
                    </Delta>
                  </div>
                </li>
              );
            })}
          </ul>
          <p className="mt-2 max-w-[30rem] text-xs text-ink-2">
            {endedEarly
              ? "Ces positions ont été évaluées au dernier cours du jour où tu as arrêté la partie, et leur valeur est revenue dans ton porte-monnaie."
              : "Ces positions ont été évaluées au dernier cours de la période, et leur valeur est revenue dans ton porte-monnaie."}
          </p>
        </>
      )}
    </section>
  );
}

/** How many orders are listed before the player asks for the rest. */
const ORDERS_SHOWN = 10;

/** Every order of the game, in the order it was placed, with what became of it. */
export function OrdersList({ data }: { data: SessionResultResponse }) {
  const [all, setAll] = useState(false);
  const shown = all ? data.orders : data.orders.slice(0, ORDERS_SHOWN);
  return (
    <section aria-labelledby="titre-ordres-partie">
      <h3 id="titre-ordres-partie" className="text-sm font-semibold text-ink">
        Tous tes ordres
      </h3>
      {data.orders.length === 0 ? (
        <EmptyState title="Tu n'as passé aucun ordre.">Tu as gardé toute ta mise en liquidités : ton portefeuille n'a ni gagné ni perdu.</EmptyState>
      ) : (
        <>
          <ol aria-labelledby="titre-ordres-partie" className="m-0 mt-1 max-w-[760px] list-none p-0">
            {shown.map((order) => {
              const instrument = data.instruments.find((candidate) => candidate.id === order.instrumentId);
              const outcome = orderOutcome(order, data.fills, data);
              const result = orderSaleResult(outcome);
              return (
                <li key={order.id} className="border-b border-line/55 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <p className="min-w-0 font-medium text-ink">
                      {orderKindLabel(order)} · {instrument?.name ?? order.instrumentId}
                    </p>
                    <span className="flex-none text-xs text-ink-2">{outcome.kind === "executed" ? "Exécuté" : outcome.kind === "cancelled" ? "Annulé" : "En attente"}</span>
                  </div>
                  <p className="num mt-0.5 text-xs text-ink-2">
                    Passé {gameDayLabel(data, order.createdDay).replace(/^jour/, "le jour")} : {orderSizeLabel(order, instrument)}, {orderConditionLabel(order, instrument)}
                  </p>
                  <p className="num flex flex-wrap items-baseline justify-between gap-x-3 text-xs text-ink">
                    <span>{outcome.text}</span>
                    {result !== null ? (
                      <span className="flex items-baseline gap-1.5 text-ink-2">
                        Résultat
                        <Delta value={result} className="text-xs">
                          {formatEur(result, { signed: true })}
                        </Delta>
                      </span>
                    ) : null}
                  </p>
                </li>
              );
            })}
          </ol>
          {data.orders.length > ORDERS_SHOWN ? (
            <TextButton className="mt-3" onClick={() => setAll((value) => !value)} aria-expanded={all}>
              {all ? `Ne montrer que les ${ORDERS_SHOWN} premiers` : `Voir les ${data.orders.length - ORDERS_SHOWN} ordres suivants`}
            </TextButton>
          ) : null}
        </>
      )}
    </section>
  );
}

/** The figures of the game that the comparison does not already give: fees, number of orders, the sales. */
export function Figures({ data }: { data: SessionResultResponse }) {
  const { metrics } = data;
  // The result of each sale as the game screen showed it: received minus paid, fees included. The
  // server's own trade figures are before fees, so these are computed from the executions.
  const sales = useMemo(() => data.fills.flatMap((fill) => saleResult(fill)?.resultEur ?? []), [data.fills]);
  return (
    <section aria-labelledby="titre-chiffres">
      <h3 id="titre-chiffres" className="text-sm font-semibold text-ink">
        Ta partie en chiffres
      </h3>
      <dl className="num m-0 mt-2 grid max-w-[760px] grid-cols-[1fr_auto] gap-x-4 rounded-card border border-line bg-card px-4 py-1">
        <Figure label="Frais payés" help="Prélevés sur chaque ordre exécuté, à l'achat comme à la vente.">
          {formatEur(metrics.feesEur)}
        </Figure>
        <Figure label="Ordres exécutés" help="Achats et ventes confondus.">
          {formatNumber(metrics.fillCount, { digits: 0 })}
        </Figure>
        {sales.length === 0 ? (
          <Figure label="Ventes" help="Tu n'as rien vendu pendant la partie.">
            Aucune
          </Figure>
        ) : (
          <>
            <Figure label="Ventes gagnantes" help="La part de tes ventes où tu as reçu plus que tu n'avais payé, frais compris.">
              {formatPct((sales.filter((result) => result > 0).length / sales.length) * 100, { digits: 0, signed: false })}
            </Figure>
            <Figure label="Meilleure vente" help="Reçu moins payé, frais compris.">
              <Delta value={Math.max(...sales)}>{formatEur(Math.max(...sales), { signed: true })}</Delta>
            </Figure>
            <Figure label="Moins bonne vente" help="Reçu moins payé, frais compris.">
              <Delta value={Math.min(...sales)}>{formatEur(Math.min(...sales), { signed: true })}</Delta>
            </Figure>
          </>
        )}
      </dl>
    </section>
  );
}

function Figure({ label, help, children }: { label: string; help: string; children: ReactNode }) {
  return (
    <div className="col-span-2 grid grid-cols-subgrid items-baseline border-t border-line/55 py-2.5 first:border-t-0">
      <dt className="min-w-0">
        <span className="text-ink">{label}</span>
        <span className="block text-xs text-ink-2 [font-variant-numeric:normal]">{help}</span>
      </dt>
      <dd className="m-0 text-right font-semibold text-ink">{children}</dd>
    </div>
  );
}
