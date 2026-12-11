/**
 * Development sample: the analysis of a finished game, written from its result. It stands in for
 * the server's own writer so that the result page has real sentences to lay out: the same shape
 * (`DebriefContent`), the same sources of facts (metrics, benchmark, opponent, findings), plausible
 * wording. It is not the wording of the server.
 */
import { DETECTOR_THRESHOLDS } from "@portfolio-game/engine";
import type { Finding, FindingCode } from "@portfolio-game/engine";
import type { DebriefContent, SessionResultResponse } from "@portfolio-game/protocol";
import { countCards } from "../lib/botCards.ts";
import { MINUS, formatEur, formatNumber, formatPct } from "../lib/format.ts";
import { botName } from "../lib/labels.ts";

type Point = DebriefContent["strengths"][number];
type Mistake = DebriefContent["mistakes"][number];

interface Wording {
  title: (finding: Finding, name: string) => string;
  detail: (finding: Finding, name: string) => string;
  /** Mistakes only: what to do differently. */
  lesson?: string;
}

/** A positive percentage without its sign: "12,4 %". */
function pct(value: number | undefined, digits = 1): string {
  return formatPct(Math.abs(value ?? 0), { digits, signed: false });
}

function count(value: number | undefined): string {
  return formatNumber(value ?? 0, { digits: 0 });
}

/** "1 jour", "12 jours". */
function days(value: number | undefined): string {
  return `${count(value)} jour${(value ?? 0) > 1 ? "s" : ""}`;
}

/** The amount of a finding as a sentence of its own; nothing when the finding has none. */
function saved(finding: Finding, lead: string, tail = ""): string {
  return finding.amountEur !== null ? ` ${lead} environ ${formatEur(finding.amountEur)}${tail}.` : "";
}

/** The weight from which one asset is said to carry the portfolio: "60 %". */
const CONCENTRATED_FROM = formatPct(DETECTOR_THRESHOLDS.concentrationWeight * 100, { digits: 0, signed: false });

const WORDING: Record<FindingCode, Wording> = {
  /*
   * The finding names one position, the unprotected one that fell the furthest, and its fall is that
   * position's own. Its amount is another matter: a total over every unprotected position, which can
   * be absent (the stops would have cost as much as they saved). The two are never put in one breath.
   */
  no_stop_loss: {
    title: (finding) => ((finding.evidence.unprotected ?? 0) <= 1 ? "Une position sans stop-loss" : "Des positions sans stop-loss"),
    detail: (finding, name) => {
      const positions = finding.evidence.positions ?? 0;
      const unprotected = finding.evidence.unprotected ?? 0;
      const single = unprotected <= 1;
      const who =
        positions <= 1
          ? "Ta seule position n'avait aucun stop-loss."
          : unprotected >= positions
            ? `Aucune de tes ${count(positions)} positions n'avait de stop-loss.`
            : single
              ? `Une de tes ${count(positions)} positions n'avait aucun stop-loss.`
              : `${count(unprotected)} de tes ${count(positions)} positions n'avaient aucun stop-loss.`;
      const fallen = `jusqu'à ${pct(finding.evidence.worstAdversePct)} sous ton prix d'achat moyen`;
      const named = finding.instrumentId !== null ? `, ${name},` : "";
      const fall = (finding.evidence.worstAdversePct ?? 0) < 0.5 ? "" : single ? ` Elle a reculé ${fallen}.` : ` Celle qui a le plus reculé${named} est descendue ${fallen}.`;
      const total = single
        ? saved(finding, "Un stop-loss placé à l'achat t'aurait laissé", " de plus à la fin")
        : saved(finding, "Sur l'ensemble de ces positions, des stop-loss placés à l'achat t'auraient laissé", " de plus à la fin");
      return `${who}${fall}${total}`;
    },
    lesson: "Au moment d'acheter, remplis le champ « Stop-loss » : tu décides à l'avance de la perte que tu acceptes.",
  },
  /*
   * The finding counts the days on which one asset, whichever, carried the portfolio, and names the
   * asset that did so the most often. The highest weight and the days given about the named asset are
   * its own; the days of the whole game are told as such, never as that asset's.
   */
  concentration: {
    title: (finding, name) =>
      (finding.evidence.daysConcentratedAnyInstrument ?? 0) > (finding.evidence.daysConcentrated ?? 0)
        ? "Un portefeuille porté par un seul actif à la fois"
        : `Un portefeuille concentré sur ${name}`,
    detail: (finding, name) => {
      const own = finding.evidence.daysConcentrated ?? 0;
      const any = finding.evidence.daysConcentratedAnyInstrument ?? own;
      const top = pct(finding.evidence.maxWeightPct, 0);
      return any > own
        ? `Pendant ${days(any)}, un seul actif a pesé au moins ${CONCENTRATED_FROM} de ton portefeuille. Le plus souvent, c'était ${name} : ${days(own)}, et jusqu'à ${top}. Ces jours-là, tout ton portefeuille dépendait d'un seul cours.`
        : `${name} a pesé au moins ${CONCENTRATED_FROM} de ton portefeuille pendant ${days(own)}, et jusqu'à ${top} : sa moindre baisse entraînait tout le reste.`;
    },
    lesson: "Répartis ta mise sur plusieurs actifs : la chute d'un seul pèse alors moins lourd.",
  },
  panic_sell: {
    title: (_finding, name) => `Une vente de ${name} au plus mauvais moment`,
    detail: (finding, name) =>
      `Tu as vendu ${name} après une chute de ${pct(finding.evidence.dropPct)}, avec une perte de ${formatEur(finding.evidence.lossEur ?? 0)}. Le cours est remonté de ${pct(finding.evidence.reboundPct)} dans les jours suivants.${saved(finding, "Garder la position t'aurait rapporté")}`,
    lesson: "Fixe ton seuil de vente avant la chute, avec un stop-loss, plutôt que de le décider pendant.",
  },
  bought_overbought: {
    title: (_finding, name) => `Un achat de ${name} après une forte hausse`,
    detail: (finding, name) =>
      `Tu as acheté ${name} alors qu'il venait de beaucoup monter. Il a reculé de ${pct(finding.evidence.dropPct)} dans les jours suivants.${saved(finding, "Cet achat t'a coûté")}`,
    lesson: "Après une forte hausse, attends un repli ou passe un ordre à prix limite sous le cours.",
  },
  excessive_fees: {
    title: () => "Des frais qui pèsent sur ton résultat",
    detail: (finding) =>
      `Tes ${count(finding.evidence.fills)} ordres exécutés t'ont coûté ${formatEur(finding.evidence.feesEur ?? 0)} de frais, soit ${pct(finding.evidence.feesPctOfStake)} de ta mise.`,
    lesson: "Chaque ordre se paie : fais moins d'allers-retours et garde tes positions plus longtemps.",
  },
  overtrading: {
    title: () => "Des allers-retours très rapides",
    detail: (finding) =>
      `${count(finding.evidence.quickRoundTrips)} positions ont été ouvertes puis revendues en un jour ou deux.${saved(finding, "Ensemble, elles t'ont coûté")}`,
    lesson: "Laisse à une position le temps de bouger avant de la juger.",
  },
  let_losses_run: {
    title: (_finding, name) => `Une perte sur ${name} qu'on a laissée courir`,
    detail: (finding, name) =>
      `${name} est resté ${count(finding.evidence.closesUnderwater)} jours à plus de 15 % sous ton prix d'achat, jusqu'à ${pct(finding.evidence.worstLossPct)}.${saved(finding, "Vendre au premier de ces jours t'aurait épargné")}`,
    lesson: "Fixe un seuil de perte au moment d'acheter, et tiens-toi à ce seuil.",
  },
  protected_positions: {
    title: () => "Toutes tes positions étaient protégées",
    detail: (finding) =>
      `Tes ${count(finding.evidence.positions)} positions avaient un stop-loss${(finding.evidence.stopsTriggered ?? 0) > 0 ? `, et ${count(finding.evidence.stopsTriggered)} s'est déclenché : ta perte était limitée d'avance` : ""}.`,
  },
  diversified: {
    title: () => "Un portefeuille bien réparti",
    detail: (finding) =>
      `Tu détenais en moyenne ${formatNumber(finding.evidence.averagePositions ?? 0, { digits: 1 })} actifs, sans qu'aucun ne domine : aucune baisse isolée ne pouvait t'emporter.`,
  },
  cut_loss_early: {
    title: (_finding, name) => `Une perte sur ${name} coupée à temps`,
    detail: (finding, name) =>
      `Tu as vendu ${name} avec une petite perte de ${pct(finding.evidence.lossPct)}, et le cours a encore baissé de ${pct(finding.evidence.fallAfterPct)} ensuite.${saved(finding, "Cette vente t'a épargné")}`,
  },
  beat_buy_and_hold: {
    // One name for one thing: the yardstick is "acheter et garder" on every screen.
    title: () => "Mieux qu'« acheter et garder »",
    detail: (finding) =>
      `Ton résultat (${formatPct(finding.evidence.returnPct ?? 0)}) dépasse de ${formatNumber(finding.evidence.excessPct ?? 0, { digits: 1 })} points celui d'« acheter et garder » : les mêmes actifs achetés le premier jour, puis plus jamais touchés (${formatPct(finding.evidence.benchmarkReturnPct ?? 0)}).`,
  },
  stayed_invested: {
    title: () => "Tu es resté investi pendant la hausse",
    detail: (finding) =>
      `Tu détenais des actifs ${pct(finding.evidence.daysInvestedPct, 0)} du temps, dans un marché qui montait : c'est ce qui t'a permis d'en profiter.`,
  },
};

function nameOf(result: SessionResultResponse, finding: Finding): string {
  return result.instruments.find((instrument) => instrument.id === finding.instrumentId)?.name ?? "cet actif";
}

function gapSentence(result: SessionResultResponse): string {
  const { opponent, summary } = result;
  if (!opponent) return "";
  const botEquity = opponent.equityByDay.at(-1) ?? summary.stakeEur;
  const gapEur = summary.equityEur - botEquity;
  const who = `le ${botName(opponent.profile)}`;
  if (Math.abs(gapEur) < 0.005) return `Tu finis à égalité avec ${who}.`;
  return gapEur > 0
    ? `Tu devances ${who} de ${formatEur(gapEur)} : il termine à ${formatPct(opponent.metrics.totalReturnPct)}.`
    : `Le ${botName(opponent.profile)} te devance de ${formatEur(-gapEur)} : il termine à ${formatPct(opponent.metrics.totalReturnPct)}.`;
}

function botLessons(result: SessionResultResponse): Point[] {
  const { opponent, metrics } = result;
  if (!opponent) return [];
  const points: Point[] = [];
  const buys = opponent.cards.filter((card) => card.action === "buy");
  const protectedBuys = buys.filter((card) => card.stopLoss !== null).length;
  if (buys.length > 1 && protectedBuys === buys.length) {
    points.push({
      title: "Un stop-loss à chaque achat",
      detail: `Ses ${count(buys.length)} achats sont tous partis avec un stop-loss : il savait avant d'acheter combien il acceptait de perdre.`,
    });
  }
  // Counted by what each sale brought, like the cards are told: an objective that sold without a gain
  // is not a gain taken, and a stop that sold with one is not a loss accepted.
  const { targets, stopLosses: stops } = countCards(opponent.cards);
  if (targets > 0) {
    points.push({
      title: "Des gains encaissés sans attendre",
      detail: `Il a vendu ${count(targets)} fois à son objectif de gain, sans chercher à vendre au plus haut.`,
    });
  } else if (stops > 0) {
    points.push({
      title: "Des pertes acceptées",
      detail: `Il a laissé ses stop-loss vendre ${count(stops)} fois. Il n'a pas attendu que le cours remonte : il a encaissé la perte prévue, puis il est passé à autre chose.`,
    });
  }
  points.push({
    title: "Sa plus forte baisse, comparée à la tienne",
    detail: `Son portefeuille a reculé au pire de ${pct(opponent.metrics.maxDrawdownPct)} depuis un sommet, le tien de ${pct(metrics.maxDrawdownPct)}.`,
  });
  return points.slice(0, 3);
}

/** The analysis the rules write: always available, at once. */
export function sampleRulesDebrief(result: SessionResultResponse): DebriefContent {
  const { summary, metrics, benchmark, opponent, findings } = result;
  const gainEur = summary.equityEur - summary.stakeEur;
  const outcome = gainEur >= 0 ? `tu gagnes ${formatEur(gainEur)}` : `tu perds ${formatEur(-gainEur)}`;

  const strengths: Point[] = findings
    .filter((finding) => finding.polarity === "positive")
    .slice(0, 3)
    .map((finding) => ({ title: WORDING[finding.code].title(finding, nameOf(result, finding)), detail: WORDING[finding.code].detail(finding, nameOf(result, finding)) }));
  const mistakes: Mistake[] = findings
    .filter((finding) => finding.polarity === "negative")
    .slice(0, 3)
    .map((finding) => ({
      title: WORDING[finding.code].title(finding, nameOf(result, finding)),
      detail: WORDING[finding.code].detail(finding, nameOf(result, finding)),
      lesson: WORDING[finding.code].lesson ?? "Garde cette habitude à l'œil dans ta prochaine partie.",
    }));

  let headline: string;
  if (metrics.fillCount === 0) headline = "Tu n'as passé aucun ordre : ta mise est restée intacte, et tu n'as rien appris du marché.";
  else if (opponent) {
    const botEquity = opponent.equityByDay.at(-1) ?? summary.stakeEur;
    headline =
      summary.equityEur >= botEquity
        ? `Tu termines à ${formatPct(metrics.totalReturnPct)} et tu bats le ${botName(opponent.profile)}.`
        : `Tu termines à ${formatPct(metrics.totalReturnPct)} : le ${botName(opponent.profile)} fait mieux que toi.`;
  } else headline = `Tu termines à ${formatPct(metrics.totalReturnPct)} : ${outcome}.`;

  const played = summary.daysPlayed < summary.totalDays ? `Tu as arrêté la partie au jour ${summary.daysPlayed} sur ${summary.totalDays}.` : `Tu as joué les ${summary.totalDays} jours de la période.`;
  const drawdown =
    metrics.maxDrawdownPct > 0.05 ? ` Au pire moment, ton portefeuille avait reculé de ${pct(metrics.maxDrawdownPct)} depuis un sommet.` : "";
  const orders =
    metrics.fillCount === 0
      ? "Tu n'as fait exécuter aucun ordre."
      : `Tu as fait exécuter ${count(metrics.fillCount)} ordre${metrics.fillCount > 1 ? "s" : ""}, pour ${formatEur(metrics.feesEur)} de frais.`;
  const summaryText = `Tu avais misé ${formatEur(summary.stakeEur)} et tu termines avec ${formatEur(summary.equityEur)} : ${outcome}. ${played} ${orders}${drawdown}`;

  const held = benchmark
    ? `Acheter les ${result.instruments.length > 1 ? `${result.instruments.length} actifs` : "actifs"} de la partie le premier jour, à parts égales, et ne plus y toucher aurait donné ${formatPct(benchmark.totalReturnPct)} : ${metrics.totalReturnPct >= benchmark.totalReturnPct ? "tes décisions ont fait mieux" : "tes décisions ont fait moins bien"}.`
    : "";
  const comparison = [gapSentence(result), held].filter(Boolean).join(" ") || "Cette partie n'a pas de point de comparaison.";

  const nextSteps = mistakes.map((mistake) => mistake.lesson);
  if (nextSteps.length < 3) {
    nextSteps.push(
      opponent
        ? "Rejoue cette période contre un autre profil de bot, et compare vos deux courbes."
        : "Rejoue cette période contre un bot : sa courbe te donnera un point de comparaison.",
    );
  }

  return { headline, summary: summaryText, comparison, strengths, mistakes, botLessons: botLessons(result), nextSteps: nextSteps.slice(0, 3) };
}

/**
 * The analysis as an AI would write it: the same facts in another voice, so that the page can show
 * that its text was replaced. Every paragraph says that it is a sample.
 */
export function sampleAiDebrief(result: SessionResultResponse): DebriefContent {
  const rules = sampleRulesDebrief(result);
  const { metrics, summary } = result;
  const mood =
    metrics.totalReturnPct > 0.05
      ? "Une partie gagnante, et pas par hasard"
      : metrics.totalReturnPct < -0.05
        ? `Une partie perdante (${MINUS}${pct(metrics.totalReturnPct)}), mais riche en leçons`
        : "Une partie à l'équilibre";
  return {
    ...rules,
    headline: `${mood} : ${summary.daysPlayed} jours de marché, ${count(metrics.fillCount)} ordres.`,
    summary: `(Texte d'exemple, à la place de celui qu'écrirait le service d'IA.) ${rules.summary} Ce qui frappe à la relecture, c'est moins le résultat que la manière : regarde à quels moments tu as agi, et ce que le marché a fait juste après.`,
    comparison: `${rules.comparison} Retiens surtout l'écart entre vos méthodes, plus que l'écart entre vos résultats.`,
    nextSteps: rules.nextSteps.map((step, index) => (index === 0 ? `Pour ta prochaine partie, une seule priorité : ${step.charAt(0).toLowerCase()}${step.slice(1)}` : step)),
  };
}
