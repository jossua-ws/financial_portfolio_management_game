/**
 * The analysis written by rules: what most players will ever read at the end of a game. Whole games
 * are played over the real layers, on the made-up market, and the text is read as a player would.
 */
import type { DecisionCard, Finding, FindingCode } from "@portfolio-game/engine";
import { FINDING_EVIDENCE_KEYS, FINDING_POLARITY } from "@portfolio-game/engine";
import { DebriefContent } from "@portfolio-game/protocol";
import type { DebriefResponse, SessionResultResponse } from "@portfolio-game/protocol";
import { afterEach, describe, expect, it } from "vitest";
import type { TestApp } from "../testing/harness.ts";
import { BOT_MARKET, cleanup, cmdId, startApp } from "../testing/harness.ts";
import { closeOn, playByTheBook, playWithMistakes, scriptedGame, startScripted } from "../testing/scripted.ts";
import { DEBRIEF_LIMITS, writeRulesDebrief } from "./rules.ts";

afterEach(cleanup);

/** A text with the no-break spaces of French typography (before "€" and "%", between thousands) typed as plain ones. */
function plain(value: string): string {
  return value.replace(/[  ]/g, " ");
}

/** Every sentence of an analysis, in one text, with plain spaces. */
function allText(content: DebriefContent): string {
  return plain(
    [
      content.headline,
      content.summary,
      content.comparison,
      ...content.strengths.flatMap((point) => [point.title, point.detail]),
      ...content.mistakes.flatMap((point) => [point.title, point.detail, point.lesson]),
      ...content.botLessons.flatMap((point) => [point.title, point.detail]),
      ...content.nextSteps,
    ].join("\n"),
  );
}

/** What no sentence shown to a player may contain: a value that was not formatted, a code, a raw date. */
function expectReadable(content: DebriefContent): void {
  const text = allText(content);
  for (const flaw of ["undefined", "NaN", "null", "Infinity", "[object", "${", "  ", " ,", " ."]) expect(text).not.toContain(flaw);
  // No date as the machine writes it, no number as JavaScript prints it, no code of a finding or of an asset.
  expect(text).not.toMatch(/\d{4}-\d{2}-\d{2}/);
  expect(text).not.toMatch(/\d\.\d/);
  expect(text).not.toMatch(/[a-z]+_[a-z]+/);
  expect(text).not.toMatch(/BTCUSDT|MC\.PA|AAPL/);
  // Addressed to the player, never formally.
  expect(text).not.toMatch(/\b(votre|vos)\b/i);
  // The typography of the interface: a minus sign in front of a negative figure, never the hyphen of the keyboard.
  expect(text).not.toMatch(/(^|[^\p{L}\p{N}])-\d/mu);
  // One name for the benchmark, the interface's.
  expect(text).not.toMatch(/acheter et conserver/i);
  // An advice can be followed with what the game shows: its screen has no RSI, no moving average, no ATR.
  for (const advice of [...content.nextSteps, ...content.mistakes.map((point) => point.lesson)]) expect(advice).not.toMatch(/\bRSI\b|moyennes? mobiles?|\bATR\b/i);
  expect(DebriefContent.safeParse(content).success).toBe(true);
}

async function playAndRead(play: (test: TestApp) => ReturnType<typeof playByTheBook>): Promise<{ result: SessionResultResponse; debrief: DebriefResponse }> {
  const test = await startApp({ scenario: BOT_MARKET });
  const game = await play(test);
  return { result: await game.result(), debrief: await game.debrief() };
}

describe("a game lost against the bot, with the classic mistakes", () => {
  it("says who won, what it cost, which mistakes were made, and what the bot did instead", async () => {
    const { result, debrief } = await playAndRead((test) => playWithMistakes(test, "balanced"));
    const { content } = debrief;
    const codes = result.findings.map((finding) => finding.code);

    expect(debrief).toMatchObject({ source: "rules", ai: { state: "off", provider: null, model: null, failure: null, message: null } });
    expectReadable(content);
    // The game really went wrong, and the bot did better.
    expect(result.metrics.totalReturnPct).toBeLessThan(-10);
    expect(result.opponent?.metrics.totalReturnPct ?? 0).toBeGreaterThan(result.metrics.totalReturnPct);
    expect(codes).toContain("no_stop_loss");

    expect(plain(content.headline)).toMatch(/^Le bot Équilibré fait mieux que toi : [+−]?[\d,]+ % pour lui, −[\d,]+ % pour toi\.$/);
    expect(content.summary).toContain("Apple, LVMH et Bitcoin");
    expect(plain(content.summary)).toContain("Du 1 mars 2021 au 31 mai 2021, tu as joué 92 jours");
    expect(plain(content.summary)).toContain("avec une mise de 10 000 €");
    expect(plain(content.summary)).toMatch(/une perte de [\d ]+ € \(−[\d,]+ %\), frais compris/);
    // Every sale is told with its fees, to the cent, as the list of orders shows it.
    expect(plain(content.summary)).toMatch(/de tes 5 ventes .* frais compris\. .*\([+−][\d ]+,\d\d €\)/);
    expect(content.comparison).toContain("Le bot Équilibré a joué les mêmes jours que toi");
    expect(content.comparison).toContain("« acheter et garder »");
    expect(plain(content.comparison)).toMatch(/Il te devance de [\d,]+ points, soit [\d ]+ €\./);

    // One point per negative finding, each with its lesson, each naming an asset and a figure.
    const negatives = result.findings.filter((finding) => finding.polarity === "negative");
    expect(content.mistakes).toHaveLength(negatives.length);
    expect(content.mistakes.length).toBeGreaterThanOrEqual(2);
    for (const mistake of content.mistakes) {
      expect(mistake.lesson.length).toBeGreaterThan(40);
      expect(mistake.detail).toMatch(/\d/);
    }
    expect(content.mistakes.map((mistake) => mistake.title).join(" ")).toContain("stop-loss");
    // The first time the word appears, it is explained.
    expect(allText(content)).toContain("un ordre qui vend tout seul");

    // What the bot did differently: its stop-losses first, since the player had none.
    expect(content.botLessons.length).toBeGreaterThanOrEqual(2);
    expect(content.botLessons[0]?.title).toBe("Il protège chaque achat par un stop-loss");
    expect(content.botLessons[0]?.detail).toMatch(/Chacun de ses \d+ achats/);
    expect(content.nextSteps.length).toBeGreaterThanOrEqual(1);
    expect(content.nextSteps[0]).toContain("stop-loss");
  });
});

describe("a game won without opponent", () => {
  it("says what was won, what the player did well, and has nothing to say about a bot", async () => {
    const { result, debrief } = await playAndRead(playByTheBook);
    const { content } = debrief;

    expectReadable(content);
    expect(result.opponent).toBeNull();
    expect(result.metrics.totalReturnPct).toBeGreaterThan(5);
    expect(plain(content.headline)).toMatch(/^Partie gagnante : ton portefeuille termine à [\d ]+ €, soit \+[\d,]+ %\.$/);
    expect(plain(content.summary)).toMatch(/un gain de [\d ]+ € \(\+[\d,]+ %\), frais compris/);
    expect(content.summary).toContain("aucune vente");
    expect(content.summary).toContain("tu détenais encore Apple, LVMH et Bitcoin");
    expect(content.comparison).not.toContain("bot");
    expect(content.comparison).toContain("« acheter et garder »");
    expect(content.botLessons).toEqual([]);
    expect(content.strengths.map((point) => point.title)).toContain("Un portefeuille bien réparti");
    expect(content.strengths.length).toBe(result.findings.filter((finding) => finding.polarity === "positive").length);
    expect(content.nextSteps.some((step) => step.includes("bot comme adversaire"))).toBe(true);
  });
});

describe("games that leave little to say", () => {
  it("a game without a single order", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "aggressive" }));
    await game.playOut();
    const { content } = await game.debrief();

    expectReadable(content);
    expect(plain(content.headline)).toBe("Tu n'as passé aucun ordre : tes 10 000 € sont restés intacts du premier au dernier jour.");
    expect(content.summary).toContain("Tu n'as fait exécuter aucun ordre");
    expect(content.mistakes).toEqual([]);
    expect(content.strengths).toEqual([]);
    expect(content.comparison).toContain("Le bot Agressif");
    expect(content.botLessons.length).toBeGreaterThan(0);
    expect(content.nextSteps.length).toBeGreaterThanOrEqual(1);
    expect(content.nextSteps[0]).toContain("passe au moins un achat");
  });

  it("a game without a single order, ended early: the stake stayed whole for the days played, not to the last day", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame());
    await game.advanceTo(game.scenario.startIndex + 19);
    await game.finish();
    const { content } = await game.debrief();

    expectReadable(content);
    expect(plain(content.headline)).toBe("Tu n'as passé aucun ordre : tes 10 000 € sont restés intacts pendant les 20 jours joués.");
    expect(allText(content)).not.toContain("dernier jour");
    expect(content.summary).toContain("tu as arrêté la partie avant la fin de sa période");
  });

  it("a game ended after one day without an order", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame());
    await game.advanceTo(game.scenario.startIndex);
    await game.finish();

    expect(plain((await game.debrief()).content.headline)).toBe("Tu n'as passé aucun ordre : tes 10 000 € sont restés intacts pendant le seul jour joué.");
  });

  it("a game whose orders were never executed: the player did place orders, and is not told otherwise", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame());
    const eve = game.scenario.startIndex - 1;
    // Two limit prices the market never comes down to.
    for (const id of ["MC.PA", "BTCUSDT"]) await game.place({ instrumentId: id, side: "buy", type: "limit", qty: 1, limitPrice: closeOn(game.scenario, id, eve) * 0.3 });
    await game.playOut();
    const result = await game.result();
    const { content } = await game.debrief();

    expect(result.fills).toEqual([]);
    expect(result.orders).toHaveLength(2);
    expectReadable(content);
    expect(plain(content.headline)).toBe("Aucun de tes 2 ordres n'a été exécuté : tes 10 000 € sont restés intacts du premier au dernier jour.");
    expect(content.summary).toContain("Tu as passé 2 ordres, dont aucun n'a été exécuté");
    expect(allText(content)).not.toContain("passé aucun ordre");
    expect(allText(content)).not.toContain("fait exécuter aucun ordre");
    expect(content.nextSteps[0]).toContain("un ordre au marché passe à l'ouverture du jour coté suivant");

    // One order, cancelled by the end of a game stopped early: both facts are told as they are.
    await cleanup();
    const other = await startScripted(await startApp({ scenario: BOT_MARKET }), scriptedGame());
    await other.place({ instrumentId: "MC.PA", side: "buy", type: "limit", qty: 1, limitPrice: closeOn(other.scenario, "MC.PA", other.scenario.startIndex - 1) * 0.3 });
    await other.advanceTo(other.scenario.startIndex + 9);
    await other.finish();
    const early = (await other.debrief()).content;
    expect(plain(early.headline)).toBe("Ton seul ordre n'a pas été exécuté : tes 10 000 € sont restés intacts pendant les 10 jours joués.");
    expect(early.summary).toContain("Tu as passé un ordre, qui n'a pas été exécuté");
  });

  it("a game ended early says so, and tells nothing of the days that were not played", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "balanced" }));
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 });
    await game.advanceTo(game.scenario.startIndex + 19);
    await game.finish();
    const { content } = await game.debrief();

    expectReadable(content);
    expect(plain(content.summary)).toContain("Tu as joué 20 jours sur 92, du 1 mars 2021 au 20 mars 2021");
    expect(content.summary).toContain("tu as arrêté la partie avant la fin de sa période");
    // No date of April or May: the game stopped on 20 March.
    expect(allText(content)).not.toMatch(/\d (avr\.|mai) 2021/);
    expect(allText(content)).toMatch(/\d mars 2021/);
  });

  it("a game ended before its first day", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "prudent" }));
    await game.finish();
    const { content } = await game.debrief();

    expectReadable(content);
    expect(content.headline).toContain("avant son premier jour");
    expect(content.comparison).toBe("Rien à comparer : aucun jour n'a été joué.");
    expect(content.botLessons).toEqual([]);
    expect(content.nextSteps).toHaveLength(1);
  });

  it("a game on a single asset, alone", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ instrumentIds: ["MC.PA"], months: 1 }));
    await game.place({ instrumentId: "MC.PA", side: "buy", type: "market", amountEur: 5_000 });
    await game.playOut();
    const { content } = await game.debrief();

    expectReadable(content);
    expect(content.comparison).toContain("acheter LVMH le premier jour, puis ne plus y toucher");
    expect(content.summary).toContain("sur LVMH,");
  });
});

describe("what the bot did, in words that stay true of what happened", () => {
  /** A real result against the prudent bot, and one of its purchases to make other cards from. */
  async function againstTheBot(): Promise<{ result: SessionResultResponse; buy: DecisionCard }> {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "prudent" }));
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 });
    await game.playOut();
    const result = await game.result();
    const buy = result.opponent?.cards.find((card) => card.action === "buy");
    if (!buy) throw new Error("on this market the prudent bot buys nothing");
    // The player's own findings are left out: they change which lessons come first, not what they say.
    return { result: { ...result, findings: [] }, buy };
  }

  /** The analysis of `result` had the bot's play been these cards. */
  function withCards(result: SessionResultResponse, cards: DecisionCard[]): DebriefContent {
    if (!result.opponent) throw new Error("the result has no opponent");
    const content = writeRulesDebrief({ ...result, opponent: { ...result.opponent, cards } });
    expectReadable(content);
    return content;
  }

  const lessonAbout = (content: DebriefContent, word: string): string => plain(content.botLessons.find((lesson) => lesson.title.includes(word))?.detail ?? "");

  /** A sale by a stop-loss or by a take-profit, made from a purchase of the same asset, that brought `netPnlEur` with every fee counted. */
  function sale(buy: DecisionCard, action: "stop_loss_hit" | "take_profit_hit", netPnlEur: number, gapped = false): DecisionCard {
    // Before fees the sale brought more: that figure is never the one told.
    const outcome = { realizedPnlEur: netPnlEur + 2.5, netPnlEur, feeEur: 1, gapped };
    return { ...buy, id: `${action}${netPnlEur}${gapped}`, kind: "outcome", action, importance: "major", confidence: null, invalidation: [], reasons: [], outcome };
  }

  /** A stop moved after a purchase: raised from `from`, or put back when there was none left. */
  function stopMove(buy: DecisionCard, from: number | null): DecisionCard {
    const reasons: DecisionCard["reasons"] =
      from === null ? [] : [{ rule: "trailing_stop", indicator: "stop", period: null, value: from * 1.05, threshold: from, against: "stop", againstPeriod: null, verdict: "favorable" }];
    return { ...buy, id: `move${from}`, importance: "minor", action: "move_stop", confidence: null, reasons };
  }

  it("a target that was reached is told as a gain only when the sale brought one", async () => {
    const { result, buy } = await againstTheBot();

    const gain = withCards(result, [buy, sale(buy, "take_profit_hit", 50)]);
    expect(gain.botLessons.map((lesson) => lesson.title)).toContain("Il encaisse ses gains à un objectif fixé d'avance");
    expect(lessonAbout(gain, "objectif")).toContain("Une fois, son objectif a été atteint et la vente s'est faite toute seule, pour un gain de 50,00 €, frais compris.");
    expect(lessonAbout(gain, "objectif")).toContain("ce gain-là ne peut plus lui échapper");

    // Bought at an open above the target, the position was sold at a loss: no gain is spoken of.
    for (const sales of [[sale(buy, "take_profit_hit", -30)], [sale(buy, "take_profit_hit", 10), sale(buy, "take_profit_hit", -10)]]) {
      const loss = withCards(result, [buy, ...sales]);
      expect(loss.botLessons.map((lesson) => lesson.title)).toContain("Il vend à un objectif fixé d'avance");
      expect(lessonAbout(loss, "objectif")).toContain(sales.length < 2 ? "pour une perte de 30,00 €, frais compris" : "pour un résultat nul au total, frais compris");
      expect(lessonAbout(loss, "objectif")).toContain("Atteindre un objectif ne garantit pas un gain");
      expect(allText(loss)).not.toMatch(/ce gain-là|encaisse ses gains/);
    }
  });

  it("a stop that was raised is told by what is always true of it: a new high since the purchase, not a gain", async () => {
    const { result, buy } = await againstTheBot();

    const raised = withCards(result, [buy, stopMove(buy, 100), stopMove(buy, 105)]);
    expect(lessonAbout(raised, "remonte son stop")).toContain("2 fois, il a remonté un stop-loss parce que le cours venait d'atteindre un nouveau plus haut depuis l'achat, sans jamais le redescendre");
    expect(allText(raised)).not.toMatch(/qui gagnait|mise à l'abri/);

    // A stop put back where there was none left is not a stop that followed the price up.
    const putBack = withCards(result, [buy, stopMove(buy, null)]);
    expect(putBack.botLessons.map((lesson) => lesson.title)).not.toContain("Il remonte son stop quand le cours monte");
    const both = withCards(result, [buy, stopMove(buy, null), stopMove(buy, 100)]);
    expect(lessonAbout(both, "remonte son stop")).toContain("Une fois, il a remonté un stop-loss");
  });

  it("a stop that sold lower than its level, after an open below it, is not told as a loss stopped where planned", async () => {
    const { result, buy } = await againstTheBot();

    const planned = withCards(result, [buy, sale(buy, "stop_loss_hit", -40), sale(buy, "stop_loss_hit", -60)]);
    // What is said is where the stops sold, not what they cost: fees come on top of the loss that was planned.
    expect(lessonAbout(planned, "protège")).toContain("2 stops ont été touchés, pour une perte de 100,00 € au total, frais compris : chaque vente s'est faite au seuil prévu, pas plus bas.");
    expect(lessonAbout(withCards(result, [buy, sale(buy, "stop_loss_hit", -40)]), "protège")).toContain("1 stop a été touché, pour une perte de 40,00 €, frais compris : la vente s'est faite au seuil prévu, pas plus bas.");

    const gapped = withCards(result, [buy, sale(buy, "stop_loss_hit", -40), sale(buy, "stop_loss_hit", -60, true)]);
    expect(lessonAbout(gapped, "protège")).toContain("chaque perte s'est arrêtée au seuil prévu, sauf une fois où le cours a ouvert sous le stop et où la vente s'est faite plus bas.");
    expect(allText(gapped)).not.toContain("pas plus bas");
    expect(allText(planned)).not.toContain("plus que prévu");
  });

  it("a bot none of whose purchases took place is not said to have found nothing to buy", async () => {
    const { result } = await againstTheBot();

    // What the result holds when the game ended before any of the bot's orders could be executed.
    const nothing = withCards(result, []);

    expect(nothing.botLessons).toHaveLength(1);
    expect(nothing.botLessons[0]?.title).toBe("Il n'a rien acheté");
    expect(nothing.botLessons[0]?.detail).toContain("aucun de ses achats n'a eu lieu");
    expect(allText(nothing)).not.toContain("aucun actif n'a rempli ses conditions");
  });

  it("says nothing the bot does not do at all times: its cash reserve and its maximum weight are rules of purchase", async () => {
    const { result, buy } = await againstTheBot();

    const content = withCards(result, [buy, { ...buy, id: "second", size: { ...buy.size, weightPct: buy.size.weightPct + 5 } }]);

    const sizing = lessonAbout(content, "dose la taille");
    expect(sizing).toMatch(/Ses achats pesaient entre [\d,]+ % et [\d,]+ % de son portefeuille/);
    expect(sizing).not.toMatch(/toujours|jamais|réserve/);
  });
});

describe("whatever the game, the analysis is well formed", () => {
  /** A small deterministic generator in [0, 1). */
  function seeded(seed: number): () => number {
    let state = seed >>> 0;
    return () => {
      state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
      return state / 4_294_967_296;
    };
  }

  it("for twenty games played at random, against every bot and alone, to the end or not", async () => {
    const opponents = ["none", "prudent", "balanced", "aggressive"];
    const seen = new Set<FindingCode>();
    for (let seed = 1; seed <= 20; seed++) {
      const random = seeded(seed);
      const test = await startApp({ scenario: BOT_MARKET });
      const game = await startScripted(test, scriptedGame({ opponent: opponents[seed % 4], months: seed % 3 === 0 ? 1 : 3 }));
      const ids = game.scenario.instruments.map((instrument) => instrument.id);
      const last = game.scenario.days.length - 1;
      const stopAt = seed % 5 === 0 ? game.scenario.startIndex + Math.floor(random() * 30) : last;

      while (game.day() < stopAt) {
        const id = ids[Math.floor(random() * ids.length)] ?? "BTCUSDT";
        const order: Record<string, unknown> =
          random() < 0.7
            ? { instrumentId: id, side: "buy", type: "market", amountEur: 300 + Math.floor(random() * 2_500) }
            : { instrumentId: id, side: "sell", type: "market", qty: 0.5 + random() * 3 };
        if (order.side === "buy" && random() < 0.4) {
          const bar = game.scenario.bars[id]?.slice(0, game.day() + 1).findLast((candidate) => candidate !== null);
          if (bar) order.stopLoss = bar.c * (0.85 + random() * 0.1);
        }
        // An order the engine refuses (no position, no cash) is part of a random game.
        await game.socket.ask({ t: "place", cmdId: cmdId("random"), order });
        await game.advanceTo(Math.min(stopAt, game.day() + 1 + Math.floor(random() * 6)));
      }
      await game.finish();

      const result = await game.result();
      const { content } = await game.debrief();
      expectReadable(content);
      // The text is a function of the result alone.
      expect(writeRulesDebrief(result)).toEqual(content);
      expect(content.mistakes.length).toBe(Math.min(3, result.findings.filter((finding) => finding.polarity === "negative").length));
      expect(content.botLessons.length === 0).toBe(result.opponent === null || result.summary.daysPlayed === 0);
      for (const finding of result.findings) seen.add(finding.code);
      await cleanup();
    }
    // The random games exercised a fair share of what the rules can say.
    expect(seen.size).toBeGreaterThanOrEqual(5);
    // Twenty whole games over the WebSocket: close to the default five seconds on a busy machine.
  }, 30_000);

  /** A made-up result on one asset, at figures no real game reaches: what the sentences must still hold. */
  const base: SessionResultResponse = {
    summary: {
      sessionId: "s",
      kind: "custom",
      presetId: null,
      title: "Partie libre · 1 mars 2021 – 31 mai 2021",
      start: "2021-03-01",
      end: "2021-05-31",
      instruments: [{ id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" }],
      status: "finished",
      stakeEur: 10_000_000,
      daysPlayed: 3,
      totalDays: 3,
      equityEur: 123_456_789.12,
      returnPct: 1_134.57,
      opponent: "none",
      opponentReturnPct: null,
      createdAt: "2026-12-08T12:00:00.000Z",
      finishedAt: "2026-12-08T12:10:00.000Z",
    },
    metrics: { totalReturnPct: 1_134.57, maxDrawdownPct: 99.9, feesEur: 1_234_567.89, fillCount: 0, winRatePct: null, bestTradeEur: null, worstTradeEur: null },
    payoutEur: 123_456_789.12,
    instruments: [{ id: "AAPL", name: "Apple", assetClass: "stock_us", quoteCcy: "USD" }],
    days: ["2021-02-26", "2021-03-01", "2021-03-02", "2021-03-03"],
    startIndex: 1,
    equityByDay: [10_000_000, 1, 2, 123_456_789.12],
    fills: [{ orderId: "o1", instrumentId: "AAPL", side: "buy", day: 1, qty: 1, price: 123_456.78, fx: 0.9, feeEur: 1, cashDeltaEur: -100, trigger: "market" }],
    finalPositions: [],
    orders: [],
    benchmark: { totalReturnPct: -99.9, maxDrawdownPct: 99.9, equityByDay: [10_000_000, 1, 2, 3] },
    opponent: null,
    findings: [],
  };

  /** The one mistake the rules write for a finding with this evidence, on the made-up result. */
  function mistakeFor(code: FindingCode, evidence: Record<string, number>, amountEur: number | null): DebriefContent["mistakes"][number] {
    const finding: Finding = { code, polarity: "negative", severity: "medium", instrumentId: "AAPL", day: 2, evidence, amountEur, score: 200 };
    const content = writeRulesDebrief({ ...base, findings: [finding] });
    expectReadable(content);
    const [mistake] = content.mistakes;
    if (!mistake) throw new Error(`no mistake was written for ${code}`);
    return { ...mistake, detail: plain(mistake.detail) };
  }

  it("tells of the position without a stop that fell the furthest as its own, and of what stops would have left as the total it is", () => {
    // Three positions, two of them without a stop: the one named is the one that fell the furthest.
    const several = mistakeFor("no_stop_loss", { positions: 3, unprotected: 2, worstAdversePct: 12.5 }, 150);
    expect(several.title).toBe("Des positions sans stop-loss");
    expect(several.detail).toContain("2 de tes 3 positions n'avaient pas de stop-loss");
    // What fell is its price, measured at its worst close: not the result of the position.
    expect(several.detail).toContain("Celle qui a le plus baissé, Apple achetée le 2 mars 2021, a vu son cours descendre jusqu'à 12,5 % sous ton prix d'achat moyen (à sa pire clôture).");
    // The amount is not that position's alone, and is an estimate that says what it is measured against.
    expect(several.detail).toContain("Estimation du jeu : avec un stop-loss sous chacun de ces achats, à 3 fois ce que le cours parcourt en une journée ordinaire, tu aurais terminé avec environ 150 € de plus au total.");

    // One unprotected position among two: the amount is its own, and the sentence is in the singular.
    const one = mistakeFor("no_stop_loss", { positions: 2, unprotected: 1, worstAdversePct: 9, referenceStopPct: 6.5 }, 80);
    expect(one.detail).toContain("Une de tes 2 positions n'avait pas de stop-loss");
    expect(one.detail).toContain("Cette position sans stop, Apple achetée le 2 mars 2021, a vu son cours descendre jusqu'à 9 % sous ton prix d'achat moyen (à sa pire clôture).");
    expect(one.detail).toContain("Estimation du jeu : avec un stop-loss placé 6,5 % sous ton prix d'achat (3 fois ce que le cours parcourt en une journée ordinaire), tu aurais terminé avec environ 80 € de plus.");
    expect(one.detail).not.toContain("au total");

    // No amount: stops would not have helped on the whole. Nothing is said of what they would have left.
    for (const unprotected of [1, 2, 3]) {
      const none = mistakeFor("no_stop_loss", { positions: 3, unprotected, worstAdversePct: 12.5 }, null);
      expect(none.detail).not.toMatch(/Estimation|tu aurais terminé/);
      expect(none.detail).toContain("a vu son cours descendre jusqu'à 12,5 %");
      expect(none.lesson).toContain("Place le stop-loss en même temps que l'achat");
    }
    expect(mistakeFor("no_stop_loss", { positions: 3, unprotected: 3, worstAdversePct: 12.5 }, null).detail).toContain("Aucune de tes 3 positions n'avait de stop-loss");
  });

  it("tells the days one asset carried the portfolio as that asset's own, and the days any asset did as the game's", () => {
    // All-in on one asset for 4 days, then on another for 4: the finding names one of them, with its 4 days.
    const twoAssets = mistakeFor("concentration", { maxWeightPct: 95, daysConcentrated: 4, shareOfDaysPct: 10, daysConcentratedAnyInstrument: 8 }, null);
    expect(twoAssets.detail).toContain("Apple a pesé jusqu'à 95 % de ton portefeuille, et au moins 60 % pendant 4 jours (10 % de la partie).");
    expect(twoAssets.detail).toContain("En comptant tous les actifs, un seul d'entre eux, pas toujours le même, a pesé au moins 60 % de ton portefeuille pendant 8 jours (20 % de la partie).");
    // The total is never said of the named asset.
    expect(twoAssets.detail).not.toMatch(/Apple[^.]*8 jours/);

    // The same asset throughout: the total says nothing more, and is not repeated.
    const oneAsset = mistakeFor("concentration", { maxWeightPct: 95, daysConcentrated: 8, shareOfDaysPct: 20, daysConcentratedAnyInstrument: 8 }, null);
    expect(oneAsset.detail).toContain("au moins 60 % pendant 8 jours (20 % de la partie)");
    expect(oneAsset.detail).not.toContain("En comptant tous les actifs");
    expect(oneAsset.detail).toContain("Ton résultat dépendait alors presque entièrement d'un seul cours.");
  });

  it("for every finding the detectors can report, at the largest figures", () => {
    const codes = Object.keys(FINDING_POLARITY) as FindingCode[];
    for (const code of codes) {
      const evidence: Record<string, number> = {};
      for (const key of FINDING_EVIDENCE_KEYS[code]) evidence[key] = 987_654.321;
      const finding: Finding = { code, polarity: FINDING_POLARITY[code], severity: "high", instrumentId: "AAPL", day: 2, evidence, amountEur: 9_876_543.21, score: 350 };
      const content = writeRulesDebrief({ ...base, findings: [finding] });

      expectReadable(content);
      // Each code has its own words: a title, and for a mistake its lesson.
      const points = finding.polarity === "negative" ? content.mistakes : content.strengths;
      expect(points).toHaveLength(1);
      expect(points[0]?.detail.length).toBeGreaterThan(60);
      expect(points[0]?.detail.length).toBeLessThanOrEqual(DEBRIEF_LIMITS.pointDetail);
    }
    // Twelve findings, twelve different titles.
    const titles = codes.map((code) => {
      const evidence = Object.fromEntries(FINDING_EVIDENCE_KEYS[code].map((key) => [key, 3]));
      const content = writeRulesDebrief({ ...base, findings: [{ code, polarity: FINDING_POLARITY[code], severity: "low", instrumentId: null, day: null, evidence, amountEur: null, score: 100 }] });
      expectReadable(content);
      return [...content.mistakes, ...content.strengths][0]?.title;
    });
    expect(new Set(titles).size).toBe(codes.length);
  });

  it("for a result that came without its benchmark: the game was not cancelled, and is not said to be", async () => {
    const test = await startApp({ scenario: BOT_MARKET });
    const game = await startScripted(test, scriptedGame({ opponent: "balanced" }));
    await game.place({ instrumentId: "BTCUSDT", side: "buy", type: "market", amountEur: 2_000 });
    await game.playOut();
    const result = await game.result();
    expect(result.benchmark).not.toBeNull();

    // What a result looks like when the benchmark could not be worked out at the end of the game.
    const againstBot = writeRulesDebrief({ ...result, benchmark: null });
    const alone = writeRulesDebrief({ ...result, benchmark: null, opponent: null });

    for (const content of [againstBot, alone]) {
      expectReadable(content);
      expect(allText(content)).not.toContain("annulée");
      expect(content.comparison).toContain("le repère « acheter et garder » n'a pas pu être calculé");
      // The rest of the analysis is that of the game: its figures, its orders.
      expect(content.summary).toBe(writeRulesDebrief(result).summary);
    }
    // What can still be compared is: the bot played the same days.
    expect(againstBot.comparison).toContain("Le bot Équilibré a joué les mêmes jours que toi");
    expect(alone.comparison.startsWith("Rien à comparer cette fois : ")).toBe(true);
    expect(alone.comparison).not.toContain("bot");
  });

  it("for a void game: the stake is back and nothing is judged", () => {
    const content = writeRulesDebrief({
      summary: {
        sessionId: "s",
        kind: "preset",
        presetId: "solo",
        title: "Solo de test",
        start: "2021-01-06",
        end: "2021-01-12",
        instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
        status: "finished",
        stakeEur: 1_000,
        daysPlayed: 0,
        totalDays: 5,
        equityEur: 1_000,
        returnPct: 0,
        opponent: "balanced",
        opponentReturnPct: null,
        createdAt: "2026-12-08T12:00:00.000Z",
        finishedAt: "2026-12-08T12:10:00.000Z",
      },
      metrics: { totalReturnPct: 0, maxDrawdownPct: 0, feesEur: 0, fillCount: 0, winRatePct: null, bestTradeEur: null, worstTradeEur: null },
      payoutEur: 1_000,
      voided: true,
      instruments: [{ id: "MC.PA", name: "LVMH", assetClass: "stock_fr", quoteCcy: "EUR" }],
      days: ["2021-01-05"],
      startIndex: 1,
      equityByDay: [1_000],
      fills: [],
      finalPositions: [],
      orders: [],
      benchmark: null,
      opponent: null,
      findings: [],
    });

    expectReadable(content);
    expect(content.headline).toContain("Partie annulée");
    expect(plain(content.summary)).toContain("1 000 €");
    expect(content).toMatchObject({ strengths: [], mistakes: [], botLessons: [] });
    expect(content.nextSteps).toHaveLength(1);
  });
});
