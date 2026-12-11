/**
 * What an AI is asked, and what is made of its answer: the shape a provider can be held to, the
 * instructions, the size of the facts, and the bounds enforced on what comes back.
 */
import type { DecisionCard, Fill, FindingCode } from "@portfolio-game/engine";
import { FINDING_EVIDENCE_KEYS, FINDING_POLARITY, netSaleResultEur } from "@portfolio-game/engine";
import { DebriefContent } from "@portfolio-game/protocol";
import type { SessionResultResponse } from "@portfolio-game/protocol";
import { describe, expect, it } from "vitest";
import { z } from "zod";
import type { DebriefDraft as Draft } from "./prompt.ts";
import { buildDebriefPrompt, DEBRIEF_SYSTEM_PROMPT, DebriefDraft, MAX_PROMPT_CARDS, MAX_PROMPT_EXECUTIONS, promptFacts, toDebriefContent } from "./prompt.ts";
import { DEBRIEF_LIMITS } from "./rules.ts";

type JsonSchema = { [key: string]: unknown; type?: string; properties?: Record<string, JsonSchema>; items?: JsonSchema; required?: string[] };

function eachSchema(schema: JsonSchema, visit: (schema: JsonSchema) => void): void {
  visit(schema);
  for (const property of Object.values(schema.properties ?? {})) eachSchema(property, visit);
  if (schema.items) eachSchema(schema.items, visit);
}

/** A schema without what only says how long or how many: what is left is its shape. */
function shapeOf(schema: JsonSchema): unknown {
  const { minLength: _min, maxLength: _max, minItems: _minItems, maxItems: _maxItems, description: _description, $schema: _dialect, ...rest } = schema;
  const shape: Record<string, unknown> = { ...rest };
  if (schema.properties) shape.properties = Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [key, shapeOf(value)]));
  if (schema.items) shape.items = shapeOf(schema.items);
  return shape;
}

/** An answer that needs no mending: within its bounds, and set as the page is (a no-break space before "%"). */
const GOOD: Draft = {
  headline: "Tu bats le bot Équilibré : +4,2 % pour toi, +1,1 % pour lui.",
  summary: "Du 1 mars au 31 mai 2021, tu as joué 92 jours sur Apple, LVMH et Bitcoin.",
  comparison: "Tu fais mieux que le bot de 3,1 points.",
  strengths: [{ title: "Des positions protégées", detail: "Chacune de tes positions avait un stop-loss." }],
  mistakes: [{ title: "Un achat en surchauffe", detail: "Le 8 avril, tu as acheté Bitcoin au plus haut.", lesson: "Regarde le RSI avant d'acheter." }],
  botLessons: [{ title: "Il remonte son stop", detail: "Trois fois, il a remonté un stop-loss." }],
  nextSteps: ["Place un stop-loss à chaque achat."],
};

describe("the shape asked of a provider", () => {
  const asked = z.toJSONSchema(DebriefDraft) as JsonSchema;

  it("carries no bound a structured output refuses: no length for a string, no size for a list", () => {
    const text = JSON.stringify(asked);
    for (const keyword of ["minLength", "maxLength", "minItems", "maxItems", "minimum", "maximum", "pattern", "format"]) expect(text).not.toContain(`"${keyword}"`);
  });

  it("makes every field required and allows no other: what strict modes ask of an object", () => {
    let objects = 0;
    eachSchema(asked, (schema) => {
      if (schema.type !== "object") return;
      objects += 1;
      expect(schema.additionalProperties).toBe(false);
      expect([...(schema.required ?? [])].sort()).toEqual(Object.keys(schema.properties ?? {}).sort());
    });
    // The answer itself, and the three kinds of point.
    expect(objects).toBe(4);
  });

  it("is the protocol's DebriefContent, bounds apart", () => {
    expect(shapeOf(asked)).toEqual(shapeOf(z.toJSONSchema(DebriefContent) as JsonSchema));
  });

  it("tells each bound in words, where the model reads it", () => {
    const description = (path: string[]): string => {
      let schema: JsonSchema | undefined = asked;
      for (const key of path) schema = key === "[]" ? schema?.items : schema?.properties?.[key];
      return String(schema?.description ?? "");
    };
    expect(description(["headline"])).toContain(`${DEBRIEF_LIMITS.headline} caractères`);
    expect(description(["summary"])).toContain(`${DEBRIEF_LIMITS.summary} caractères`);
    expect(description(["comparison"])).toContain(`${DEBRIEF_LIMITS.comparison} caractères`);
    expect(description(["strengths", "[]", "title"])).toContain(`${DEBRIEF_LIMITS.pointTitle} caractères`);
    expect(description(["mistakes", "[]", "detail"])).toContain(`${DEBRIEF_LIMITS.pointDetail} caractères`);
    expect(description(["mistakes", "[]", "lesson"])).toContain(`${DEBRIEF_LIMITS.lesson} caractères`);
    expect(description(["nextSteps"])).toContain(`${DEBRIEF_LIMITS.nextStep} caractères`);
    for (const list of ["strengths", "mistakes", "botLessons", "nextSteps"]) expect(description([list])).toContain(`${DEBRIEF_LIMITS.points}`);
  });

  it("states the very bounds the protocol enforces", () => {
    const long = (length: number): string => "x".repeat(length);
    const fits = (content: Partial<DebriefContent>): boolean => DebriefContent.safeParse({ ...GOOD, ...content }).success;
    expect(fits({ headline: long(DEBRIEF_LIMITS.headline) })).toBe(true);
    expect(fits({ headline: long(DEBRIEF_LIMITS.headline + 1) })).toBe(false);
    expect(fits({ summary: long(DEBRIEF_LIMITS.summary) })).toBe(true);
    expect(fits({ summary: long(DEBRIEF_LIMITS.summary + 1) })).toBe(false);
    expect(fits({ comparison: long(DEBRIEF_LIMITS.comparison) })).toBe(true);
    expect(fits({ comparison: long(DEBRIEF_LIMITS.comparison + 1) })).toBe(false);
    expect(fits({ strengths: [{ title: long(DEBRIEF_LIMITS.pointTitle), detail: long(DEBRIEF_LIMITS.pointDetail) }] })).toBe(true);
    expect(fits({ strengths: [{ title: long(DEBRIEF_LIMITS.pointTitle + 1), detail: "x" }] })).toBe(false);
    expect(fits({ strengths: [{ title: "x", detail: long(DEBRIEF_LIMITS.pointDetail + 1) }] })).toBe(false);
    expect(fits({ mistakes: [{ title: "x", detail: "x", lesson: long(DEBRIEF_LIMITS.lesson) }] })).toBe(true);
    expect(fits({ mistakes: [{ title: "x", detail: "x", lesson: long(DEBRIEF_LIMITS.lesson + 1) }] })).toBe(false);
    expect(fits({ nextSteps: [long(DEBRIEF_LIMITS.nextStep)] })).toBe(true);
    expect(fits({ nextSteps: [long(DEBRIEF_LIMITS.nextStep + 1)] })).toBe(false);
    expect(fits({ nextSteps: Array.from({ length: DEBRIEF_LIMITS.nextSteps }, () => "x") })).toBe(true);
    expect(fits({ nextSteps: Array.from({ length: DEBRIEF_LIMITS.nextSteps + 1 }, () => "x") })).toBe(false);
    expect(fits({ strengths: Array.from({ length: DEBRIEF_LIMITS.points + 1 }, () => ({ title: "x", detail: "x" })) })).toBe(false);
  });
});

describe("the instructions", () => {
  it("hold the model to the facts, forbid inventing and advising, and set the reader and the tone", () => {
    const system = DEBRIEF_SYSTEM_PROMPT;
    expect(system).toContain("Appuie-toi uniquement sur ces faits");
    expect(system).toContain("N'invente aucun chiffre");
    expect(system).toContain("ne donne aucun conseil d'investissement réel");
    expect(system).toContain("Le joueur est un débutant");
    expect(system).toContain("Écris pour un débutant");
    expect(system).toContain("deuxième personne du singulier");
    expect(system).toContain("Écris en français");
    expect(system).toContain("argent fictif");
    // Nothing in it depends on the game: the same text for every request.
    expect(system).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  });
});

describe("the answer of a provider", () => {
  it("is taken as it is when it fits", () => {
    expect(toDebriefContent(GOOD, { hasOpponent: true })).toEqual(GOOD);
  });

  it("is mended where a model simply did not count: spaces, a text a little too long, a list too long", () => {
    const sentence = "Tu as bien fait de garder ta position pendant la baisse. ";
    const mended = toDebriefContent(
      {
        ...GOOD,
        headline: `  ${GOOD.headline}\n`,
        summary: sentence.repeat(40),
        strengths: Array.from({ length: 5 }, (_unused, index) => ({ title: `Point ${index + 1}`, detail: "Bien joué." })),
        mistakes: [
          { title: "Sans texte", detail: "   ", lesson: "Une leçon." },
          { title: "Sans leçon", detail: "Un détail.", lesson: "" },
          ...GOOD.mistakes,
        ],
        nextSteps: ["", "Un.", "Deux.", "Trois.", "Quatre."],
      },
      { hasOpponent: true },
    );

    if (!mended) throw new Error("the answer was refused");
    expect(DebriefContent.safeParse(mended).success).toBe(true);
    expect(mended.headline).toBe(GOOD.headline);
    // Cut on a word, with an ellipsis, within the bound.
    expect(mended.summary.length).toBeLessThanOrEqual(DEBRIEF_LIMITS.summary);
    expect(mended.summary.length).toBeGreaterThan(DEBRIEF_LIMITS.summary - 20);
    expect(mended.summary.endsWith("…")).toBe(true);
    expect(mended.summary.at(-2)).not.toBe(" ");
    expect(mended.strengths.map((point) => point.title)).toEqual(["Point 1", "Point 2", "Point 3"]);
    // A point that says nothing is dropped, not sent empty.
    expect(mended.mistakes).toEqual(GOOD.mistakes);
    expect(mended.nextSteps).toEqual(["Un.", "Deux.", "Trois."]);
  });

  it("is cleared of control characters, which have no place in a sentence", () => {
    const mended = toDebriefContent({ ...GOOD, headline: "Bien\u0000 joué\u001b[31m !\u0007", summary: "Ligne une.\nLigne deux.​" }, { hasOpponent: true });

    expect(mended?.headline).toBe("Bien  joué [31m !");
    expect(mended?.summary).toBe("Ligne une.\nLigne deux.​");
  });

  it("says nothing of a bot when the game had none, whatever the model wrote", () => {
    expect(toDebriefContent(GOOD, { hasOpponent: false })?.botLessons).toEqual([]);
    expect(toDebriefContent(GOOD, { hasOpponent: true })?.botLessons).toEqual(GOOD.botLessons);
  });

  it.each([
    ["no headline", { headline: "   " }],
    ["no summary", { summary: "" }],
    ["no comparison", { comparison: "\n" }],
    ["no next step", { nextSteps: [] }],
    ["only empty next steps", { nextSteps: ["", "  "] }],
  ])("is refused when it has %s: that cannot be mended", (_label, flaw) => {
    expect(toDebriefContent({ ...GOOD, ...flaw }, { hasOpponent: true })).toBeNull();
  });

  it("comes out valid or not at all, whatever the lengths", () => {
    for (let size = 0; size <= 12; size++) {
      const long = "mot ".repeat(size * 40);
      const draft: Draft = {
        headline: long || "x",
        summary: long || "x",
        comparison: long || "x",
        strengths: Array.from({ length: size }, () => ({ title: long, detail: long })),
        mistakes: Array.from({ length: size }, () => ({ title: long || "x", detail: long || "x", lesson: long })),
        botLessons: Array.from({ length: size }, () => ({ title: long || "x", detail: long || "x" })),
        nextSteps: Array.from({ length: size + 1 }, () => long || "x"),
      };
      const content = toDebriefContent(draft, { hasOpponent: size % 2 === 0 });
      if (content !== null) expect(DebriefContent.safeParse(content).success).toBe(true);
      else throw new Error(`a mendable answer of size ${size} was refused`);
    }
  });
});

/* ------------------------------------------------------------------------------------------ the facts */

function fill(index: number): Fill {
  const sell = index % 2 === 1;
  const fact: Fill = {
    orderId: `o${index + 1}`,
    instrumentId: index % 3 === 0 ? "BTCUSDT" : "AAPL",
    side: sell ? "sell" : "buy",
    day: 2 + (index % 60),
    qty: 1.23456789 + index,
    price: 123.456789 + index,
    fx: 0.87654321,
    feeEur: 0.123456,
    cashDeltaEur: sell ? 150.987654 : -150.987654,
    trigger: "market",
  };
  if (sell) fact.realizedPnlEur = index % 4 === 1 ? 12.3456 : -7.6543;
  return fact;
}

function card(index: number): DecisionCard {
  const major = index % 3 === 0;
  return {
    id: `c${index + 1}`,
    kind: "decision",
    importance: major ? "major" : "minor",
    day: 2 + (index % 60),
    instrumentId: "AAPL",
    action: major ? "buy" : "move_stop",
    size: { amountEur: 2_000.123456, qty: 16.123456, weightPct: 20.123456, riskEur: 198.7654321, limitedBy: major ? "risk" : null },
    referencePrice: 123.456789,
    stopLoss: 111.111111,
    takeProfit: null,
    invalidation: [{ code: "price_below_stop", level: 111.111111 }],
    confidence: major ? 0.73 : null,
    // The facts the engine gives each kind of card: why it buys, or what a stop was raised from.
    reasons: major
      ? [
          { rule: "trend", indicator: "sma_fast", period: 20, value: 120.123456, threshold: 118.654321, against: "sma_slow", againstPeriod: 50, verdict: "favorable" },
          { rule: "rsi_filter", indicator: "rsi", period: 14, value: 61.23456, threshold: 70, against: "parameter", againstPeriod: null, verdict: "favorable" },
          { rule: "volatility", indicator: "atr", period: 14, value: 4.123456, threshold: null, against: null, againstPeriod: null, verdict: "neutral" },
        ]
      : [
          { rule: "trailing_stop", indicator: "stop", period: null, value: 111.111111, threshold: 105.555555, against: "stop", againstPeriod: null, verdict: "favorable" },
          { rule: "position_result", indicator: "close", period: null, value: 123.456789, threshold: 119.5, against: "entry_price", againstPeriod: null, verdict: "favorable" },
          { rule: "volatility", indicator: "atr", period: 14, value: 4.123456, threshold: null, against: null, againstPeriod: null, verdict: "neutral" },
        ],
    orderIds: [`o${index + 1}`],
    outcome: null,
  };
}

function resultWith(fills: number, cards: number): SessionResultResponse {
  const days = Array.from({ length: 70 }, (_unused, index) => new Date(Date.UTC(2021, 1, 20 + index)).toISOString().slice(0, 10));
  const instruments: SessionResultResponse["instruments"] = [
    { id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" },
    { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
  ];
  const cardList = Array.from({ length: cards }, (_unused, index) => card(index));
  return {
    summary: {
      sessionId: "s",
      kind: "custom",
      presetId: null,
      title: "Partie libre · 22 févr. 2021 – 30 avr. 2021",
      start: days[2] ?? "",
      end: days.at(-1) ?? "",
      instruments,
      status: "finished",
      stakeEur: 10_000,
      daysPlayed: 68,
      totalDays: 68,
      equityEur: 10_432.109876,
      returnPct: 4.32109876,
      opponent: "balanced",
      opponentReturnPct: 1.2345678,
      createdAt: "2026-12-08T12:00:00.000Z",
      finishedAt: "2026-12-08T12:10:00.000Z",
    },
    metrics: { totalReturnPct: 4.32109876, maxDrawdownPct: 6.54321, feesEur: 61.728394, fillCount: fills, winRatePct: 50, bestTradeEur: 12.3456, worstTradeEur: -7.6543 },
    payoutEur: 10_432.11,
    instruments,
    days,
    startIndex: 2,
    equityByDay: Array.from({ length: 69 }, (_unused, index) => 10_000 + index * 6.353),
    fills: Array.from({ length: fills }, (_unused, index) => fill(index)),
    finalPositions: [],
    orders: [],
    benchmark: { totalReturnPct: 9.87654321, maxDrawdownPct: 12.3456789, equityByDay: [] },
    opponent: {
      profile: "balanced",
      metrics: { totalReturnPct: 1.2345678, maxDrawdownPct: 3.456789, feesEur: 12.345678, fillCount: 8, winRatePct: 25, bestTradeEur: 50, worstTradeEur: -80 },
      equityByDay: Array.from({ length: 69 }, (_unused, index) => 10_000 + index * 1.815),
      fills: [],
      cards: cardList,
      finalPositions: [],
    },
    findings: [
      { code: "excessive_fees", polarity: "negative", severity: "high", instrumentId: null, day: null, evidence: { feesEur: 61.728394, feesPctOfStake: 0.61728394, fills, turnover: 6.1728394, quickRoundTrips: 3 }, amountEur: 61.728394, score: 300.6 },
    ],
  };
}

describe("the facts given to a provider", () => {
  it("are bounded, however long the game: the first and the last executions, the major cards before the others", () => {
    const facts = promptFacts(resultWith(500, 300)) as { playerExecutions: unknown[]; playerExecutionsLeftOut: number; bot: { cards: Array<{ action: string }>; cardsLeftOut: number; purchases: number }; player: { executions: number } };

    expect(facts.playerExecutions).toHaveLength(MAX_PROMPT_EXECUTIONS);
    expect(facts.playerExecutionsLeftOut).toBe(500 - MAX_PROMPT_EXECUTIONS);
    // The totals are still told: what was left out is not hidden from the model.
    expect(facts.player.executions).toBe(500);
    expect(facts.bot.cards).toHaveLength(MAX_PROMPT_CARDS);
    expect(facts.bot.cardsLeftOut).toBe(300 - MAX_PROMPT_CARDS);
    expect(facts.bot.purchases).toBe(100);
    // A hundred major cards for forty places: none goes to housekeeping.
    expect(facts.bot.cards.every((entry) => entry.action.startsWith("achat"))).toBe(true);

    const { user } = buildDebriefPrompt(resultWith(500, 300));
    expect(user.length).toBeLessThan(60_000);
    // Ten times the game is the same prompt, to a few digits.
    expect(Math.abs(buildDebriefPrompt(resultWith(5_000, 3_000)).user.length - user.length)).toBeLessThan(user.length / 50);
  });

  it("keep everything of a game that fits, in order, and fill the places left with housekeeping cards", () => {
    const whole = promptFacts(resultWith(12, 9)) as { playerExecutions: Array<{ date: string }>; playerExecutionsLeftOut: number; bot: { cards: unknown[]; cardsLeftOut: number } };
    expect(whole.playerExecutions).toHaveLength(12);
    expect(whole.playerExecutionsLeftOut).toBe(0);
    expect(whole.bot.cards).toHaveLength(9);
    expect(whole.bot.cardsLeftOut).toBe(0);
    expect(whole.playerExecutions.map((execution) => execution.date)).toEqual([...whole.playerExecutions.map((execution) => execution.date)].sort());

    // 60 cards, 20 of them major: all the major ones, and 20 of the 40 others.
    const mixed = promptFacts(resultWith(12, 60)) as { bot: { cards: Array<{ action: string; date: string }>; cardsLeftOut: number } };
    expect(mixed.bot.cards).toHaveLength(MAX_PROMPT_CARDS);
    expect(mixed.bot.cards.filter((entry) => entry.action.startsWith("achat"))).toHaveLength(20);
    expect(mixed.bot.cardsLeftOut).toBe(20);
  });

  it("are figures a reader can quote: rounded, dated, named, and explained", () => {
    const facts = promptFacts(resultWith(4, 3)) as Record<string, any>;

    expect(facts.game).toMatchObject({ periodStart: "2021-02-22", lastDayPlayed: "2021-04-30", daysPlayed: 68, endedBeforeTheEndOfThePeriod: false, stakeEur: 10_000, feePctPerOrder: 0.1 });
    expect(facts.game.assets).toEqual([
      { name: "Apple", kind: "action américaine", quotedIn: "USD" },
      { name: "Bitcoin", kind: "cryptomonnaie", quotedIn: "USD" },
    ]);
    expect(facts.player).toMatchObject({ finalEquityEur: 10_432.11, gainEur: 432.11, returnPct: 4.32, maxDrawdownPct: 6.54, feesEur: 61.73, executions: 4, purchases: 2, sales: 2 });
    // The benchmark goes by the name the interface gives it.
    expect(facts.buyAndHold).toEqual({ name: "acheter et garder", returnPct: 9.88, maxDrawdownPct: 12.35 });
    expect(facts.bot).toMatchObject({ name: "Équilibré", returnPct: 1.23, purchases: 1, stopLossesRaised: 2 });
    expect(facts.playerExecutions[0]).toEqual({ date: "2021-02-22", asset: "Bitcoin", order: "achat au marché", quantity: 1.234568, price: 123.46, currency: "USD", amountEur: 150.99, feeEur: 0.12 });
    // A sale carries one result, with every fee counted: never the one before fees.
    const sold = fill(1);
    const net = netSaleResultEur(sold, 0.001) ?? Number.NaN;
    expect(net).not.toBeCloseTo(sold.realizedPnlEur ?? 0, 2);
    expect(facts.playerExecutions[1]).toMatchObject({ asset: "Apple", order: "vente au marché", netResultEur: Math.round(net * 100) / 100 });
    expect(facts.playerExecutions[1]).not.toHaveProperty("realizedPnlEur");
    // The sales of the summary are the same ones: the best and the worst of these results.
    const nets = [fill(1), fill(3)].map((sale) => Math.round((netSaleResultEur(sale, 0.001) ?? Number.NaN) * 100) / 100);
    expect(facts.player).toMatchObject({ bestSaleNetEur: Math.max(...nets), worstSaleNetEur: Math.min(...nets), winningSales: nets.filter((value) => value > 0).length });
    expect(facts.bot.cards[0]).toMatchObject({
      date: "2021-02-22",
      asset: "Apple",
      action: "achat au marché, avec son stop-loss",
      price: 123.46,
      amountEur: 2_000.12,
      weightPct: 20.1,
      riskEurIfStopHit: 198.77,
      stopLoss: 111.11,
      confidence: 0.73,
    });
    expect(facts.bot.cards[0].reasons).toEqual([
      "tendance : moyenne mobile des cours sur 20 jours = 120.12, contre moyenne mobile des cours sur 50 jours = 118.65 (favorable)",
      "filtre de surchauffe : RSI sur 14 jours = 61.23, contre seuil du bot = 70 (favorable)",
      "agitation de l'actif : ATR sur 14 jours (variation quotidienne typique) = 4.12 (information)",
    ]);
    // A stop that was raised is housekeeping: its card is kept short, with the level it was raised from,
    // and says what is always true of it. The cards say how they are dated.
    expect(facts.bot.cards[1]).toEqual({
      date: "2021-02-23",
      asset: "Apple",
      action: "stop-loss remonté : le cours venait de clôturer à un nouveau plus haut depuis l'achat",
      price: 123.46,
      currency: "USD",
      amountEur: 2_000.12,
      weightPct: 20.1,
      riskEurIfStopHit: 198.77,
      stopLoss: 111.11,
      stopLossBefore: 105.56,
    });
    expect(facts.bot.cardsNote).toContain("datée du jour après la clôture duquel le bot a décidé");
    // A finding comes with what its code and its figures mean.
    expect(facts.findings).toHaveLength(1);
    expect(facts.findings[0]).toMatchObject({ code: "excessive_fees", kind: "habitude coûteuse", asset: null, date: null, amountEur: 61.73 });
    expect(facts.findings[0].meaning).toContain("Les frais ont mangé une part notable de la mise");
    expect(facts.findings[0].evidence.feesPctOfStake).toBe(0.62);
    // No identifier of the server leaves with the facts.
    const text = JSON.stringify(facts);
    for (const internal of ["sessionId", "orderId", "o1", "c1", "BTCUSDT", "AAPL", "2026-12-08"]) expect(text).not.toContain(internal);
  });

  it("tell a stop that was put back from a stop that was raised, and count only the raises", () => {
    const result = resultWith(4, 3);
    // The second housekeeping card says nothing of a level the stop came from: the position had no stop left.
    const putBack = result.opponent?.cards[2];
    if (!putBack) throw new Error("the made-up result has no third card");
    putBack.reasons = putBack.reasons.filter((reason) => reason.rule !== "trailing_stop");

    const facts = promptFacts(result) as Record<string, any>;

    expect(facts.bot.stopLossesRaised).toBe(1);
    expect(facts.bot.cards[1].action).toContain("nouveau plus haut depuis l'achat");
    expect(facts.bot.cards[2].action).toBe("stop-loss remis en place sous une position qui n'en avait plus");
    expect(facts.bot.cards[2].stopLossBefore).toBeUndefined();
    // No card is described as a gain it may not be.
    expect(JSON.stringify(facts.bot.cards)).not.toContain("qui gagne");
  });

  it("explain every figure of every finding the detectors can report, and say which ones are not about the named asset", () => {
    const codes = Object.keys(FINDING_EVIDENCE_KEYS) as FindingCode[];
    expect(codes).toHaveLength(12);
    for (const code of codes) {
      const evidence = Object.fromEntries(FINDING_EVIDENCE_KEYS[code].map((key) => [key, 3]));
      const result: SessionResultResponse = { ...resultWith(4, 3), findings: [{ code, polarity: FINDING_POLARITY[code], severity: "medium", instrumentId: "AAPL", day: 5, evidence, amountEur: null, score: 200 }] };

      const [finding] = (promptFacts(result) as { findings: Array<{ meaning: string; evidence: Record<string, number>; amountEur: number | null; asset: string | null }> }).findings;

      // Every key the engine sends is named in the words that go with it: a figure nobody explains is a figure misread.
      for (const key of FINDING_EVIDENCE_KEYS[code]) expect(finding?.meaning, `${code}: ${key}`).toContain(key);
      expect(Object.keys(finding?.evidence ?? {})).toEqual([...FINDING_EVIDENCE_KEYS[code]]);
      // A finding without an amount is told as such, not as an amount of zero.
      expect(finding).toMatchObject({ asset: "Apple", amountEur: null });
    }
    const meaningOf = (code: FindingCode): string =>
      (promptFacts({ ...resultWith(4, 3), findings: [{ code, polarity: "negative", severity: "medium", instrumentId: "AAPL", day: 5, evidence: {}, amountEur: null, score: 200 }] }) as { findings: Array<{ meaning: string }> }).findings[0]?.meaning ?? "";
    // The total of the concentrated days is the game's, and the amount of the stops is every unprotected position's.
    expect(meaningOf("concentration")).toMatch(/daysConcentratedAnyInstrument concerne toute la partie.*Ne l'attribue pas à l'actif nommé/);
    expect(meaningOf("no_stop_loss")).toMatch(/amountEur est une estimation et porte au contraire sur l'ensemble des positions sans stop, pas sur cette seule position/);
    // An amount is an estimate wherever there can be one, and a fall of a price is not a loss.
    for (const code of ["panic_sell", "bought_overbought", "let_losses_run", "cut_loss_early"] as const) expect(meaningOf(code)).toContain("amountEur est une estimation");
    expect(meaningOf("bought_overbought")).toContain("pas une somme perdue");
    expect(meaningOf("no_stop_loss")).toContain("null quand");
  });

  it("are put to the model as data, after the instruction that goes with them", () => {
    const { system, user } = buildDebriefPrompt(resultWith(4, 3));

    expect(system).toBe(DEBRIEF_SYSTEM_PROMPT);
    expect(user.startsWith("Voici les faits de la partie.")).toBe(true);
    const json = /<faits>\n([\s\S]+)\n<\/faits>$/.exec(user)?.[1];
    expect(JSON.parse(json ?? "")).toEqual(promptFacts(resultWith(4, 3)));
  });
});
