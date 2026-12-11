/**
 * What a first-time player found untrue, inconsistent or impossible to act on in the analysis of a
 * game, one block per finding of that review. Whole games are played over the real layers on markets
 * shaped for the case; where only the words are at stake, the result is made up.
 *
 * The standing rule of the application: a gain or a loss is always shown with fees included.
 */
import type { DecisionCard, Fill, Finding, FindingCode } from "@portfolio-game/engine";
import { FINDING_EVIDENCE_KEYS, FINDING_POLARITY, netSaleResultEur } from "@portfolio-game/engine";
import type { DebriefContent, OpponentResult, PositionView, SessionResultResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { SyntheticOptions } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, startApp } from "../testing/harness.ts";
import { scriptedGame, startScripted } from "../testing/scripted.ts";
import type { DebriefDraft as Draft } from "./prompt.ts";
import { buildDebriefPrompt, DEBRIEF_SYSTEM_PROMPT, DebriefDraft, promptFacts, toDebriefContent } from "./prompt.ts";
import { writeRulesDebrief } from "./rules.ts";
import { z } from "zod";

afterEach(cleanup);

const FEE_RATE = 0.001;
const NBSP = " ";
const NARROW_NBSP = " ";
const MINUS = "−";

/** A text with the no-break spaces of French typography typed as plain ones. */
function plain(value: string): string {
  return value.replaceAll(NBSP, " ").replaceAll(NARROW_NBSP, " ");
}

/** Every sentence of an analysis, in one text, as it is stored (no-break spaces and all). */
function rawText(content: DebriefContent): string {
  return [
    content.headline,
    content.summary,
    content.comparison,
    ...content.strengths.flatMap((point) => [point.title, point.detail]),
    ...content.mistakes.flatMap((point) => [point.title, point.detail, point.lesson]),
    ...content.botLessons.flatMap((point) => [point.title, point.detail]),
    ...content.nextSteps,
  ].join("\n");
}

const allText = (content: DebriefContent): string => plain(rawText(content));

/** An amount as the interface writes every one of its own (`formatEur` in apps/web/src/lib/format.ts): to the cent, with a real minus sign. */
function asTheInterfaceWrites(amountEur: number, signed = false): string {
  const shown = Math.round(amountEur * 100) / 100;
  const body = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(Math.abs(shown));
  return plain(`${shown < 0 ? MINUS : signed && shown > 0 ? "+" : ""}${body} €`);
}

const netOf = (fill: Fill): number => {
  const net = netSaleResultEur(fill, FEE_RATE);
  if (net === null) throw new Error("not a sale");
  return net;
};

/* --------------------------------------------------------------------------------------- shaped markets */

interface Path {
  /** What the price did before the game: a quiet range, or a steady climb of 1 % a day (a high RSI). */
  history: "quiet" | "rising";
  /** The closes of the days of the game, from the first one; the last one is carried on. */
  closes: number[];
}

/**
 * A made-up market shaped for one case. A bar opens on the close before it, so an order placed after
 * a close is executed at that close. Before the game, the price ends on `closes[0]`.
 */
function shapedMarket(start: string, paths: Record<string, Path>): SyntheticOptions {
  return {
    warmupBars: 30,
    fx: () => 0.9,
    bars: (instrumentId, dates) => {
      const path = paths[instrumentId] ?? { history: "quiet", closes: [100] };
      const first = dates.findIndex((date) => date >= start);
      const base = path.closes[0] ?? 100;
      const closeAt = (offset: number): number => {
        if (offset >= 0) return path.closes[Math.min(offset, path.closes.length - 1)] ?? base;
        if (path.history === "rising") return base * 1.01 ** (offset + 1);
        return offset === -1 ? base : base * (1 + (offset % 2 === 0 ? 0.004 : -0.004));
      };
      return dates.map((date, index) => {
        const c = closeAt(index - first);
        const o = index === 0 ? c : closeAt(index - 1 - first);
        return { date, o, h: Math.max(o, c) * 1.002, l: Math.min(o, c) * 0.998, c };
      });
    },
  };
}

/* ----------------------------------------------------------------------------------------- made-up results */

const LVMH = { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" } as const;
const BITCOIN = { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" } as const;
const SOLANA = { id: "SOLUSDT", name: "Solana", assetClass: "crypto", quoteCcy: "USD" } as const;
const DAYS = Array.from({ length: 62 }, (_unused, index) => new Date(Date.UTC(2021, 1, 28 + index)).toISOString().slice(0, 10));
const STAKE = 10_000;

/** A purchase of `amountEur` all in, on day index `day`. */
function bought(orderId: string, instrumentId: string, day: number, amountEur: number, price = 100): Fill {
  const notional = amountEur / (1 + FEE_RATE);
  return { orderId, instrumentId, side: "buy", day, qty: notional / (price * 0.9), price, fx: 0.9, feeEur: amountEur - notional, cashDeltaEur: -amountEur, trigger: "market" };
}

/** What is held at the end of a purchase of `paidEur` all in that is now worth `valueEur`. */
function held(instrumentId: string, paidEur: number, valueEur: number): PositionView {
  const costEur = paidEur / (1 + FEE_RATE);
  const qty = costEur / 90;
  return { instrumentId, qty, price: valueEur / (qty * 0.9), fx: 0.9, valueEur, priceEffectEur: valueEur - costEur, fxEffectEur: 0, unrealizedPnlEur: valueEur - costEur, avgPriceNative: 100, costEur };
}

interface MadeUp {
  returnPct: number;
  holdPct: number;
  maxDrawdownPct?: number;
  fills?: Fill[];
  finalPositions?: PositionView[];
  findings?: Finding[];
  opponent?: OpponentResult | null;
}

/** A finished game of 61 days on LVMH, Bitcoin and Solana with a stake of 10 000, at the figures given. */
function madeUp(game: MadeUp): SessionResultResponse {
  const equityEur = STAKE * (1 + game.returnPct / 100);
  const fills = game.fills ?? [bought("o1", "MC.PA", 1, 1_000)];
  const instruments = [LVMH, BITCOIN, SOLANA];
  return {
    summary: {
      sessionId: "s",
      kind: "custom",
      presetId: null,
      title: "Partie libre · 1 mars 2021 – 30 avr. 2021",
      start: "2021-03-01",
      end: "2021-04-30",
      instruments: [...instruments],
      status: "finished",
      stakeEur: STAKE,
      daysPlayed: 61,
      totalDays: 61,
      equityEur,
      returnPct: game.returnPct,
      opponent: game.opponent ? game.opponent.profile : "none",
      opponentReturnPct: game.opponent ? game.opponent.metrics.totalReturnPct : null,
      createdAt: "2026-12-08T12:00:00.000Z",
      finishedAt: "2026-12-08T12:10:00.000Z",
    },
    metrics: { totalReturnPct: game.returnPct, maxDrawdownPct: game.maxDrawdownPct ?? 8, feesEur: 12.34, fillCount: fills.length, winRatePct: null, bestTradeEur: null, worstTradeEur: null },
    payoutEur: equityEur,
    instruments: [...instruments],
    days: DAYS,
    startIndex: 1,
    equityByDay: DAYS.map((_day, index) => STAKE + ((equityEur - STAKE) * index) / (DAYS.length - 1)),
    fills,
    finalPositions: game.finalPositions ?? [],
    orders: [],
    benchmark: { totalReturnPct: game.holdPct, maxDrawdownPct: 12, equityByDay: [] },
    opponent: game.opponent ?? null,
    findings: game.findings ?? [],
  };
}

function bot(returnPct: number, maxDrawdownPct: number, play: Partial<Pick<OpponentResult, "cards" | "fills">> = {}): OpponentResult {
  const finalEquity = STAKE * (1 + returnPct / 100);
  return {
    profile: "balanced",
    metrics: { totalReturnPct: returnPct, maxDrawdownPct, feesEur: 4.2, fillCount: play.fills?.length ?? 0, winRatePct: null, bestTradeEur: null, worstTradeEur: null },
    equityByDay: DAYS.map((_day, index) => STAKE + ((finalEquity - STAKE) * index) / (DAYS.length - 1)),
    fills: play.fills ?? [],
    cards: play.cards ?? [],
    finalPositions: [],
  };
}

function finding(code: FindingCode, instrumentId: string | null, day: number | null, evidence: Record<string, number>, amountEur: number | null): Finding {
  return { code, polarity: FINDING_POLARITY[code], severity: "high", instrumentId, day, evidence, amountEur, score: 300 };
}

const mistakeTitled = (content: DebriefContent, word: string): DebriefContent["mistakes"][number] => {
  const mistake = content.mistakes.find((point) => point.title.includes(word));
  if (!mistake) throw new Error(`no mistake about "${word}" among: ${content.mistakes.map((point) => point.title).join(" | ")}`);
  return { ...mistake, detail: plain(mistake.detail), lesson: plain(mistake.lesson) };
};

/* ================================================================================================ 1 */

describe("1. one figure per sale, fees included", () => {
  it("tells the best sale, the worst one and how many won by what each brought with every fee, as the list of orders does", async () => {
    // LVMH: bought at 100 and sold at 100.10 (a gain before fees, a loss with them), then bought at
    // 100.10 and sold at 110.
    const test = await startApp({ scenario: shapedMarket("2021-03-01", { "MC.PA": { history: "quiet", closes: [100, 100.1, 100.1, 100.1, 110, 110, 110] } }) });
    const game = await startScripted(test, scriptedGame({ instrumentIds: ["MC.PA"], months: 1 }));
    const first = game.scenario.startIndex;
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", qty: 10 });
    await game.advanceTo(first + 1);
    await game.place({ instrumentId: "MC.PA", side: "sell", type: "market", qty: 10 });
    await game.advanceTo(first + 2);
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", qty: 10 });
    await game.advanceTo(first + 4);
    await game.place({ instrumentId: "MC.PA", side: "sell", type: "market", qty: 10 });
    await game.playOut();
    const result = await game.result();
    const { content } = await game.debrief();

    const sales = result.fills.filter((fill) => fill.side === "sell");
    expect(sales.map((fill) => [result.days[fill.day], fill.price])).toEqual([
      ["2021-03-03", 100.1],
      ["2021-03-08", 110],
    ]);
    const [small, large] = sales.map(netOf);
    // Before fees both sales gained; with them the first one lost a euro.
    expect(sales.map((fill) => (fill.realizedPnlEur ?? 0) > 0)).toEqual([true, true]);
    expect(small).toBeCloseTo(1 - 1 - 1.001, 9);
    expect(large).toBeCloseTo(99 - 1.001 - 1.1, 9);

    const summary = plain(content.summary);
    expect(summary).toContain("Une seule de tes 2 ventes a été gagnante, frais compris.");
    expect(summary).toContain(`La meilleure : LVMH le 8 mars 2021 (${asTheInterfaceWrites(large ?? 0, true)}) ; la plus coûteuse : LVMH le 3 mars 2021 (${asTheInterfaceWrites(small ?? 0, true)}).`);
    expect(summary).toContain("(+96,90 €)");
    expect(summary).toContain("(−1,00 €)");
    // The figure before fees is nowhere.
    expect(summary).not.toContain("+99");
    expect(summary).not.toContain("toutes été gagnantes");

    // The facts an AI is given carry the same figures, and no other.
    const facts = promptFacts(result) as { player: Record<string, unknown>; playerExecutions: Array<Record<string, unknown>> };
    expect(facts.player).toMatchObject({ sales: 2, winningSales: 1, bestSaleNetEur: 96.9, worstSaleNetEur: -1 });
    expect(facts.playerExecutions.filter((execution) => "netResultEur" in execution).map((execution) => execution.netResultEur)).toEqual([-1, 96.9]);
    expect(JSON.stringify(facts)).not.toContain("realizedPnlEur");
    expect(Object.values(facts.player)).not.toContain(99);
  });

  it("tells a single sale that gained before fees and lost with them as the loss it is", async () => {
    const test = await startApp({ scenario: shapedMarket("2021-03-01", { "MC.PA": { history: "quiet", closes: [100, 100.1, 100.1] } }) });
    const game = await startScripted(test, scriptedGame({ instrumentIds: ["MC.PA"], months: 1 }));
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", qty: 10 });
    await game.advanceTo(game.scenario.startIndex + 1);
    await game.place({ instrumentId: "MC.PA", side: "sell", type: "market", qty: 10 });
    await game.playOut();

    const summary = plain((await game.debrief()).content.summary);
    expect(summary).toContain("Ta seule vente, LVMH le 3 mars 2021 (−1,00 €), s'est faite à perte, frais compris.");
  });

  /** A real result against the prudent bot, with one of its purchases to make other cards from. */
  async function againstTheBot(): Promise<{ result: SessionResultResponse; buy: DecisionCard }> {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "prudent" }));
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 });
    await game.playOut();
    const result = await game.result();
    const buy = result.opponent?.cards.find((card) => card.action === "buy");
    if (!buy) throw new Error("on this market the prudent bot buys nothing");
    return { result: { ...result, findings: [] }, buy };
  }

  function sale(buy: DecisionCard, action: "stop_loss_hit" | "take_profit_hit", realizedPnlEur: number, netPnlEur: number): DecisionCard {
    return { ...buy, id: `${action}${netPnlEur}`, kind: "outcome", action, importance: "major", confidence: null, invalidation: [], reasons: [], outcome: { realizedPnlEur, netPnlEur, feeEur: 1.5, gapped: false } };
  }

  function withCards(result: SessionResultResponse, cards: DecisionCard[]): DebriefContent {
    if (!result.opponent) throw new Error("the result has no opponent");
    return writeRulesDebrief({ ...result, opponent: { ...result.opponent, cards } });
  }

  const lessonAbout = (content: DebriefContent, word: string): string => plain(content.botLessons.find((lesson) => lesson.title.includes(word))?.detail ?? "");

  it("tells the bot's stops and targets, and their totals, by what they brought with every fee", async () => {
    const { result, buy } = await againstTheBot();

    // Two stops: one that gained 5 before fees and lost 3.20 with them, one that lost 40 and 43.10.
    const stops = withCards(result, [buy, sale(buy, "stop_loss_hit", 5, -3.2), sale(buy, "stop_loss_hit", -40, -43.1)]);
    expect(lessonAbout(stops, "protège")).toContain("2 stops ont été touchés, pour une perte de 46,30 € au total, frais compris");
    expect(lessonAbout(stops, "protège")).toContain("une perte de 43,10 €.");
    // Not the 35 the two sales lost before fees.
    expect(allText(stops)).not.toMatch(/perte de 35\b/);

    // A target that gained 5 before fees and lost with them is not a gain that was cashed in.
    const target = withCards(result, [buy, sale(buy, "take_profit_hit", 5, -3.2)]);
    expect(target.botLessons.map((lesson) => lesson.title)).toContain("Il vend à un objectif fixé d'avance");
    expect(lessonAbout(target, "objectif")).toContain("pour une perte de 3,20 €, frais compris.");
    expect(allText(target)).not.toMatch(/encaisse ses gains|ce gain-là/);

    // A stop that had been raised and sold with a gain is the example of the trailing stop only when the gain is real.
    const raise: DecisionCard = { ...buy, id: "raise", importance: "minor", action: "move_stop", confidence: null, reasons: [{ rule: "trailing_stop", indicator: "stop", period: null, value: 105, threshold: 100, against: "stop", againstPeriod: null, verdict: "favorable" }] };
    expect(lessonAbout(withCards(result, [buy, raise, sale(buy, "stop_loss_hit", 5, -3.2)]), "remonte son stop")).not.toContain("Exemple");
    expect(lessonAbout(withCards(result, [buy, raise, sale(buy, "stop_loss_hit", 30, 26.4)]), "remonte son stop")).toContain("a vendu avec un gain de 26,40 €, frais compris.");

    // The same figures go to an AI.
    const facts = promptFacts({ ...result, opponent: result.opponent ? { ...result.opponent, cards: [buy, sale(buy, "stop_loss_hit", 5, -3.2)] } : null }) as { bot: { cards: Array<{ result?: Record<string, unknown> }> } };
    expect(facts.bot.cards[1]?.result).toEqual({ netResultEur: -3.2, feeEur: 1.5, openedUnderStop: false });
  });
});

/* ================================================================================================ 2 */

describe("2. a purchase made after a strong rise", () => {
  // LVMH climbs 1 % a day into the game, is bought at 100, then falls: 101, 96, 93, 90.20, and settles around 93.
  const market = shapedMarket("2021-03-01", { "MC.PA": { history: "rising", closes: [100, 101, 96, 93, 90.2, 92, 93] } });

  it("says how far the price fell, and what the stop-loss that sold the position really brought: not a fall on paper as money lost", async () => {
    const test = await startApp({ scenario: market });
    const game = await startScripted(test, scriptedGame({ instrumentIds: ["MC.PA", "BTCUSDT"], months: 1 }));
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 1_500, stopLoss: 94.5 });
    await game.playOut();
    const result = await game.result();
    const { content } = await game.debrief();

    const overbought = result.findings.find((candidate) => candidate.code === "bought_overbought");
    const stopped = result.fills.find((fill) => fill.side === "sell");
    if (!overbought || !stopped) throw new Error("the game did not go as shaped");
    expect([stopped.trigger, stopped.price, result.days[stopped.day]]).toEqual(["stop", 94.5, "2021-03-04"]);
    // On paper, at the lowest close, the purchase was down by more than the sale lost.
    const realised = netOf(stopped);
    expect(overbought.amountEur ?? 0).toBeGreaterThan(-realised + 30);

    const { detail } = mistakeTitled(content, "série de hausses");
    // What the candles showed before the purchase, in place of an indicator the screen does not show.
    expect(detail).toContain("Le 1 mars 2021, tu as acheté LVMH alors que son cours avait déjà pris 14,9 % depuis son plus bas des 14 séances précédentes");
    expect(detail).toContain("Ensuite, en 10 séances au plus, le cours est descendu jusqu'à 9,8 % sous ton prix d'achat (à sa clôture la plus basse).");
    expect(detail).toContain(`Ton stop-loss a vendu cette position le 4 mars 2021 : une perte de ${asTheInterfaceWrites(-realised)}, frais compris.`);
    // The fall on paper is not given as an amount of money.
    expect(detail).not.toContain("de moins sur cet achat");
    expect(detail).not.toContain(`${Math.round(overbought.amountEur ?? 0)} €`);
    expect(detail.match(/€/g)).toHaveLength(1);
  });

  it("says that nothing is cashed in when the position was never sold", async () => {
    const test = await startApp({ scenario: market });
    const game = await startScripted(test, scriptedGame({ instrumentIds: ["MC.PA", "BTCUSDT"], months: 1 }));
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 1_500 });
    await game.playOut();

    const { detail } = mistakeTitled((await game.debrief()).content, "série de hausses");
    expect(detail).toContain("le cours est descendu jusqu'à 9,8 % sous ton prix d'achat");
    expect(detail).toContain("Tu détenais encore cette position à la fin de la partie : rien n'est encaissé, ni gain ni perte.");
    expect(detail).not.toContain("€");
  });
});

/* ================================================================================================ 3 */

describe("3. the comparison gives a cause only when the result establishes it", () => {
  it("does not blame the cash in a market that fell: the stake was heavy on the asset that fell", () => {
    // Half the stake on Solana, which ends 56.6 % down; the other half kept in cash. The benchmark lost 25.2 %.
    const content = writeRulesDebrief(madeUp({ returnPct: -28.3, holdPct: -25.2, fills: [bought("o1", "SOLUSDT", 1, 5_000)], finalPositions: [held("SOLUSDT", 5_000, 2_170)] }));
    const comparison = plain(content.comparison);

    expect(comparison).toContain("Tu fais moins bien que ce repère de 3,1 points.");
    expect(comparison).toContain("Tu avais placé 50 % de ta mise sur Solana, et cette position termine à −56,6 % (valeur finale comparée au prix payé, frais compris) ; le repère ne confie que 33,3 % de sa mise à chaque actif.");
    // The cash is what held, and is said so.
    expect(comparison).toContain("Tes liquidités (69,7 % du portefeuille à la fin), elles, n'ont pas baissé : l'écart vient de tes positions.");
    expect(comparison).not.toMatch(/investie plus tard|n'a pas profité/);
  });

  it("says that the cash missed the rise only when the benchmark gained", () => {
    // Three small positions that each gained 10 %, seven tenths of the stake left in cash. The benchmark gained 12 %.
    const positions = ["MC.PA", "BTCUSDT", "SOLUSDT"];
    const content = writeRulesDebrief(
      madeUp({ returnPct: 3, holdPct: 12, fills: positions.map((id, index) => bought(`o${index + 1}`, id, 1, 1_000)), finalPositions: positions.map((id) => held(id, 1_000, 1_100)) }),
    );
    const comparison = plain(content.comparison);

    expect(comparison).toContain("Tu fais moins bien que ce repère de 9,0 points.");
    expect(comparison).toContain("À la fin, 68 % de ton portefeuille étaient encore en liquidités : cette part n'a pas profité de la hausse.");
    expect(comparison).not.toContain("Tu avais placé");
  });

  it("states the gap without a cause when none can be shown", () => {
    // Fully invested in equal parts, later than the benchmark: nothing in the result says why it did worse.
    const positions = ["MC.PA", "BTCUSDT", "SOLUSDT"];
    const content = writeRulesDebrief(
      madeUp({ returnPct: -14, holdPct: -10, fills: positions.map((id, index) => bought(`o${index + 1}`, id, 9, 3_333)), finalPositions: positions.map((id) => held(id, 3_333, 2_867)) }),
    );
    const comparison = plain(content.comparison);

    expect(comparison).toContain("Tu fais moins bien que ce repère de 4,0 points.");
    expect(comparison).not.toMatch(/liquidités|Tu avais placé|profité|plus tard/);
    expect(comparison.endsWith("Tu fais moins bien que ce repère de 4,0 points.")).toBe(true);
  });

  it("does not call a gain in a falling market damage that was limited", () => {
    const content = writeRulesDebrief(madeUp({ returnPct: 4, holdPct: -10, finalPositions: [held("MC.PA", 1_000, 1_400)] }));
    expect(plain(content.comparison)).toContain("Tu fais mieux que ce repère de 14,0 points : dans un marché en baisse, tu termines sans perte.");
    expect(content.comparison).not.toContain("limité la casse");
  });
});

/* ================================================================================================ 4 */

describe("4. nothing is read into a gap of less than half a point", () => {
  it("tells -6,4 % against -6,3 % as about the same: no winner, no more risk", () => {
    const content = writeRulesDebrief(madeUp({ returnPct: -6.4, holdPct: -6.1, maxDrawdownPct: 6.4, opponent: bot(-6.3, 6.3) }));
    const comparison = plain(content.comparison);

    expect(plain(content.headline)).toBe("Tu termines à peu près à égalité avec le bot Équilibré : −6,4 % pour toi, −6,3 % pour lui.");
    expect(comparison).toContain("Vous terminez à peu près au même niveau : 0,1 point d'écart, trop peu pour départager ta façon de jouer et la sienne.");
    expect(comparison).toContain("Au plus creux, son portefeuille et le tien ont reculé d'à peu près autant sous leur plus haut : 6,3 % pour lui, 6,4 % pour toi.");
    expect(comparison).toContain("Tu fais à peu près jeu égal avec ce repère : 0,3 point d'écart seulement.");
    expect(comparison).toContain("Le bot, lui, fait à peu près jeu égal avec ce repère.");
    expect(allText(content)).not.toMatch(/fait mieux que toi|Il te devance|Tu le devances|moins bien que ce repère|mieux que ce repère/);
    // No curve to study for a gap that is none.
    expect(content.nextSteps.join(" ")).not.toContain("l'écart s'est creusé");
  });

  it("still tells a real gap as one", () => {
    const content = writeRulesDebrief(madeUp({ returnPct: -6.4, holdPct: -2, maxDrawdownPct: 9.4, opponent: bot(-2, 3.1) }));

    expect(plain(content.headline)).toBe("Le bot Équilibré fait mieux que toi : −2,0 % pour lui, −6,4 % pour toi.");
    expect(plain(content.comparison)).toContain("Il te devance de 4,4 points");
    expect(plain(content.comparison)).toContain("Au plus creux, son portefeuille a reculé de 3,1 % sous son plus haut, le tien de 9,4 %.");
    expect(plain(content.nextSteps.join(" "))).toContain("l'écart s'est creusé");
  });

  it("tells the model the same rule", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toMatch(/distants de moins de 0,5 point sont à peu près égaux/);
  });
});

/* ================================================================================================ 5 */

describe("5. an estimate says what it is measured against, and two estimates of one position are not two losses", () => {
  const solana = [bought("o1", "SOLUSDT", 2, 4_000)];
  const noStop = finding("no_stop_loss", "SOLUSDT", 2, { positions: 1, unprotected: 1, worstAdversePct: 56.8, referenceStopPct: 12.4 }, 577);
  const lossRun = (instrumentId: string): Finding => finding("let_losses_run", instrumentId, 12, { worstLossPct: 56.8, closesUnderwater: 12, finalLossPct: 55.2 }, 456);

  it("says where the reference stop is: its distance under the purchase, and the rule behind it", () => {
    const { detail } = mistakeTitled(writeRulesDebrief(madeUp({ returnPct: -20, holdPct: -10, fills: solana, findings: [noStop] })), "sans stop-loss");

    expect(detail).toContain("Estimation du jeu : avec un stop-loss placé 12,4 % sous ton prix d'achat (3 fois ce que le cours parcourt en une journée ordinaire), tu aurais terminé avec environ 577 € de plus.");
    expect(detail).not.toContain("distance raisonnable");
  });

  it("names the position whose stop it describes when the amount is a total over several", () => {
    const several = finding("no_stop_loss", "SOLUSDT", 2, { positions: 3, unprotected: 2, worstAdversePct: 56.8, referenceStopPct: 12.4 }, 577);
    const { detail } = mistakeTitled(writeRulesDebrief(madeUp({ returnPct: -20, holdPct: -10, fills: solana, findings: [several] })), "sans stop-loss");

    expect(detail).toContain("Estimation du jeu : avec un stop-loss sous chacun de ces achats, à 3 fois ce que le cours parcourt en une journée ordinaire (pour Solana, 12,4 % sous ton prix d'achat), tu aurais terminé avec environ 577 € de plus au total.");
  });

  it("still says what the stop is for a result stored before its distance was kept", () => {
    const old = finding("no_stop_loss", "SOLUSDT", 2, { positions: 1, unprotected: 1, worstAdversePct: 56.8 }, 577);
    const { detail } = mistakeTitled(writeRulesDebrief(madeUp({ returnPct: -20, holdPct: -10, fills: solana, findings: [old] })), "sans stop-loss");

    expect(detail).toContain("avec un stop-loss placé sous ton prix d'achat, à 3 fois ce que le cours parcourt en une journée ordinaire, tu aurais terminé avec environ 577 € de plus.");
    expect(detail).not.toContain("0 % sous");
  });

  it("says that two amounts about the same position measure one loss in two ways", () => {
    const content = writeRulesDebrief(madeUp({ returnPct: -20, holdPct: -10, fills: solana, findings: [noStop, lossRun("SOLUSDT")] }));

    const second = mistakeTitled(content, "laissée courir").detail;
    expect(second).toContain("Estimation du jeu : en vendant à la clôture du 12 mars 2021, la première à 15 % sous ton prix d'achat, tu aurais gardé environ 456 € de plus.");
    expect(second).toContain("Cette estimation et celle du point « Une position sans stop-loss » portent sur la même position, calculées de deux façons : ne les additionne pas.");
    // The first one read stands alone.
    expect(mistakeTitled(content, "sans stop-loss").detail).not.toContain("même position");

    // An AI is told the same.
    const facts = promptFacts(madeUp({ returnPct: -20, holdPct: -10, fills: solana, findings: [noStop, lossRun("SOLUSDT")] })) as { findings: Array<Record<string, unknown>> };
    expect(facts.findings.map((fact) => fact.samePositionAs)).toEqual([["let_losses_run"], ["no_stop_loss"]]);
    expect(facts.findings.map((fact) => fact.amountIsAnEstimate)).toEqual([true, true]);
  });

  it("says nothing of the kind about two different positions", () => {
    const fills = [...solana, bought("o2", "BTCUSDT", 3, 2_000)];
    const content = writeRulesDebrief(madeUp({ returnPct: -20, holdPct: -10, fills, findings: [noStop, lossRun("BTCUSDT")] }));

    expect(allText(content)).not.toContain("même position");
    const facts = promptFacts(madeUp({ returnPct: -20, holdPct: -10, fills, findings: [noStop, lossRun("BTCUSDT")] })) as { findings: Array<Record<string, unknown>> };
    expect(facts.findings.every((fact) => !("samePositionAs" in fact))).toBe(true);
  });
});

/* ================================================================================================ 6 */

describe("6. every advice can be followed with what the game shows", () => {
  /** What the game screen does not show: asking the player to look at it is asking for the impossible. */
  const NOT_ON_SCREEN = /\bRSI\b|moyennes? mobiles?|\bATR\b|indicateur/i;

  it("never sends the player to an indicator the screen does not show, whatever the mistake", () => {
    const negatives = (Object.keys(FINDING_POLARITY) as FindingCode[]).filter((code) => FINDING_POLARITY[code] === "negative");
    expect(negatives).toHaveLength(7);
    for (const code of negatives) {
      const evidence = Object.fromEntries(FINDING_EVIDENCE_KEYS[code].map((key) => [key, 12]));
      for (const opponent of [null, bot(3, 4)]) {
        const content = writeRulesDebrief(madeUp({ returnPct: -9, holdPct: 4, fills: [bought("o1", "MC.PA", 2, 3_000)], findings: [finding(code, "MC.PA", 2, evidence, 120)], opponent }));
        expect(content.mistakes).toHaveLength(1);
        for (const advice of [...content.nextSteps, ...content.mistakes.map((mistake) => mistake.lesson)]) expect(advice, `${code}: ${advice}`).not.toMatch(NOT_ON_SCREEN);
      }
    }
  });

  it("turns the purchase after a strong rise into something to look at on the candles", () => {
    const overbought = finding("bought_overbought", "MC.PA", 2, { count: 1, rsi: 78.4, dropPct: 9.8, riseBeforePct: 18.2 }, 147);
    const content = writeRulesDebrief(madeUp({ returnPct: -9, holdPct: 4, fills: [bought("o1", "MC.PA", 2, 1_500)], findings: [overbought] }));
    const mistake = mistakeTitled(content, "série de hausses");

    // What the player could see: the rise on the candles. The indicator is named for what it is, not as something to consult.
    expect(mistake.detail).toContain("Le 2 mars 2021, tu as acheté LVMH alors que son cours avait déjà pris 18,2 % depuis son plus bas des 14 séances précédentes");
    // A result stored before that figure was kept still says something true, and nothing about a rise of 0 %.
    const old = writeRulesDebrief(madeUp({ returnPct: -9, holdPct: 4, fills: [bought("o1", "MC.PA", 2, 1_500)], findings: [finding("bought_overbought", "MC.PA", 2, { count: 1, rsi: 78.4, dropPct: 9.8 }, 147)] }));
    expect(mistakeTitled(old, "série de hausses").detail).toContain("Le 2 mars 2021, tu as acheté LVMH alors que son cours venait d'enchaîner les hausses (le RSI");
    expect(mistakeTitled(old, "série de hausses").detail).not.toContain("0 %");
    expect(mistake.lesson).toBe("Avant d'acheter, regarde les bougies des 14 dernières séances : si le cours vient d'enchaîner les hausses, laisse-le se calmer plutôt que de courir après lui.");
    expect(content.nextSteps[0]).toBe(
      "Avant chaque achat, regarde les bougies des deux ou trois dernières semaines : après une longue série de hausses, attends un repli, ou achète « à ton prix » avec un ordre limite placé sous le dernier cours.",
    );
  });

  it("tells the model what the player can and cannot look at", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("L'écran de jeu n'affiche ni RSI, ni moyenne mobile, ni ATR : n'invite jamais le joueur à les consulter.");
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("seulement ce que le joueur peut faire avec ce que le jeu lui montre");
  });
});

/* ================================================================================================ 7 */

describe("7. a sale of the bot is quoted as it was executed, and does not contradict its card", () => {
  it("gives the executed result, and says why the card announced the opposite", () => {
    // The card: decided on a close of 100.10, just above an average buy price of 100. The sale: executed
    // at the next open at 99, for a loss.
    const decision: DecisionCard = {
      id: "c2",
      kind: "decision",
      importance: "major",
      day: 20,
      instrumentId: "MC.PA",
      action: "sell",
      size: { amountEur: 1_001, qty: 10, weightPct: 10, riskEur: null, limitedBy: null },
      referencePrice: 100.1,
      stopLoss: 95,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      reasons: [
        { rule: "trend", indicator: "sma_fast", period: 20, value: 99.8, threshold: 100.2, against: "sma_slow", againstPeriod: 50, verdict: "unfavorable" },
        { rule: "position_result", indicator: "close", period: null, value: 100.1, threshold: 100, against: "entry_price", againstPeriod: null, verdict: "favorable" },
      ],
      orderIds: ["b7"],
      outcome: null,
    };
    const purchase: DecisionCard = { ...decision, id: "c1", day: 5, action: "buy", size: { amountEur: 1_001, qty: 10, weightPct: 10, riskEur: 50, limitedBy: "risk" }, confidence: 0.7, reasons: [], orderIds: ["b1"] };
    // 10 units that cost 1 000 (1 001 with the fee), sold at 99: 990 less 0.99 of fee.
    const sold: Fill = { orderId: "b7", instrumentId: "MC.PA", side: "sell", day: 21, qty: 10, price: 99, fx: 1, feeEur: 0.99, cashDeltaEur: 989.01, realizedPnlEur: -10, trigger: "market" };
    const result = madeUp({ returnPct: -3, holdPct: 2, opponent: bot(-0.1, 1.2, { cards: [purchase, decision], fills: [sold] }) });
    const content = writeRulesDebrief(result);

    const lesson = plain(content.botLessons.find((point) => point.title === "Il sort quand la tendance se retourne")?.detail ?? "");
    expect(netOf(sold)).toBeCloseTo(-11.99, 9);
    expect(lesson).toContain("Le 20 mars 2021, il a décidé de vendre LVMH, qui clôturait à 100,10 € :");
    expect(lesson).toContain("La vente s'est faite le 21 mars 2021, à l'ouverture, à 99,00 € : une perte de 11,99 €, frais compris.");
    expect(lesson).toContain(
      "Sa fiche annonçait un gain d'environ 0,1 % sur le cours : c'était une estimation au cours du jour de la décision, alors que le résultat encaissé compte le prix réel de la vente et les frais.",
    );
    // Neither the figure before fees, nor a bare loss that the card would seem to contradict.
    expect(lesson).not.toContain("perte de 10");

    // An AI gets the executed sale with the card that decided it.
    const facts = promptFacts(result) as { bot: { cards: Array<Record<string, unknown>> } };
    expect(facts.bot.cards[1]).toMatchObject({ action: "décision de vendre toute la position : la tendance s'est retournée", price: 100.1, executedSale: { date: "2021-03-21", price: 99, netResultEur: -11.99 } });
  });

  it("adds nothing when the card and the sale tell the same story", () => {
    const decision: DecisionCard = {
      id: "c2",
      kind: "decision",
      importance: "major",
      day: 20,
      instrumentId: "MC.PA",
      action: "sell",
      size: { amountEur: 1_100, qty: 10, weightPct: 10, riskEur: null, limitedBy: null },
      referencePrice: 110,
      stopLoss: null,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      reasons: [{ rule: "position_result", indicator: "close", period: null, value: 110, threshold: 100, against: "entry_price", againstPeriod: null, verdict: "favorable" }],
      orderIds: ["b7"],
      outcome: null,
    };
    const purchase: DecisionCard = { ...decision, id: "c1", day: 5, action: "buy", confidence: 0.7, reasons: [], orderIds: ["b1"] };
    const sold: Fill = { orderId: "b7", instrumentId: "MC.PA", side: "sell", day: 21, qty: 10, price: 109, fx: 1, feeEur: 1.09, cashDeltaEur: 1_088.91, realizedPnlEur: 90, trigger: "market" };
    const content = writeRulesDebrief(madeUp({ returnPct: -3, holdPct: 2, opponent: bot(0.8, 1.2, { cards: [purchase, decision], fills: [sold] }) }));

    const lesson = plain(content.botLessons.find((point) => point.title === "Il sort quand la tendance se retourne")?.detail ?? "");
    expect(lesson).toContain("à 109,00 € : un gain de 87,91 €, frais compris.");
    expect(lesson).not.toContain("Sa fiche annonçait");
  });
});

/* ================================================================================================ 8 */

describe("8. the typography and the words of the rest of the application", () => {
  /** A number written with the hyphen of the keyboard for a minus. */
  const HYPHEN_MINUS = /(^|[^\p{L}\p{N}])-\d/mu;

  it("writes every negative figure with the minus sign, and no figure with a breaking space before its unit", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "aggressive" }));
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 9_000 });
    await game.advanceTo(game.scenario.startIndex + 30);
    await game.place({ instrumentId: "AAPL", side: "buy", type: "market", amountEur: 800 });
    await game.playOut();
    const made = [
      (await game.debrief()).content,
      writeRulesDebrief(madeUp({ returnPct: -28.3, holdPct: -25.2, fills: [bought("o1", "SOLUSDT", 1, 5_000)], finalPositions: [held("SOLUSDT", 5_000, 2_170)], opponent: bot(-6.3, 14.2) })),
    ];

    let negatives = 0;
    for (const content of made) {
      const text = rawText(content);
      expect(text).not.toMatch(HYPHEN_MINUS);
      expect(text).not.toMatch(/\d [€$%]/);
      // Thousands are separated by a narrow no-break space, never by a plain one.
      expect(text).not.toMatch(/\d \d{3}\b/);
      negatives += text.split(MINUS).length - 1;
    }
    expect(negatives).toBeGreaterThan(3);
    expect(rawText(made[1] as DebriefContent)).toContain(`${MINUS}28,3${NBSP}%`);
  });

  it("calls the benchmark by the one name the interface gives it, in the analysis and in everything an AI is told", async () => {
    const result = madeUp({ returnPct: -6.4, holdPct: -2, findings: [finding("beat_buy_and_hold", null, null, { returnPct: 4, benchmarkReturnPct: 1, excessPct: 3 }, 300)] });
    const content = writeRulesDebrief(result);
    const prompt = buildDebriefPrompt(result);
    const everything = [allText(content), prompt.system, prompt.user, JSON.stringify(z.toJSONSchema(DebriefDraft))].join("\n");

    expect(everything).not.toMatch(/acheter et conserver/i);
    expect(content.comparison).toContain("« acheter et garder »");
    expect(content.nextSteps.join(" ")).toContain("« acheter et garder »");
    expect(prompt.system).toContain("Appelle toujours le repère « acheter et garder »");
    expect(prompt.user).toContain('"name":"acheter et garder"');

    // The same when the benchmark could not be worked out.
    expect(writeRulesDebrief({ ...result, benchmark: null }).comparison).toContain("le repère « acheter et garder » n'a pas pu être calculé");
  });

  it("sets what an AI wrote the same way: the minus sign, and no break before a unit", () => {
    const draft: Draft = {
      headline: "Le bot Équilibré fait mieux que toi : -2,0 % pour lui, -6,4 % pour toi.",
      summary: "Ta vente de LVMH le 27 janv. 2020 s'est soldée par -133,65 €, frais compris ; ton stop-loss était 5 % sous le cours.",
      comparison: "Le repère a donné -24,6 %.",
      strengths: [],
      mistakes: [],
      botLessons: [],
      nextSteps: ["Place un stop-loss à chaque achat."],
    };
    const content = toDebriefContent(draft, { hasOpponent: true });

    expect(content?.headline).toBe(`Le bot Équilibré fait mieux que toi : ${MINUS}2,0${NBSP}% pour lui, ${MINUS}6,4${NBSP}% pour toi.`);
    expect(content?.summary).toBe(`Ta vente de LVMH le 27 janv. 2020 s'est soldée par ${MINUS}133,65${NBSP}€, frais compris ; ton stop-loss était 5${NBSP}% sous le cours.`);
    // A hyphen inside a word is a hyphen.
    expect(content?.summary).toContain("stop-loss");
  });
});

/* ================================================================================================ 9 */

describe("9. what the model is told before it writes", () => {
  it("that the bot's maximum weight and cash reserve are rules of purchase, not permanent states", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("Son poids maximal par position et sa réserve de liquidités sont des règles d'achat");
    expect(DEBRIEF_SYSTEM_PROMPT).toMatch(/N'écris donc jamais qu'il « n'a jamais placé plus de » tel poids sur un actif ni qu'il « garde toujours » telle réserve/);
    const facts = promptFacts(madeUp({ returnPct: 1, holdPct: 2, opponent: bot(1, 2) })) as { bot: { sizingNote: string } };
    expect(facts.bot.sizingNote).toContain("sont des règles d'achat");
  });

  it("that every result of a sale is net of fees", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("est net de frais : ce que la vente a rapporté, moins ce que les titres vendus avaient coûté, frais de l'achat et de la vente compris");
    const facts = promptFacts(madeUp({ returnPct: 1, holdPct: 2 })) as { player: { salesNote: string } };
    expect(facts.player.salesNote).toContain("nets de frais");
  });

  it("that an amount attached to a finding is an estimate of the game, to be presented as one", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("C'est une estimation du jeu");
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("Présente-le toujours comme tel (« le jeu estime », « environ »)");
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("ne les additionne pas");
    const overbought = finding("bought_overbought", "MC.PA", 2, { count: 1, rsi: 78.4, dropPct: 9.8, riseBeforePct: 18.2 }, 147);
    const facts = promptFacts(madeUp({ returnPct: 1, holdPct: 2, fills: [bought("o1", "MC.PA", 2, 1_500)], findings: [overbought] })) as { findingsNote: string; findings: Array<{ meaning: string; position: unknown }> };
    expect(facts.findingsNote).toContain("amountEur est toujours une estimation du jeu");
    // The fall on paper of a purchase is told for what it is, with what the position really became beside it.
    expect(facts.findings[0]?.meaning).toContain("une moins-value sur le papier au point le plus bas, pas une somme perdue");
    expect(facts.findings[0]?.position).toEqual({ stillHeldAtTheEnd: true, sales: 0, salesNetResultEur: 0 });
  });

  it("to call the benchmark « acheter et garder », and to say what each percentage measures", () => {
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("Appelle toujours le repère « acheter et garder »");
    expect(DEBRIEF_SYSTEM_PROMPT).toContain("chaque pourcentage que tu cites dit ce qu'il mesure");
  });
});

/* =============================================================================================== 10 */

describe("10. each percentage says what it measures", () => {
  const solana = [bought("o1", "SOLUSDT", 2, 5_000)];
  const noStop = finding("no_stop_loss", "SOLUSDT", 2, { positions: 1, unprotected: 1, worstAdversePct: 56.8, referenceStopPct: 12.4 }, null);
  const lossRun = (instrumentId: string): Finding => finding("let_losses_run", instrumentId, 12, { worstLossPct: 56.8, closesUnderwater: 12, finalLossPct: 55.2 }, null);

  it("tells the falls of a price as falls of a price, each with its moment, and apart from the result of the position", () => {
    // One page gave 55.2 %, 56.6 % and 56.8 % for the same asset: where the price ended, what the position lost, the worst close.
    const content = writeRulesDebrief(
      madeUp({ returnPct: -28.3, holdPct: -25.2, fills: solana, finalPositions: [held("SOLUSDT", 5_000, 2_170)], findings: [noStop, lossRun("SOLUSDT")] }),
    );

    expect(mistakeTitled(content, "sans stop-loss").detail).toContain("Cette position, Solana achetée le 2 mars 2021, a vu son cours descendre jusqu'à 56,8 % sous ton prix d'achat moyen (à sa pire clôture).");
    const run = mistakeTitled(content, "laissée courir").detail;
    expect(run).toContain("Le cours de Solana a clôturé 12 jours à 15 % ou plus sous ton prix d'achat moyen : jusqu'à 56,8 % en dessous à sa pire clôture, et 55,2 % en dessous à la fin de la partie.");
    expect(run).toContain("Ces écarts sont ceux du cours en dollars ; ton résultat en euros compte aussi le taux de change et les frais.");
    // The result of the position is said to be one, with what it compares.
    expect(plain(content.comparison)).toContain("cette position termine à −56,6 % (valeur finale comparée au prix payé, frais compris)");
    // No bare "X % de perte" that could be any of the three.
    expect(allText(content)).not.toMatch(/% de perte/);
  });

  it("says where a position that was sold ended: at its sale", () => {
    const sale: Fill = { orderId: "o2", instrumentId: "MC.PA", side: "sell", day: 30, qty: 10, price: 44.8, fx: 1, feeEur: 0.45, cashDeltaEur: 447.55, realizedPnlEur: -552, trigger: "market" };
    const fills: Fill[] = [{ orderId: "o1", instrumentId: "MC.PA", side: "buy", day: 2, qty: 10, price: 100, fx: 1, feeEur: 1, cashDeltaEur: -1_001, trigger: "market" }, sale];
    const run = mistakeTitled(writeRulesDebrief(madeUp({ returnPct: -6, holdPct: 2, fills, findings: [lossRun("MC.PA")] })), "laissée courir").detail;

    expect(run).toContain("et 55,2 % en dessous à ta vente du 30 mars 2021.");
    // A price in euros: nothing to say about the dollar.
    expect(run).not.toContain("dollars");
  });

  it("tells a panic sale and a loss cut early by what each figure compares", () => {
    const sale: Fill = { orderId: "o2", instrumentId: "MC.PA", side: "sell", day: 12, qty: 10, price: 88, fx: 1, feeEur: 0.88, cashDeltaEur: 879.12, realizedPnlEur: -120, trigger: "market" };
    const fills: Fill[] = [{ orderId: "o1", instrumentId: "MC.PA", side: "buy", day: 2, qty: 10, price: 100, fx: 1, feeEur: 1, cashDeltaEur: -1_001, trigger: "market" }, sale];
    // The finding as an older result stored it: the loss before fees.
    const panic = finding("panic_sell", "MC.PA", 12, { count: 1, dropPct: 12, reboundPct: 12.5, lossEur: 120 }, 110);
    const detail = mistakeTitled(writeRulesDebrief(madeUp({ returnPct: -6, holdPct: 2, fills, findings: [panic] })), "panique").detail;

    expect(detail).toContain("Le 12 mars 2021, tu as vendu LVMH à un cours 12 % sous son plus haut des 10 séances précédentes : une perte de 121,88 €, frais compris.");
    expect(detail).toContain("Ensuite, en 20 séances au plus, le cours est remonté jusqu'à 12,5 % au-dessus de ton prix de vente.");
    expect(detail).toContain("Estimation du jeu : garder ces titres t'aurait laissé environ 110 € de plus (par rapport à ton rachat suivant, ou au dernier cours de la partie).");

    const cut = finding("cut_loss_early", "MC.PA", 12, { count: 1, lossPct: 12, fallAfterPct: 9.3 }, 80);
    const strength = plain(writeRulesDebrief(madeUp({ returnPct: -6, holdPct: 2, fills, findings: [cut] })).strengths[0]?.detail ?? "");
    expect(strength).toContain("en acceptant une perte de 12,2 % seulement sur ce que ces titres t'avaient coûté, frais compris.");
    expect(strength).toContain("Ensuite, en 20 séances au plus, le cours est descendu jusqu'à 9,3 % sous ton prix de vente.");
  });
});
