/**
 * What an AI is asked when the player has turned it on: the instructions, the facts of the game, the
 * shape of the answer, and how an answer becomes a `DebriefContent` that can be stored.
 *
 * The facts are figures, dates and names the server computed itself. Nothing the player typed goes
 * into the prompt (a game has no free text), and nothing later than the day the game ended on: the
 * facts are read from the result, which stops there.
 *
 * The shape asked of the provider (`DebriefDraft`) is the protocol's `DebriefContent` without its
 * bounds. Structured outputs do not take them: the Claude API supports neither a length for a
 * string nor a size for a list, and the strict mode of OpenAI refuses a schema that has one. The
 * bounds are told in words instead, in the description of each field, and enforced here once the
 * answer is back (`toDebriefContent`), before anything is stored.
 */
import type { DecisionCard, Fill, Finding, FindingCode, ReasonFact } from "@portfolio-game/engine";
import { DETECTOR_THRESHOLDS as T } from "@portfolio-game/engine";
import { DebriefContent } from "@portfolio-game/protocol";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { z } from "zod";
import { FEE_RATE } from "../sessions/presets.ts";
import type { DebriefFacts } from "./facts.ts";
import { debriefFacts } from "./facts.ts";
import { clip, typeset } from "./format.ts";
import { BENCHMARK_NAME, DEBRIEF_LIMITS, SAME_POINTS } from "./rules.ts";

/** The most executions of the player the prompt carries: the first and the last ones when there are more. */
export const MAX_PROMPT_EXECUTIONS = 60;
/** The most cards of the bot the prompt carries: the housekeeping ones go first when there are more. */
export const MAX_PROMPT_CARDS = 40;

/* ------------------------------------------------------------------------------------- shape of the answer */

const draftPoint = {
  title: z.string().describe(`Titre court du point, ${DEBRIEF_LIMITS.pointTitle} caractères au plus.`),
  detail: z.string().describe(`Deux à quatre phrases concrètes, avec les chiffres, les dates et les actifs des faits. ${DEBRIEF_LIMITS.pointDetail} caractères au plus.`),
};

/** What the provider is asked to fill: every field required, no bound it could refuse. */
export const DebriefDraft = z.object({
  headline: z.string().describe(`Le verdict de la partie en une phrase. ${DEBRIEF_LIMITS.headline} caractères au plus.`),
  summary: z.string().describe(`Ce qui s'est passé, en un court paragraphe. ${DEBRIEF_LIMITS.summary} caractères au plus.`),
  comparison: z
    .string()
    .describe(
      `Le joueur face au bot (s'il y en avait un) et face au repère ${BENCHMARK_NAME}. ${DEBRIEF_LIMITS.comparison} caractères au plus.`,
    ),
  strengths: z.array(z.object(draftPoint)).describe(`Ce que le joueur a bien fait : de zéro à ${DEBRIEF_LIMITS.points} points. Liste vide si rien ne le justifie.`),
  mistakes: z
    .array(
      z.object({
        ...draftPoint,
        lesson: z.string().describe(`La leçon de méthode à en tirer pour la prochaine partie, en une ou deux phrases. ${DEBRIEF_LIMITS.lesson} caractères au plus.`),
      }),
    )
    .describe(`Ce qui a coûté de l'argent au joueur : de zéro à ${DEBRIEF_LIMITS.points} points, le plus coûteux d'abord. Liste vide si rien ne le justifie.`),
  botLessons: z
    .array(z.object(draftPoint))
    .describe(`Ce que le bot a fait différemment, et pourquoi : de zéro à ${DEBRIEF_LIMITS.points} points. Liste vide s'il n'y avait pas de bot.`),
  nextSteps: z
    .array(z.string())
    .describe(`D'une à ${DEBRIEF_LIMITS.nextSteps} choses concrètes à essayer à la prochaine partie, ${DEBRIEF_LIMITS.nextStep} caractères au plus chacune.`),
});
export type DebriefDraft = z.infer<typeof DebriefDraft>;

/** Characters that have no place in a sentence: every control character but the line feed. */
const CONTROL_CHARACTERS = /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/g;

/**
 * A text of the provider as it is stored: without control characters, with the minus sign and the
 * no-break spaces of the rest of the page (a model is asked for them, and does not always comply),
 * and within its bound.
 */
function tidy(value: string, max: number): string {
  return clip(typeset(value.replace(CONTROL_CHARACTERS, " ")), max);
}

/** The longest model name stored, as in the settings. */
const MAX_MODEL_NAME_LENGTH = 128;

/**
 * The name of the model that answered, as it is stored and shown beside the analysis: cleaned of
 * control characters like the text itself, on one line, and bounded. Null when nothing is left of it.
 * The name is the provider's word, like the text: it gets the same care.
 */
export function toModelName(name: string): string | null {
  const tidied = name.replace(CONTROL_CHARACTERS, " ").replace(/\s+/g, " ").trim().slice(0, MAX_MODEL_NAME_LENGTH);
  return tidied === "" ? null : tidied;
}

/**
 * The answer of a provider as the protocol's `DebriefContent`, or null when it cannot be one.
 *
 * A model does not count characters: a text a little over its bound is cut on a word rather than
 * thrown away with the whole answer, and a list that is too long keeps its first items. A point with
 * an empty text is dropped. What cannot be mended (no headline, no next step) is refused.
 */
export function toDebriefContent(draft: DebriefDraft, options: { hasOpponent: boolean }): DebriefContent | null {
  const point = (item: { title: string; detail: string }) => ({
    title: tidy(item.title, DEBRIEF_LIMITS.pointTitle),
    detail: tidy(item.detail, DEBRIEF_LIMITS.pointDetail),
  });
  const filled = (item: { title: string; detail: string }): boolean => item.title !== "" && item.detail !== "";
  const candidate = {
    headline: tidy(draft.headline, DEBRIEF_LIMITS.headline),
    summary: tidy(draft.summary, DEBRIEF_LIMITS.summary),
    comparison: tidy(draft.comparison, DEBRIEF_LIMITS.comparison),
    strengths: draft.strengths.map(point).filter(filled).slice(0, DEBRIEF_LIMITS.points),
    mistakes: draft.mistakes
      .map((item) => ({ ...point(item), lesson: tidy(item.lesson, DEBRIEF_LIMITS.lesson) }))
      .filter((item) => filled(item) && item.lesson !== "")
      .slice(0, DEBRIEF_LIMITS.points),
    // Without an opponent there is nothing true to say about one.
    botLessons: options.hasOpponent ? draft.botLessons.map(point).filter(filled).slice(0, DEBRIEF_LIMITS.points) : [],
    nextSteps: draft.nextSteps
      .map((step) => tidy(step, DEBRIEF_LIMITS.nextStep))
      .filter((step) => step !== "")
      .slice(0, DEBRIEF_LIMITS.nextSteps),
  };
  const checked = DebriefContent.safeParse(candidate);
  return checked.success ? checked.data : null;
}

/* ------------------------------------------------------------------------------------------- instructions */

export const DEBRIEF_SYSTEM_PROMPT = `Tu rédiges l'analyse de fin de partie d'un jeu pédagogique d'initiation à la gestion de portefeuille. Le joueur est un débutant. Il vient de terminer une partie jouée avec de l'argent fictif sur des cours historiques réels, et il lira ton texte sur sa page de résultat, à la place d'une analyse rédigée par des règles automatiques. Ton rôle est de lui faire comprendre ce qui s'est passé dans SA partie et ce qu'il peut en retenir pour la suivante.

Tu reçois les faits de la partie au format JSON, entre les balises <faits>. Ils contiennent la période et les actifs, les chiffres du joueur, ceux du repère ${BENCHMARK_NAME} (les actifs achetés à parts égales le premier jour, puis plus rien), ceux du bot adverse et ses fiches de décision quand il y en avait un, les constats relevés par les règles du jeu (habitudes coûteuses ou payantes, avec leurs preuves chiffrées et leur signification) et les ordres exécutés du joueur.

Règles de fond :
- Appuie-toi uniquement sur ces faits. N'invente aucun chiffre, aucune date, aucun ordre, aucun événement de marché, aucune actualité : ce qui n'est pas dans les faits n'existe pas pour toi. Tu peux arrondir un chiffre, jamais le modifier ni en calculer un que les faits ne permettent pas d'établir. Si les faits sont minces (peu d'ordres, peu de jours joués), ton texte est court : c'est normal.
- Résultats des ventes : tout résultat de vente des faits (« netResultEur », « bestSaleNetEur », « worstSaleNetEur », « winningSales », « salesNetResultEur ») est net de frais : ce que la vente a rapporté, moins ce que les titres vendus avaient coûté, frais de l'achat et de la vente compris. C'est le chiffre que le joueur voit partout ailleurs sur sa page : cite-le tel quel, en disant « frais compris », et ne le recalcule jamais à partir des prix.
- Estimations : le montant attaché à un constat (« amountEur ») n'est ni encaissé ni perdu. C'est une estimation du jeu, calculée avec l'hypothèse que décrit la signification du constat (un stop-loss de référence, une vente plus tôt, une position gardée…). Présente-le toujours comme tel (« le jeu estime », « environ »), en disant en mots simples à quoi il est comparé. Ces estimations se recoupent : ne les additionne pas, et quand deux constats portent sur la même position (« samePositionAs »), dis que ce sont deux façons d'estimer la même chose, pas deux pertes.
- Pourcentages : chaque pourcentage que tu cites dit ce qu'il mesure. L'écart d'un cours sous un prix d'achat, le résultat d'une position en euros (qui compte aussi les frais et, pour un actif coté en dollars, le taux de change) et la baisse maximale d'un portefeuille sont trois mesures différentes : ne les présente jamais comme un seul et même chiffre.
- Petits écarts : deux résultats, ou deux baisses maximales, distants de moins de ${String(SAME_POINTS).replace(".", ",")} point sont à peu près égaux. N'en tire aucune conclusion : ni vainqueur, ni « plus de gain », ni « plus de risque ».
- Causes : ne donne la cause d'un écart que si les faits l'établissent. Des liquidités n'expliquent un retard sur le repère que si le repère a gagné ; quand il a baissé, elles sont au contraire la part qui n'a pas baissé. Sans cause établie, constate l'écart sans l'expliquer.
- Le bot applique des règles mécaniques : il n'est ni un expert ni un modèle à copier aveuglément. Explique ce qu'il a fait et pourquoi, à partir de ses fiches, sans le présenter comme infaillible. Son poids maximal par position et sa réserve de liquidités sont des règles d'achat : elles limitent la taille d'un ordre au moment où il est passé, pas la composition de son portefeuille ensuite. N'écris donc jamais qu'il « n'a jamais placé plus de » tel poids sur un actif ni qu'il « garde toujours » telle réserve : entre deux achats, ces parts bougent avec les cours. Quand tu cites une vente du bot, donne son résultat exécuté (« netResultEur »), pas l'estimation faite le jour de la décision.
- C'est un jeu : ne donne aucun conseil d'investissement réel. Ne dis pas d'acheter, de vendre ou de conserver un actif réel, ne prédis l'évolution d'aucun cours, ne recommande aucun produit, aucune plateforme, aucun montant à investir. Les leçons portent sur la méthode (protéger une position, répartir sa mise, limiter les frais, s'en tenir à un plan) et s'appliquent à la prochaine partie du jeu.
- Conseils (les leçons et « nextSteps ») : seulement ce que le joueur peut faire avec ce que le jeu lui montre, c'est-à-dire les bougies et le cours de chaque actif, le formulaire d'ordre (achat au marché ou à prix limite, stop-loss, objectif de gain), ses positions et ses liquidités, la courbe de l'adversaire, la démonstration commentée et, sur la page de résultat, les fiches du bot. L'écran de jeu n'affiche ni RSI, ni moyenne mobile, ni ATR : n'invite jamais le joueur à les consulter.

Règles de forme :
- Écris en français, en t'adressant au joueur à la deuxième personne du singulier (« tu »), sur un ton direct et bienveillant : ni flatterie ni reproche.
- Écris pour un débutant : phrases courtes, pas de jargon. Explique en quelques mots chaque terme technique la première fois qu'il apparaît (stop-loss, moyenne mobile, RSI, ATR, baisse maximale…).
- Sois concret : cite les actifs par leur nom, les dates en toutes lettres (« le 3 mars 2020 »), les montants en euros et les pourcentages tels que les faits les donnent, avec une virgule pour les décimales.
- Appelle toujours le repère ${BENCHMARK_NAME} : c'est le nom que le joueur lit sur sa page. Aucun autre nom.
- Typographie : écris un nombre négatif avec le signe moins « − », jamais avec un trait d'union, et mets une espace avant « € » et « % ».
- Du texte simple : pas de Markdown, pas de listes à puces, pas de titres, pas d'émojis.
- Respecte la longueur maximale indiquée pour chaque champ. Une liste peut être vide : ne remplis pas un champ pour le remplir. Sans bot adverse, « botLessons » est vide. « nextSteps » contient toujours au moins une action.`;

/* ------------------------------------------------------------------------------------------------ the facts */

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  const rounded = Math.round(value * factor) / factor;
  // JSON has no negative zero, and "-0" would read as a loss.
  return rounded === 0 ? 0 : rounded;
}

/** A price keeps enough digits to mean something whatever its size: 63328, 68.4, 0.5123. */
function roundPrice(value: number): number {
  const size = Math.abs(value);
  return round(value, size >= 1000 ? 0 : size >= 1 ? 2 : 4);
}

const ASSET_CLASSES: Record<string, string> = {
  stock_fr: "action française",
  stock_us: "action américaine",
  crypto: "cryptomonnaie",
  mystery: "actif",
};

/**
 * What each finding and each of its figures means. Three things are said wherever they apply: what a
 * percentage measures (the gap between two prices is not the result of a position), that a result
 * of a sale is net of fees, and that `amountEur` is an estimate of the game with what it is
 * measured against.
 */
const FINDING_MEANINGS: Record<FindingCode, string> = {
  no_stop_loss:
    `La plupart des positions n'ont jamais eu de stop-loss. positions : positions prises ; unprotected : celles sans stop-loss. asset, date, worstAdversePct et referenceStopPct décrivent une seule d'entre elles, la position sans stop dont le cours a le plus baissé : son actif, le jour de son premier achat, l'écart de sa pire clôture sous son prix d'achat moyen, en % (un écart de cours, pas le résultat de la position), et la distance, en % sous son premier prix d'achat, du stop-loss de référence du jeu pour cette position (${T.referenceStopAtr} fois ce que le cours parcourt en une journée ordinaire ; 0 quand le jeu n'a pas pu en placer). amountEur est une estimation et porte au contraire sur l'ensemble des positions sans stop, pas sur cette seule position : ce que de tels stops de référence, placés sous chaque achat, auraient laissé de plus au total à la fin ; null quand, au total, ils n'auraient rien apporté.`,
  concentration:
    `Un seul actif à la fois, pas forcément le même tout au long de la partie, a pesé ${T.concentrationWeight * 100} % ou plus du portefeuille pendant une bonne partie des jours joués. asset et date : l'actif qui a dominé le plus de jours, et le premier de ces jours. Trois chiffres ne concernent que cet actif : maxWeightPct, son poids maximal ces jours-là ; daysConcentrated, ses propres jours à ${T.concentrationWeight * 100} % ou plus ; shareOfDaysPct, ces jours en part des jours joués. daysConcentratedAnyInstrument concerne toute la partie : le nombre de jours où un actif, quel qu'il soit, pesait ${T.concentrationWeight * 100} % ou plus. Ne l'attribue pas à l'actif nommé.`,
  panic_sell:
    `Vente au marché, à perte, juste après une forte baisse, suivie d'un rebond. count : nombre de ventes de ce type ; dropPct : écart du prix de vente sous le plus haut des ${T.panicLookbackBars} séances précédentes ; reboundPct : jusqu'où le cours est remonté au-dessus du prix de vente dans les ${T.panicReboundBars} séances suivantes au plus ; lossEur : perte encaissée sur la vente, frais compris. amountEur est une estimation : ce que garder les titres aurait laissé de plus que les vendre, mesuré sur le rachat suivant du même actif ou, sans rachat, sur le dernier cours de la partie.`,
  bought_overbought:
    `Achat après une série de hausses (le RSI signalait une surchauffe : ${T.overboughtRsi} ou plus), suivi d'une baisse. count : nombre d'achats de ce type ; rsi : RSI à la clôture précédant l'achat (un indicateur que l'écran de jeu n'affiche pas) ; riseBeforePct : ce que le cours avait pris, à la clôture précédant l'achat, depuis son plus bas des ${T.rsiPeriod} séances d'avant, visible sur les bougies (0 quand ce chiffre manque) ; dropPct : écart de la clôture la plus basse des ${T.overboughtFollowBars} séances suivantes au plus sous le prix d'achat (un écart de cours, pas une perte). amountEur est une estimation : cette baisse appliquée à la quantité achetée, c'est-à-dire une moins-value sur le papier au point le plus bas, pas une somme perdue. Ce que la position a réellement rapporté est dans « position » (salesNetResultEur), pas ici.`,
  excessive_fees: `Les frais ont mangé une part notable de la mise. feesEur : frais payés ; feesPctOfStake : en % de la mise ; fills : ordres exécutés ; turnover : montant échangé rapporté à la mise ; quickRoundTrips : allers-retours de ${T.quickRoundTripBars} séances ou moins. amountEur : ces frais.`,
  overtrading: `Plusieurs positions ouvertes puis revendues à la main en ${T.quickRoundTripBars} séances ou moins. quickRoundTrips : leur nombre ; feesEur : leurs frais ; netPnlEur : leur résultat, frais compris. amountEur : leur perte, frais compris.`,
  let_losses_run: `Une position est restée longtemps avec un cours à ${T.lossRunPct} % ou plus sous son prix d'achat moyen et a fini là. Trois écarts de cours, qui ne sont pas le résultat de la position : worstLossPct, l'écart de sa pire clôture sous le prix d'achat moyen ; closesUnderwater, le nombre de clôtures à ${T.lossRunPct} % ou plus sous ce prix ; finalLossPct, l'écart à la fin (au prix de la vente qui a fermé la position, ou au dernier cours). date : le jour de la première de ces clôtures. amountEur est une estimation : ce que vendre à la clôture de ce jour-là aurait permis de garder de plus.`,
  protected_positions:
    "Toutes les positions avaient un stop-loss. positions : positions prises ; protected : celles qui avaient un stop-loss, c'est-à-dire toutes ; stopsTriggered : stops qui se sont déclenchés.",
  diversified:
    "Plusieurs actifs détenus, aucun ne dominant, la plupart du temps. averagePositions : nombre moyen d'actifs détenus ; shareOfDaysPct : part des jours investis où c'était le cas.",
  cut_loss_early:
    `Vente d'une position avec une petite perte, avant que le cours ne baisse davantage. count : nombre de ventes de ce type ; lossPct : perte de la vente, frais compris, en % de ce que les titres vendus avaient coûté ; fallAfterPct : écart de la clôture la plus basse des ${T.cutLossFollowBars} séances suivantes au plus sous le prix de vente. amountEur est une estimation : la perte supplémentaire évitée, mesurée sur le rachat suivant du même actif ou, sans rachat, sur le dernier cours de la partie.`,
  beat_buy_and_hold: `Le joueur termine devant le repère ${BENCHMARK_NAME}. returnPct : son résultat ; benchmarkReturnPct : celui du repère ; excessPct : l'écart en points. amountEur : l'écart en euros.`,
  stayed_invested:
    "Le joueur est resté investi la plupart du temps, dans un marché qui montait, et termine lui-même en gain. daysInvestedPct : part des jours avec au moins une position ; averageExposurePct : part moyenne du portefeuille investie ; benchmarkReturnPct : résultat du repère.",
};

const CARD_ACTIONS: Record<DecisionCard["action"], string> = {
  buy: "achat au marché, avec son stop-loss",
  sell: "décision de vendre toute la position : la tendance s'est retournée",
  move_stop: "stop-loss remonté : le cours venait de clôturer à un nouveau plus haut depuis l'achat",
  stop_loss_hit: "stop-loss touché : la position a été vendue",
  // "touché", not "atteint": the sale can end without a gain (see `result.netResultEur` on the card).
  take_profit_hit: "ordre d'objectif de gain touché : la position a été vendue",
};

/** A `move_stop` card that raised nothing (see `isStopRaise` in facts.ts). */
const STOP_PUT_BACK = "stop-loss remis en place sous une position qui n'en avait plus";

const REASON_RULES: Record<ReasonFact["rule"], string> = {
  trend: "tendance",
  momentum: "élan",
  rsi_filter: "filtre de surchauffe",
  trend_strength: "force de la tendance",
  volatility: "agitation de l'actif",
  position_result: "résultat de la position",
  trailing_stop: "stop suiveur",
  stop_hit: "stop touché",
  gap: "ouverture sous le stop",
  target_hit: "objectif atteint",
};

const VERDICTS: Record<ReasonFact["verdict"], string> = { favorable: "favorable", unfavorable: "défavorable", neutral: "information" };

function indicatorName(code: ReasonFact["indicator"] | "parameter", period: number | null): string {
  switch (code) {
    case "sma_fast":
    case "sma_slow":
      return `moyenne mobile des cours sur ${period ?? "?"} jours`;
    case "close":
      return "clôture";
    case "rsi":
      return `RSI sur ${period ?? "?"} jours`;
    case "atr":
      return `ATR sur ${period ?? "?"} jours (variation quotidienne typique)`;
    case "ma_gap_atr":
      return "écart entre les deux moyennes, en ATR";
    case "open":
      return "ouverture du jour";
    case "high":
      return "plus haut du jour";
    case "low":
      return "plus bas du jour";
    case "stop":
      return "stop-loss";
    case "take_profit":
      return "objectif de gain";
    case "entry_price":
      return "prix d'achat moyen";
    case "parameter":
      return "seuil du bot";
  }
}

/** One fact behind a card, as a short line: "tendance : moyenne mobile des cours sur 20 jours = 228.02, contre … = 224.1 (favorable)". */
function reasonLine(reason: ReasonFact): string {
  const measured = `${indicatorName(reason.indicator, reason.period)} = ${roundPrice(reason.value)}`;
  const compared =
    reason.threshold !== null && reason.against !== null ? `, contre ${indicatorName(reason.against, reason.againstPeriod)} = ${roundPrice(reason.threshold)}` : "";
  return `${REASON_RULES[reason.rule]} : ${measured}${compared} (${VERDICTS[reason.verdict]})`;
}

function findingFact(facts: DebriefFacts, finding: Finding, all: readonly Finding[]): Record<string, unknown> {
  const evidence: Record<string, number> = {};
  for (const [key, value] of Object.entries(finding.evidence)) evidence[key] = round(value);
  // The sale a finding points at is told as the list of orders shows it, whatever the day the result was stored on.
  const sale = facts.saleOf(finding);
  if (sale && finding.code === "panic_sell") evidence.lossEur = round(-sale.netEur);
  if (sale && finding.code === "cut_loss_early" && sale.paidEur > 0) evidence.lossPct = round((-sale.netEur / sale.paidEur) * 100);
  const fact: Record<string, unknown> = {
    code: finding.code,
    meaning: FINDING_MEANINGS[finding.code],
    kind: finding.polarity === "negative" ? "habitude coûteuse" : "bonne habitude",
    severity: finding.severity,
    asset: finding.instrumentId === null ? null : facts.nameOf(finding.instrumentId),
    date: facts.dateOf(finding.day),
    evidence,
    amountEur: finding.amountEur === null ? null : round(finding.amountEur),
    amountIsAnEstimate: finding.amountEur !== null,
  };
  // What became of the position the finding is about, and which other findings are about the same one:
  // their amounts then measure one loss in several ways.
  const position = facts.positionOf(finding);
  if (position) {
    fact.position =
      position.closedBy === null
        ? { stillHeldAtTheEnd: true, sales: position.sales, salesNetResultEur: round(position.salesNetEur) }
        : { stillHeldAtTheEnd: false, closedOn: position.closedOn, closedBy: CLOSED_BY[position.closedBy], sales: position.sales, salesNetResultEur: round(position.salesNetEur) };
    const same = all.filter((other) => other !== finding && facts.positionOf(other)?.index === position.index).map((other) => other.code);
    if (same.length > 0) fact.samePositionAs = same;
  }
  return fact;
}

const TRIGGERS: Record<Fill["trigger"], Record<Fill["side"], string>> = {
  market: { buy: "achat au marché", sell: "vente au marché" },
  limit: { buy: "achat par ordre limite", sell: "vente par objectif de gain (ordre limite)" },
  stop: { buy: "achat", sell: "vente par stop-loss" },
};

/** How the sale that closed a position was made. */
const CLOSED_BY: Record<Fill["trigger"], string> = { market: "vente à la main", stop: "stop-loss", limit: "objectif de gain" };

function executionFact(facts: DebriefFacts, fill: Fill): Record<string, unknown> {
  const fact: Record<string, unknown> = {
    date: facts.dateOf(fill.day),
    asset: facts.nameOf(fill.instrumentId),
    order: TRIGGERS[fill.trigger][fill.side],
    quantity: round(fill.qty, 6),
    price: roundPrice(fill.price),
    currency: facts.currencyOf(fill.instrumentId),
    amountEur: round(Math.abs(fill.cashDeltaEur)),
    feeEur: round(fill.feeEur),
  };
  // The one figure of a sale: what it brought with the fees of the purchase and of the sale.
  if (fill.side === "sell") fact.netResultEur = round(facts.netOf(fill));
  return fact;
}

function cardFact(facts: DebriefFacts, card: DecisionCard): Record<string, unknown> {
  const fact: Record<string, unknown> = {
    date: facts.dateOf(card.day),
    asset: facts.nameOf(card.instrumentId),
    action: CARD_ACTIONS[card.action],
    price: roundPrice(card.referencePrice),
    currency: facts.currencyOf(card.instrumentId),
    amountEur: round(card.size.amountEur),
    weightPct: round(card.size.weightPct, 1),
  };
  if (card.size.riskEur !== null) fact.riskEurIfStopHit = round(card.size.riskEur);
  if (card.stopLoss !== null) fact.stopLoss = roundPrice(card.stopLoss);
  if (card.takeProfit !== null) fact.takeProfit = roundPrice(card.takeProfit);
  if (card.confidence !== null) fact.confidence = card.confidence;
  // A sale of the bot is told by its result with every fee counted, as its card shows it.
  if (card.outcome) fact.result = { netResultEur: round(card.outcome.netPnlEur), feeEur: round(card.outcome.feeEur), openedUnderStop: card.outcome.gapped };
  // A decision to sell is taken on a close and executed at the next open: the sale as it was made
  // goes with it, so that the result quoted is the executed one and not the estimate of the decision.
  const executed = card.action === "sell" ? facts.bot?.saleOf(card) : null;
  if (executed) fact.executedSale = { date: executed.date, price: roundPrice(executed.price), netResultEur: round(executed.netEur) };
  if (card.action === "move_stop") {
    // Housekeeping, and there can be dozens of them: the level the stop came from says it all.
    const raised = card.reasons.find((reason) => reason.rule === "trailing_stop");
    if (raised && raised.threshold !== null) fact.stopLossBefore = roundPrice(raised.threshold);
    // Without a level it came from, the stop was not raised: the position had none left, and got one back.
    else fact.action = STOP_PUT_BACK;
  } else {
    fact.reasons = card.reasons.map(reasonLine);
  }
  return fact;
}

/** The first and the last items of a list that is too long, in their order, and how many were left out. */
function bounded<T>(items: readonly T[], max: number): { kept: T[]; omitted: number } {
  if (items.length <= max) return { kept: [...items], omitted: 0 };
  const head = Math.ceil(max / 2);
  return { kept: [...items.slice(0, head), ...items.slice(items.length - (max - head))], omitted: items.length - max };
}

/** The cards the prompt carries: all of them when they fit, else the major ones before the housekeeping. */
function boundedCards(cards: readonly DecisionCard[]): { kept: DecisionCard[]; omitted: number } {
  if (cards.length <= MAX_PROMPT_CARDS) return { kept: [...cards], omitted: 0 };
  const major = cards.filter((card) => card.importance === "major");
  if (major.length >= MAX_PROMPT_CARDS) return { kept: bounded(major, MAX_PROMPT_CARDS).kept, omitted: cards.length - MAX_PROMPT_CARDS };
  const minor = bounded(
    cards.filter((card) => card.importance !== "major"),
    MAX_PROMPT_CARDS - major.length,
  ).kept;
  const keep = new Set([...major, ...minor]);
  return { kept: cards.filter((card) => keep.has(card)), omitted: cards.length - keep.size };
}

/** The facts of a finished game, as the JSON document the prompt carries. Bounded in size whatever the game. */
export function promptFacts(result: SessionResultResponse): Record<string, unknown> {
  const facts = debriefFacts(result);
  const { summary, metrics, benchmark } = result;
  const executions = bounded(result.fills, MAX_PROMPT_EXECUTIONS);
  const { bot } = facts;
  const cards = boundedCards(result.opponent?.cards ?? []);

  return {
    game: {
      title: summary.title,
      periodStart: summary.start,
      periodEnd: summary.end,
      lastDayPlayed: facts.lastDayPlayed,
      daysPlayed: facts.daysPlayed,
      totalDays: facts.totalDays,
      endedBeforeTheEndOfThePeriod: facts.endedEarly,
      assets: result.instruments.map((instrument) => ({
        name: instrument.name,
        kind: ASSET_CLASSES[instrument.assetClass] ?? "actif",
        quotedIn: instrument.quoteCcy,
      })),
      stakeEur: round(facts.stakeEur),
      feePctPerOrder: round(FEE_RATE * 100, 3),
      rules:
        "Un ordre au marché s'exécute à l'ouverture du jour coté suivant. Pas de vente à découvert ni d'effet de levier. Le portefeuille est tenu en euros ; les actifs cotés en dollars sont convertis au taux du jour.",
    },
    player: {
      finalEquityEur: round(facts.finalEquityEur),
      gainEur: round(facts.gainEur),
      returnPct: round(facts.returnPct),
      maxDrawdownPct: round(metrics.maxDrawdownPct),
      feesEur: round(metrics.feesEur),
      executions: result.fills.length,
      purchases: facts.buyCount,
      sales: facts.sellCount,
      salesNote: "Résultats de vente nets de frais : ce que la vente a rapporté, moins ce que les titres vendus avaient coûté, frais de l'achat et de la vente compris.",
      winningSales: facts.winCount,
      bestSaleNetEur: facts.bestSale === null ? null : round(facts.bestSale.netEur),
      worstSaleNetEur: facts.worstSale === null ? null : round(facts.worstSale.netEur),
      positionsStillHeldAtTheEnd: result.finalPositions.map((position) => ({
        asset: facts.nameOf(position.instrumentId),
        valueEur: round(position.valueEur),
        unrealizedPnlEur: round(position.unrealizedPnlEur),
      })),
    },
    // "buyAndHold" is the name of the field; the benchmark has one name in the sentences, the interface's.
    buyAndHold: benchmark ? { name: BENCHMARK_NAME.replace(/[«»\s]+/g, " ").trim(), returnPct: round(benchmark.totalReturnPct), maxDrawdownPct: round(benchmark.maxDrawdownPct) } : null,
    bot: bot
      ? {
          name: bot.name,
          returnPct: round(bot.returnPct),
          finalEquityEur: round(bot.finalEquityEur),
          maxDrawdownPct: round(bot.maxDrawdownPct),
          feesEur: round(bot.feesEur),
          executions: bot.fillCount,
          purchases: bot.buys.length,
          exitsOnTrendReversal: bot.trendExits.length,
          stopLossesHit: bot.stopHits.length,
          takeProfitsHit: bot.targetHits.length,
          stopLossesRaised: bot.stopRaises.length,
          positionsStillHeldAtTheEnd: (result.opponent?.finalPositions ?? []).map((position) => ({
            asset: facts.nameOf(position.instrumentId),
            valueEur: round(position.valueEur),
            unrealizedPnlEur: round(position.unrealizedPnlEur),
          })),
          cardsNote:
            "Une fiche de décision est datée du jour après la clôture duquel le bot a décidé, et son prix (price) est cette clôture : son achat ou sa vente s'exécute à l'ouverture du jour coté suivant. Pour une décision de vendre, la vente telle qu'elle a eu lieu est dans executedSale (date, prix, résultat net de frais) : c'est ce résultat qu'il faut citer. Une fiche de stop-loss touché ou d'objectif atteint est datée du jour de la vente, et son résultat (result.netResultEur) est net de frais.",
          sizingNote:
            "weightPct, sur une fiche d'achat, est le poids de l'ordre dans le portefeuille du bot au moment de l'achat. Le poids maximal par position et la réserve de liquidités du bot sont des règles d'achat : elles ne disent rien de son portefeuille entre deux achats.",
          cards: cards.kept.map((card) => cardFact(facts, card)),
          cardsLeftOut: cards.omitted,
        }
      : null,
    findingsNote:
      "amountEur est toujours une estimation du jeu, jamais une somme encaissée ou perdue ; ces estimations se recoupent et ne s'additionnent pas. « position » dit ce qu'est devenue la position dont parle un constat (résultat de ses ventes net de frais) et samePositionAs nomme les autres constats qui portent sur la même.",
    findings: result.findings.map((finding) => findingFact(facts, finding, result.findings)),
    playerExecutions: executions.kept.map((fill) => executionFact(facts, fill)),
    playerExecutionsLeftOut: executions.omitted,
  };
}

export interface DebriefPrompt {
  system: string;
  user: string;
}

/**
 * The whole question asked of the provider for one finished game. The facts are written as compact
 * JSON: indentation would be a fifth of the message, paid for at every request and read by nobody.
 */
export function buildDebriefPrompt(result: SessionResultResponse): DebriefPrompt {
  return {
    system: DEBRIEF_SYSTEM_PROMPT,
    user: `Voici les faits de la partie. Rédige son analyse à partir d'eux, et d'eux seuls.\n\n<faits>\n${JSON.stringify(promptFacts(result))}\n</faits>`,
  };
}
