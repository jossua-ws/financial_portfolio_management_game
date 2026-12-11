/**
 * The commented demonstration: the game screen with the bot in the player's seat. Same bar, same
 * clock, same charts on the left; on the right, in place of the order ticket, what the bot is
 * doing: the card of the moment told in plain words, its earlier cards, what it holds and the
 * orders it has waiting, read-only, and a lexicon of the terms the cards use.
 *
 * The clock stops on each decision worth reading (the server says when) until the player goes on.
 * "Stopped on a card" is not kept anywhere: it is "the clock is not running and a major card is
 * dated today", which is also what a reload finds. The card sits in the right column and never
 * covers a chart; the clock above stays usable, so every card can be skipped.
 */
import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import { useNavigate } from "react-router";
import { BookOpen, Play, TriangleAlert, X } from "lucide-react";
import { maxDrawdownPct } from "@portfolio-game/engine";
import type { BotProfileId, DecisionCard } from "@portfolio-game/engine";
import type { SessionView } from "@portfolio-game/protocol";
import { LEXICON, cardDayLabel, countCards, countsSentence, daysSincePurchase, describeCard, profileRules } from "../../lib/botCards.ts";
import type { CardContext, CardText } from "../../lib/botCards.ts";
import { HOLD_EXPLANATION, HOLD_NAME, comparisonSentence, demoBenchmark } from "../../lib/debrief.ts";
import type { ComparisonRow } from "../../lib/debrief.ts";
import { forgetDemo, rememberDemo } from "../../lib/demoMemory.ts";
import { useEnv, usePaths } from "../../lib/env.tsx";
import { formatDay, formatEur, formatEurWhole, formatPct, formatPrice } from "../../lib/format.ts";
import { botName, opponentLabel, orderConditionLabel, orderKindLabel, orderSizeLabel, unitsLabel } from "../../lib/labels.ts";
import { sectionLink, showSection } from "../../lib/scroll.ts";
import { daysPlayed, instrumentOf, quoteOf } from "../../lib/sessionView.ts";
import { discardGame, dismissProblem, finishGame, pause, play, selectInstrument, useGame } from "../../stores/game.ts";
import { ConfirmDialog } from "../ConfirmDialog.tsx";
import type { EquitySeries } from "../EquityChart.tsx";
import { GameBar } from "../game/GameBar.tsx";
import { GAME_FRAME, GAME_GRID, GAME_SIDE, SIDE_FOOT } from "../game/layout.ts";
import { MarketPane } from "../game/MarketPane.tsx";
import { Button, ButtonLink, Delta, EmptyState, Hint, ICON, TextButton, cx } from "../ui.tsx";
import { CardPanel, CardRow } from "./CardView.tsx";

/** How many earlier cards are listed before the player asks for the rest. */
const EARLIER_SHOWN = 6;

const CARD_ANCHOR = "fiche-bot";
const LEXICON_ANCHOR = "lexique";

/** The way into the lexicon from wherever its terms are read: it sits at the end of the column. */
function LexiconLink({ className }: { className?: string }) {
  return (
    <TextButton onClick={() => showSection(LEXICON_ANCHOR)} className={cx("flex-none gap-1", className)}>
      <BookOpen {...ICON} size={14} />
      Lexique
    </TextButton>
  );
}

function capitalized(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function DemoScreen({ view, footnote }: { view: SessionView; footnote: ReactNode }) {
  const selectedId = useGame((state) => state.selectedId);
  const problem = useGame((state) => state.problem);
  const playing = useGame((state) => state.playing);
  const advancing = useGame((state) => state.advancing);
  const synced = useGame((state) => state.synced);
  const finishing = useGame((state) => state.finishing);
  const { api, base } = useEnv();
  const paths = usePaths();
  const navigate = useNavigate();
  const [leaving, setLeaving] = useState(false);
  const [allEarlier, setAllEarlier] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [finishError, setFinishError] = useState<string | null>(null);

  const profile: BotProfileId = view.bot?.profile ?? "balanced";
  const cards = useMemo(() => view.cards ?? [], [view.cards]);
  const active = view.status === "active";

  // A demonstration left by the home button goes on existing: the page where they are chosen offers
  // to go back to it. Once it is over there is nothing to resume.
  const sessionId = view.sessionId;
  useEffect(() => {
    if (active) rememberDemo(base, sessionId);
    else forgetDemo(base);
  }, [active, base, sessionId]);

  const instrument = (selectedId !== null ? instrumentOf(view, selectedId) : undefined) ?? view.instruments[0];
  const instrumentId = instrument?.id ?? "";
  const fills = useMemo(() => view.fills.filter((fill) => fill.instrumentId === instrumentId), [view.fills, instrumentId]);
  const orders = useMemo(() => view.account.openOrders.filter((order) => order.instrumentId === instrumentId), [view.account.openOrders, instrumentId]);
  // In a demonstration the books are the bot's: its curve keeps the bot's colour and dashes.
  const equitySeries = useMemo<EquitySeries[]>(() => [{ id: "bot", name: opponentLabel(profile), shortName: "Bot", values: view.equityByDay }], [view.equityByDay, profile]);

  const firstCardId = cards[0]?.id ?? null;
  const contextOf = (card: DecisionCard): CardContext => ({
    instrument: instrumentOf(view, card.instrumentId),
    profile,
    startIndex: view.startIndex,
    days: view.days,
    // In a demonstration the books on screen are the bot's own.
    fills: view.fills,
    // The very first card explains each term it uses; the following ones use them bare.
    introduce: card.id === firstCardId,
    heldDays: daysSincePurchase(card, cards),
  });

  // The cards worth stopping on that are dated today, read one at a time.
  const todays = useMemo(() => cards.filter((card) => card.importance === "major" && card.day === view.day), [cards, view.day]);
  const [reading, setReading] = useState({ day: view.day, index: 0 });
  const index = reading.day === view.day ? Math.min(reading.index, Math.max(0, todays.length - 1)) : 0;
  // The clock stopped on a decision: until the player goes on, that card is the card of the moment.
  const stopped = active && !playing && !advancing && todays.length > 0;
  const lastMajor = cards.findLast((card) => card.importance === "major");
  const shown: DecisionCard | undefined = stopped ? todays[index] : lastMajor;
  const shownId = shown?.id ?? null;
  const shownInstrumentId = shown?.instrumentId ?? null;

  // The chart follows the card being read: its asset comes on screen when the card changes (the clock
  // stopped on a decision, the next card of the day was asked for), and only then. Between two cards
  // the player looks at whichever asset they pick: nothing brings the chart back.
  useEffect(() => {
    if (shownInstrumentId !== null) selectInstrument(shownInstrumentId);
  }, [shownId, shownInstrumentId]);

  if (!instrument) return <p className="p-6 text-ink-2">Cette démonstration ne contient aucun actif.</p>;

  const quote = quoteOf(view, instrument.id);
  const today = view.days[view.day];
  const shownText: CardText | null = shown ? describeCard(shown, contextOf(shown)) : null;
  // While the demonstration runs, the card of the moment is read above the list and the list holds
  // the others. Once it is over the summary takes that place: the list then holds every card.
  // "Previous" means read: the decisions of the day that are still to come under "Fiche suivante"
  // stay out of the list until their turn.
  const unread = new Set(stopped ? todays.slice(index + 1).map((card) => card.id) : []);
  const earlier = cards.filter((card) => !active || (card.id !== shownId && !unread.has(card.id))).reverse();
  const earlierShown = allEarlier ? earlier : earlier.slice(0, EARLIER_SHOWN);
  const hasNext = stopped && index < todays.length - 1;
  // The line under the clock names the button that is on screen: "Fiche suivante" while decisions of the day remain.
  const goOn = hasNext ? "Fiche suivante" : "Continuer";

  const leave = async (): Promise<void> => {
    pause();
    setLeaving(true);
    // Nothing was staked: whether or not the server confirms, the demonstration is over for the player.
    await discardGame(api, view.sessionId);
    forgetDemo(base);
    void navigate(paths.demos(), { replace: true });
  };

  // Ending a demonstration cannot be undone, like ending a game: it asks first.
  const played = daysPlayed(view);
  const openConfirm = (): void => {
    pause();
    setFinishError(null);
    setConfirming(true);
  };
  const confirmFinish = async (): Promise<void> => {
    setFinishError(null);
    const outcome = await finishGame();
    if (outcome.ok) {
      setConfirming(false);
      return;
    }
    setFinishError(
      outcome.reason === "offline"
        ? "Connexion interrompue : la démonstration n'a pas pu être terminée. Réessaie dès qu'elle est rétablie."
        : "Le serveur n'a pas confirmé la fin de la démonstration. Réessaie dans un instant.",
    );
  };

  return (
    <div className={GAME_FRAME}>
      <GameBar
        view={view}
        onFinish={openConfirm}
        onDiscard={() => void leave()}
        demo={{
          leaving,
          notice:
            stopped && shownText ? (
              <>
                {shownText.title}
                {todays.length > 1 ? ` (décision ${index + 1} sur ${todays.length} ce jour-là)` : null}. Lis sa fiche, puis clique sur «&nbsp;{goOn}&nbsp;».{" "}
                {/* On a phone the card is under the charts: the link leads to it, with a target a finger can hit. */}
                <a {...sectionLink(CARD_ANCHOR)} className="-my-3.5 inline-flex min-h-11 items-center text-accent-soft sm:hidden">
                  Voir la fiche
                </a>
              </>
            ) : null,
        }}
        quoteLine={
          <>
            <span className="font-semibold text-ink">{instrument.name}</span>
            <span className="text-ink">{quote ? formatPrice(quote.price, instrument.quoteCcy) : "–"}</span>
            {quote && !quote.openToday ? (
              <span>marché fermé</span>
            ) : quote && quote.changePct !== null ? (
              <Delta value={quote.changePct} digits={1} className="text-xs">
                {formatPct(quote.changePct)}
              </Delta>
            ) : null}
            {today !== undefined ? <span>· {formatDay(today, "weekday")}</span> : null}
          </>
        }
      />

      {problem ? (
        <div role="alert" className="flex flex-none items-start gap-2 border-b border-line bg-raised px-4 py-2.5 text-ink">
          <TriangleAlert {...ICON} className="mt-0.5 flex-none text-down" />
          <p className="min-w-0 flex-1">{problem}</p>
          <button
            type="button"
            onClick={dismissProblem}
            aria-label="Fermer ce message"
            className="-my-2 inline-flex h-11 w-11 flex-none items-center justify-center rounded-control text-ink-2 hover:text-ink desk:my-0 desk:h-7 desk:w-7"
          >
            <X {...ICON} />
          </button>
        </div>
      ) : null}

      <div className={GAME_GRID}>
        <MarketPane
          view={view}
          instrument={instrument}
          onSelect={selectInstrument}
          fills={fills}
          orders={orders}
          equityTitle={`Valeur du portefeuille du ${botName(profile)}`}
          equitySeries={equitySeries}
          equityEmptyHint="La courbe du bot se dessine à partir du premier jour. Lance la lecture pour commencer."
          equityNote={`Le trait horizontal est la somme de départ du bot (${formatEurWhole(view.stakeEur)}) : au-dessus, il gagne ; en dessous, il perd.`}
        />

        <div data-pane="side" className={GAME_SIDE}>
          {active ? (
            // On a phone the link of the bar leads here: the margin keeps the title clear of the part of the bar that stays on screen.
            <section id={CARD_ANCHOR} aria-labelledby="titre-fiche" aria-live="polite" className="scroll-mt-56 sm:scroll-mt-4">
              {/* The title, where the reading stands among the decisions of the day, and the way to the
                  lexicon: the cards use terms of the trade, and their explanation is one click from here. */}
              <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <h2 id="titre-fiche" className="text-sm font-semibold text-ink">
                  {stopped ? "La décision du bot" : "Sa dernière décision"}
                </h2>
                <div className="flex items-baseline gap-3">
                  {stopped && todays.length > 1 ? (
                    <p className="num text-xs text-ink-2">
                      Fiche {index + 1} sur {todays.length}
                    </p>
                  ) : null}
                  <LexiconLink />
                </div>
              </div>
              {shownText ? (
                <>
                  <div className="mt-2">
                    <CardPanel text={shownText} />
                  </div>
                  {stopped ? (
                    // The way to go on stays in view while the card is read: it sticks to the bottom of the
                    // column (or of the window, on a phone), and the card scrolls under it.
                    <div className={cx(SIDE_FOOT, "mt-2 flex flex-wrap items-center gap-x-3 gap-y-1")}>
                      {hasNext ? (
                        <Button onClick={() => setReading({ day: view.day, index: index + 1 })}>Fiche suivante</Button>
                      ) : (
                        <Button onClick={play} disabled={!synced}>
                          <Play {...ICON} />
                          Continuer
                        </Button>
                      )}
                      {index > 0 ? <TextButton onClick={() => setReading({ day: view.day, index: index - 1 })}>Fiche précédente</TextButton> : null}
                      <p className="min-w-0 flex-1 basis-40 text-xs text-ink-2">
                        {hasNext ? "Il a pris plusieurs décisions ce jour-là." : "Relance les jours jusqu'à sa prochaine décision."}
                      </p>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs text-ink-2">
                      {playing
                        ? "La lecture s'arrêtera à sa prochaine décision importante."
                        : "Lance la lecture, en haut : elle s'arrêtera à sa prochaine décision importante."}
                    </p>
                  )}
                </>
              ) : (
                <EmptyState title="Le bot n'a encore rien décidé.">
                  Aucun actif ne remplit sa règle d'achat pour l'instant. Lance la lecture, en haut : elle s'arrêtera à sa première décision.
                </EmptyState>
              )}
            </section>
          ) : (
            <Summary view={view} profile={profile} cards={cards} />
          )}

          <section aria-labelledby="titre-fiches">
            <h2 id="titre-fiches" className="text-sm font-semibold text-ink">
              {active ? "Ses fiches précédentes" : "Toutes ses fiches"}
            </h2>
            {earlier.length === 0 ? (
              <EmptyState title="Aucune autre fiche pour l'instant.">Chaque décision du bot s'ajoute ici, la plus récente en haut. Ouvre une fiche pour la relire.</EmptyState>
            ) : (
              <>
                <ul className="m-0 mt-1 list-none p-0">
                  {earlierShown.map((card) => {
                    const context = contextOf(card);
                    return (
                      <CardRow
                        key={card.id}
                        text={describeCard(card, context)}
                        meta={capitalized(cardDayLabel(context, card.day))}
                        // Opening an earlier card to read it brings its asset on the chart, like the card of the moment does.
                        onOpen={() => selectInstrument(card.instrumentId)}
                      />
                    );
                  })}
                </ul>
                {earlier.length > EARLIER_SHOWN ? (
                  <TextButton className="mt-2" onClick={() => setAllEarlier((value) => !value)} aria-expanded={allEarlier}>
                    {allEarlier ? "Ne montrer que les plus récentes" : `Voir les ${earlier.length - EARLIER_SHOWN} fiches précédentes`}
                  </TextButton>
                ) : null}
              </>
            )}
          </section>

          <Books view={view} />
          <Lexicon backToCard={active && shownText !== null} />
          <footer className="hidden border-t border-line pt-4 text-xs text-ink-2 sm:block">{footnote}</footer>
        </div>
      </div>

      <ConfirmDialog
        open={confirming}
        title="Terminer la démonstration maintenant ?"
        confirmLabel="Terminer et voir le bilan"
        cancelLabel="Continuer à regarder"
        busy={finishing}
        error={finishError}
        onConfirm={() => void confirmFinish()}
        onCancel={() => setConfirming(false)}
      >
        <p className="num">
          {played === 0
            ? `Le bot n'a encore joué aucun des ${view.totalDays} jours de la période.`
            : `Le bot en est au jour ${played} sur ${view.totalDays} : il reste ${view.totalDays - played} ${view.totalDays - played > 1 ? "jours" : "jour"} à regarder.`}
        </p>
        <p>
          Si tu la termines ici, elle s'arrête pour de bon : tu verras le bilan du bot sur les jours déjà joués, et tu ne pourras pas la reprendre. Ses ordres en
          attente sont annulés.
        </p>
      </ConfirmDialog>
    </div>
  );
}

/** The end of a demonstration: what the bot ended at, what it did, its rules, and the way to play against it. */
function Summary({ view, profile, cards }: { view: SessionView; profile: BotProfileId; cards: readonly DecisionCard[] }) {
  const paths = usePaths();
  const played = daysPlayed(view);
  const returnPct = view.stakeEur > 0 ? (view.account.equityEur / view.stakeEur - 1) * 100 : 0;
  const drawdown = maxDrawdownPct(view.equityByDay);
  const bot = botName(profile);
  // A result alone cannot be judged: beside it, what simply holding the same assets over the same
  // days would have given, on return and on the fall on the way, as on the result page of a game.
  const hold = useMemo(() => demoBenchmark(view), [view]);
  const botRow: ComparisonRow = { id: "bot", name: opponentLabel(profile), finalEur: view.account.equityEur, returnPct, maxDrawdownPct: drawdown, values: view.equityByDay };
  const holdRow: ComparisonRow | null = hold ? { id: "hold", name: HOLD_NAME, finalEur: hold.finalEur, returnPct: hold.returnPct, maxDrawdownPct: hold.maxDrawdownPct, values: [] } : null;
  return (
    <section aria-labelledby="titre-bilan" role="status">
      <h2 id="titre-bilan" className="text-heading text-ink">
        La démonstration est terminée
      </h2>
      <p className="num mt-2 flex flex-wrap items-baseline gap-x-2 text-ink">
        <span>
          Le {bot} termine avec <strong className="font-semibold">{formatEur(view.account.equityEur)}</strong>
        </span>
        <Delta value={returnPct} digits={1}>
          {formatPct(returnPct)}
        </Delta>
      </p>
      <p className="num mt-1 max-w-[68ch] text-ink-2">
        Il était parti de {formatEurWhole(view.stakeEur)}.{" "}
        {played < view.totalDays ? `Tu as arrêté la démonstration au jour ${played} sur ${view.totalDays}.` : `Il a joué les ${view.totalDays} jours de la période.`}{" "}
        {drawdown > 0.05 ? `Au pire moment, son portefeuille avait reculé de ${formatPct(drawdown, { signed: false })} depuis un sommet.` : null}
      </p>
      <p className="num mt-2 max-w-[68ch] text-ink">Ce qu'il a fait : {countsSentence(countCards(cards, view.fills))}.</p>

      {/* One sentence, short enough to leave the invitation below in view: it carries the two results and the two falls. */}
      {holdRow ? (
        <>
          <p className="num mt-2 max-w-[68ch] text-ink">{comparisonSentence(botRow, holdRow, null, "bot")}</p>
          <p className="mt-1 max-w-[68ch] text-xs text-ink-2">{HOLD_EXPLANATION}</p>
        </>
      ) : null}

      {/* The invitation comes before the reminder of the rules: it is what the screen is for, and it must not wait under a list. */}
      <p className="mt-4 max-w-[68ch] text-ink">À toi de jouer : choisis une période, mise, et mesure-toi au {bot}. Tu verras sa courbe à côté de la tienne.</p>
      <div className="mt-3 flex flex-wrap gap-2">
        <ButtonLink to={paths.playAgainst(profile)}>
          <Play {...ICON} />
          Jouer contre le {bot}
        </ButtonLink>
        <ButtonLink to={paths.demos()} variant="secondary">
          Une autre démonstration
        </ButtonLink>
      </div>

      <div className="mt-5 flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h3 className="text-sm font-semibold text-ink">Ses règles, en cinq lignes</h3>
        <LexiconLink />
      </div>
      <ul className="m-0 mt-1 flex max-w-[68ch] list-disc flex-col gap-1 pl-5 text-ink-2">
        {profileRules(profile).map((rule) => (
          <li key={rule}>{rule}</li>
        ))}
      </ul>
    </section>
  );
}

/** What the bot holds and the orders it has waiting. Read-only: in a demonstration, the bot places the orders. */
function Books({ view }: { view: SessionView }) {
  const { account } = view;
  return (
    <>
      <section aria-labelledby="titre-positions-bot">
        <h2 id="titre-positions-bot" className="text-sm font-semibold text-ink">
          Ce que détient le bot
        </h2>
        {account.positions.length === 0 ? (
          <EmptyState title="Le bot ne détient aucun actif.">Tout son portefeuille est en liquidités : sa valeur ne bouge pas tant qu'il n'achète rien.</EmptyState>
        ) : (
          <ul className="m-0 mt-1 list-none p-0">
            {account.positions.map((position) => {
              const instrument = instrumentOf(view, position.instrumentId);
              const name = instrument?.name ?? position.instrumentId;
              // What these units cost, purchase fees included, as on the game screen.
              const paidEur = position.costEur * (1 + view.feeRate);
              const gainEur = position.valueEur - paidEur;
              const gainPct = paidEur > 0 ? (gainEur / paidEur) * 100 : 0;
              return (
                <li key={position.instrumentId} className="border-b border-line/55 py-2.5">
                  <div className="flex items-baseline justify-between gap-3">
                    <button
                      type="button"
                      onClick={() => selectInstrument(position.instrumentId)}
                      className="-my-3 inline-flex min-h-11 min-w-0 items-center rounded-sm text-left font-medium text-ink hover:underline desk:my-0 desk:min-h-0"
                    >
                      <span className="truncate">{name}</span>
                    </button>
                    <span className="num flex-none font-medium text-ink">Vaut {formatEur(position.valueEur)}</span>
                  </div>
                  <div className="mt-0.5 flex flex-wrap items-baseline justify-between gap-x-3">
                    <span className="num text-xs text-ink-2">Payé {formatEur(paidEur)}, frais compris</span>
                    <Delta value={gainEur} className="text-xs">
                      {formatEur(gainEur, { signed: true })} ({formatPct(gainPct)})
                    </Delta>
                  </div>
                  <p className="num mt-0.5 text-xs text-ink-2">
                    {unitsLabel(position.qty, instrument)} · prix d'achat moyen {formatPrice(position.avgPriceNative, instrument?.quoteCcy ?? "EUR")}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <dl className="num m-0 mt-2 grid grid-cols-[1fr_auto] gap-x-3 gap-y-1">
          <dt className="text-ink-2">Liquidités (argent non investi)</dt>
          <dd className="m-0 text-right text-ink">{formatEur(account.cashEur)}</dd>
          <dt className="font-semibold text-ink">Valeur du portefeuille</dt>
          <dd className="m-0 text-right font-semibold text-ink">{formatEur(account.equityEur)}</dd>
        </dl>
      </section>

      <section aria-labelledby="titre-ordres-bot">
        <h2 id="titre-ordres-bot" className="text-sm font-semibold text-ink">
          Ses ordres en attente
        </h2>
        {account.openOrders.length === 0 ? (
          <EmptyState title="Aucun ordre en attente.">Ses stop-loss et ses objectifs de gain apparaissent ici, et sur le graphique, tant qu'ils attendent leur prix.</EmptyState>
        ) : (
          <ul className="m-0 mt-1 list-none p-0">
            {account.openOrders.map((order) => {
              const instrument = instrumentOf(view, order.instrumentId);
              return (
                <li key={order.id} className="border-b border-line/55 py-2">
                  <p className="min-w-0 font-medium text-ink">
                    {orderKindLabel(order)} · {instrument?.name ?? order.instrumentId}
                  </p>
                  <p className="num text-xs text-ink-2">
                    {orderSizeLabel(order, instrument)}, {orderConditionLabel(order, instrument)}
                  </p>
                </li>
              );
            })}
          </ul>
        )}
        <Hint className="mt-2">Dans une démonstration, c'est le bot qui passe les ordres : tu regardes, tu ne peux rien acheter ni vendre.</Hint>
      </section>
    </>
  );
}

/**
 * The terms the cards use, each explained once. Every entry opens in place. The section sits at the
 * end of the column and is reached from its top (`LexiconLink`); `backToCard` offers the way back to
 * the card that was being read.
 */
function Lexicon({ backToCard }: { backToCard: boolean }) {
  return (
    // On a phone the margin keeps the title clear of the part of the bar that stays on screen.
    <section id={LEXICON_ANCHOR} tabIndex={-1} aria-labelledby="titre-lexique" className="scroll-mt-56 outline-none sm:scroll-mt-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="titre-lexique" className="text-sm font-semibold text-ink">
          Lexique
        </h2>
        {backToCard ? <TextButton onClick={() => showSection(CARD_ANCHOR)}>Revenir à la fiche</TextButton> : null}
      </div>
      <p className="text-xs text-ink-2">Les mots que les fiches emploient. Ouvre celui que tu ne connais pas.</p>
      <ul className="m-0 mt-1 list-none p-0">
        {LEXICON.map((entry) => (
          <li key={entry.id} className="border-b border-line/55">
            <details className="group/term">
              <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-3 py-2 text-ink desk:min-h-9 [&::-webkit-details-marker]:hidden">
                <span className="font-medium">{entry.term}</span>
                <span aria-hidden="true" className="text-xs text-accent-soft group-open/term:hidden">
                  Définition
                </span>
              </summary>
              <p className="max-w-[68ch] pb-2.5 text-ink-2">{entry.definition}</p>
            </details>
          </li>
        ))}
      </ul>
    </section>
  );
}
