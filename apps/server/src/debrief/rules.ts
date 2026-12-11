/**
 * The analysis of a finished game written by rules: always available, at once, without network.
 * Most players never turn the AI on, so this text is the debrief: it has to read well on its own.
 *
 * French, addressed to the player ("tu"), for a beginner: every sentence is built from a figure, a
 * date or an asset of the game, and each technical word is explained where it first appears.
 * Pure: the same result always gives the same text.
 *
 * What every sentence here is held to:
 * - a sale is told by one figure, the one the rest of the page shows: its result with every fee
 *   counted, to the cent;
 * - an amount that did not change hands (what a stop would have left, what keeping would have
 *   brought) is told as an estimate of the game, with what it is measured against;
 * - a percentage says what it measures: the fall of a price is not the result of a position;
 * - a cause is only given when the result establishes it; otherwise the gap is stated alone;
 * - two figures closer than half a point are told as about the same;
 * - an advice can be followed with what the game shows: the candles and the price, the order form
 *   with its stop-loss and its target, the positions, the opponent's curve, the demonstration. The
 *   game screen shows no RSI and no moving average.
 */
import type { DecisionCard, Finding } from "@portfolio-game/engine";
import { DETECTOR_THRESHOLDS } from "@portfolio-game/engine";
import type { DebriefContent, SessionResultResponse } from "@portfolio-game/protocol";
import { FEE_RATE } from "../sessions/presets.ts";
import type { BotFacts, DebriefFacts, PositionFact, SaleFact } from "./facts.ts";
import { debriefFacts } from "./facts.ts";
import { clip, count, day, euros, figure, list, money, percent, points, price, signedMoney, signedPercent, times, wholePercent } from "./format.ts";

/** The bounds of the protocol's `DebriefContent`, in characters and in items. */
export const DEBRIEF_LIMITS = {
  headline: 200,
  summary: 1200,
  comparison: 900,
  pointTitle: 90,
  pointDetail: 600,
  lesson: 400,
  nextStep: 300,
  points: 3,
  nextSteps: 3,
} as const;

/** The benchmark, by the one name the interface gives it. */
export const BENCHMARK_NAME = "« acheter et garder »";

/**
 * Two returns, or two falls, closer than this many points are told as about the same: nothing is
 * read into a gap that small (-6.4 % against -6.3 % is not "more risk").
 */
export const SAME_POINTS = 0.5;

type Point = DebriefContent["strengths"][number];
type Mistake = DebriefContent["mistakes"][number];

const T = DETECTOR_THRESHOLDS;

/** A return this close to zero, in points, is told as neither a gain nor a loss. */
const FLAT_POINTS = 0.1;
/** A result this close to the benchmark, in points of return, is told as close rather than as better or worse. */
const CLOSE_POINTS = 1.5;
/** An asset is told as carrying too much of the stake from this many points above an equal share. */
const OVERWEIGHT_POINTS = 10;
/** Cash is told as a part of the portfolio from this share of it, in percent. */
const CASH_SHARE_PCT = 10;

/** Joins the sentences that exist. */
function text(...sentences: (string | false | null | undefined)[]): string {
  return sentences.filter((sentence): sentence is string => typeof sentence === "string" && sentence !== "").join(" ");
}

/** "le 3 mars 2020", or nothing when the day is not known. */
function on(date: string | null): string {
  return date === null ? "" : `le ${day(date)}`;
}

function evidence(finding: Finding, key: string): number {
  return finding.evidence[key] ?? 0;
}

/** An amount as it is displayed: to the cent, and never a negative zero. */
function cents(amountEur: number): number {
  return Math.round(amountEur * 100) / 100 + 0;
}

/** "un gain de 12,40 €", "une perte de 133,65 €": what a sale brought, every fee counted, to the cent. */
function gainOrLoss(netEur: number): string {
  const shown = cents(netEur);
  if (shown > 0) return `un gain de ${money(shown)}`;
  if (shown < 0) return `une perte de ${money(-shown)}`;
  return "un résultat nul";
}

/* ------------------------------------------------------------------------------------------------ headline */

/**
 * A game in which no order was executed, for what it was: no order at all, or orders that were never
 * executed (a limit price that was never reached, an order cancelled, a game ended before the next open).
 */
function nothingExecuted(facts: DebriefFacts): string {
  const placed = facts.result.orders.length;
  if (placed === 0) return "Tu n'as passé aucun ordre";
  return placed === 1 ? "Ton seul ordre n'a pas été exécuté" : `Aucun de tes ${figure(placed)} ordres n'a été exécuté`;
}

/** The days a game was played over, for a sentence about all of them: only a game played to its end reached its last day. */
function wholeGame(facts: DebriefFacts): string {
  if (!facts.endedEarly) return "du premier au dernier jour";
  return facts.daysPlayed === 1 ? "pendant le seul jour joué" : `pendant les ${figure(facts.daysPlayed)} jours joués`;
}

function headline(facts: DebriefFacts): string {
  const { bot } = facts;
  if (facts.voided) return "Partie annulée : les cours de cette période étaient inutilisables, ta mise t'a été rendue en entier.";
  if (facts.daysPlayed === 0) return "Partie arrêtée avant son premier jour : rien n'a été joué et ta mise te revient intacte.";
  if (facts.result.fills.length === 0) {
    return `${nothingExecuted(facts)} : tes ${euros(facts.stakeEur)} sont restés intacts ${wholeGame(facts)}.`;
  }
  if (bot) {
    const lead = facts.returnPct - bot.returnPct;
    const mine = signedPercent(facts.returnPct);
    const its = signedPercent(bot.returnPct);
    // Half a point is no victory: the two results are told for what they are, about the same.
    if (Math.abs(lead) < SAME_POINTS) {
      return mine === its
        ? `Match nul avec le bot ${bot.name} : ${mine} pour toi comme pour lui.`
        : `Tu termines à peu près à égalité avec le bot ${bot.name} : ${mine} pour toi, ${its} pour lui.`;
    }
    return lead > 0 ? `Tu bats le bot ${bot.name} : ${mine} pour toi, ${its} pour lui.` : `Le bot ${bot.name} fait mieux que toi : ${its} pour lui, ${mine} pour toi.`;
  }
  if (Math.abs(facts.returnPct) < FLAT_POINTS) return `Partie à l'équilibre : ton portefeuille termine à ${euros(facts.finalEquityEur)}, presque exactement ta mise.`;
  return facts.returnPct > 0
    ? `Partie gagnante : ton portefeuille termine à ${euros(facts.finalEquityEur)}, soit ${signedPercent(facts.returnPct)}.`
    : `Partie perdante : ton portefeuille termine à ${euros(facts.finalEquityEur)}, soit ${signedPercent(facts.returnPct)}.`;
}

/* ------------------------------------------------------------------------------------------------- summary */

/** "Bitcoin le 17 janv. 2020 (+384,70 €)": the sale with the figure the list of orders shows for it. */
function saleSentence(facts: DebriefFacts, sale: SaleFact): string {
  return `${facts.nameOf(sale.instrumentId)} ${on(sale.date)} (${signedMoney(sale.netEur)})`;
}

function summary(facts: DebriefFacts): string {
  const { result } = facts;
  const { metrics } = result;
  const assets = list(facts.names);
  if (facts.voided) {
    return text(
      `Cette partie sur ${assets} a été annulée : ses cours contenaient une valeur aberrante, et ton portefeuille ne pouvait plus être évalué.`,
      `Ta mise de ${euros(facts.stakeEur)} est revenue en entier dans ton porte-monnaie. Rien de ce que tu y as fait ne compte, ni en bien ni en mal.`,
    );
  }
  const firstDay = result.days[result.startIndex] ?? null;
  const period =
    facts.lastDayPlayed === null || firstDay === null
      ? `Tu as arrêté cette partie sur ${assets} avant son premier jour, sans rien jouer.`
      : facts.endedEarly
        ? `Tu as joué ${count(facts.daysPlayed, "jour", "jours")} sur ${figure(facts.totalDays)}, du ${day(firstDay)} au ${day(facts.lastDayPlayed)}, sur ${assets}, avec une mise de ${euros(facts.stakeEur)} : tu as arrêté la partie avant la fin de sa période.`
        : `Du ${day(firstDay)} au ${day(facts.lastDayPlayed)}, tu as joué ${count(facts.daysPlayed, "jour", "jours")} sur ${assets}, avec une mise de ${euros(facts.stakeEur)}.`;

  if (result.fills.length === 0) {
    const placed = result.orders.length;
    const orders =
      placed === 0
        ? "Tu n'as fait exécuter aucun ordre"
        : placed === 1
          ? "Tu as passé un ordre, qui n'a pas été exécuté"
          : `Tu as passé ${figure(placed)} ordres, dont aucun n'a été exécuté`;
    return text(period, `${orders} : ton argent est resté en liquidités, et ton portefeuille termine à ${euros(facts.finalEquityEur)}, ta mise exacte.`);
  }

  const outcome =
    Math.abs(facts.gainEur) < 0.005
      ? `Ton portefeuille termine à ${euros(facts.finalEquityEur)}, ta mise exacte, frais compris.`
      : facts.gainEur > 0
        ? `Ton portefeuille termine à ${euros(facts.finalEquityEur)} : un gain de ${euros(facts.gainEur)} (${signedPercent(facts.returnPct)}), frais compris.`
        : `Ton portefeuille termine à ${euros(facts.finalEquityEur)} : une perte de ${euros(-facts.gainEur)} (${signedPercent(facts.returnPct)}), frais compris.`;

  const sold = facts.sellCount === 0 ? "aucune vente" : count(facts.sellCount, "vente", "ventes");
  const orders = `Tu as fait exécuter ${count(result.fills.length, "ordre", "ordres")} (${count(facts.buyCount, "achat", "achats")}, ${sold}) et payé ${euros(metrics.feesEur)} de frais.`;

  // Every sale is told by its result with the fees of the purchase and of the sale: the figure of the list of orders.
  let sales = "";
  if (facts.sellCount === 1 && facts.bestSale) {
    const shown = cents(facts.bestSale.netEur);
    sales = `Ta seule vente, ${saleSentence(facts, facts.bestSale)}, s'est faite ${shown > 0 ? "avec un gain" : shown < 0 ? "à perte" : "sans gain ni perte"}, frais compris.`;
  } else if (facts.sellCount > 1 && facts.bestSale && facts.worstSale) {
    const all = figure(facts.sellCount);
    const wins =
      facts.winCount === 0
        ? `Aucune de tes ${all} ventes n'a été gagnante, frais compris.`
        : facts.winCount === 1
          ? `Une seule de tes ${all} ventes a été gagnante, frais compris.`
          : facts.winCount === facts.sellCount
            ? `Tes ${all} ventes ont toutes été gagnantes, frais compris.`
            : `${figure(facts.winCount)} de tes ${all} ventes ont été gagnantes, frais compris.`;
    const extremes =
      facts.bestSale.netEur > 0 && facts.worstSale.netEur < 0
        ? `La meilleure : ${saleSentence(facts, facts.bestSale)} ; la plus coûteuse : ${saleSentence(facts, facts.worstSale)}.`
        : facts.bestSale.netEur > 0
          ? `La meilleure : ${saleSentence(facts, facts.bestSale)}.`
          : `La plus coûteuse : ${saleSentence(facts, facts.worstSale)}.`;
    sales = text(wins, extremes);
  }

  const drawdown =
    metrics.maxDrawdownPct >= 1 ? `Au plus creux, la valeur de ton portefeuille a reculé de ${percent(metrics.maxDrawdownPct)} par rapport à son plus haut.` : "";

  const held = result.finalPositions;
  const heldValue = held.reduce((sum, position) => sum + position.valueEur, 0);
  const stillHeld =
    held.length > 0
      ? `À la fin, tu détenais encore ${list(held.map((position) => facts.nameOf(position.instrumentId)))} (${euros(heldValue)} au dernier cours) : ${held.length < 2 ? "cette position est comptée" : "ces positions sont comptées"} dans ton résultat sans avoir été ${held.length < 2 ? "vendue" : "vendues"}.`
      : "";

  return text(period, outcome, orders, sales, drawdown, stillHeld);
}

/* ---------------------------------------------------------------------------------------------- comparison */

/**
 * Why a player who bought and never sold ended behind the benchmark, as far as the result shows it.
 * A cause is only given when the final positions establish it:
 * - an asset that carried more of the stake than the benchmark gives each one, and whose position
 *   did worse than the benchmark as a whole;
 * - money still in cash while the benchmark gained.
 * Cash explains nothing when the benchmark fell: it is then what did not fall, and is said so.
 * Nothing is returned when neither can be shown, and the gap is then stated without a cause.
 * A player who sold is never given one: what the positions were worth on the way is not in the result.
 */
function behindBecause(facts: DebriefFacts, hold: number): string {
  const { result } = facts;
  if (facts.sellCount > 0 || !(facts.stakeEur > 0)) return "";
  const equalSharePct = 100 / Math.max(result.instruments.length, 1);

  let heavy: { name: string; sharePct: number; resultPct: number; drag: number } | null = null;
  let investedEur = 0;
  for (const position of result.finalPositions) {
    investedEur += position.valueEur;
    // As the list of positions shows it: what it is worth against what was paid for it, fees included.
    const paidEur = position.costEur * (1 + FEE_RATE);
    if (!(paidEur > 0) || result.instruments.length < 2) continue;
    const sharePct = (paidEur / facts.stakeEur) * 100;
    const resultPct = (position.valueEur / paidEur - 1) * 100;
    if (sharePct < equalSharePct + OVERWEIGHT_POINTS || resultPct > hold - SAME_POINTS) continue;
    const drag = sharePct * (hold - resultPct);
    if (heavy === null || drag > heavy.drag) heavy = { name: facts.nameOf(position.instrumentId), sharePct, resultPct, drag };
  }
  const cashSharePct = facts.finalEquityEur > 0 ? (1 - investedEur / facts.finalEquityEur) * 100 : 0;
  const cash = cashSharePct >= CASH_SHARE_PCT ? percent(cashSharePct) : null;

  return text(
    heavy &&
      `Tu avais placé ${percent(heavy.sharePct)} de ta mise sur ${heavy.name}, et cette position termine à ${signedPercent(heavy.resultPct)} (valeur finale comparée au prix payé, frais compris) ; le repère ne confie que ${percent(equalSharePct)} de sa mise à chaque actif.`,
    cash !== null && hold > 0 && `À la fin, ${cash} de ton portefeuille étaient encore en liquidités : cette part n'a pas profité de la hausse.`,
    // In a market that fell, the cash is not what cost the player: it is the part that held.
    cash !== null && hold < 0 && `Tes liquidités (${cash} du portefeuille à la fin), elles, n'ont pas baissé : l'écart vient de tes positions.`,
  );
}

function comparison(facts: DebriefFacts): string {
  const { bot, result } = facts;
  const { benchmark } = result;
  if (facts.voided) return "Rien à comparer : la partie a été annulée avant de pouvoir être jugée.";
  if (facts.daysPlayed === 0) return "Rien à comparer : aucun jour n'a été joué.";

  let against = "";
  if (bot) {
    const lead = facts.returnPct - bot.returnPct;
    const gap = Math.abs(facts.finalEquityEur - bot.finalEquityEur);
    const verdict =
      signedPercent(facts.returnPct) === signedPercent(bot.returnPct)
        ? "Vous terminez au même niveau."
        : Math.abs(lead) < SAME_POINTS
          ? `Vous terminez à peu près au même niveau : ${points(lead)} d'écart, trop peu pour départager ta façon de jouer et la sienne.`
          : lead > 0
            ? `Tu le devances de ${points(lead)}, soit ${euros(gap)}.`
            : `Il te devance de ${points(lead)}, soit ${euros(gap)}.`;
    const its = bot.maxDrawdownPct;
    const mine = result.metrics.maxDrawdownPct;
    const falls =
      its < 1 && mine < 1
        ? ""
        : Math.abs(its - mine) < SAME_POINTS
          ? `Au plus creux, son portefeuille et le tien ont reculé d'à peu près autant sous leur plus haut : ${percent(its)} pour lui, ${percent(mine)} pour toi.`
          : `Au plus creux, son portefeuille a reculé de ${percent(its)} sous son plus haut, le tien de ${percent(mine)}.`;
    against = text(
      `Le bot ${bot.name} a joué les mêmes jours que toi, avec la même mise et les mêmes frais : il termine à ${signedPercent(bot.returnPct)} (${euros(bot.finalEquityEur)}), toi à ${signedPercent(facts.returnPct)}.`,
      verdict,
      falls,
    );
  }

  // A result can come without its benchmark while the game itself is sound: that part of the result
  // could not be worked out when the game ended. What can still be compared is, and the rest is said.
  if (!benchmark) {
    const missing = `le repère ${BENCHMARK_NAME} n'a pas pu être calculé pour cette partie.`;
    return against === "" ? `Rien à comparer cette fois : ${missing}` : text(against, `Pour le reste, ${missing}`);
  }

  const hold = benchmark.totalReturnPct;
  const recipe =
    facts.names.length === 1
      ? `acheter ${facts.names[0]} le premier jour, puis ne plus y toucher`
      : `acheter les ${facts.names.length} actifs à parts égales le premier jour, puis ne plus y toucher`;
  const reference = `Le repère le plus simple, ${BENCHMARK_NAME} (${recipe}), aurait donné ${signedPercent(hold)}.`;
  const lead = facts.returnPct - hold;
  const traded = result.fills.length > 0;
  let verdict: string;
  if (signedPercent(facts.returnPct) === signedPercent(hold)) verdict = "Tu fais jeu égal avec ce repère.";
  else if (Math.abs(lead) < SAME_POINTS) verdict = `Tu fais à peu près jeu égal avec ce repère : ${points(lead)} d'écart seulement.`;
  else if (Math.abs(lead) < CLOSE_POINTS && traded) {
    verdict = `Tu termines tout près de ce repère : ${points(lead)} ${lead > 0 ? "de plus" : "de moins"}.`;
  } else if (lead > 0) {
    const ahead = `Tu fais mieux que ce repère de ${points(lead)}`;
    verdict = !traded
      ? `${ahead} : en restant à l'écart, tu as évité la baisse.`
      : hold < 0
        ? `${ahead} : dans un marché en baisse, ${facts.returnPct < 0 ? "tu as perdu moins que lui" : "tu termines sans perte"}.`
        : `${ahead} : sur cette période, tes ordres ont rapporté plus qu'acheter et ne plus rien faire.`;
  } else {
    const behind = `Tu fais moins bien que ce repère de ${points(lead)}`;
    if (!traded) verdict = `${behind} : sur cette période, il fallait être investi pour gagner.`;
    else if (facts.sellCount > 0) verdict = `${behind} : sur cette période, acheter puis ne rien faire aurait été plus payant que tes ordres.`;
    else {
      // Bought and never sold. The gap is a fact; a cause is added only when the positions show one.
      const because = behindBecause(facts, hold);
      verdict = because === "" ? `${behind}.` : `${behind}. ${because}`;
    }
  }
  let botAgainstHold = "";
  if (bot) {
    const botLead = bot.returnPct - hold;
    botAgainstHold =
      Math.abs(botLead) < SAME_POINTS
        ? "Le bot, lui, fait à peu près jeu égal avec ce repère."
        : `Le bot, lui, fait ${botLead > 0 ? "mieux" : "moins bien"} que ce repère de ${points(botLead)}.`;
  }
  return text(against, reference, verdict, botAgainstHold);
}

/* ------------------------------------------------------------------------------------------------ findings */

/** The reference stop of the estimates, in words a beginner can picture: a distance, not an indicator. */
const REFERENCE_STOP_RULE = `${times(T.referenceStopAtr)} ce que le cours parcourt en une journée ordinaire`;

function strength(facts: DebriefFacts, finding: Finding): Point | null {
  // A finding about one asset names it; the others never get here without one, but a sentence must stand either way.
  const named = finding.instrumentId !== null;
  const name = named ? facts.nameOf(finding.instrumentId) : "cet actif";
  const date = facts.dateOf(finding.day);
  const amount = finding.amountEur;
  switch (finding.code) {
    case "protected_positions": {
      const positions = evidence(finding, "positions");
      const triggered = evidence(finding, "stopsTriggered");
      return {
        title: positions < 2 ? "Ta position était protégée" : "Toutes tes positions étaient protégées",
        detail: text(
          positions < 2
            ? "Tu as placé un stop-loss sur ta position : un ordre qui vend tout seul si le cours tombe sous le seuil que tu as choisi."
            : `Tu as placé un stop-loss sur chacune de tes ${figure(positions)} positions : un ordre qui vend tout seul si le cours tombe sous le seuil que tu as choisi.`,
          triggered > 0
            ? // True of every stop: it sells at its level, or at the open when the market opens under it.
              `${count(triggered, "stop s'est déclenché et a vendu", "stops se sont déclenchés et ont vendu")} à ta place, au seuil que tu avais fixé ou au premier cours en dessous : tu n'as pas eu à décider en pleine baisse.`
            : "Aucun ne s'est déclenché, mais chaque position avait une perte maximale connue d'avance.",
        ),
      };
    }
    case "diversified":
      return {
        title: "Un portefeuille bien réparti",
        detail: `Tu détenais en moyenne ${figure(Math.round(evidence(finding, "averagePositions") * 10) / 10)} actifs à la fois, sans qu'aucun ne pèse plus de la moitié de tes placements, pendant ${percent(evidence(finding, "shareOfDaysPct"))} du temps où tu étais investi. Quand un actif baisse, les autres amortissent le choc.`,
      };
    case "cut_loss_early": {
      const occurrences = evidence(finding, "count");
      // The loss as the list of orders shows it, when the sale can be found; the detector's own figure otherwise.
      const sale = facts.saleOf(finding);
      const lossPct = sale && sale.paidEur > 0 ? (-sale.netEur / sale.paidEur) * 100 : evidence(finding, "lossPct");
      return {
        title: "Tu as su couper une perte à temps",
        detail: text(
          `${date ? `Le ${day(date)}, tu` : "Tu"} as vendu ${name} en acceptant une perte de ${percent(lossPct)} seulement sur ce que ces titres t'avaient coûté, frais compris.`,
          // The window is a bound: the game may have ended before it was over.
          `Ensuite, en ${T.cutLossFollowBars} séances au plus, le cours est descendu jusqu'à ${percent(evidence(finding, "fallAfterPct"))} sous ton prix de vente.`,
          amount !== null && `Estimation du jeu : cette vente t'a évité environ ${euros(amount)} de perte de plus (par rapport à ton rachat suivant, ou au dernier cours de la partie).`,
          occurrences > 1 && `Tu as eu ce réflexe ${figure(occurrences)} fois dans la partie.`,
        ),
      };
    }
    case "beat_buy_and_hold":
      return {
        title: "Tu as fait mieux que le marché",
        detail: text(
          `Tu termines à ${signedPercent(evidence(finding, "returnPct"))}, quand ${BENCHMARK_NAME} (les actifs achetés le premier jour, sans plus y toucher) aurait donné ${signedPercent(evidence(finding, "benchmarkReturnPct"))} : ${points(evidence(finding, "excessPct"))} d'avance${amount !== null ? `, soit ${euros(amount)}` : ""}.`,
          "Tes décisions ont apporté quelque chose de plus que la simple évolution des cours.",
        ),
      };
    case "stayed_invested":
      return {
        title: "Tu es resté investi pendant la hausse",
        detail: `Tu avais au moins une position ${percent(evidence(finding, "daysInvestedPct"))} des jours, avec en moyenne ${percent(evidence(finding, "averageExposurePct"))} de ton portefeuille placé. Sur une période où ${BENCHMARK_NAME} a gagné ${percent(evidence(finding, "benchmarkReturnPct"))}, c'est ce qui permet de profiter de la hausse : l'argent laissé en liquidités ne rapporte rien.`,
      };
    default:
      return null;
  }
}

/** "Ton stop-loss a vendu cette position le 27 janv. 2020 : une perte de 133,65 €, frais compris." What became of a position, as the list of orders tells it. */
function fateOf(position: PositionFact | null): string {
  if (position === null) return "";
  if (position.closedBy === null) return "Tu détenais encore cette position à la fin de la partie : rien n'est encaissé, ni gain ni perte.";
  const when = on(position.closedOn);
  const result = `${gainOrLoss(position.salesNetEur)}${position.sales > 1 ? " au total" : ""}, frais compris`;
  const who =
    position.closedBy === "stop"
      ? `Ton stop-loss a ${position.sales > 1 ? "fini de vendre" : "vendu"} cette position`
      : position.closedBy === "limit"
        ? `Ton objectif de gain a ${position.sales > 1 ? "fini de vendre" : "vendu"} cette position`
        : `Tu as ${position.sales > 1 ? "fini de revendre" : "revendu"} cette position`;
  return `${text(who, when)} : ${result}.`;
}

function mistake(facts: DebriefFacts, finding: Finding): Mistake | null {
  // A finding about one asset names it; the others never get here without one, but a sentence must stand either way.
  const named = finding.instrumentId !== null;
  const name = named ? facts.nameOf(finding.instrumentId) : "cet actif";
  const date = facts.dateOf(finding.day);
  const amount = finding.amountEur;
  const occurrences = evidence(finding, "count");
  const inDollars = finding.instrumentId !== null && facts.currencyOf(finding.instrumentId) === "USD";
  switch (finding.code) {
    case "no_stop_loss": {
      const positions = evidence(finding, "positions");
      const unprotected = evidence(finding, "unprotected");
      const adverse = evidence(finding, "worstAdversePct");
      // 0 on a result stored before this figure existed, and for a position that has no reference stop of its own.
      const stopPct = evidence(finding, "referenceStopPct");
      const who =
        positions < 2
          ? "Ta position n'avait pas de stop-loss"
          : unprotected >= positions
            ? `Aucune de tes ${figure(positions)} positions n'avait de stop-loss`
            : unprotected < 2
              ? `Une de tes ${figure(positions)} positions n'avait pas de stop-loss`
              : `${figure(unprotected)} de tes ${figure(positions)} positions n'avaient pas de stop-loss`;
      // The finding names one position, the unprotected one that fell the furthest: its asset, the day
      // of its first purchase, its fall and the place of its reference stop are its own. The amount is
      // not: it is what reference stops would have left over all the unprotected positions together,
      // and there is none when they would not have helped on the whole.
      const which = positions < 2 ? "Cette position" : unprotected < 2 ? "Cette position sans stop" : "Celle qui a le plus baissé";
      // The estimate says what it is measured against: where the reference stop sits, in plain words.
      const estimate =
        unprotected < 2
          ? stopPct > 0
            ? `avec un stop-loss placé ${percent(stopPct)} sous ton prix d'achat (${REFERENCE_STOP_RULE}), tu aurais terminé avec environ ${euros(amount ?? 0)} de plus.`
            : `avec un stop-loss placé sous ton prix d'achat, à ${REFERENCE_STOP_RULE}, tu aurais terminé avec environ ${euros(amount ?? 0)} de plus.`
          : `avec un stop-loss sous chacun de ces achats, à ${REFERENCE_STOP_RULE}${named && stopPct > 0 ? ` (pour ${name}, ${percent(stopPct)} sous ton prix d'achat)` : ""}, tu aurais terminé avec environ ${euros(amount ?? 0)} de plus au total.`;
      return {
        title: positions < 2 ? "Une position sans stop-loss" : "Des positions sans stop-loss",
        detail: text(
          `${who} (un ordre qui vend tout seul si le cours tombe sous un seuil choisi d'avance).`,
          named && adverse >= 1 && `${which}, ${name}${date ? ` achetée le ${day(date)}` : ""}, a vu son cours descendre jusqu'à ${percent(adverse)} sous ton prix d'achat moyen (à sa pire clôture).`,
          amount !== null && `Estimation du jeu : ${estimate}`,
        ),
        lesson: "Place le stop-loss en même temps que l'achat : tu décides de ta perte maximale à froid, avant que le cours ne bouge.",
      };
    }
    case "concentration": {
      // The first three figures are the named asset's own. The last one is about the whole game: the
      // days on which one asset, whichever it was, carried the portfolio. It is told apart, and only
      // when it says more than the asset's own days.
      const own = evidence(finding, "daysConcentrated");
      const anyAsset = evidence(finding, "daysConcentratedAnyInstrument");
      const threshold = wholePercent(T.concentrationWeight * 100);
      // Both counts are shares of the same days played: the share of the total follows from the asset's own.
      const anyAssetShare = own > 0 ? (evidence(finding, "shareOfDaysPct") * anyAsset) / own : 0;
      return {
        title: "Un portefeuille trop concentré",
        detail: text(
          `${named ? name : "Un seul actif"} a pesé jusqu'à ${percent(evidence(finding, "maxWeightPct"))} de ton portefeuille, et au moins ${threshold} pendant ${count(own, "jour", "jours")} (${percent(evidence(finding, "shareOfDaysPct"))} de la partie).`,
          anyAsset > own &&
            `En comptant tous les actifs, un seul d'entre eux, pas toujours le même, a pesé au moins ${threshold} de ton portefeuille pendant ${count(anyAsset, "jour", "jours")} (${percent(anyAssetShare)} de la partie).`,
          "Ton résultat dépendait alors presque entièrement d'un seul cours.",
        ),
        lesson: "Répartis ta mise sur plusieurs actifs : quand l'un chute, les autres limitent la casse.",
      };
    }
    case "panic_sell": {
      // The loss as the list of orders shows it, when the sale can be found; the detector's own figure otherwise.
      const sale = facts.saleOf(finding);
      const lossEur = sale ? -sale.netEur : evidence(finding, "lossEur");
      return {
        title: "Une vente dans la panique",
        detail: text(
          `${date ? `Le ${day(date)}, tu` : "Tu"} as vendu ${name} à un cours ${percent(evidence(finding, "dropPct"))} sous son plus haut des ${T.panicLookbackBars} séances précédentes : une perte de ${money(lossEur)}, frais compris.`,
          `Ensuite, en ${T.panicReboundBars} séances au plus, le cours est remonté jusqu'à ${percent(evidence(finding, "reboundPct"))} au-dessus de ton prix de vente.`,
          amount !== null && `Estimation du jeu : garder ces titres t'aurait laissé environ ${euros(amount)} de plus (par rapport à ton rachat suivant, ou au dernier cours de la partie).`,
          occurrences > 1 && `C'est arrivé ${figure(occurrences)} fois dans la partie.`,
        ),
        lesson: "Choisis ton seuil de sortie avant la baisse, avec un stop-loss : vendre sous le coup de la peur revient souvent à vendre au plus bas.",
      };
    }
    case "bought_overbought": {
      // What the candles showed, for a player whose screen shows no RSI: the run from the low of the
      // last bars. Missing on a result stored before this figure existed.
      const rise = evidence(finding, "riseBeforePct");
      const rsi = figure(Math.round(evidence(finding, "rsi")));
      const indicator = `le RSI, un indicateur de 0 à 100 que les bots du jeu consultent avant d'acheter, était à ${rsi} : au-dessus de ${T.overboughtRsi}, il signale des hausses bien plus fortes que les baisses`;
      return {
        title: "Un achat après une série de hausses",
        detail: text(
          rise >= 1
            ? `${date ? `Le ${day(date)}, tu` : "Tu"} as acheté ${name} alors que son cours avait déjà pris ${percent(rise)} depuis son plus bas des ${T.rsiPeriod} séances précédentes (${indicator}).`
            : `${date ? `Le ${day(date)}, tu` : "Tu"} as acheté ${name} alors que son cours venait d'enchaîner les hausses (${indicator}).`,
          // The fall of the price, and nothing more: it is not money lost. What the position brought is told next, from its sales.
          `Ensuite, en ${T.overboughtFollowBars} séances au plus, le cours est descendu jusqu'à ${percent(evidence(finding, "dropPct"))} sous ton prix d'achat (à sa clôture la plus basse).`,
          fateOf(facts.positionOf(finding)),
          occurrences > 1 && `C'est arrivé ${figure(occurrences)} fois dans la partie.`,
        ),
        lesson: `Avant d'acheter, regarde les bougies des ${T.rsiPeriod} dernières séances : si le cours vient d'enchaîner les hausses, laisse-le se calmer plutôt que de courir après lui.`,
      };
    }
    case "excessive_fees": {
      const quick = evidence(finding, "quickRoundTrips");
      return {
        title: "Des frais qui pèsent lourd",
        detail: text(
          `Tu as payé ${euros(evidence(finding, "feesEur"))} de frais, soit ${percent(evidence(finding, "feesPctOfStake"))} de ta mise, pour ${count(evidence(finding, "fills"), "ordre exécuté", "ordres exécutés")} : tu as acheté et vendu l'équivalent de ${figure(Math.round(evidence(finding, "turnover") * 10) / 10)} fois ta mise.`,
          quick > 0 && `${count(quick, "aller-retour a duré", "allers-retours ont duré")} ${T.quickRoundTripBars} séances ou moins.`,
        ),
        lesson: `Chaque ordre coûte ${percent(FEE_RATE * 100)} du montant échangé : moins d'ordres, mieux réfléchis, et les frais cessent de grignoter ton résultat.`,
      };
    }
    case "overtrading": {
      const net = evidence(finding, "netPnlEur");
      return {
        title: "Trop d'allers-retours rapides",
        detail: `${figure(evidence(finding, "quickRoundTrips"))} fois, tu as acheté puis revendu un actif en ${T.quickRoundTripBars} séances ou moins. Ces allers-retours t'ont coûté ${euros(evidence(finding, "feesEur"))} de frais et se soldent, frais compris, par ${net < 0 ? `une perte de ${euros(-net)}` : `un gain de ${euros(net)}`}.`,
        lesson: "Laisse à une position le temps de faire son chemin : décide à l'achat de ce qui te ferait vendre (un stop-loss, un objectif de gain), puis tiens-toi à ce plan.",
      };
    }
    case "let_losses_run": {
      const position = facts.positionOf(finding);
      // Where it ended: the sale that closed it, or the last close of the game. Left unsaid when the fills do not tell.
      const ended = position === null ? "pour finir" : position.closedOn !== null ? `à ta vente du ${day(position.closedOn)}` : "à la fin de la partie";
      return {
        title: "Une perte que tu as laissée courir",
        detail: text(
          // Three figures about the price, each with what it measures: none of them is the result of the position.
          `Le cours de ${named ? name : "cet actif"} a clôturé ${count(evidence(finding, "closesUnderwater"), "jour", "jours")} à ${wholePercent(T.lossRunPct)} ou plus sous ton prix d'achat moyen : jusqu'à ${percent(evidence(finding, "worstLossPct"))} en dessous à sa pire clôture, et ${percent(evidence(finding, "finalLossPct"))} en dessous ${ended}.`,
          inDollars && "Ces écarts sont ceux du cours en dollars ; ton résultat en euros compte aussi le taux de change et les frais.",
          amount !== null &&
            date !== null &&
            `Estimation du jeu : en vendant à la clôture du ${day(date)}, la première à ${wholePercent(T.lossRunPct)} sous ton prix d'achat, tu aurais gardé environ ${euros(amount)} de plus.`,
        ),
        lesson: "Fixe d'avance la perte que tu acceptes sur une position et vends quand elle est atteinte : espérer que « ça remonte » n'est pas un plan.",
      };
    }
    default:
      return null;
  }
}

/** The mistakes whose text gives an estimate of the game: an amount that never changed hands. */
function statesAnEstimate(finding: Finding): boolean {
  if (finding.amountEur === null) return false;
  return finding.code === "no_stop_loss" || finding.code === "panic_sell" || (finding.code === "let_losses_run" && finding.day !== null);
}

/**
 * The mistakes of the game, each with what ties it to an earlier one: two findings can be about the
 * same position, and their amounts then measure the same loss in two ways. Said where the second
 * one is read, so that nobody adds them up or takes them for two losses.
 */
function mistakes(facts: DebriefFacts): Mistake[] {
  const written: { finding: Finding; point: Mistake; position: PositionFact | null }[] = [];
  for (const finding of facts.mistakes) {
    const point = mistake(facts, finding);
    if (point === null) continue;
    const position = facts.positionOf(finding);
    const earlier = position === null ? undefined : written.find((other) => other.position?.index === position.index);
    if (earlier) {
      const note =
        statesAnEstimate(finding) && statesAnEstimate(earlier.finding)
          ? `Cette estimation et celle du point « ${earlier.point.title} » portent sur la même position, calculées de deux façons : ne les additionne pas.`
          : `C'est la même position que dans le point « ${earlier.point.title} » : ce ne sont pas deux pertes distinctes.`;
      point.detail = text(point.detail, note);
    }
    written.push({ finding, point, position });
  }
  return written.map((entry) => entry.point);
}

/* ---------------------------------------------------------------------------------------------- the bot */

interface BotLesson extends Point {
  /** Higher first. A lesson that answers one of the player's mistakes comes before the others. */
  weight: number;
}

/** What a card's sale brought as it was executed, every fee counted; 0 when it cannot be found. */
function netOfCard(bot: BotFacts, card: DecisionCard): number {
  return bot.saleOf(card)?.netEur ?? 0;
}

/**
 * What the card of a decision to sell announced: the close of that day against the average buy
 * price, in percent. An estimate on the price, made before the sale: the sale itself is executed at
 * the next open. Null when the card does not carry it.
 */
function announcedOnThePrice(card: DecisionCard): number | null {
  const fact = card.reasons.find((reason) => reason.rule === "position_result");
  if (!fact || fact.threshold === null || !(fact.threshold > 0)) return null;
  return (fact.value / fact.threshold - 1) * 100;
}

function botLessons(facts: DebriefFacts): Point[] {
  const { bot } = facts;
  if (!bot || facts.voided || facts.daysPlayed === 0) return [];
  const playerHas = (...codes: Finding["code"][]): boolean => facts.mistakes.some((finding) => codes.includes(finding.code));
  const cardDay = (card: DecisionCard): string => on(facts.dateOf(card.day));
  const lessons: BotLesson[] = [];

  // The purchases are those that took place: a decision to buy whose order the end of the game
  // cancelled is not among the cards of a result. So "no purchase" does not say that the bot never
  // meant to buy: only that nothing was bought in the days played.
  if (bot.buys.length === 0) {
    return [
      {
        title: "Il n'a rien acheté",
        detail: `Sur ces ${count(facts.daysPlayed, "jour", "jours")}, aucun de ses achats n'a eu lieu : ses conditions (une tendance à la hausse, un cours au-dessus de sa moyenne récente, pas de surchauffe) n'ont été réunies pour aucun actif assez tôt pour qu'un ordre soit exécuté. Il est resté en liquidités et termine à ${euros(bot.finalEquityEur)}. Ne rien faire quand rien ne s'y prête est aussi une décision.`,
      },
    ];
  }

  // Protection: every purchase of the bot carries a stop-loss. Its sales are told as its cards tell
  // them: by what they brought with every fee counted.
  const stopTotal = bot.stopHits.reduce((sum, card) => sum + netOfCard(bot, card), 0);
  const worstStop = bot.stopHits.reduce<DecisionCard | null>((worst, card) => (worst === null || netOfCard(bot, card) < netOfCard(bot, worst) ? card : worst), null);
  // A stop sells at its level, unless the price opens below it: the sale is then made at the open, lower than planned.
  const gapped = bot.stopHits.filter((card) => card.outcome?.gapped === true).length;
  // What is true of the sales, not of their cost: a stop that sold at its level still costs its fees
  // on top of the loss that was planned.
  const stopsVerdict =
    cents(stopTotal) >= 0
      ? "un stop remonté avec la hausse vend parfois avec un gain"
      : gapped === 0
        ? `${bot.stopHits.length < 2 ? "la vente s'est faite" : "chaque vente s'est faite"} au seuil prévu, pas plus bas`
        : `chaque perte s'est arrêtée au seuil prévu, sauf ${times(gapped)} où le cours a ouvert sous le stop et où la vente s'est faite plus bas`;
  /** "au total", for what several sales brought together. */
  const inAll = (sales: number): string => (sales > 1 ? " au total" : "");
  lessons.push({
    weight: playerHas("no_stop_loss", "let_losses_run", "panic_sell") ? 30 : 12,
    title: "Il protège chaque achat par un stop-loss",
    detail: text(
      `${bot.buys.length < 2 ? "Son achat est parti" : `Chacun de ses ${figure(bot.buys.length)} achats est parti`} avec un stop-loss, placé d'autant plus loin sous le cours que l'actif est agité.`,
      bot.stopHits.length > 0 &&
        `${count(bot.stopHits.length, "stop a été touché", "stops ont été touchés")}, pour ${gainOrLoss(stopTotal)}${inAll(bot.stopHits.length)}, frais compris : ${stopsVerdict}.`,
      worstStop !== null &&
        bot.stopHits.length > 1 &&
        cents(netOfCard(bot, worstStop)) < 0 &&
        `Le plus coûteux : ${facts.nameOf(worstStop.instrumentId)} ${cardDay(worstStop)}, ${gainOrLoss(netOfCard(bot, worstStop))}.`,
      bot.stopHits.length === 0 && "Aucun n'a été touché sur cette période, mais sa perte maximale était connue dès l'achat.",
    ),
  });

  // Exit on a trend reversal, with the first one as the example. The card is a decision, taken on a
  // close; the sale is made at the next open. The lesson gives the sale as it was executed, and when
  // the card announced the opposite (a small gain on the price that ended as a loss, or the reverse),
  // it says why the two figures differ rather than leaving them to contradict each other.
  const exit = bot.trendExits[0];
  if (exit) {
    const trend = exit.reasons.find((reason) => reason.rule === "trend");
    const currency = facts.currencyOf(exit.instrumentId);
    const sale = bot.saleOf(exit);
    const announced = announcedOnThePrice(exit);
    const executed = sale ? cents(sale.netEur) : 0;
    const turned = sale !== null && announced !== null && ((announced >= 0 && executed < 0) || (announced < 0 && executed > 0));
    lessons.push({
      weight: playerHas("let_losses_run", "panic_sell") ? 25 : 10,
      title: "Il sort quand la tendance se retourne",
      detail: text(
        `${cardDay(exit) === "" ? "Il" : `${cardDay(exit).replace(/^l/, "L")}, il`} a décidé de vendre ${facts.nameOf(exit.instrumentId)}, qui clôturait à ${price(exit.referencePrice, currency)} :`,
        trend && trend.period !== null && trend.againstPeriod !== null
          ? `la moyenne de ses cours sur ${trend.period} jours était passée sous celle sur ${trend.againstPeriod} jours, son signal que la hausse est finie.`
          : "sa règle de tendance ne disait plus « hausse ».",
        sale && `La vente s'est faite ${sale.date === null ? "à l'ouverture suivante" : `le ${day(sale.date)}, à l'ouverture`}, à ${price(sale.price, currency)} : ${gainOrLoss(sale.netEur)}, frais compris.`,
        turned &&
          announced !== null &&
          `Sa fiche annonçait ${announced >= 0 ? "un gain" : "une perte"} d'environ ${percent(Math.abs(announced))} sur le cours : c'était une estimation au cours du jour de la décision, alors que le résultat encaissé compte le prix réel de la vente${currency === "USD" ? ", le taux de change" : ""} et les frais.`,
        bot.trendExits.length > 1 && `Il a appliqué cette règle ${figure(bot.trendExits.length)} fois, sans attendre de voir si le cours allait remonter.`,
      ),
    });
  }

  // The trailing stop, best told by a stop that was hit at a gain.
  if (bot.stopRaises.length > 0) {
    const winningStop = bot.stopHits.find((card) => cents(netOfCard(bot, card)) > 0);
    lessons.push({
      weight: winningStop ? 14 : 8,
      title: "Il remonte son stop quand le cours monte",
      // What is always true of a raised stop: the price had just closed at a new high since the
      // purchase was decided. That high need not be above the purchase price, so nothing is said
      // of a gain here; the example below is a stop that did sell with one.
      detail: text(
        `${times(bot.stopRaises.length, true)}, il a remonté un stop-loss parce que le cours venait d'atteindre un nouveau plus haut depuis l'achat, sans jamais le redescendre : son seuil de vente suit la hausse, jamais la baisse.`,
        winningStop && `Exemple : sur ${facts.nameOf(winningStop.instrumentId)}, le stop touché ${cardDay(winningStop)} a vendu avec ${gainOrLoss(netOfCard(bot, winningStop))}, frais compris.`,
      ),
    });
  }

  // The take-profit, for the profile that has one. A target that is reached is a sale at the price
  // planned, not always a gain: bought at an open above the target, or sold after the dollar fell,
  // the position can close at a loss. The words follow what the sales brought.
  const target = bot.targetHits[0];
  if (target) {
    const total = cents(bot.targetHits.reduce((sum, card) => sum + netOfCard(bot, card), 0));
    lessons.push({
      weight: 9,
      title: total > 0 ? "Il encaisse ses gains à un objectif fixé d'avance" : "Il vend à un objectif fixé d'avance",
      detail: text(
        `${times(bot.targetHits.length, true)}, son objectif a été atteint et la vente s'est faite toute seule, pour ${gainOrLoss(total)}${inAll(bot.targetHits.length)}, frais compris.`,
        `Exemple : ${facts.nameOf(target.instrumentId)} ${cardDay(target)}, vendu à ${price(target.referencePrice, facts.currencyOf(target.instrumentId))}.`,
        total > 0
          ? "Il gagne moins quand la hausse continue, mais ce gain-là ne peut plus lui échapper."
          : "Atteindre un objectif ne garantit pas un gain : ici, ces ventes ne lui en ont pas rapporté.",
      ),
    });
  }

  // Position sizing. The weight of a purchase is what it weighed when it was made: the bot's maximum
  // weight and its cash reserve are rules of its purchases, not something its portfolio always shows.
  const weights = bot.buys.map((card) => card.size.weightPct);
  const risks = bot.buys.flatMap((card) => (card.size.riskEur !== null && card.size.amountEur > 0 ? [(card.size.riskEur * card.size.weightPct) / card.size.amountEur] : []));
  const largest = Math.max(...weights);
  const smallest = Math.min(...weights);
  lessons.push({
    weight: playerHas("concentration") ? 28 : 7,
    title: "Il dose la taille de chaque position",
    detail: text(
      bot.buys.length < 2 || largest - smallest < 1
        ? `${bot.buys.length < 2 ? "Son achat pesait" : "Ses achats pesaient"} ${percent(largest)} de son portefeuille au moment de l'achat.`
        : `Ses achats pesaient entre ${percent(smallest)} et ${percent(largest)} de son portefeuille au moment de l'achat : plus un actif est agité, plus sa position est petite.`,
      risks.length > 0 && `Chaque position est calculée pour qu'un stop touché ne lui coûte pas plus d'environ ${percent(Math.max(...risks))} de son capital.`,
    ),
  });

  // Activity, when the player traded much more than the bot.
  if (playerHas("excessive_fees", "overtrading") && facts.result.fills.length > bot.fillCount) {
    lessons.push({
      weight: 26,
      title: "Il passe peu d'ordres",
      detail: `Il n'a fait exécuter que ${count(bot.fillCount, "ordre", "ordres")} (${euros(bot.feesEur)} de frais), quand tu en as passé ${figure(facts.result.fills.length)} (${euros(facts.result.metrics.feesEur)} de frais). Il n'agit que lorsqu'une de ses règles le lui dit, et laisse ses positions tranquilles le reste du temps.`,
    });
  }

  return lessons
    .sort((a, b) => b.weight - a.weight)
    .slice(0, DEBRIEF_LIMITS.points)
    .map(({ title, detail }) => ({ title, detail }));
}

/* --------------------------------------------------------------------------------------------- next steps */

/**
 * One thing to try for a mistake. Each one can be done with what the game shows: the candles, the
 * order form (its stop-loss field shows how far the threshold is from the last price, its limit
 * price, its line of fees), the list of positions with what each is worth and the value of the
 * portfolio. None asks for an indicator the screen does not show.
 */
function nextStepFor(facts: DebriefFacts, finding: Finding): string | null {
  switch (finding.code) {
    case "no_stop_loss":
      return "À ta prochaine partie, ajoute un stop-loss à chaque achat, dans le champ « Stop-loss » du formulaire d'ordre : la protection part avec l'achat.";
    case "concentration":
      return facts.names.length >= 3
        ? "Répartis ta mise sur au moins trois actifs, et vérifie dans « Tes positions » qu'aucune ne vaut plus de la moitié de la valeur de ton portefeuille."
        : "Ne mets pas toute ta mise sur un seul actif : garde une part en liquidités ou sur l'autre actif de la partie.";
    case "panic_sell":
      return "Avant chaque achat, décide du cours auquel tu vendrais et places-y ton stop-loss : tu n'auras plus à trancher en pleine baisse.";
    case "bought_overbought":
      return "Avant chaque achat, regarde les bougies des deux ou trois dernières semaines : après une longue série de hausses, attends un repli, ou achète « à ton prix » avec un ordre limite placé sous le dernier cours.";
    case "excessive_fees":
      return "Fixe-toi un nombre maximal d'ordres pour la partie, et lis la ligne « Frais » du formulaire avant de valider chacun d'eux.";
    case "overtrading":
      return "Garde chaque position au moins quelques jours, sauf si ton stop-loss se déclenche.";
    case "let_losses_run":
      return `Choisis la perte maximale que tu acceptes par position, par exemple ${wholePercent(8)}, et place ton stop-loss à cette distance dès l'achat : le formulaire affiche l'écart entre ton seuil et le dernier cours.`;
    default:
      return null;
  }
}

/** What each mistake is about, for the things to try next. */
const STEP_SUBJECTS: Partial<Record<Finding["code"], "stop" | "spread" | "timing" | "activity">> = {
  no_stop_loss: "stop",
  panic_sell: "stop",
  let_losses_run: "stop",
  concentration: "spread",
  bought_overbought: "timing",
  excessive_fees: "activity",
  overtrading: "activity",
};

function nextSteps(facts: DebriefFacts): string[] {
  const steps: string[] = [];
  const add = (step: string | null): void => {
    if (step !== null && !steps.includes(step) && steps.length < DEBRIEF_LIMITS.nextSteps) steps.push(step);
  };
  const { bot, result } = facts;

  if (facts.voided) return ["Relance une partie sur une autre période : celle-ci ne pouvait pas être jouée jusqu'au bout."];
  if (facts.daysPlayed === 0) return ["Relance une partie et avance d'au moins quelques jours : le résultat ne se juge qu'une fois des jours joués."];
  if (result.fills.length === 0) {
    add(
      result.orders.length === 0
        ? "À ta prochaine partie, passe au moins un achat, même petit, avec un stop-loss : c'est en plaçant des ordres qu'on apprend."
        : "À ta prochaine partie, fais exécuter au moins un achat, même petit, avec un stop-loss : un ordre au marché passe à l'ouverture du jour coté suivant, sans attendre qu'un prix soit atteint.",
    );
    add("Regarde la démonstration commentée : le bot y explique chacun de ses achats et chacune de ses ventes.");
    return steps;
  }

  // One thing to try per subject: three mistakes that all come down to "no stop-loss" make one step.
  const subjects = new Set<string>();
  for (const finding of facts.mistakes) {
    const subject = STEP_SUBJECTS[finding.code];
    if (subject === undefined || subjects.has(subject)) continue;
    subjects.add(subject);
    add(nextStepFor(facts, finding));
  }

  if (bot) {
    add(
      // Half a point behind is not a defeat, but the bot's cards are worth reading either way.
      facts.returnPct < bot.returnPct
        ? "Plus bas sur cette page, parcours les fiches du bot : chacune dit pourquoi il a acheté, vendu ou déplacé un stop, et à quel cours."
        : bot.profile === "aggressive"
          ? "Rejoue contre le même bot sur une période plus difficile : gagner quand le marché baisse est un autre exercice."
          : `Mesure-toi maintenant au bot ${bot.profile === "prudent" ? "Équilibré" : "Agressif"}, qui prend plus de risques.`,
    );
  } else {
    add("Rejoue en choisissant un bot comme adversaire : tu verras, jour après jour, si tes décisions font mieux que des règles simples.");
  }
  // Only when the benchmark is really ahead: there is no gap to look for under half a point.
  if (result.benchmark && result.benchmark.totalReturnPct - facts.returnPct >= SAME_POINTS) {
    add(`Sur cette page, compare ta courbe à celle du repère ${BENCHMARK_NAME} : repère les jours où l'écart s'est creusé.`);
  }
  // Only for a player who never placed one: the result lists every order of the game.
  if (!subjects.has("stop") && !result.orders.some((order) => order.type === "stop")) {
    add("Essaie de protéger chaque position dès l'achat, en remplissant le champ « Stop-loss » du formulaire d'ordre.");
  }
  add("Rejoue une autre période pour vérifier que ta méthode tient aussi quand le marché change.");
  return steps;
}

/* -------------------------------------------------------------------------------------------------- public */

function clipPoint<P extends Point>(point: P): P {
  return { ...point, title: clip(point.title, DEBRIEF_LIMITS.pointTitle), detail: clip(point.detail, DEBRIEF_LIMITS.pointDetail) };
}

/** The analysis of a finished game, written by rules from its result. Always a valid `DebriefContent`. */
export function writeRulesDebrief(result: SessionResultResponse): DebriefContent {
  const facts = debriefFacts(result);
  const played = !facts.voided && facts.daysPlayed > 0;
  const strengths = played ? facts.strengths.flatMap((finding) => strength(facts, finding) ?? []) : [];
  return {
    headline: clip(headline(facts), DEBRIEF_LIMITS.headline),
    summary: clip(summary(facts), DEBRIEF_LIMITS.summary),
    comparison: clip(comparison(facts), DEBRIEF_LIMITS.comparison),
    strengths: strengths.slice(0, DEBRIEF_LIMITS.points).map(clipPoint),
    mistakes: (played ? mistakes(facts) : []).slice(0, DEBRIEF_LIMITS.points).map((point) => ({ ...clipPoint(point), lesson: clip(point.lesson, DEBRIEF_LIMITS.lesson) })),
    botLessons: botLessons(facts).map(clipPoint),
    nextSteps: nextSteps(facts).map((step) => clip(step, DEBRIEF_LIMITS.nextStep)),
  };
}
