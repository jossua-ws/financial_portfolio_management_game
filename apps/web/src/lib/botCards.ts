/**
 * The bot's decision cards, put into words. The engine sends codes and figures only (see
 * `bot/card.ts`); every sentence the player reads about a card is written here, in one place, so
 * that the demonstration and the result page tell a decision the same way.
 *
 * A card is told in at most four facts, always in the same order and under the same four labels:
 * what the bot does (or what happened to it), which rule applies, what it changes, what comes
 * next. The indicator values behind it are kept apart, one line per rule, for whoever wants the
 * figures. Written for a beginner: the bot is "il", a term of the trade is used once and explained
 * in the lexicon below.
 */
import { BOT_PROFILES, netSaleResultEur } from "@portfolio-game/engine";
import type { BotProfile, BotProfileId, CardAction, DecisionCard, FactVerdict, Fill, Invalidation, ReasonFact, ReasonRule, SizeLimit } from "@portfolio-game/engine";
import type { InstrumentView } from "@portfolio-game/protocol";
import { digitsApart, directionOf, formatDay, formatEur, formatMoney, formatNumber, formatPct, priceDigits } from "./format.ts";
import { ALL_FEES_INCLUDED, NEXT_OPEN, feeRateOf, holdingLabel, unitsLabel } from "./labels.ts";

export interface CardContext {
  /** The asset the card is about; undefined when the game does not know it (the id is then shown). */
  instrument: Pick<InstrumentView, "name" | "assetClass" | "quoteCcy"> | undefined;
  /** Whose card it is: the wording reads the parameters of that profile. */
  profile: BotProfileId;
  /** Index of the first playable day: turns a day index into "jour N". */
  startIndex: number;
  /** The days of the game (ISO dates), indexed like `card.day`. */
  days: readonly string[];
  /**
   * The bot's executions, when the screen has them. The result of a sale is the card's own
   * (`outcome.netPnlEur`); a card stored before that figure existed is read from its execution.
   */
  fills?: readonly Fill[];
  /**
   * The first card a player meets: each term of the trade it relies on gets its few words of
   * explanation in the card itself. The cards that follow use those terms bare.
   */
  introduce?: boolean;
  /**
   * For a sale decided because the trend turned: how many days earlier the bot had decided the
   * purchase it sells (see `daysSincePurchase`). A sale that follows its purchase within a few days
   * is told as what it is, a false signal.
   */
  heldDays?: number | null;
}

/** What kind of moment the card is: it picks the icon, never a colour alone. */
export type CardTone = "buy" | "sell" | "protect" | "loss" | "gain";

export interface CardFact {
  label: string;
  text: string;
}

export interface CardFigure {
  rule: ReasonRule | "confidence";
  text: string;
  verdict: FactVerdict;
}

export interface CardText {
  /** "Le bot achète LVMH". */
  title: string;
  /** One line for a list of cards: "Achat de LVMH pour 2 000,00 €". */
  headline: string;
  /** "Décision prise après la clôture du jour 12 (lun. 20 janv.)". */
  when: string;
  tone: CardTone;
  /** At most four: what, which rule, what it changes, what comes next. */
  facts: CardFact[];
  /** The indicator values behind the card, one line per rule, in the engine's order. */
  figures: CardFigure[];
  /** The terms of the lexicon this card uses, in the order of the lexicon: each is explained one click away from where it is read. */
  terms: readonly LexiconEntry[];
}

/** The four labels, the same on every card: a decision is always read in the same order. */
export const FACT_LABELS = {
  what: "Ce qu'il fait",
  happened: "Ce qui s'est passé",
  rule: "La règle qui s'applique",
  change: "Ce que ça change",
  next: "La suite",
} as const;

/* ------------------------------------------------------------------------------------------ helpers */

/** "20 %": a share of the portfolio, never signed. */
function share(percent: number, digits = 0): string {
  return formatPct(percent, { digits, signed: false });
}

/** A fraction of the profile (0.02) as a share: "2 %". */
function fraction(value: number): string {
  // One decimal only when the share has one ("2,5 %").
  const percent = value * 100;
  return share(percent, Number.isInteger(Math.round(percent * 10) / 10) ? 0 : 1);
}

/** "2,5 fois", "3 fois". */
function times(value: number): string {
  return `${formatNumber(value, { digits: Number.isInteger(value) ? 0 : 1 })} fois`;
}

/** "de LVMH", "d'Apple", "d'Hermès": the name of an asset after "de". */
export function of(name: string): string {
  return /^[aeiouyàâäéèêëîïôöùûüh]/i.test(name) ? `d'${name}` : `de ${name}`;
}

/**
 * An estimated quantity (a purchase not executed yet), rounded to what an estimate deserves:
 * "environ 48,1 actions", not "48,0869".
 */
function roughly(qty: number): number {
  const size = Math.abs(qty);
  const digits = size >= 100 ? 0 : size >= 10 ? 1 : size >= 1 ? 2 : 4;
  return Number(qty.toFixed(digits));
}

function sessions(count: number): string {
  return count <= 1 ? "une séance" : `${count} séances`;
}

function reasonOf(card: DecisionCard, rule: ReasonRule): ReasonFact | undefined {
  return card.reasons.find((reason) => reason.rule === rule);
}

/** "jour 12", or null for a day before the first playable one. */
function dayNumber(context: CardContext, day: number): number | null {
  const number = day - context.startIndex + 1;
  return number >= 1 ? number : null;
}

/** "lun. 20 janv.", or null when the calendar does not know the day. */
function dateOf(context: CardContext, day: number): string | null {
  const iso = context.days[day];
  return iso !== undefined ? formatDay(iso, "weekdayShort") : null;
}

/** "jour 12 (lun. 20 janv.)", "jour 12" without the calendar, "avant le premier jour (…)" for the warm-up. */
export function cardDayLabel(context: CardContext, day: number): string {
  const number = dayNumber(context, day);
  const date = dateOf(context, day);
  const suffix = date !== null ? ` (${date})` : "";
  return number === null ? `avant le premier jour${suffix}` : `jour ${number}${suffix}`;
}

/* ---------------------------------------------------------------------------- one line per rule */

interface Writer {
  name: string;
  /**
   * A price of the asset, in its own currency. Two prices a card compares are written with the
   * decimals that tell them apart (see `comparedDigits`): "au-dessus de" never joins two equal figures.
   */
  price: (value: number) => string;
  /** A distance between two prices (an ATR), with the decimals of the asset's price: "0,63 $", not "0,6254 $". */
  distance: (value: number) => string;
  profile: BotProfile;
}

/** The rules whose fact compares two prices of the asset. */
const PRICE_COMPARISONS: ReadonlySet<ReasonRule> = new Set<ReasonRule>(["trend", "momentum", "position_result", "trailing_stop", "stop_hit", "gap", "target_hit"]);

/**
 * How many decimals the prices of a card need so that every two of them it compares are seen to
 * differ. Almost always the usual two; a third or a fourth when two averages, or a price and a
 * level, are closer than a cent.
 */
function comparedDigits(card: DecisionCard): number {
  let digits = 0;
  const compare = (value: number, level: number | null): void => {
    if (level !== null) digits = Math.max(digits, digitsApart(value, level, Math.min(priceDigits(value), priceDigits(level))));
  };
  for (const fact of card.reasons) if (PRICE_COMPARISONS.has(fact.rule)) compare(fact.value, fact.threshold);
  // A stop that moved is also compared with the price the position was bought at.
  const entry = reasonOf(card, "position_result")?.threshold ?? null;
  if (card.action === "move_stop" && card.stopLoss !== null) compare(card.stopLoss, entry);
  return digits;
}

/**
 * The RSI and its ceiling, as they are written side by side: "79,6" and "80". The RSI is shown
 * without decimals unless that would write the same figure as the ceiling it is compared with.
 */
function rsiFigures(fact: ReasonFact, profile: BotProfile): { value: string; ceiling: string } {
  const ceiling = fact.threshold ?? profile.rsiMax;
  const digits = digitsApart(fact.value, ceiling, 0, 2);
  return {
    value: formatNumber(fact.value, { digits }),
    // The ceiling is a round number of the profile: it keeps its own writing when that says all of it.
    ceiling: formatNumber(ceiling, { digits: Number.isInteger(ceiling) ? 0 : digits }),
  };
}

/**
 * A small change in percent, never written as a zero that would deny it: "0,04 %" where one decimal
 * would say "0,0 %".
 */
function changeShare(percent: number): string {
  const size = Math.abs(percent);
  return formatPct(size, { digits: digitsApart(size, 0, 1, 2), signed: false });
}

/**
 * The value of one indicator against its threshold, in one line. Every rule the engine can attach
 * to a card has its wording here: a rule added to the engine fails to compile until it is worded.
 */
const FIGURE_WORDING: Record<ReasonRule, (fact: ReasonFact, w: Writer) => string> = {
  trend: (fact, w) => {
    const fast = `moyenne mobile ${fact.period ?? w.profile.fastPeriod} jours à ${w.price(fact.value)}`;
    const slow = `la moyenne ${fact.againstPeriod ?? w.profile.slowPeriod} jours (${w.price(fact.threshold ?? fact.value)})`;
    return fact.verdict === "favorable" ? `Tendance : ${fast}, au-dessus de ${slow}. Elle monte.` : `Tendance : ${fast}, plus au-dessus de ${slow}. Elle ne monte plus.`;
  },
  momentum: (fact, w) =>
    `Élan : cours à ${w.price(fact.value)}, ${fact.verdict === "unfavorable" ? "sous" : "au-dessus de"} sa moyenne mobile ${fact.againstPeriod ?? w.profile.fastPeriod} jours (${w.price(fact.threshold ?? fact.value)}).`,
  rsi_filter: (fact, w) => {
    const rsi = rsiFigures(fact, w.profile);
    const ceiling = rsi.ceiling;
    const value = `RSI ${fact.period ?? w.profile.rsiPeriod} jours à ${rsi.value}`;
    return fact.verdict === "unfavorable"
      ? `Surchauffe : ${value}, au-dessus du plafond de ${ceiling} que se fixe le bot. Le cours a monté trop vite.`
      : `Surchauffe : ${value}, sous le plafond de ${ceiling} que se fixe le bot. Le cours n'a pas monté trop vite.`;
  },
  trend_strength: (fact) =>
    `Force de la tendance : les deux moyennes sont écartées de ${times(Math.abs(fact.value))} l'ATR. Plus l'écart est grand, plus la tendance est installée.`,
  volatility: (fact, w) =>
    `Agitation : ATR ${fact.period ?? w.profile.atrPeriod} jours à ${w.distance(fact.value)}. C'est l'amplitude d'une journée ordinaire ; le stop-loss est placé à ${times(w.profile.stopAtrMultiple)} cette distance.`,
  position_result: (fact, w) => {
    const entry = fact.threshold ?? fact.value;
    const percent = entry > 0 ? (fact.value / entry - 1) * 100 : 0;
    const change = entry > 0 ? ` (${formatPct(percent, { digits: digitsApart(percent, 0, 1, 2) })})` : "";
    return `Position : cours à ${w.price(fact.value)}, ${fact.verdict === "unfavorable" ? "sous" : "au-dessus de"} son prix d'achat moyen de ${w.price(entry)}${change}.`;
  },
  trailing_stop: (fact, w) => `Stop-loss : remonté de ${w.price(fact.threshold ?? fact.value)} à ${w.price(fact.value)}.`,
  // An order is touched as soon as the price reaches its level: the low of the day can be that very level.
  stop_hit: (fact, w) =>
    `Plus bas du jour : ${w.price(fact.value)}, ${isBelow(fact.value, fact.threshold ?? fact.value) ? "sous le" : "au niveau du"} stop-loss placé à ${w.price(fact.threshold ?? fact.value)}.`,
  gap: (fact, w) => `Ouverture du jour : ${w.price(fact.value)}, déjà sous le stop-loss placé à ${w.price(fact.threshold ?? fact.value)}. C'est un trou de cotation.`,
  target_hit: (fact, w) =>
    `Plus haut du jour : ${w.price(fact.value)}, ${isAbove(fact.value, fact.threshold ?? fact.value) ? "au-dessus de" : "au niveau de"} l'objectif de gain placé à ${w.price(fact.threshold ?? fact.value)}.`,
};

/**
 * What set the size of a purchase, as a sentence of its own. The cap on one asset and the cash
 * reserve are rules of entry: they hold when the bot buys, and are worded so. Afterwards a position
 * that rises can weigh more than the cap, and the cash can be a smaller share than the reserve.
 */
const SIZE_LIMIT_WORDING: Record<SizeLimit, (profile: BotProfile) => string> = {
  risk: (profile) => `C'est ce risque qui fixe la taille de l'achat : il n'accepte de perdre que ${fraction(profile.riskPerTrade)} de son portefeuille par ordre.`,
  weight: (profile) =>
    `La taille est plafonnée par une autre de ses règles : au moment de l'achat, pas plus de ${fraction(profile.maxPositionWeight)} de son portefeuille sur un seul actif.`,
  cash: (profile) => `La taille est limitée par ses liquidités : quand il achète, il garde ${fraction(profile.cashReserve)} de son portefeuille en réserve.`,
};

/** A condition under which the bot gives the position up, as the end of "Il revendra si…". */
const INVALIDATION_WORDING: Record<Invalidation["code"], (invalidation: Invalidation, w: Writer) => string> = {
  price_below_stop: (invalidation, w) => `le cours touche son stop-loss (${w.price(invalidation.level)})`,
  trend_reversal: (invalidation, w) =>
    `la tendance se retourne : la moyenne mobile ${w.profile.fastPeriod} jours repasse sous la moyenne ${w.profile.slowPeriod} jours (${w.price(invalidation.level)} aujourd'hui)`,
};

/** "si a, si b, ou si c" after "Il revendra". */
function exitConditions(conditions: string[]): string {
  const clauses = conditions.map((condition) => `si ${condition}`);
  const last = clauses.pop();
  if (last === undefined) return "";
  return clauses.length === 0 ? last : `${clauses.join(", ")}, ou ${last}`;
}

/* --------------------------------------------------------------------------------------- the cards */

type CardWriter = (card: DecisionCard, w: Writer, context: CardContext) => Omit<CardText, "when" | "figures" | "terms">;

/** How the sale of an outcome card ended, every fee counted. */
export type SaleVerdict = "gain" | "loss" | "even";

/**
 * Reads the result of a sale the way its amount is displayed: a result that shows as 0,00 € is
 * neither a gain nor a loss. The name of the order says nothing of it: a stop that had followed the
 * price up sells with a gain, an objective sells without one when the purchase itself was executed
 * above it, and either can sell at the very price of the purchase.
 */
export function saleVerdict(resultEur: number): SaleVerdict {
  const direction = directionOf(resultEur);
  return direction > 0 ? "gain" : direction < 0 ? "loss" : "even";
}

/**
 * What the sale of an outcome card brought once every fee is counted, the fee of the sale and the
 * purchase fees of the units sold: the one figure a sale is told by. Then the purchase ("pour
 * 3 000,00 €, frais compris"), the result and the cash that comes back add up on screen.
 *
 * The engine writes it on the card (`outcome.netPnlEur`). A card stored before that figure existed
 * does not carry it: it is then read from the execution, and failing that from the card's own
 * amounts, which hold everything it takes. Never an undefined figure.
 */
export function cardNetResult(card: DecisionCard, fills: readonly Fill[] = []): number {
  const { outcome } = card;
  if (outcome === null) return 0;
  // Read as it may be missing: the type describes the cards made today, not every card ever stored.
  const stored: unknown = (outcome as { netPnlEur?: unknown }).netPnlEur;
  if (typeof stored === "number" && Number.isFinite(stored)) return stored;
  const fill = fills.find((candidate) => candidate.side === "sell" && card.orderIds.includes(candidate.orderId));
  const fromFill = fill ? netSaleResultEur(fill, feeRateOf(fill)) : null;
  if (fromFill !== null) return fromFill;
  // The card's own amounts: the cash received (the sale's fee already out of it) and that fee give
  // the value sold, hence the fee rate; the value sold minus the result before fees is what the
  // units had cost.
  const soldEur = card.size.amountEur + outcome.feeEur;
  const costEur = soldEur - outcome.realizedPnlEur;
  const feeRate = soldEur > 0 ? outcome.feeEur / soldEur : 0;
  return card.size.amountEur - costEur * (1 + feeRate);
}

/** The icon of a sale made by a waiting order follows what the sale brought, not the name of the order. */
const VERDICT_TONES: Record<SaleVerdict, CardTone> = { gain: "gain", loss: "loss", even: "sell" };

interface SaleOutcome {
  /** What the sale brought, every fee counted: the title, the icon and the sentences all follow it. */
  verdict: SaleVerdict;
  /** The same reading before fees: it tells a sale made at the price of the purchase from one made under it. */
  beforeFees: SaleVerdict;
  /** "Perte de 51,20 € sur cette position, frais d'achat et de vente compris." */
  text: string;
  /** The end of a headline: "perte de 51,20 €". */
  short: string;
}

/** The result of the sale an outcome card tells, as a sentence of its own and as the end of a headline. */
function saleOutcome(card: DecisionCard, context: CardContext): SaleOutcome {
  const netEur = cardNetResult(card, context.fills);
  const verdict = saleVerdict(netEur);
  const beforeFees = saleVerdict(card.outcome?.realizedPnlEur ?? netEur);
  if (verdict === "gain") return { verdict, beforeFees, text: `Gain de ${formatEur(netEur)} sur cette position, ${ALL_FEES_INCLUDED}.`, short: `gain de ${formatEur(netEur)}` };
  if (verdict === "loss") return { verdict, beforeFees, text: `Perte de ${formatEur(-netEur)} sur cette position, ${ALL_FEES_INCLUDED}.`, short: `perte de ${formatEur(-netEur)}` };
  return { verdict, beforeFees, text: `Ni gain ni perte sur cette position, ${ALL_FEES_INCLUDED}.`, short: "ni gain ni perte" };
}

/** Prices compared with a tolerance far below a cent, so that rounding never invents a gap. */
function isAbove(price: number, level: number): boolean {
  return price > level * (1 + 1e-9);
}

function isBelow(price: number, level: number): boolean {
  return price < level * (1 - 1e-9);
}

/** What the first card a player meets adds after the sentence that uses each term: its few words of explanation. */
const FIRST_WORDS = {
  fees: "Les frais sont la commission prélevée sur chaque achat et sur chaque vente.",
  average:
    "Une moyenne mobile est la moyenne des cours des derniers jours, recalculée chaque jour : quand la courte est au-dessus de la longue, les cours récents sont plus hauts que les anciens.",
  rsi: "Le RSI est un indicateur de 0 à 100 : plus il est haut, plus le cours a monté vite.",
  stop: "Un stop-loss est un ordre de vente placé d'avance sous le cours : il limite la perte si le cours baisse.",
  target: "Un objectif de gain est un ordre de vente placé d'avance au-dessus du cours : il encaisse le gain si le cours monte jusque-là.",
} as const;

/** A sale decided this many days, or fewer, after its purchase is told as a false signal. About a week of sessions. */
export const FALSE_SIGNAL_DAYS = 7;

/**
 * How many days before a sale card the bot had decided the purchase it sells, read from the cards
 * of the same run (in the order they were produced); null for any other card, or when the purchase
 * is not among them.
 */
export function daysSincePurchase(card: DecisionCard, cards: readonly DecisionCard[]): number | null {
  if (card.action !== "sell") return null;
  let bought: number | null = null;
  for (const other of cards) {
    if (other.id === card.id) break;
    if (other.action === "buy" && other.instrumentId === card.instrumentId) bought = other.day;
  }
  return bought === null ? null : card.day - bought;
}

const CARD_WORDING: Record<CardAction, CardWriter> = {
  buy: (card, w, context) => {
    const { profile, name } = w;
    const trend = reasonOf(card, "trend");
    const momentum = reasonOf(card, "momentum");
    const rsi = reasonOf(card, "rsi_filter");
    // On the first card a player meets, each term is explained right after the sentence that uses it.
    const first = context.introduce === true;
    const rule: string[] = [];
    if (trend) {
      rule.push(
        `La tendance monte : la moyenne mobile ${trend.period ?? profile.fastPeriod} jours (${w.price(trend.value)}) est au-dessus de la moyenne ${trend.againstPeriod ?? profile.slowPeriod} jours (${w.price(trend.threshold ?? trend.value)}).`,
      );
      if (first) rule.push(FIRST_WORDS.average);
    }
    const heat = rsi ? rsiFigures(rsi, profile) : null;
    if (momentum && heat) {
      rule.push(`Le cours (${w.price(momentum.value)}) est au-dessus des deux, et le RSI (${heat.value}) reste sous ${heat.ceiling} : il n'a pas monté trop vite.`);
    } else if (momentum) rule.push(`Le cours (${w.price(momentum.value)}) est au-dessus de sa moyenne courte.`);
    else if (heat) rule.push(`Le RSI (${heat.value}) reste sous ${heat.ceiling} : le cours n'a pas monté trop vite.`);
    if (first && heat) rule.push(FIRST_WORDS.rsi);
    if (rule.length === 0) rule.push("Sa règle d'achat est remplie : la tendance monte, sans surchauffe.");

    const change: string[] = [];
    if (card.stopLoss !== null && card.size.riskEur !== null) {
      change.push(`Il risque environ ${formatEur(card.size.riskEur)} : c'est ce qu'il perd si le cours tombe à son stop-loss (${w.price(card.stopLoss)}).`);
      if (first) change.push(FIRST_WORDS.stop);
    }
    if (card.size.limitedBy !== null) change.push(SIZE_LIMIT_WORDING[card.size.limitedBy](profile));

    const conditions = card.invalidation.map((invalidation) => INVALIDATION_WORDING[invalidation.code](invalidation, w));
    // The take-profit comes between the stop and the reversal: the two prices first, then the trend.
    if (card.takeProfit !== null) conditions.splice(Math.min(1, conditions.length), 0, `le cours atteint son objectif de gain (${w.price(card.takeProfit)})`);
    const exits = conditions.length > 0 ? ` Il revendra ${exitConditions(conditions)}.` : "";

    return {
      title: `Le bot achète ${name}`,
      headline: `Achat ${of(name)} pour ${formatEur(card.size.amountEur)}`,
      tone: "buy",
      facts: [
        {
          label: FACT_LABELS.what,
          text:
            `Il achète pour ${formatEur(card.size.amountEur)} ${of(name)}, frais compris : environ ${unitsLabel(roughly(card.size.qty), context.instrument)} au dernier cours (${w.price(card.referencePrice)}). Cela représente ${share(card.size.weightPct)} de son portefeuille.` +
            (first ? ` ${FIRST_WORDS.fees}` : ""),
        },
        { label: FACT_LABELS.rule, text: rule.join(" ") },
        { label: FACT_LABELS.change, text: change.join(" ") || "Une part de ses liquidités devient une position, qui monte et descend avec le cours." },
        { label: FACT_LABELS.next, text: `L'achat se fait ${NEXT_OPEN}.${exits}${first && card.takeProfit !== null ? ` ${FIRST_WORDS.target}` : ""}` },
      ],
    };
  },

  sell: (card, w, context) => {
    const { profile, name } = w;
    const trend = reasonOf(card, "trend");
    const result = reasonOf(card, "position_result");
    const exit = trend
      ? `Sa règle de sortie : dès que la moyenne mobile ${trend.period ?? profile.fastPeriod} jours (${w.price(trend.value)}) n'est plus au-dessus de la moyenne ${trend.againstPeriod ?? profile.slowPeriod} jours (${w.price(trend.threshold ?? trend.value)}), la tendance ne monte plus et il sort, sans attendre.`
      : "Sa règle de sortie : dès que la tendance ne monte plus, il sort, sans attendre.";
    // Bought a few days ago, sold already: without a word, a beginner reads it as a blunder. It is
    // what every method that follows a trend runs into, and the card says so.
    const held = context.heldDays ?? null;
    const falseSignal = held !== null && held >= 0 && held <= FALSE_SIGNAL_DAYS;
    const rule = falseSignal
      ? `${exit} Il avait décidé cet achat ${held <= 1 ? "la veille" : `${held} jours plus tôt`} : c'est un faux signal. La tendance semblait monter, puis elle s'est retournée aussitôt. Aucune règle ne les évite tous ; la sienne est de sortir vite, pour que chacun coûte peu.`
      : exit;
    let change = "Sa position redevient des liquidités : elle ne dépend plus du cours.";
    if (result && result.threshold !== null && result.threshold > 0) {
      const percent = (result.value / result.threshold - 1) * 100;
      // What the card can know today is the last price: the sale itself is made at the next open.
      const estimate = "C'est une estimation au dernier cours, frais non comptés : la vente se fera à l'ouverture suivante, à un cours qui peut être différent.";
      if (directionOf(percent, 2) === 0) {
        change = `Le cours (${w.price(result.value)}) est presque à son prix d'achat moyen (${w.price(result.threshold)}) : au dernier cours, il sortirait sans gain ni perte notable. ${estimate}`;
      } else {
        change =
          result.verdict === "unfavorable"
            ? `Le cours (${w.price(result.value)}) est sous son prix d'achat moyen (${w.price(result.threshold)}) : il accepte une perte d'environ ${changeShare(percent)} sur le cours, plutôt que d'attendre un rebond. ${estimate}`
            : `Le cours (${w.price(result.value)}) est au-dessus de son prix d'achat moyen (${w.price(result.threshold)}) : il sortirait avec un gain d'environ ${changeShare(percent)} sur le cours. ${estimate}`;
      }
    }
    const stop = card.stopLoss !== null ? ` D'ici là, son stop-loss (${w.price(card.stopLoss)}) reste en place.` : "";
    return {
      title: `Le bot vend ${name}`,
      headline: falseSignal ? `Vente ${of(name)} : faux signal, la tendance s'est retournée` : `Vente ${of(name)} : la tendance s'est retournée`,
      tone: "sell",
      facts: [
        {
          label: FACT_LABELS.what,
          text: `Il vend toute sa position : ${holdingLabel(card.size.qty, context.instrument)}, soit environ ${formatEur(card.size.amountEur)} au dernier cours (${w.price(card.referencePrice)}).`,
        },
        { label: FACT_LABELS.rule, text: rule },
        { label: FACT_LABELS.change, text: change },
        {
          label: FACT_LABELS.next,
          text: `La vente se fait ${NEXT_OPEN}.${stop} Il attendra ensuite ${sessions(profile.cooldownBars)} avant de racheter ${name}.`,
        },
      ],
    };
  },

  move_stop: (card, w) => {
    const { profile, name } = w;
    const moved = reasonOf(card, "trailing_stop");
    const result = reasonOf(card, "position_result");
    const atr = reasonOf(card, "volatility");
    const level = card.stopLoss ?? card.referencePrice;
    const distance = `${times(profile.stopAtrMultiple)} l'ATR${atr ? ` (${w.distance(atr.value)})` : ""}`;
    const entry = result?.threshold ?? null;
    let change = "La perte possible sur cette position diminue.";
    if (entry !== null) {
      change =
        level >= entry
          ? `Ce stop est maintenant au-dessus de son prix d'achat moyen (${w.price(entry)}) : même si le cours se retourne, la vente se fera en principe plus cher que l'achat.`
          : `Le stop reste sous son prix d'achat moyen (${w.price(entry)}), mais ${moved ? "s'en rapproche : la perte possible sur cette position diminue" : "la perte possible est de nouveau limitée"}.`;
    }
    const target = card.takeProfit !== null ? `, ou s'il atteint son objectif de gain (${w.price(card.takeProfit)})` : "";
    return {
      title: moved ? `Le bot remonte son stop-loss sur ${name}` : `Le bot replace un stop-loss sur ${name}`,
      headline: moved
        ? `Stop-loss ${of(name)} remonté de ${w.price(moved.threshold ?? level)} à ${w.price(level)}`
        : `Stop-loss replacé sur ${name} à ${w.price(level)}`,
      tone: "protect",
      facts: [
        {
          label: FACT_LABELS.what,
          text: moved
            ? `Il remonte le stop-loss de sa position de ${w.price(moved.threshold ?? level)} à ${w.price(level)}. Il ne vend rien et n'achète rien.`
            : `Sa position n'avait plus de stop-loss : il en replace un à ${w.price(level)}.`,
        },
        {
          label: FACT_LABELS.rule,
          text: moved
            ? `Son stop-loss est un stop suiveur : quand le cours monte (${w.price(card.referencePrice)} aujourd'hui), il le suit à distance constante, ${distance}, et il ne redescend jamais.`
            : `Aucune position ne reste sans stop-loss : il le place à ${distance} sous le dernier cours (${w.price(card.referencePrice)}).`,
        },
        { label: FACT_LABELS.change, text: change },
        { label: FACT_LABELS.next, text: `Rien d'autre ne change. La position sera vendue si le cours touche ${w.price(level)}${target}.` },
      ],
    };
  },

  stop_loss_hit: (card, w, context) => {
    const { profile, name } = w;
    const hit = reasonOf(card, "stop_hit");
    const gap = reasonOf(card, "gap");
    const stop = card.stopLoss ?? hit?.threshold ?? card.referencePrice;
    const sold = `${holdingLabel(card.size.qty, context.instrument)} à ${w.price(card.referencePrice)}`;
    const gapped = card.outcome?.gapped === true;
    const outcome = saleOutcome(card, context);
    const happened =
      gapped && gap
        ? `Le marché a ouvert à ${w.price(gap.value)}, déjà sous son stop-loss (${w.price(stop)}). L'ordre a tout vendu à l'ouverture : ${sold}.`
        : `Dans la journée, le cours est descendu jusqu'à ${w.price(hit?.value ?? card.referencePrice)}. Son stop-loss était à ${w.price(stop)} : l'ordre a tout vendu, ${sold}.`;
    const rule =
      "Un stop-loss est un ordre de vente placé d'avance : dès que le cours touche son niveau, il vend, sans que le bot ait à décider." +
      (gapped ? " Il ne garantit pas son prix : quand le marché ouvre plus bas, la vente part au premier cours. C'est un trou de cotation." : "");
    // The title, the icon and the sentences follow what the sale brought, every fee counted. Only a
    // stop that follows the price is said to have followed it: the stop of the other profiles stays
    // where the purchase put it.
    let loss: string;
    if (outcome.beforeFees === "gain") loss = "La vente s'est faite un peu plus cher que l'achat, mais l'écart n'a pas couvert les frais.";
    else if (outcome.beforeFees === "even") loss = "La vente s'est faite au cours où il avait acheté : ce qu'il perd, ce sont les frais.";
    // Sold under the stop: the loss agreed in advance was the one at the level of the stop, not this one.
    else if (gapped) loss = "Elle est plus grande que si la vente s'était faite au niveau du stop-loss.";
    else loss = "C'était le prix convenu d'avance pour ne pas perdre davantage.";
    const change: Record<SaleVerdict, string> = {
      gain: profile.trailingStop
        ? `${outcome.text} Le stop avait suivi la hausse du cours : en se déclenchant, il a mis ce gain à l'abri.`
        : `${outcome.text} La vente a rapporté plus que l'achat n'avait coûté.`,
      loss: `${outcome.text} ${loss}`,
      even: `${outcome.text} La vente a tout juste remboursé l'achat et les frais.`,
    };
    return {
      title:
        outcome.verdict === "gain"
          ? `Le ${profile.trailingStop ? "stop suiveur" : "stop-loss"} du bot a vendu ${name} avec un gain`
          : `Le stop-loss du bot a vendu ${name}`,
      headline: `Stop-loss touché sur ${name} : ${outcome.short}`,
      tone: VERDICT_TONES[outcome.verdict],
      facts: [
        { label: FACT_LABELS.happened, text: happened },
        { label: FACT_LABELS.rule, text: rule },
        { label: FACT_LABELS.change, text: change[outcome.verdict] },
        {
          label: FACT_LABELS.next,
          text: `${formatEur(card.size.amountEur)} reviennent dans ses liquidités. Il attend ${sessions(profile.cooldownBars)} avant de racheter ${name}, et seulement si sa règle d'achat est de nouveau remplie.`,
        },
      ],
    };
  },

  take_profit_hit: (card, w, context) => {
    const { profile, name } = w;
    const hit = reasonOf(card, "target_hit");
    const target = card.takeProfit ?? hit?.threshold ?? card.referencePrice;
    const outcome = saleOutcome(card, context);
    const ratio = profile.takeProfitAtrMultiple !== null && profile.stopAtrMultiple > 0 ? profile.takeProfitAtrMultiple / profile.stopAtrMultiple : null;
    const sold = `${holdingLabel(card.size.qty, context.instrument)} à ${w.price(card.referencePrice)}`;
    // Sold above the objective: the day opened beyond it, and the order sold at that first price.
    const openedAbove = isAbove(card.referencePrice, target);
    // The objective is fixed on the close of the decision and the purchase is executed at the next open:
    // when that open is already above the objective, the order sells at once, at the price just paid.
    // So the title, the icon and the sentences follow what the sale brought, not the name of the order.
    const reached = outcome.verdict === "gain";
    const titles: Record<SaleVerdict, string> = {
      gain: `Le bot a atteint son objectif de gain sur ${name}`,
      loss: `L'objectif de gain du bot a vendu ${name} à perte`,
      even: `L'objectif de gain du bot a vendu ${name} sans gain`,
    };
    const change: Record<SaleVerdict, string> = {
      gain: `${outcome.text} Il n'a pas cherché à vendre au plus haut : ce gain est pris, le marché ne peut plus le reprendre.`,
      loss:
        outcome.beforeFees === "even"
          ? `${outcome.text} Un objectif de gain fixe un cours de vente, pas un résultat : ici, la vente s'est faite au cours où il avait acheté, et il perd les frais.`
          : `${outcome.text} Un objectif de gain fixe un cours de vente, pas un résultat : en euros, cette vente a rapporté moins que l'achat n'avait coûté.`,
      even: `${outcome.text} Un objectif de gain fixe un cours de vente, pas un résultat : ici, la vente a tout juste remboursé l'achat et les frais.`,
    };
    return {
      title: titles[outcome.verdict],
      headline: `Objectif de gain ${reached ? "atteint" : "touché"} sur ${name} : ${outcome.short}`,
      tone: VERDICT_TONES[outcome.verdict],
      facts: [
        {
          label: FACT_LABELS.happened,
          text: openedAbove
            ? `Le marché a ouvert à ${w.price(card.referencePrice)}, déjà au-dessus de son objectif de gain (${w.price(target)}). L'ordre a tout vendu à l'ouverture : ${sold}.`
            : `Dans la journée, le cours est monté jusqu'à ${w.price(hit?.value ?? card.referencePrice)}. Son objectif de gain était à ${w.price(target)} : l'ordre a tout vendu, ${sold}.`,
        },
        {
          label: FACT_LABELS.rule,
          text:
            "Un objectif de gain est un ordre de vente placé d'avance, au-dessus du cours." +
            (ratio !== null ? ` Ce bot le fixe dès l'achat, ${times(ratio)} plus loin que son stop-loss : il vise un gain ${times(ratio)} plus grand que la perte qu'il accepte.` : "") +
            (openedAbove ? " Quand le marché ouvre déjà au-dessus, la vente part au premier cours." : ""),
        },
        { label: FACT_LABELS.change, text: change[outcome.verdict] },
        {
          label: FACT_LABELS.next,
          text: `${formatEur(card.size.amountEur)} reviennent dans ses liquidités, et le stop-loss de cette position est annulé. Il attend ${sessions(profile.cooldownBars)} avant de racheter ${name}.`,
        },
      ],
    };
  },
};

/** One line per indicator value behind the card, then how strongly the rules agree (purchases only). */
export function cardFigures(card: DecisionCard, context: CardContext): CardFigure[] {
  const w = writerOf(card, context);
  const figures: CardFigure[] = card.reasons.map((fact) => ({ rule: fact.rule, text: FIGURE_WORDING[fact.rule](fact, w), verdict: fact.verdict }));
  if (card.confidence !== null) {
    figures.push({
      rule: "confidence",
      text: `Force du signal : ${formatNumber(card.confidence * 100, { digits: 0 })} sur 100. Elle dit à quel point ses règles sont d'accord ; elle ne change pas la taille de l'achat.`,
      verdict: "neutral",
    });
  }
  return figures;
}

function writerOf(card: DecisionCard, context: CardContext): Writer {
  const currency = context.instrument?.quoteCcy ?? "EUR";
  const compared = comparedDigits(card);
  return {
    name: context.instrument?.name ?? card.instrumentId,
    price: (value) => formatMoney(value, currency, { digits: Math.max(priceDigits(value), compared) }),
    distance: (value) => formatMoney(value, currency, { digits: priceDigits(card.referencePrice) }),
    profile: BOT_PROFILES[context.profile],
  };
}

/** The terms of the lexicon a card uses, in its facts or in the figures behind it, in the order of the lexicon. */
function termsOf(facts: readonly CardFact[], figures: readonly CardFigure[]): LexiconEntry[] {
  const words = [...facts.map((fact) => fact.text), ...figures.map((figure) => figure.text)].join(" ");
  return LEXICON.filter((entry) => entry.pattern.test(words));
}

/** A card in words: its title, when it was taken, its four facts, its figures and the terms it uses. */
export function describeCard(card: DecisionCard, context: CardContext): CardText {
  const text = CARD_WORDING[card.action](card, writerOf(card, context), context);
  const day = cardDayLabel(context, card.day);
  const date = dateOf(context, card.day);
  let when: string;
  if (dayNumber(context, card.day) === null) {
    // The first decisions are taken on the history, before any day is played.
    when = `Décision prise avant le premier jour${date !== null ? `, sur les cours du ${date}` : ""}`;
  } else {
    when = card.kind === "outcome" ? `Ordre exécuté le ${day}` : `Décision prise après la clôture du ${day}`;
  }
  const figures = cardFigures(card, context);
  return { ...text, when, figures, terms: termsOf(text.facts, figures) };
}

/**
 * The execution a decision led to, when it has happened: the purchase or the sale the card ordered.
 * An outcome card is its own execution; a stop that was moved has none until it is hit.
 */
export function cardFill(card: DecisionCard, fills: readonly Fill[]): Fill | undefined {
  if (card.action === "move_stop") return undefined;
  return fills.find((fill) => card.orderIds.includes(fill.orderId));
}

/* ------------------------------------------------------------------------------------- the profiles */

/**
 * How a profile handles its money, from its own parameters: said where a bot is chosen and at the end of a demonstration.
 * The cap on one asset and the cash reserve are said for what they are, limits applied when it buys:
 * the books shown beside these lines can hold a position above the cap, or less cash than the reserve.
 */
export function profileRules(profileId: BotProfileId): string[] {
  const profile = BOT_PROFILES[profileId];
  return [
    `Il achète quand la moyenne mobile ${profile.fastPeriod} jours est au-dessus de la moyenne ${profile.slowPeriod} jours, et vend quand elle repasse dessous.`,
    `Il risque ${fraction(profile.riskPerTrade)} de son portefeuille par ordre, et ne met pas plus de ${fraction(profile.maxPositionWeight)} sur un seul actif au moment de l'achat.`,
    `Quand il achète, il garde ${fraction(profile.cashReserve)} de son portefeuille en liquidités ; ensuite, cette part bouge avec les cours.`,
    profile.trailingStop
      ? `Son stop-loss suit le cours quand il monte, à ${times(profile.stopAtrMultiple)} l'ATR.`
      : `Son stop-loss reste là où il l'a placé à l'achat, à ${times(profile.stopAtrMultiple)} l'ATR sous le cours.`,
    profile.takeProfitAtrMultiple !== null
      ? `Il fixe un objectif de gain dès l'achat, ${times(profile.takeProfitAtrMultiple / profile.stopAtrMultiple)} plus loin que son stop-loss.`
      : "Il ne fixe pas d'objectif de gain : il laisse courir une position tant que la tendance monte.",
  ];
}

/* --------------------------------------------------------------------------------------- the lexicon */

export interface LexiconEntry {
  id: string;
  term: string;
  definition: string;
  /** How the term is recognised in a sentence of a card (see `termsOf`). */
  pattern: RegExp;
}

/** The terms the cards use, each explained once, in the order a card meets them. */
export const LEXICON: readonly LexiconEntry[] = [
  {
    id: "frais",
    term: "Frais",
    pattern: /\bfrais\b/i,
    definition:
      "La commission prélevée sur chaque achat et sur chaque vente, en part du montant de l'ordre. « Frais compris » veut dire que le montant annoncé les contient déjà : c'est exactement ce qui sort des liquidités, ou ce qui y revient.",
  },
  {
    id: "position",
    term: "Position",
    pattern: /\bpositions?\b/i,
    definition: "Ce que le bot détient d'un actif après l'avoir acheté. Sa valeur monte et descend avec le cours, jusqu'à ce qu'il la vende.",
  },
  {
    id: "liquidites",
    term: "Liquidités",
    pattern: /\bliquidités/i,
    definition: "L'argent du portefeuille qui n'est investi dans aucun actif. Un achat en prend, une vente en rend ; entre les deux, elles ne bougent pas.",
  },
  {
    id: "moyenne-mobile",
    term: "Moyenne mobile",
    pattern: /\bmoyennes? mobiles?\b/i,
    definition:
      "La moyenne des cours de clôture des derniers jours (20 ou 50, par exemple), recalculée chaque jour. Elle gomme les à-coups. Quand la moyenne courte est au-dessus de la longue, les cours récents sont plus hauts que les anciens : la tendance monte.",
  },
  {
    id: "rsi",
    term: "RSI",
    pattern: /\bRSI\b/,
    definition:
      "Un indicateur de 0 à 100 qui compare les hausses et les baisses des 14 derniers jours. Quand il est élevé, vers 70 ou plus, le cours a beaucoup monté en peu de temps : le bot évite alors d'acheter.",
  },
  {
    id: "atr",
    term: "ATR",
    pattern: /\bATR\b/,
    definition:
      "L'amplitude moyenne d'une journée sur les 14 derniers jours : l'écart habituel entre le plus haut et le plus bas, dans la devise de l'actif. Le bot s'en sert pour placer son stop-loss assez loin pour qu'une journée ordinaire ne le touche pas.",
  },
  {
    id: "stop-loss",
    term: "Stop-loss",
    pattern: /\bstop-loss\b/i,
    definition:
      "Un ordre de vente placé d'avance sous le cours. Si le cours descend jusqu'à ce niveau, la position est vendue : la perte est limitée sans avoir à décider dans l'urgence.",
  },
  {
    id: "stop-suiveur",
    term: "Stop suiveur",
    pattern: /\bstop suiveur\b/i,
    definition: "Un stop-loss qui monte quand le cours monte, et qui ne redescend jamais. Plus la position progresse, plus la part du gain qu'il protège est grande.",
  },
  {
    id: "objectif-de-gain",
    term: "Objectif de gain",
    pattern: /\bobjectifs? de gain\b/i,
    definition: "Un ordre de vente placé d'avance au-dessus du cours. Si le cours monte jusqu'à ce niveau, la position est vendue et le gain est encaissé.",
  },
  {
    id: "risque-par-ordre",
    term: "Risque par ordre",
    pattern: /\bpar ordre\b|\bil risque\b/i,
    definition:
      "Ce que le bot accepte de perdre si son stop-loss est touché, en part de son portefeuille. C'est ce risque qui décide de la taille de l'achat : plus le stop-loss est loin du cours, plus la position est petite.",
  },
  {
    id: "faux-signal",
    term: "Faux signal",
    pattern: /\bfaux signal\b/i,
    definition:
      "Un achat que le marché dément presque aussitôt : la tendance semblait monter, puis elle se retourne. Toute méthode qui suit la tendance en rencontre. Le bot ne cherche pas à les deviner : il revend vite, pour que chacun coûte peu.",
  },
  {
    id: "trou-de-cotation",
    term: "Trou de cotation",
    pattern: /\btrou de cotation\b/i,
    definition: "Un marché qui ouvre nettement plus bas, ou plus haut, qu'il n'avait fermé la veille. Un stop-loss part alors au premier cours disponible, sous son niveau.",
  },
];

/* --------------------------------------------------------------------------------------- the summary */

export interface CardCounts {
  buys: number;
  /** Sales decided because the trend turned. */
  trendSells: number;
  stopMoves: number;
  /** Stop-losses hit at a loss, stops that had followed the price and sold with a gain, and stops that sold at the buy price. */
  stopLosses: number;
  stopGains: number;
  stopEvens: number;
  /** Objectives reached with a gain, and objectives that sold without one (the purchase was executed above them). */
  targets: number;
  targetsWithoutGain: number;
}

/**
 * What the bot did over a run, counted from its cards. A sale made by a stop-loss or an objective is
 * counted by what it brought once every fee is counted, like its card is told (`cardNetResult`):
 * nothing is counted as a gain, or as a loss, that was not one. `fills` are the bot's executions,
 * when the screen has them (see `CardContext.fills`).
 */
export function countCards(cards: readonly DecisionCard[], fills: readonly Fill[] = []): CardCounts {
  const counts: CardCounts = { buys: 0, trendSells: 0, stopMoves: 0, stopLosses: 0, stopGains: 0, stopEvens: 0, targets: 0, targetsWithoutGain: 0 };
  for (const card of cards) {
    if (card.action === "buy") counts.buys += 1;
    else if (card.action === "sell") counts.trendSells += 1;
    else if (card.action === "move_stop") counts.stopMoves += 1;
    else {
      const verdict = saleVerdict(cardNetResult(card, fills));
      if (card.action === "take_profit_hit") {
        if (verdict === "gain") counts.targets += 1;
        else counts.targetsWithoutGain += 1;
      } else if (verdict === "gain") counts.stopGains += 1;
      else if (verdict === "loss") counts.stopLosses += 1;
      else counts.stopEvens += 1;
    }
  }
  return counts;
}

function plural(count: number, one: string, many: string): string {
  return `${formatNumber(count, { digits: 0 })} ${count > 1 ? many : one}`;
}

/** "3 achats, 2 stop-loss remontés, 1 stop-loss touché…": only what happened. */
export function countsSentence(counts: CardCounts): string {
  const parts: string[] = [];
  if (counts.buys > 0) parts.push(plural(counts.buys, "achat", "achats"));
  if (counts.stopMoves > 0) parts.push(plural(counts.stopMoves, "stop-loss remonté", "stop-loss remontés"));
  if (counts.stopLosses > 0) parts.push(plural(counts.stopLosses, "stop-loss touché à perte", "stop-loss touchés à perte"));
  if (counts.stopGains > 0) parts.push(plural(counts.stopGains, "vente par un stop suiveur, avec un gain", "ventes par un stop suiveur, avec un gain"));
  if (counts.stopEvens > 0) parts.push(plural(counts.stopEvens, "stop-loss touché sans gain ni perte", "stop-loss touchés sans gain ni perte"));
  if (counts.targets > 0) parts.push(plural(counts.targets, "objectif de gain atteint", "objectifs de gain atteints"));
  if (counts.targetsWithoutGain > 0) parts.push(plural(counts.targetsWithoutGain, "objectif de gain touché sans gain", "objectifs de gain touchés sans gain"));
  if (counts.trendSells > 0) parts.push(plural(counts.trendSells, "vente sur retournement de tendance", "ventes sur retournement de tendance"));
  return parts.length === 0 ? "aucune décision" : parts.join(", ");
}
