/**
 * What the bot did, revealed once the game is over: its cards in order, each with the execution it
 * led to. During the game only its curve was shown; here the curve stays in view above the list,
 * and the card being looked at (hovered, focused or opened) points at its day on it.
 */
import { useMemo, useState } from "react";
import type { DecisionCard } from "@portfolio-game/engine";
import type { OpponentResult, SessionResultResponse } from "@portfolio-game/protocol";
import { cardDayLabel, cardFill, countCards, countsSentence, daysSincePurchase, describeCard } from "../../lib/botCards.ts";
import type { CardContext } from "../../lib/botCards.ts";
import { gameDayLabel } from "../../lib/debrief.ts";
import { formatEur, formatPrice } from "../../lib/format.ts";
import { ALL_FEES_INCLUDED, botName, opponentLabel, outcomeText, saleResult, unitsLabel } from "../../lib/labels.ts";
import { CardRow } from "../demo/CardView.tsx";
import { EquityChart } from "../EquityChart.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { TextButton } from "../ui.tsx";

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function BotReveal({ data, opponent }: { data: SessionResultResponse; opponent: OpponentResult }) {
  const [pointed, setPointed] = useState<string | null>(null);
  const [withMinor, setWithMinor] = useState(false);
  const bot = botName(opponent.profile);

  const series = useMemo<EquitySeries[]>(
    () => [
      { id: "player", name: "Toi", values: data.equityByDay },
      { id: "bot", name: opponentLabel(opponent.profile), shortName: "Bot", values: opponent.equityByDay },
    ],
    [data.equityByDay, opponent.equityByDay, opponent.profile],
  );
  const labels = useMemo(() => data.days.slice(Math.max(0, data.startIndex - 1)), [data.days, data.startIndex]);

  const minorCount = opponent.cards.filter((card) => card.importance === "minor").length;
  const cards = withMinor ? opponent.cards : opponent.cards.filter((card) => card.importance === "major");
  const pointedCard = pointed !== null ? opponent.cards.find((card) => card.id === pointed) : undefined;
  // equityByDay[0] is the day before the first playable day: that is also where the first decisions are dated.
  const highlight = pointedCard ? Math.max(0, pointedCard.day - (data.startIndex - 1)) : null;

  const firstCardId = opponent.cards[0]?.id ?? null;
  const contextOf = (card: DecisionCard): CardContext => ({
    instrument: data.instruments.find((instrument) => instrument.id === card.instrumentId),
    profile: opponent.profile,
    startIndex: data.startIndex,
    days: data.days,
    // A result stored before the cards carried their net result is read from the bot's executions.
    fills: opponent.fills,
    // The first card of the list explains the terms the others use bare.
    introduce: card.id === firstCardId,
    heldDays: daysSincePurchase(card, opponent.cards),
  });

  const held = opponent.finalPositions.map((position) => data.instruments.find((instrument) => instrument.id === position.instrumentId)?.name ?? position.instrumentId);

  return (
    <section id="bot" tabIndex={-1} aria-labelledby="titre-bot" className="scroll-mt-4 outline-none">
      <h2 id="titre-bot" className="text-heading text-ink">
        Ce que le {bot} a fait
      </h2>
      <p className="mt-2 max-w-[30rem] text-ink">
        Pendant la partie, tu ne voyais que sa courbe. Voici ses décisions, dans l'ordre : {countsSentence(countCards(opponent.cards, opponent.fills))}.{" "}
        {held.length === 0 ? "À la fin, il ne détenait plus aucun actif : tout était en liquidités." : `À la fin, il détenait encore ${held.join(", ")}.`}
      </p>

      {opponent.cards.length === 0 ? (
        <p className="mt-2 max-w-[30rem] text-ink-2">
          Aucun actif n'a rempli sa règle d'achat pendant ces {data.summary.daysPlayed} jours : il a gardé toute sa mise en liquidités.
        </p>
      ) : (
        <div className="mt-3 max-w-[760px]">
          {/* The curves stay in view while the list is read: a card points at its day on them. */}
          <div className="sticky top-0 z-10 -mx-1 bg-page px-1 pb-2 pt-1">
            <div className="rounded-card border border-line bg-card px-3 pb-1 pt-2 sm:px-4">
              <EquityChart
                series={series}
                labels={labels}
                baseline={data.summary.stakeEur}
                height={150}
                highlight={highlight}
                note="Ouvre une fiche, ou survole-la : le jour de sa décision est repéré sur les deux courbes."
                emptyHint="La partie s'est terminée avant le premier jour : il n'y a pas de courbe à tracer."
              />
            </div>
          </div>

          <ol className="m-0 list-none p-0">
            {cards.map((card) => {
              const context = contextOf(card);
              const text = describeCard(card, context);
              const fill = cardFill(card, opponent.fills);
              const currency = context.instrument?.quoteCcy ?? "EUR";
              // The card of a sale gave an estimate at the last price: the execution says what the sale really brought, every fee counted.
              const sold = fill ? saleResult(fill) : null;
              const executed =
                card.kind === "decision" && card.action !== "move_stop"
                  ? fill
                    ? `Exécuté le ${gameDayLabel(data, fill.day)} : ${unitsLabel(fill.qty, context.instrument)} à ${formatPrice(fill.price, currency)}, ${fill.side === "buy" ? `payé ${formatEur(-fill.cashDeltaEur)} frais compris` : `reçu ${formatEur(fill.cashDeltaEur)} frais déduits`}.` +
                      (sold ? ` Résultat : ${outcomeText(sold.resultEur)}, ${ALL_FEES_INCLUDED}.` : "")
                    : "Cet ordre n'a pas été exécuté avant la fin de la partie."
                  : null;
              return (
                <CardRow
                  key={card.id}
                  text={text}
                  meta={capitalized(cardDayLabel(context, card.day))}
                  extra={executed !== null ? <p className="num mt-2 max-w-[30rem] text-xs text-ink-2">{executed}</p> : undefined}
                  onPoint={() => setPointed(card.id)}
                  onUnpoint={() => setPointed((current) => (current === card.id ? null : current))}
                />
              );
            })}
          </ol>
          {minorCount > 0 ? (
            <TextButton className="mt-3" onClick={() => setWithMinor((value) => !value)} aria-expanded={withMinor}>
              {withMinor
                ? "Ne montrer que les décisions importantes"
                : `Afficher aussi ${minorCount > 1 ? `ses ${minorCount} stop-loss remontés` : "son stop-loss remonté"}`}
            </TextButton>
          ) : null}
        </div>
      )}
    </section>
  );
}
