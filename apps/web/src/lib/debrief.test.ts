import { describe, expect, it } from "vitest";
import { runBuyAndHold } from "@portfolio-game/engine";
import type { Fill, Order } from "@portfolio-game/engine";
import type { SessionResultResponse, SessionView } from "@portfolio-game/protocol";
import { FakeBackend, SAMPLE_GAME_IDS } from "../dev/fakeBackend.ts";
import { SAMPLE_DEMOS, sampleScenario } from "../dev/sampleMarket.ts";
import { bylineText, comparisonRows, comparisonSentence, demoBenchmark, formatDrawdown, gameDayLabel, orderOutcome, orderSaleResult, verdictTitle } from "./debrief.ts";
import type { ComparisonRow, OrdersContext } from "./debrief.ts";
import { againstProfile, pathsFor } from "./env.tsx";

/** Amounts are written with non-breaking spaces (thousands, unit, quotation marks): compare with ordinary ones. */
function plain(text: string): string {
  return text.replace(/[  ]/g, " ");
}

function row(id: ComparisonRow["id"], returnPct: number, maxDrawdownPct: number): ComparisonRow {
  return { id, name: id, finalEur: 10_000 * (1 + returnPct / 100), returnPct, maxDrawdownPct, values: [10_000, 10_000 * (1 + returnPct / 100)] };
}

async function resultOf(sessionId: string): Promise<SessionResultResponse> {
  return new FakeBackend("joueur", 0).api.getResult(sessionId);
}

describe("the verdict of a finished game", () => {
  it("names the winner when there was a bot, to the cent", async () => {
    const won = await resultOf(SAMPLE_GAME_IDS.finished);
    const botEur = won.opponent?.equityByDay.at(-1) ?? 0;
    expect(won.summary.equityEur).toBeGreaterThan(botEur);
    expect(verdictTitle(won)).toMatch(/^Tu as battu le bot Prudent de /);
    expect(verdictTitle(await resultOf(SAMPLE_GAME_IDS.finishedQuick))).toMatch(/^Le bot Équilibré t'a battu de /);
  });

  it("says gain or loss for a game played alone, and nothing but the refund for a void game", async () => {
    const alone = await resultOf(SAMPLE_GAME_IDS.finishedAlone);
    expect(alone.opponent).toBeNull();
    expect(verdictTitle(alone)).toMatch(alone.summary.equityEur >= alone.summary.stakeEur ? /^Tu as gagné / : /^Tu as perdu /);
    expect(verdictTitle({ ...alone, summary: { ...alone.summary, equityEur: alone.summary.stakeEur + 0.004 } })).toBe("Tu retrouves exactement ta mise");

    const voided = await resultOf(SAMPLE_GAME_IDS.voided);
    expect(voided).toMatchObject({ voided: true, benchmark: null, opponent: null, fills: [] });
    expect(voided.payoutEur).toBe(voided.summary.stakeEur);
    expect(verdictTitle(voided)).toBe("Partie annulée : ta mise t'est rendue");
  });
});

describe("the player against the bot and against holding the assets", () => {
  it("lists the player, then the bot, then buy-and-hold, with the figures of the result", async () => {
    const result = await resultOf(SAMPLE_GAME_IDS.finished);
    const rows = comparisonRows(result);
    expect(rows.map((item) => item.id)).toEqual(["player", "bot", "hold"]);
    expect(rows.map((item) => item.name)).toEqual(["Toi", "Bot Prudent", "Acheter et garder"]);
    expect(rows[0]).toMatchObject({ finalEur: result.summary.equityEur, returnPct: result.metrics.totalReturnPct, maxDrawdownPct: result.metrics.maxDrawdownPct });
    expect(rows[1]?.finalEur).toBe(result.opponent?.equityByDay.at(-1));
    expect(rows[2]?.returnPct).toBe(result.benchmark?.totalReturnPct);
    // Every line of the chart has one value per day of the result.
    for (const item of rows) expect(item.values).toHaveLength(result.equityByDay.length);
  });

  it("leaves out what the game does not have: no bot when played alone, nothing but the player for a void game", async () => {
    expect(comparisonRows(await resultOf(SAMPLE_GAME_IDS.finishedAlone)).map((item) => item.id)).toEqual(["player", "hold"]);
    expect(comparisonRows(await resultOf(SAMPLE_GAME_IDS.voided)).map((item) => item.id)).toEqual(["player"]);
  });

  it("stops everything on the day a game was left", async () => {
    const early = await resultOf(SAMPLE_GAME_IDS.finishedEarly);
    expect(early.summary.daysPlayed).toBeLessThan(early.summary.totalDays);
    expect(early.opponent?.profile).toBe("aggressive");
    for (const item of comparisonRows(early)) expect(item.values).toHaveLength(early.summary.daysPlayed + 1);
  });

  it("compares on return, then on risk, then says what the two mean", () => {
    const you = row("player", 15.3, 23.6);
    expect(plain(comparisonSentence(you, row("bot", 11, 1.8), "prudent"))).toBe(
      "Face au bot Prudent, tu fais mieux (+15,3 % contre +11,0 %), avec une baisse plus forte en chemin (−23,6 % contre −1,8 %) : plus de gain, au prix de plus de risque.",
    );
    expect(plain(comparisonSentence(you, row("hold", 23.9, 32.5), "prudent"))).toBe(
      "Face à « acheter et garder », tu fais moins bien (+15,3 % contre +23,9 %), avec une baisse plus faible en chemin (−23,6 % contre −32,5 %) : moins de gain, mais un parcours plus calme.",
    );
    expect(comparisonSentence(you, row("bot", 20, 10), "balanced")).toContain("moins de gain, pour plus de risque");
    expect(comparisonSentence(you, row("bot", 10, 30), "balanced")).toContain("plus de gain, pour moins de risque");
  });

  it("calls a tie a tie once the figures are rounded the way they are shown", () => {
    const you = row("player", 4.24, 3.04);
    expect(plain(comparisonSentence(you, row("bot", 4.16, 2.96), "aggressive"))).toBe(
      "Face au bot Agressif, tu fais jeu égal (+4,2 %), avec la même baisse en chemin (−3,0 %) : le même parcours.",
    );
    expect(comparisonSentence(you, row("bot", 4.2, 9), "aggressive")).toContain("le même résultat, avec moins de risque");
  });

  it("draws no conclusion from a difference under half a point", () => {
    // −6,4 % against −6,3 % of fall is not "more risk": the two are about the same, and only the gain is told.
    const you = row("player", 42.5, 6.4);
    expect(plain(comparisonSentence(you, row("bot", 8.7, 6.3), "balanced"))).toBe(
      "Face au bot Équilibré, tu fais mieux (+42,5 % contre +8,7 %), avec à peu près la même baisse en chemin (−6,4 % contre −6,3 %) : plus de gain, pour un risque comparable.",
    );
    // The same for two results that close: no "mieux", no "moins bien".
    expect(plain(comparisonSentence(row("player", 4.1, 12), row("hold", 4.4, 30), null))).toBe(
      "Face à « acheter et garder », tu fais à peu près le même résultat (+4,1 % contre +4,4 %), avec une baisse plus faible en chemin (−12,0 % contre −30,0 %) : un résultat comparable, avec moins de risque.",
    );
    expect(comparisonSentence(row("player", 4.1, 6.4), row("bot", 4.4, 6.3), "prudent")).toContain("deux parcours très proches");
    // Half a point is a difference: it is told as one.
    expect(comparisonSentence(row("player", 4.9, 6.4), row("bot", 4.4, 6.9), "prudent")).toContain("plus de gain, pour moins de risque");
  });

  it("judges the bot of a demonstration against holding the same assets over the same days", async () => {
    const backend = new FakeBackend("joueur", 0);
    const demo = SAMPLE_DEMOS[0];
    if (!demo) throw new Error("no demo");
    const { sessionId } = await backend.api.createSession({ kind: "demo", demoId: demo.id, profile: "balanced" });
    const socket = backend.socketFactory(sessionId);
    const ask = (message: object): SessionView | null => {
      const answer = backend.receive(socket as never, JSON.stringify(message));
      return answer && answer.t === "snapshot" ? answer.view : null;
    };
    const start = ask({ t: "hello", sessionId });
    if (!start) throw new Error("no snapshot");
    // Before the first day there is nothing to compare.
    expect(demoBenchmark(start)).toBeNull();
    // The demonstration is watched for a while, then ended: the yardstick stops on the same day.
    for (let step = 0; step < 6; step++) backend.receive(socket as never, JSON.stringify({ t: "advance", cmdId: `advance-${step}`, days: 5 }));
    backend.receive(socket as never, JSON.stringify({ t: "finish", cmdId: "finish-0001" }));
    const end = ask({ t: "hello", sessionId });
    if (!end) throw new Error("no snapshot");
    expect(end.status).toBe("finished");
    const hold = demoBenchmark(end);
    const scenario = sampleScenario({ id: sessionId, instrumentIds: demo.instruments.map((instrument) => instrument.id), start: demo.start, end: demo.end, stakeEur: end.stakeEur });
    const expected = runBuyAndHold(scenario, end.day).equityByDay;
    expect(hold?.finalEur).toBeCloseTo(expected.at(-1) ?? 0, 6);
    expect(hold?.returnPct).toBeCloseTo(((expected.at(-1) ?? 0) / end.stakeEur - 1) * 100, 6);
    // The sentence of the summary speaks of the bot, not of the player.
    const botRow = row("bot", 11.9, 3.2);
    expect(plain(comparisonSentence(botRow, row("hold", 14.2, 9.8), null, "bot"))).toBe(
      "Face à « acheter et garder », il fait moins bien (+11,9 % contre +14,2 %), avec une baisse plus faible en chemin (−3,2 % contre −9,8 %) : moins de gain, mais un parcours plus calme.",
    );
  });

  it("writes a fall with its sign, and no fall as zero", () => {
    expect(formatDrawdown(12.44)).toBe("−12,4 %");
    expect(formatDrawdown(0.02)).toBe("0,0 %");
  });
});

describe("who wrote the analysis", () => {
  const ai = { state: "done" as const, provider: "anthropic" as const, model: "claude-opus-5-5", failure: null, message: null };

  it("says the rules or the AI, with the model when it is known", () => {
    expect(bylineText({ source: "rules", ai: { ...ai, state: "off", provider: null, model: null } })).toBe("Analyse rédigée par les règles du jeu, à partir des chiffres de ta partie.");
    expect(bylineText({ source: "ai", ai })).toBe("Analyse rédigée par une IA (claude-opus-5-5), à partir des chiffres de ta partie.");
    expect(bylineText({ source: "ai", ai: { ...ai, model: null } })).toBe("Analyse rédigée par une IA, à partir des chiffres de ta partie.");
    // While the AI is writing, or after it failed, the text on screen is still the rules'.
    expect(bylineText({ source: "rules", ai: { ...ai, state: "pending" } })).toContain("les règles du jeu");
  });
});

describe("what became of an order", () => {
  const context: OrdersContext = {
    instruments: [
      { id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" },
      { id: "BTCUSDT", name: "Bitcoin", assetClass: "crypto", quoteCcy: "USD" },
    ],
    days: ["2020-01-30", "2020-01-31", "2020-02-03", "2020-02-04"],
    startIndex: 1,
  };
  const order = (overrides: Partial<Order>): Order => ({ id: "o1", instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 2000, createdDay: 1, status: "filled", ...overrides });
  const fill = (overrides: Partial<Fill>): Fill => ({
    orderId: "o1",
    instrumentId: "MC.PA",
    side: "buy",
    day: 2,
    qty: 6.2,
    price: 322.4,
    fx: 1,
    feeEur: 2,
    cashDeltaEur: -2000.88,
    trigger: "market",
    ...overrides,
  });

  it("tells an execution: when, how much, at what price, what was paid or received", () => {
    const bought = orderOutcome(order({}), [fill({})], context);
    expect(bought.kind).toBe("executed");
    expect(plain(bought.text)).toBe("Exécuté le jour 2 (3 févr.) : 6,2 actions à 322,40 €, payé 2 000,88 € frais compris.");
    expect(orderSaleResult(bought)).toBeNull();

    const sale = fill({ orderId: "o2", side: "sell", day: 3, price: 340, cashDeltaEur: 2105.89, feeEur: 2.11, realizedPnlEur: 109.12, trigger: "stop" });
    const sold = orderOutcome(order({ id: "o2", side: "sell", type: "stop", qty: 6.2, stopPrice: 340 }), [fill({}), sale], context);
    expect(plain(sold.text)).toBe("Exécuté le jour 3 (4 févr.) : 6,2 actions à 340,00 €, reçu 2 105,89 € frais déduits.");
    // Received minus paid, fees included on both sides: a little under the gain before fees.
    expect(orderSaleResult(sold)).toBeCloseTo(109.12 - 2.11 - 2, 1);
  });

  it("tells a cancellation with its reason, and an order that never left the list", () => {
    expect(orderOutcome(order({ status: "cancelled", cancelReason: "oco" }), [], context)).toEqual({
      kind: "cancelled",
      text: "Annulé, car l'autre protection de cette position s'est exécutée.",
    });
    expect(orderOutcome(order({ status: "cancelled", cancelReason: "session_finished" }), [], context).text).toBe("Annulé à la fin de la partie.");
    expect(orderOutcome(order({ status: "cancelled" }), [], context).text).toBe("Annulé.");
    expect(orderOutcome(order({ status: "open" }), [], context)).toEqual({ kind: "open", text: "Encore en attente quand la partie s'est terminée." });
  });

  it("names a day of the game, and the days before it", () => {
    expect(gameDayLabel(context, 2)).toBe("jour 2 (3 févr.)");
    expect(gameDayLabel(context, 0)).toBe("avant le premier jour (30 janv.)");
    expect(gameDayLabel({ days: [], startIndex: 1 }, 5)).toBe("jour 5");
  });

  it("gives every order of a real result an outcome", async () => {
    for (const sessionId of [SAMPLE_GAME_IDS.finished, SAMPLE_GAME_IDS.finishedEarly]) {
      const result = await resultOf(sessionId);
      expect(result.orders.length).toBeGreaterThan(0);
      const executed = result.orders.filter((item) => orderOutcome(item, result.fills, result).kind === "executed");
      expect(executed).toHaveLength(result.fills.length);
      for (const item of result.orders) expect(orderOutcome(item, result.fills, result).text).not.toMatch(/undefined|NaN/);
    }
  });
});

describe("the way from a demonstration to a game", () => {
  it("proposes the bot just watched as the opponent", () => {
    const paths = pathsFor("/dev");
    expect(paths.demos()).toBe("/dev/demonstration");
    expect(paths.playAgainst("balanced")).toBe("/dev/jouer?contre=equilibre");
    expect(againstProfile("equilibre")).toBe("balanced");
    expect(againstProfile("prudent")).toBe("prudent");
    expect(againstProfile("agressif")).toBe("aggressive");
    expect(againstProfile("aucun")).toBeNull();
    expect(againstProfile(null)).toBeNull();
  });
});
