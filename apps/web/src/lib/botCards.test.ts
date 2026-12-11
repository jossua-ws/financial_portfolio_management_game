import { describe, expect, it } from "vitest";
import { BOT_PROFILE_IDS, reasonFact, runBot } from "@portfolio-game/engine";
import type { CardAction, DecisionCard, Fill, Invalidation, ReasonFact, ReasonRule, SizeLimit } from "@portfolio-game/engine";
import { SAMPLE_DEMOS, sampleScenario } from "../dev/sampleMarket.ts";
import {
  FACT_LABELS,
  FALSE_SIGNAL_DAYS,
  LEXICON,
  cardDayLabel,
  cardFigures,
  cardFill,
  cardNetResult,
  countCards,
  countsSentence,
  daysSincePurchase,
  describeCard,
  of,
  profileRules,
  saleVerdict,
} from "./botCards.ts";
import type { CardContext } from "./botCards.ts";
import { OPPONENT_DESCRIPTIONS } from "./labels.ts";

/** Amounts are written with non-breaking spaces (thousands, unit): compare with ordinary ones. */
function plain(text: string): string {
  return text.replace(/[  ]/g, " ");
}

const DAYS = ["2020-01-13", "2020-01-14", "2020-01-15", "2020-01-16", "2020-01-17", "2020-01-20"];

const LVMH: CardContext = {
  instrument: { name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
  profile: "prudent",
  startIndex: 2,
  days: DAYS,
};

const BITCOIN: CardContext = { ...LVMH, instrument: { name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" }, profile: "balanced" };

function card(overrides: Partial<DecisionCard>): DecisionCard {
  return {
    id: "c1",
    kind: "decision",
    importance: "major",
    day: 3,
    instrumentId: "MC.PA",
    action: "buy",
    size: { amountEur: 2000, qty: 6.2, weightPct: 20, riskEur: 100, limitedBy: "risk" },
    referencePrice: 322.4,
    stopLoss: 301.2,
    takeProfit: 364.8,
    invalidation: [
      { code: "price_below_stop", level: 301.2 },
      { code: "trend_reversal", level: 305.1 },
    ],
    confidence: 0.72,
    reasons: [
      reasonFact("trend", "sma_fast", 318, "favorable", { period: 20, threshold: 305.1, against: "sma_slow", againstPeriod: 50 }),
      reasonFact("momentum", "close", 322.4, "favorable", { threshold: 318, against: "sma_fast", againstPeriod: 20 }),
      reasonFact("rsi_filter", "rsi", 58.3, "favorable", { period: 14, threshold: 65, against: "parameter" }),
      reasonFact("trend_strength", "ma_gap_atr", 1.52, "neutral"),
      reasonFact("volatility", "atr", 8.48, "neutral", { period: 14 }),
    ],
    orderIds: ["o1"],
    outcome: null,
    ...overrides,
  };
}

const MOVED = card({
  importance: "minor",
  action: "move_stop",
  size: { amountEur: 2100, qty: 6.2, weightPct: 21, riskEur: 131, limitedBy: null },
  referencePrice: 338.7,
  stopLoss: 317.5,
  invalidation: [{ code: "price_below_stop", level: 317.5 }],
  confidence: null,
  reasons: [
    reasonFact("trailing_stop", "stop", 317.5, "favorable", { threshold: 301.2, against: "stop" }),
    reasonFact("position_result", "close", 338.7, "favorable", { threshold: 322.9, against: "entry_price" }),
    reasonFact("volatility", "atr", 8.48, "neutral", { period: 14 }),
  ],
});

const STOPPED = card({
  kind: "outcome",
  action: "stop_loss_hit",
  day: 5,
  size: { amountEur: 1865.4, qty: 6.2, weightPct: 18.9, riskEur: null, limitedBy: null },
  referencePrice: 301.2,
  stopLoss: 301.2,
  takeProfit: null,
  invalidation: [],
  confidence: null,
  reasons: [reasonFact("stop_hit", "low", 298.05, "unfavorable", { threshold: 301.2, against: "stop" })],
  // Sold 1 867,27 € of shares that had cost 2 001,81 €, at a fee of 0,1 % on both sides.
  outcome: { realizedPnlEur: -134.54, netPnlEur: -138.41, feeEur: 1.87, gapped: false },
});

describe("a card of the bot, in words", () => {
  it("tells a purchase in four facts: what, which rule, what it changes, what comes next", () => {
    const text = describeCard(card({}), LVMH);
    expect(text.title).toBe("Le bot achète LVMH");
    expect(plain(text.headline)).toBe("Achat de LVMH pour 2 000,00 €");
    expect(plain(text.when)).toBe("Décision prise après la clôture du jour 2 (jeu. 16 janv.)");
    expect(text.tone).toBe("buy");
    expect(text.facts.map((fact) => fact.label)).toEqual([FACT_LABELS.what, FACT_LABELS.rule, FACT_LABELS.change, FACT_LABELS.next]);
    expect(text.facts.map((fact) => plain(fact.text))).toEqual([
      "Il achète pour 2 000,00 € de LVMH, frais compris : environ 6,2 actions au dernier cours (322,40 €). Cela représente 20 % de son portefeuille.",
      "La tendance monte : la moyenne mobile 20 jours (318,00 €) est au-dessus de la moyenne 50 jours (305,10 €). Le cours (322,40 €) est au-dessus des deux, et le RSI (58) reste sous 65 : il n'a pas monté trop vite.",
      "Il risque environ 100,00 € : c'est ce qu'il perd si le cours tombe à son stop-loss (301,20 €). C'est ce risque qui fixe la taille de l'achat : il n'accepte de perdre que 1 % de son portefeuille par ordre.",
      "L'achat se fait à la prochaine ouverture du marché. Il revendra si le cours touche son stop-loss (301,20 €), si le cours atteint son objectif de gain (364,80 €), ou si la tendance se retourne : la moyenne mobile 20 jours repasse sous la moyenne 50 jours (305,10 € aujourd'hui).",
    ]);
  });

  it("says which limit set the size of a purchase, for each of the three", () => {
    const change = (limitedBy: SizeLimit, context: CardContext): string =>
      plain(describeCard(card({ size: { amountEur: 2000, qty: 6.2, weightPct: 20, riskEur: 100, limitedBy } }), context).facts[2]?.text ?? "");
    expect(change("risk", BITCOIN)).toContain("il n'accepte de perdre que 2 % de son portefeuille par ordre");
    expect(change("weight", LVMH)).toContain("au moment de l'achat, pas plus de 20 % de son portefeuille sur un seul actif");
    expect(change("weight", { ...LVMH, profile: "aggressive" })).toContain("au moment de l'achat, pas plus de 50 % de son portefeuille sur un seul actif");
    expect(change("cash", LVMH)).toContain("quand il achète, il garde 30 % de son portefeuille en réserve");
    expect(change("cash", BITCOIN)).toContain("quand il achète, il garde 10 % de son portefeuille en réserve");
  });

  it("words the cap on one asset and the cash reserve as rules of its purchases, never as permanent", () => {
    // Both limits apply when the bot buys: afterwards a position that rises can exceed the cap, and
    // the cash can be a smaller share than the reserve. No sentence may promise otherwise.
    const sized = (limitedBy: SizeLimit): string =>
      plain(describeCard(card({ size: { amountEur: 2000, qty: 6.2, weightPct: 20, riskEur: 100, limitedBy } }), LVMH).facts[2]?.text ?? "");
    for (const profile of BOT_PROFILE_IDS) {
      for (const sentence of [...profileRules(profile).slice(1, 3), OPPONENT_DESCRIPTIONS[profile], sized("weight"), sized("cash")]) {
        expect(sentence).not.toMatch(/toujours|jamais/);
      }
    }
  });

  it("leaves the objective out of a purchase that has none, and counts a cryptocurrency in its own name", () => {
    const text = describeCard(card({ takeProfit: null, size: { amountEur: 1200, qty: 0.0701, weightPct: 12, riskEur: 200, limitedBy: "risk" }, referencePrice: 9_850 }), BITCOIN);
    expect(plain(text.facts[0]?.text ?? "")).toContain("environ 0,0701 Bitcoin au dernier cours (9 850,00 $)");
    expect(plain(text.facts[3]?.text ?? "")).toBe(
      "L'achat se fait à la prochaine ouverture du marché. Il revendra si le cours touche son stop-loss (301,20 $), ou si la tendance se retourne : la moyenne mobile 20 jours repasse sous la moyenne 50 jours (305,10 $ aujourd'hui).",
    );
  });

  it("elides « de » before a name that starts with a vowel, and rounds an estimated quantity", () => {
    const apple: CardContext = { ...LVMH, instrument: { name: "Apple", assetClass: "stock_us", quoteCcy: "USD" } };
    const text = describeCard(card({ size: { amountEur: 2000, qty: 48.0869, weightPct: 20, riskEur: 71.48, limitedBy: "weight" }, referencePrice: 46.64 }), apple);
    expect(plain(text.headline)).toBe("Achat d'Apple pour 2 000,00 €");
    expect(plain(text.facts[0]?.text ?? "")).toContain("Il achète pour 2 000,00 € d'Apple, frais compris : environ 48,1 actions au dernier cours (46,64 $).");
    // A distance between two prices takes the decimals of the price itself, not those of a price under one unit.
    const small = card({ referencePrice: 48.8, reasons: [reasonFact("volatility", "atr", 0.6254, "neutral", { period: 14 })], confidence: null });
    expect(plain(cardFigures(small, apple)[0]?.text ?? "")).toContain("ATR 14 jours à 0,63 $.");
    expect(of("Hermès")).toBe("d'Hermès");
    expect(of("Airbus")).toBe("d'Airbus");
    expect(of("Bitcoin")).toBe("de Bitcoin");
    expect(of("LVMH")).toBe("de LVMH");
  });

  it("tells a decision taken before the first day as such", () => {
    expect(plain(describeCard(card({ day: 1 }), LVMH).when)).toBe("Décision prise avant le premier jour, sur les cours du mar. 14 janv.");
    expect(cardDayLabel({ ...LVMH, days: [] }, 1)).toBe("avant le premier jour");
    expect(cardDayLabel({ ...LVMH, days: [] }, 4)).toBe("jour 3");
  });

  it("tells a stop that follows the price up", () => {
    const text = describeCard(MOVED, LVMH);
    expect(text.title).toBe("Le bot remonte son stop-loss sur LVMH");
    expect(plain(text.headline)).toBe("Stop-loss de LVMH remonté de 301,20 € à 317,50 €");
    expect(text.tone).toBe("protect");
    expect(text.facts.map((fact) => plain(fact.text))).toEqual([
      "Il remonte le stop-loss de sa position de 301,20 € à 317,50 €. Il ne vend rien et n'achète rien.",
      "Son stop-loss est un stop suiveur : quand le cours monte (338,70 € aujourd'hui), il le suit à distance constante, 2,5 fois l'ATR (8,48 €), et il ne redescend jamais.",
      "Le stop reste sous son prix d'achat moyen (322,90 €), mais s'en rapproche : la perte possible sur cette position diminue.",
      "Rien d'autre ne change. La position sera vendue si le cours touche 317,50 €, ou s'il atteint son objectif de gain (364,80 €).",
    ]);
    // Once the stop is above the buy price, the position can no longer end on a loss.
    const above = describeCard({ ...MOVED, stopLoss: 330, takeProfit: null }, LVMH);
    expect(plain(above.facts[2]?.text ?? "")).toBe(
      "Ce stop est maintenant au-dessus de son prix d'achat moyen (322,90 €) : même si le cours se retourne, la vente se fera en principe plus cher que l'achat.",
    );
    expect(plain(above.facts[3]?.text ?? "")).toBe("Rien d'autre ne change. La position sera vendue si le cours touche 330,00 €.");
  });

  it("tells a missing stop put back differently from a stop that moved", () => {
    const text = describeCard({ ...MOVED, reasons: MOVED.reasons.filter((reason) => reason.rule !== "trailing_stop") }, { ...LVMH, profile: "aggressive" });
    expect(text.title).toBe("Le bot replace un stop-loss sur LVMH");
    expect(plain(text.facts[0]?.text ?? "")).toBe("Sa position n'avait plus de stop-loss : il en replace un à 317,50 €.");
    expect(plain(text.facts[1]?.text ?? "")).toBe("Aucune position ne reste sans stop-loss : il le place à 3,5 fois l'ATR (8,48 €) sous le dernier cours (338,70 €).");
  });

  it("tells a stop-loss hit at a loss", () => {
    const text = describeCard(STOPPED, LVMH);
    expect(text.title).toBe("Le stop-loss du bot a vendu LVMH");
    // The result is the net one: the fee of the sale and the purchase fees of the shares sold are in it.
    expect(plain(text.headline)).toBe("Stop-loss touché sur LVMH : perte de 138,41 €");
    expect(plain(text.when)).toBe("Ordre exécuté le jour 4 (lun. 20 janv.)");
    expect(text.tone).toBe("loss");
    expect(text.facts.map((fact) => fact.label)).toEqual([FACT_LABELS.happened, FACT_LABELS.rule, FACT_LABELS.change, FACT_LABELS.next]);
    expect(text.facts.map((fact) => plain(fact.text))).toEqual([
      "Dans la journée, le cours est descendu jusqu'à 298,05 €. Son stop-loss était à 301,20 € : l'ordre a tout vendu, 6,2 actions LVMH à 301,20 €.",
      "Un stop-loss est un ordre de vente placé d'avance : dès que le cours touche son niveau, il vend, sans que le bot ait à décider.",
      "Perte de 138,41 € sur cette position, frais d'achat et de vente compris. C'était le prix convenu d'avance pour ne pas perdre davantage.",
      "1 865,40 € reviennent dans ses liquidités. Il attend 10 séances avant de racheter LVMH, et seulement si sa règle d'achat est de nouveau remplie.",
    ]);
  });

  it("tells a sale by its result once every fee is counted, so that the sums add up", () => {
    // Bought "pour 3 000,00 €, frais compris": 2 997,00 € of shares and 3,00 € of fees. Sold for
    // 2 951,75 €, less 2,95 € of fees: 2 948,80 € come back. The loss is 51,20 €, not the 45,25 €
    // the position lost before fees.
    const sold = card({
      kind: "outcome",
      action: "stop_loss_hit",
      size: { amountEur: 2948.8, qty: 12.9, weightPct: 29, riskEur: null, limitedBy: null },
      referencePrice: 228.82,
      stopLoss: 228.82,
      takeProfit: null,
      reasons: [reasonFact("stop_hit", "low", 227.4, "unfavorable", { threshold: 228.82, against: "stop" })],
      outcome: { realizedPnlEur: -45.25, netPnlEur: -51.2, feeEur: 2.95, gapped: false },
    });
    const text = describeCard(sold, LVMH);
    expect(plain(text.headline)).toBe("Stop-loss touché sur LVMH : perte de 51,20 €");
    expect(plain(text.facts[2]?.text ?? "")).toContain("Perte de 51,20 € sur cette position, frais d'achat et de vente compris.");
    expect(plain(text.facts[3]?.text ?? "")).toContain("2 948,80 € reviennent dans ses liquidités.");
    // What was paid, plus the result, is what comes back.
    expect(3000 + cardNetResult(sold)).toBeCloseTo(2948.8, 6);
    for (const fact of text.facts) expect(fact.text).not.toMatch(/frais de vente\b(?! compris)/);
  });

  it("reads a card stored without its net result from the execution, or from its own amounts", () => {
    // A result saved before the cards carried `netPnlEur`: the figure must still be the net one.
    const { netPnlEur: _net, ...before } = STOPPED.outcome ?? { realizedPnlEur: 0, netPnlEur: 0, feeEur: 0, gapped: false };
    const stored = { ...STOPPED, orderIds: ["o7"], outcome: before } as unknown as DecisionCard;
    const fill: Fill = { orderId: "o7", instrumentId: "MC.PA", side: "sell", day: 5, qty: 6.2, price: 1867.27 / 6.2, fx: 1, feeEur: 1.87, cashDeltaEur: 1865.4, realizedPnlEur: -134.54, trigger: "stop" };
    // From the bot's execution, by the engine's own formula...
    expect(cardNetResult(stored, [fill])).toBeCloseTo(-138.41, 1);
    // ...and from the card alone when the execution is not at hand: the same figure.
    expect(cardNetResult(stored)).toBeCloseTo(cardNetResult(stored, [fill]), 4);
    const text = describeCard(stored, { ...LVMH, fills: [fill] });
    expect(plain(text.headline)).toBe("Stop-loss touché sur LVMH : perte de 138,41 €");
    expect(text.facts.map((fact) => fact.text).join(" ")).not.toMatch(/undefined|NaN/);
    expect(countCards([stored], [fill]).stopLosses).toBe(1);
  });

  it("reads the sign of the result: a stop that had followed the price sells with a gain", () => {
    const text = describeCard({ ...STOPPED, outcome: { realizedPnlEur: 212.3, netPnlEur: 208.1, feeEur: 2.1, gapped: false } }, LVMH);
    expect(text.title).toBe("Le stop suiveur du bot a vendu LVMH avec un gain");
    expect(plain(text.headline)).toBe("Stop-loss touché sur LVMH : gain de 208,10 €");
    expect(text.tone).toBe("gain");
    expect(plain(text.facts[2]?.text ?? "")).toBe(
      "Gain de 208,10 € sur cette position, frais d'achat et de vente compris. Le stop avait suivi la hausse du cours : en se déclenchant, il a mis ce gain à l'abri.",
    );
  });

  it("tells a sale a little above the purchase price as a loss when the fees are larger than the gain", () => {
    const text = describeCard({ ...STOPPED, outcome: { realizedPnlEur: 1.2, netPnlEur: -2.67, feeEur: 1.87, gapped: false } }, LVMH);
    expect(text.title).toBe("Le stop-loss du bot a vendu LVMH");
    expect(text.tone).toBe("loss");
    expect(plain(text.facts[2]?.text ?? "")).toBe(
      "Perte de 2,67 € sur cette position, frais d'achat et de vente compris. La vente s'est faite un peu plus cher que l'achat, mais l'écart n'a pas couvert les frais.",
    );
  });

  it("explains a sale made under the stop because the market opened lower", () => {
    const gapped: DecisionCard = {
      ...STOPPED,
      referencePrice: 289.4,
      reasons: [...STOPPED.reasons, reasonFact("gap", "open", 289.4, "unfavorable", { threshold: 301.2, against: "stop" })],
      outcome: { realizedPnlEur: -207.7, netPnlEur: -211.49, feeEur: 1.79, gapped: true },
    };
    const text = describeCard(gapped, LVMH);
    expect(plain(text.facts[0]?.text ?? "")).toBe(
      "Le marché a ouvert à 289,40 €, déjà sous son stop-loss (301,20 €). L'ordre a tout vendu à l'ouverture : 6,2 actions LVMH à 289,40 €.",
    );
    expect(text.facts[1]?.text).toContain("Il ne garantit pas son prix");
    expect(text.facts[1]?.text).toContain("trou de cotation");
    // The loss agreed in advance was the one at the level of the stop: this one is not called that.
    expect(plain(text.facts[2]?.text ?? "")).toBe(
      "Perte de 211,49 € sur cette position, frais d'achat et de vente compris. Elle est plus grande que si la vente s'était faite au niveau du stop-loss.",
    );
  });

  it("tells a stop that sold at the very price of the purchase as what it cost: the fees", () => {
    // The purchase was executed at an open already under the stop, and the stop sold it on the same bar.
    const flat: DecisionCard = {
      ...STOPPED,
      referencePrice: 289.4,
      reasons: [
        reasonFact("stop_hit", "low", 285.1, "unfavorable", { threshold: 301.2, against: "stop" }),
        reasonFact("gap", "open", 289.4, "unfavorable", { threshold: 301.2, against: "stop" }),
      ],
      outcome: { realizedPnlEur: 0, netPnlEur: -3.58, feeEur: 1.79, gapped: true },
    };
    const text = describeCard(flat, LVMH);
    expect(text.title).toBe("Le stop-loss du bot a vendu LVMH");
    expect(plain(text.headline)).toBe("Stop-loss touché sur LVMH : perte de 3,58 €");
    expect(text.tone).toBe("loss");
    expect(plain(text.facts[2]?.text ?? "")).toBe(
      "Perte de 3,58 € sur cette position, frais d'achat et de vente compris. La vente s'est faite au cours où il avait acheté : ce qu'il perd, ce sont les frais.",
    );
    // A result that displays as 0,00 € is neither a gain nor a loss, whatever its sign.
    for (const net of [0.004, -0.004, 1e-12, -1e-12]) {
      const rounded = describeCard({ ...flat, outcome: { realizedPnlEur: 3.58, netPnlEur: net, feeEur: 1.79, gapped: true } }, LVMH);
      expect(rounded.tone).toBe("sell");
      expect(plain(rounded.headline)).toBe("Stop-loss touché sur LVMH : ni gain ni perte");
      expect(plain(rounded.facts[2]?.text ?? "")).toBe("Ni gain ni perte sur cette position, frais d'achat et de vente compris. La vente a tout juste remboursé l'achat et les frais.");
    }
    expect([saleVerdict(0.006), saleVerdict(0), saleVerdict(-0.006)]).toEqual(["gain", "even", "loss"]);
  });

  it("says that a stop followed the price only of a stop that does", () => {
    // The stop of the bold bot stays where the purchase put it: a gain through it is not told as a stop that followed.
    const text = describeCard({ ...STOPPED, outcome: { realizedPnlEur: 35.4, netPnlEur: 31.2, feeEur: 2.1, gapped: false } }, { ...LVMH, profile: "aggressive" });
    expect(text.title).toBe("Le stop-loss du bot a vendu LVMH avec un gain");
    expect(text.tone).toBe("gain");
    expect(plain(text.facts[2]?.text ?? "")).toBe("Gain de 31,20 € sur cette position, frais d'achat et de vente compris. La vente a rapporté plus que l'achat n'avait coûté.");
  });

  const REACHED = card({
    kind: "outcome",
    action: "take_profit_hit",
    day: 5,
    size: { amountEur: 2259.5, qty: 6.2, weightPct: 22, riskEur: null, limitedBy: null },
    referencePrice: 364.8,
    stopLoss: null,
    takeProfit: 364.8,
    invalidation: [],
    confidence: null,
    reasons: [reasonFact("target_hit", "high", 367.15, "favorable", { threshold: 364.8, against: "take_profit" })],
    outcome: { realizedPnlEur: 259.78, netPnlEur: 255.52, feeEur: 2.26, gapped: false },
  });

  it("tells an objective that sold without a gain as what it was, not as a gain", () => {
    // Decided on a close of 322,40 € with the objective at 364,80 €. The next open jumped to 371,00 €:
    // the purchase was executed there, and the objective sold it at once, at the same price. What
    // is lost is the two fees.
    const jumped: DecisionCard = {
      ...REACHED,
      size: { ...REACHED.size, amountEur: 2297.9 },
      referencePrice: 371,
      reasons: [reasonFact("target_hit", "high", 374.2, "unfavorable", { threshold: 364.8, against: "take_profit" })],
      outcome: { realizedPnlEur: 0, netPnlEur: -4.6, feeEur: 2.3, gapped: false },
    };
    const flat = describeCard(jumped, LVMH);
    expect(flat.title).toBe("L'objectif de gain du bot a vendu LVMH à perte");
    expect(plain(flat.headline)).toBe("Objectif de gain touché sur LVMH : perte de 4,60 €");
    expect(flat.tone).toBe("loss");
    expect(flat.facts.map((fact) => plain(fact.text))).toEqual([
      "Le marché a ouvert à 371,00 €, déjà au-dessus de son objectif de gain (364,80 €). L'ordre a tout vendu à l'ouverture : 6,2 actions LVMH à 371,00 €.",
      "Un objectif de gain est un ordre de vente placé d'avance, au-dessus du cours. Ce bot le fixe dès l'achat, 2 fois plus loin que son stop-loss : il vise un gain 2 fois plus grand que la perte qu'il accepte. Quand le marché ouvre déjà au-dessus, la vente part au premier cours.",
      "Perte de 4,60 € sur cette position, frais d'achat et de vente compris. Un objectif de gain fixe un cours de vente, pas un résultat : ici, la vente s'est faite au cours où il avait acheté, et il perd les frais.",
      "2 297,90 € reviennent dans ses liquidités, et le stop-loss de cette position est annulé. Il attend 10 séances avant de racheter LVMH.",
    ]);

    // A sale that just paid for the purchase and the fees is neither a gain nor a loss.
    const even = describeCard({ ...jumped, outcome: { realizedPnlEur: 4.6, netPnlEur: 0, feeEur: 2.3, gapped: false } }, LVMH);
    expect(even.title).toBe("L'objectif de gain du bot a vendu LVMH sans gain");
    expect(plain(even.headline)).toBe("Objectif de gain touché sur LVMH : ni gain ni perte");
    expect(even.tone).toBe("sell");
    expect(plain(even.facts[2]?.text ?? "")).toBe(
      "Ni gain ni perte sur cette position, frais d'achat et de vente compris. Un objectif de gain fixe un cours de vente, pas un résultat : ici, la vente a tout juste remboursé l'achat et les frais.",
    );

    // A sale that lost money is a loss, in its title, its icon and its sentences.
    const lost = describeCard(
      { ...REACHED, reasons: [reasonFact("target_hit", "high", 367.15, "unfavorable", { threshold: 364.8, against: "take_profit" })], outcome: { realizedPnlEur: -41.2, netPnlEur: -45.5, feeEur: 2.26, gapped: false } },
      LVMH,
    );
    expect(lost.title).toBe("L'objectif de gain du bot a vendu LVMH à perte");
    expect(plain(lost.headline)).toBe("Objectif de gain touché sur LVMH : perte de 45,50 €");
    expect(lost.tone).toBe("loss");
    expect(plain(lost.facts[2]?.text ?? "")).toBe(
      "Perte de 45,50 € sur cette position, frais d'achat et de vente compris. Un objectif de gain fixe un cours de vente, pas un résultat : en euros, cette vente a rapporté moins que l'achat n'avait coûté.",
    );
    for (const text of [flat, even, lost]) {
      for (const sentence of [text.title, text.headline, ...text.facts.map((fact) => fact.text)]) expect(sentence).not.toMatch(/[Gg]ain de \d|ce gain est pris|a atteint son objectif/);
    }
  });

  it("tells an objective reached, with the ratio the profile aims for", () => {
    const text = describeCard(REACHED, LVMH);
    expect(text.title).toBe("Le bot a atteint son objectif de gain sur LVMH");
    expect(plain(text.headline)).toBe("Objectif de gain atteint sur LVMH : gain de 255,52 €");
    expect(text.tone).toBe("gain");
    expect(text.facts.map((fact) => plain(fact.text))).toEqual([
      "Dans la journée, le cours est monté jusqu'à 367,15 €. Son objectif de gain était à 364,80 € : l'ordre a tout vendu, 6,2 actions LVMH à 364,80 €.",
      "Un objectif de gain est un ordre de vente placé d'avance, au-dessus du cours. Ce bot le fixe dès l'achat, 2 fois plus loin que son stop-loss : il vise un gain 2 fois plus grand que la perte qu'il accepte.",
      "Gain de 255,52 € sur cette position, frais d'achat et de vente compris. Il n'a pas cherché à vendre au plus haut : ce gain est pris, le marché ne peut plus le reprendre.",
      "2 259,50 € reviennent dans ses liquidités, et le stop-loss de cette position est annulé. Il attend 10 séances avant de racheter LVMH.",
    ]);
  });

  it("tells a sale decided because the trend turned, at a gain or at a loss", () => {
    const sale = card({
      action: "sell",
      size: { amountEur: 1950, qty: 6.2, weightPct: 19, riskEur: null, limitedBy: null },
      referencePrice: 314.5,
      stopLoss: 301.2,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      reasons: [
        reasonFact("trend", "sma_fast", 316.2, "unfavorable", { period: 20, threshold: 317.9, against: "sma_slow", againstPeriod: 50 }),
        reasonFact("position_result", "close", 314.5, "unfavorable", { threshold: 322.9, against: "entry_price" }),
      ],
    });
    const text = describeCard(sale, LVMH);
    expect(text.title).toBe("Le bot vend LVMH");
    expect(text.tone).toBe("sell");
    expect(text.facts.map((fact) => plain(fact.text))).toEqual([
      "Il vend toute sa position : 6,2 actions LVMH, soit environ 1 950,00 € au dernier cours (314,50 €).",
      "Sa règle de sortie : dès que la moyenne mobile 20 jours (316,20 €) n'est plus au-dessus de la moyenne 50 jours (317,90 €), la tendance ne monte plus et il sort, sans attendre.",
      // What the card can know is the last price: it says that its figure is an estimate, and why.
      "Le cours (314,50 €) est sous son prix d'achat moyen (322,90 €) : il accepte une perte d'environ 2,6 % sur le cours, plutôt que d'attendre un rebond. C'est une estimation au dernier cours, frais non comptés : la vente se fera à l'ouverture suivante, à un cours qui peut être différent.",
      "La vente se fait à la prochaine ouverture du marché. D'ici là, son stop-loss (301,20 €) reste en place. Il attendra ensuite 10 séances avant de racheter LVMH.",
    ]);
    const winning = describeCard({ ...sale, stopLoss: null, reasons: [sale.reasons[0] as ReasonFact, reasonFact("position_result", "close", 340, "favorable", { threshold: 322.9, against: "entry_price" })] }, LVMH);
    expect(plain(winning.facts[2]?.text ?? "")).toBe(
      "Le cours (340,00 €) est au-dessus de son prix d'achat moyen (322,90 €) : il sortirait avec un gain d'environ 5,3 % sur le cours. C'est une estimation au dernier cours, frais non comptés : la vente se fera à l'ouverture suivante, à un cours qui peut être différent.",
    );
    expect(plain(winning.facts[3]?.text ?? "")).toBe("La vente se fait à la prochaine ouverture du marché. Il attendra ensuite 10 séances avant de racheter LVMH.");

    // A gain too small for one decimal is not written "0,0 %", and a price at the purchase price is said to be there.
    const barely = (close: number): string =>
      plain(describeCard({ ...sale, reasons: [sale.reasons[0] as ReasonFact, reasonFact("position_result", "close", close, "favorable", { threshold: 322.9, against: "entry_price" })] }, LVMH).facts[2]?.text ?? "");
    expect(barely(323.03)).toContain("un gain d'environ 0,04 % sur le cours");
    expect(barely(322.9001)).toContain("est presque à son prix d'achat moyen");
    expect(barely(322.9001)).not.toMatch(/0,0+ %/);
  });

  it("calls a sale that follows its purchase within a few days what it is: a false signal", () => {
    const bought = card({ id: "c4", day: 3, instrumentId: "AAPL" });
    const sale = card({
      id: "c6",
      day: 4,
      instrumentId: "AAPL",
      action: "sell",
      stopLoss: null,
      takeProfit: null,
      invalidation: [],
      confidence: null,
      reasons: [reasonFact("trend", "sma_fast", 316.2, "unfavorable", { period: 20, threshold: 317.9, against: "sma_slow", againstPeriod: 50 })],
    });
    const run = [card({ id: "c1", day: 1, instrumentId: "AAPL" }), card({ id: "c2", day: 2 }), bought, card({ id: "c5", day: 4 }), sale];
    // The purchase it sells is the last one of that asset before it, whatever was bought earlier or elsewhere.
    expect(daysSincePurchase(sale, run)).toBe(1);
    expect(daysSincePurchase(bought, run)).toBeNull();
    expect(daysSincePurchase(sale, [sale])).toBeNull();

    const next = describeCard(sale, { ...LVMH, heldDays: 1 });
    expect(plain(next.headline)).toBe("Vente de LVMH : faux signal, la tendance s'est retournée");
    expect(plain(next.facts[1]?.text ?? "")).toContain(
      "Il avait décidé cet achat la veille : c'est un faux signal. La tendance semblait monter, puis elle s'est retournée aussitôt. Aucune règle ne les évite tous ; la sienne est de sortir vite, pour que chacun coûte peu.",
    );
    expect(next.terms.map((entry) => entry.id)).toContain("faux-signal");
    expect(plain(describeCard(sale, { ...LVMH, heldDays: 4 }).facts[1]?.text ?? "")).toContain("Il avait décidé cet achat 4 jours plus tôt : c'est un faux signal.");
    // A position held for weeks and sold when the trend turns is the method working, not a false signal.
    for (const heldDays of [FALSE_SIGNAL_DAYS + 1, null, undefined]) {
      const text = describeCard(sale, { ...LVMH, ...(heldDays === undefined ? {} : { heldDays }) });
      expect(text.headline).not.toContain("faux signal");
      expect(text.facts[1]?.text).not.toContain("faux signal");
    }
  });

  it("never writes a figure that contradicts the comparison it illustrates", () => {
    // An RSI of 79,6 under a ceiling of 80: one decimal tells them apart, a rounded "80" would not.
    const hot = (rsi: number): DecisionCard =>
      card({
        reasons: [
          reasonFact("trend", "sma_fast", 318, "favorable", { period: 10, threshold: 305.1, against: "sma_slow", againstPeriod: 30 }),
          reasonFact("momentum", "close", 322.4, "favorable", { threshold: 318, against: "sma_fast", againstPeriod: 10 }),
          reasonFact("rsi_filter", "rsi", rsi, "favorable", { period: 14, threshold: 80, against: "parameter" }),
        ],
      });
    const bold: CardContext = { ...LVMH, profile: "aggressive" };
    expect(plain(describeCard(hot(79.6), bold).facts[1]?.text ?? "")).toContain("le RSI (79,6) reste sous 80 :");
    expect(plain(describeCard(hot(79.96), bold).facts[1]?.text ?? "")).toContain("le RSI (79,96) reste sous 80 :");
    expect(plain(cardFigures(hot(79.6), bold)[2]?.text ?? "")).toContain("RSI 14 jours à 79,6, sous le plafond de 80 que se fixe le bot.");
    // Far from its ceiling, the RSI keeps its round figure.
    expect(plain(describeCard(hot(63.4), bold).facts[1]?.text ?? "")).toContain("le RSI (63) reste sous 80 :");

    // Two averages closer than a cent: every price of the card takes the decimals that separate them.
    const close = card({
      reasons: [
        reasonFact("trend", "sma_fast", 100.004, "favorable", { period: 20, threshold: 100.001, against: "sma_slow", againstPeriod: 50 }),
        reasonFact("momentum", "close", 101.2, "favorable", { threshold: 100.004, against: "sma_fast", againstPeriod: 20 }),
      ],
    });
    expect(plain(describeCard(close, LVMH).facts[1]?.text ?? "")).toContain("la moyenne mobile 20 jours (100,004 €) est au-dessus de la moyenne 50 jours (100,001 €)");
    // A stop touched exactly at its level is not said to be "under" it.
    const touched = cardFigures({ ...STOPPED, reasons: [reasonFact("stop_hit", "low", 301.2, "unfavorable", { threshold: 301.2, against: "stop" })] }, LVMH);
    expect(plain(touched[0]?.text ?? "")).toBe("Plus bas du jour : 301,20 €, au niveau du stop-loss placé à 301,20 €.");
  });

  it("explains each term in the first card a player meets, and lists the terms of every card", () => {
    const plainCard = describeCard(card({}), LVMH);
    const first = describeCard(card({}), { ...LVMH, introduce: true });
    const texts = first.facts.map((fact) => plain(fact.text));
    expect(texts[0]).toContain("frais compris");
    expect(texts[0]).toContain("Les frais sont la commission prélevée sur chaque achat et sur chaque vente.");
    expect(texts[1]).toContain("Une moyenne mobile est la moyenne des cours des derniers jours");
    expect(texts[1]).toContain("Le RSI est un indicateur de 0 à 100");
    expect(texts[2]).toContain("Un stop-loss est un ordre de vente placé d'avance sous le cours");
    expect(texts[3]).toContain("Un objectif de gain est un ordre de vente placé d'avance au-dessus du cours");
    // The same facts, in the same order: only the explanations are added.
    expect(first.facts.map((fact) => fact.label)).toEqual(plainCard.facts.map((fact) => fact.label));
    first.facts.forEach((fact, index) => expect(fact.text.startsWith((plainCard.facts[index]?.text ?? "x").slice(0, 60))).toBe(true));
    expect(plainCard.facts.map((fact) => fact.text).join(" ")).not.toContain("Les frais sont");

    // Every card names the entries of the lexicon it uses: they are explained one click from where they are read.
    expect(plainCard.terms.map((entry) => entry.id)).toEqual(["frais", "moyenne-mobile", "rsi", "atr", "stop-loss", "objectif-de-gain", "risque-par-ordre"]);
    expect(describeCard(MOVED, LVMH).terms.map((entry) => entry.id)).toEqual(["position", "atr", "stop-loss", "stop-suiveur", "objectif-de-gain"]);
    expect(describeCard(STOPPED, LVMH).terms.map((entry) => entry.id)).toEqual(["frais", "position", "liquidites", "stop-loss"]);
  });

  it("has one line for every rule the engine can attach to a card, and for the strength of a purchase", () => {
    const facts: Record<ReasonRule, ReasonFact> = {
      trend: reasonFact("trend", "sma_fast", 318, "favorable", { period: 20, threshold: 305.1, against: "sma_slow", againstPeriod: 50 }),
      momentum: reasonFact("momentum", "close", 322.4, "favorable", { threshold: 318, against: "sma_fast", againstPeriod: 20 }),
      rsi_filter: reasonFact("rsi_filter", "rsi", 58.3, "favorable", { period: 14, threshold: 65, against: "parameter" }),
      trend_strength: reasonFact("trend_strength", "ma_gap_atr", 1.52, "neutral"),
      volatility: reasonFact("volatility", "atr", 8.48, "neutral", { period: 14 }),
      position_result: reasonFact("position_result", "close", 338.7, "favorable", { threshold: 322.9, against: "entry_price" }),
      trailing_stop: reasonFact("trailing_stop", "stop", 317.5, "favorable", { threshold: 301.2, against: "stop" }),
      stop_hit: reasonFact("stop_hit", "low", 298.05, "unfavorable", { threshold: 301.2, against: "stop" }),
      gap: reasonFact("gap", "open", 289.4, "unfavorable", { threshold: 301.2, against: "stop" }),
      target_hit: reasonFact("target_hit", "high", 367.15, "favorable", { threshold: 364.8, against: "take_profit" }),
    };
    const figures = cardFigures(card({ reasons: Object.values(facts) }), LVMH);
    expect(figures.map((figure) => figure.rule)).toEqual([...Object.keys(facts), "confidence"]);
    expect(figures.map((figure) => plain(figure.text))).toEqual([
      "Tendance : moyenne mobile 20 jours à 318,00 €, au-dessus de la moyenne 50 jours (305,10 €). Elle monte.",
      "Élan : cours à 322,40 €, au-dessus de sa moyenne mobile 20 jours (318,00 €).",
      "Surchauffe : RSI 14 jours à 58, sous le plafond de 65 que se fixe le bot. Le cours n'a pas monté trop vite.",
      "Force de la tendance : les deux moyennes sont écartées de 1,5 fois l'ATR. Plus l'écart est grand, plus la tendance est installée.",
      "Agitation : ATR 14 jours à 8,48 €. C'est l'amplitude d'une journée ordinaire ; le stop-loss est placé à 2,5 fois cette distance.",
      "Position : cours à 338,70 €, au-dessus de son prix d'achat moyen de 322,90 € (+4,9 %).",
      "Stop-loss : remonté de 301,20 € à 317,50 €.",
      "Plus bas du jour : 298,05 €, sous le stop-loss placé à 301,20 €.",
      "Ouverture du jour : 289,40 €, déjà sous le stop-loss placé à 301,20 €. C'est un trou de cotation.",
      "Plus haut du jour : 367,15 €, au-dessus de l'objectif de gain placé à 364,80 €.",
      "Force du signal : 72 sur 100. Elle dit à quel point ses règles sont d'accord ; elle ne change pas la taille de l'achat.",
    ]);
    // The unfavourable readings have their own words.
    const down = cardFigures(
      card({
        confidence: null,
        reasons: [
          reasonFact("trend", "sma_fast", 316.2, "unfavorable", { period: 20, threshold: 317.9, against: "sma_slow", againstPeriod: 50 }),
          reasonFact("position_result", "close", 314.5, "unfavorable", { threshold: 322.9, against: "entry_price" }),
        ],
      }),
      LVMH,
    );
    expect(down.map((figure) => plain(figure.text))).toEqual([
      "Tendance : moyenne mobile 20 jours à 316,20 €, plus au-dessus de la moyenne 50 jours (317,90 €). Elle ne monte plus.",
      "Position : cours à 314,50 €, sous son prix d'achat moyen de 322,90 € (−2,6 %).",
    ]);
  });
});

describe("every card the engine really produces", () => {
  const ACTIONS: readonly CardAction[] = ["buy", "sell", "move_stop", "stop_loss_hit", "take_profit_hit"];
  const seen = new Set<CardAction>();
  const limits = new Set<SizeLimit>();
  const invalidations = new Set<Invalidation["code"]>();

  it("is told in at most four complete facts, for the three bots on the sample periods", () => {
    for (const demo of SAMPLE_DEMOS) {
      const scenario = sampleScenario({ id: demo.id, instrumentIds: demo.instruments.map((instrument) => instrument.id), start: demo.start, end: demo.end, stakeEur: 10_000 });
      for (const profile of BOT_PROFILE_IDS) {
        const run = runBot(scenario, profile);
        expect(run.cards.length).toBeGreaterThan(0);
        for (const produced of run.cards) {
          seen.add(produced.action);
          if (produced.size.limitedBy !== null) limits.add(produced.size.limitedBy);
          for (const invalidation of produced.invalidation) invalidations.add(invalidation.code);
          const context: CardContext = {
            instrument: scenario.instruments.find((instrument) => instrument.id === produced.instrumentId),
            profile,
            startIndex: scenario.startIndex,
            days: scenario.days,
          };
          const text = describeCard(produced, context);
          expect(text.facts.length).toBeGreaterThanOrEqual(3);
          expect(text.facts.length).toBeLessThanOrEqual(4);
          const everything = [text.title, text.headline, text.when, ...text.facts.flatMap((fact) => [fact.label, fact.text]), ...text.figures.map((figure) => figure.text)];
          for (const sentence of everything) {
            expect(sentence.length).toBeGreaterThan(5);
            expect(sentence).not.toMatch(/undefined|NaN|null|Infinity|\[object/);
          }
          // One line per indicator value, plus the strength of a purchase.
          expect(text.figures).toHaveLength(produced.reasons.length + (produced.confidence !== null ? 1 : 0));
          // A figure shown beside the level it is compared with never contradicts the comparison:
          // "(80) reste sous 80", or two equal prices on either side of "au-dessus de".
          for (const sentence of everything) {
            expect(sentence).not.toMatch(/\((\d+(?:,\d+)?)\) reste sous \1\b/);
            expect(plain(sentence)).not.toMatch(/\(([\d ]+,\d+ [€$])\) est (?:au-dessus de|sous) [^()]*\(\1\)/);
          }
          // The terms of the trade a card uses are all in the lexicon, and listed with the card.
          expect(text.terms.length).toBeGreaterThan(0);
          // A sale made by a stop-loss or an objective is told by what it brought once every fee is
          // counted, whatever the order is called: the same reading as the engine's own verdict.
          if (produced.outcome !== null) {
            const verdict = saleVerdict(produced.outcome.netPnlEur);
            expect(cardNetResult(produced, run.state.account.fills)).toBe(produced.outcome.netPnlEur);
            expect(text.tone).toBe(({ gain: "gain", loss: "loss", even: "sell" } as const)[verdict]);
            if (verdict !== "gain") expect(`${text.title} ${text.headline} ${text.facts[2]?.text}`).not.toMatch(/avec un gain|[Gg]ain de \d|a atteint son objectif/);
            if (verdict !== "loss") expect(`${text.headline} ${text.facts[2]?.text}`).not.toMatch(/[Pp]erte de \d/);
            // The fact that tells the fill carries the engine's reading of the same figure (the engine
            // reads the exact sign, the card the amount as displayed: they only differ under half a cent).
            const told = produced.reasons.find((reason) => reason.rule === "stop_hit" || reason.rule === "target_hit");
            if (told && Math.abs(produced.outcome.netPnlEur) >= 0.005) {
              expect(told.verdict).toBe(({ gain: "favorable", loss: "unfavorable", even: "neutral" } as const)[verdict]);
            }
            // A card stored without its net result is read from the execution, or from its own amounts: the same figure.
            const { netPnlEur: _net, ...before } = produced.outcome;
            const stored = { ...produced, outcome: before } as unknown as DecisionCard;
            expect(cardNetResult(stored, run.state.account.fills)).toBeCloseTo(produced.outcome.netPnlEur, 6);
            expect(cardNetResult(stored)).toBeCloseTo(produced.outcome.netPnlEur, 6);
            // The sums add up: what the purchase cost, plus the result, is the cash that comes back.
            const bought = run.state.account.fills.findLast((fill) => fill.side === "buy" && fill.instrumentId === produced.instrumentId && fill.day <= produced.day);
            if (bought && Math.abs(bought.qty - produced.size.qty) < 1e-9) {
              expect(-bought.cashDeltaEur + produced.outcome.netPnlEur).toBeCloseTo(produced.size.amountEur, 6);
            }
          }
          // The execution of an order the card placed is found by the card.
          const fill = cardFill(produced, run.state.account.fills);
          if (produced.kind === "outcome") expect(fill?.day).toBe(produced.day);
          if (produced.action === "move_stop") expect(fill).toBeUndefined();
        }
      }
    }
  });

  it("met every kind of card on those periods", () => {
    expect([...seen].sort()).toEqual([...ACTIONS].sort());
    expect([...invalidations].sort()).toEqual(["price_below_stop", "trend_reversal"]);
    expect(limits.size).toBeGreaterThan(0);
  });
});

describe("what the cards add up to", () => {
  it("counts a run by what happened, a stop hit with a gain apart from one hit at a loss", () => {
    const cards = [card({}), card({}), MOVED, STOPPED, { ...STOPPED, outcome: { realizedPnlEur: 80, netPnlEur: 76, feeEur: 2, gapped: false } }, card({ action: "sell" })];
    const counts = countCards(cards);
    expect(counts).toEqual({ buys: 2, trendSells: 1, stopMoves: 1, stopLosses: 1, stopGains: 1, stopEvens: 0, targets: 0, targetsWithoutGain: 0 });
    expect(countsSentence(counts)).toBe(
      "2 achats, 1 stop-loss remonté, 1 stop-loss touché à perte, 1 vente par un stop suiveur, avec un gain, 1 vente sur retournement de tendance",
    );
    expect(countsSentence(countCards([]))).toBe("aucune décision");
  });

  it("counts a sale by what it brought, every fee counted: an objective without a gain is not one reached", () => {
    // The result before fees says nothing of the count: only the net one does.
    const target = (netPnlEur: number): DecisionCard => card({ kind: "outcome", action: "take_profit_hit", outcome: { realizedPnlEur: netPnlEur + 4, netPnlEur, feeEur: 2, gapped: false } });
    const stop = (netPnlEur: number): DecisionCard => ({ ...STOPPED, outcome: { realizedPnlEur: netPnlEur + 4, netPnlEur, feeEur: 2, gapped: true } });
    const counts = countCards([target(120), target(0), target(-15), stop(0), stop(0.004), stop(-90)]);
    expect(counts).toEqual({ buys: 0, trendSells: 0, stopMoves: 0, stopLosses: 1, stopGains: 0, stopEvens: 2, targets: 1, targetsWithoutGain: 2 });
    expect(countsSentence(counts)).toBe("1 stop-loss touché à perte, 2 stop-loss touchés sans gain ni perte, 1 objectif de gain atteint, 2 objectifs de gain touchés sans gain");
    expect(countsSentence(countCards([target(0), stop(0)]))).toBe("1 stop-loss touché sans gain ni perte, 1 objectif de gain touché sans gain");
  });

  it("states the rules of each profile from its own numbers", () => {
    expect(profileRules("prudent").map(plain)).toEqual([
      "Il achète quand la moyenne mobile 20 jours est au-dessus de la moyenne 50 jours, et vend quand elle repasse dessous.",
      "Il risque 1 % de son portefeuille par ordre, et ne met pas plus de 20 % sur un seul actif au moment de l'achat.",
      "Quand il achète, il garde 30 % de son portefeuille en liquidités ; ensuite, cette part bouge avec les cours.",
      "Son stop-loss suit le cours quand il monte, à 2,5 fois l'ATR.",
      "Il fixe un objectif de gain dès l'achat, 2 fois plus loin que son stop-loss.",
    ]);
    expect(profileRules("aggressive").map(plain).slice(3)).toEqual([
      "Son stop-loss reste là où il l'a placé à l'achat, à 3,5 fois l'ATR sous le cours.",
      "Il ne fixe pas d'objectif de gain : il laisse courir une position tant que la tendance monte.",
    ]);
  });

  it("explains every term the cards use", () => {
    const terms = LEXICON.map((entry) => entry.term);
    for (const term of ["Frais", "Position", "Liquidités", "Moyenne mobile", "RSI", "ATR", "Stop-loss", "Stop suiveur", "Objectif de gain", "Risque par ordre", "Faux signal", "Trou de cotation"]) {
      expect(terms).toContain(term);
    }
    expect(new Set(LEXICON.map((entry) => entry.id)).size).toBe(LEXICON.length);
    // Each entry is recognised in a sentence by its own name.
    for (const entry of LEXICON.filter((candidate) => candidate.id !== "risque-par-ordre")) expect(entry.pattern.test(`Un mot : ${entry.term}.`)).toBe(true);
  });
});
