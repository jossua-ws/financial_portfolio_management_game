/**
 * The periods of the commented demonstration: the bot plays, the player watches, and the clock stops
 * on each decision worth reading.
 *
 * Both periods last about three months, on the same three assets, in two opposite markets. They were
 * chosen on the real prices so that each profile shows the whole range of its behaviour: several
 * purchases, at least one stop-loss that is hit, at least one exit on a trend reversal or on a
 * take-profit, a stop that follows the price up (the aggressive profile never moves its stop, by
 * design), and between 6 and 12 cards to stop on. Neither overlaps a period proposed as a game.
 */
import type { DemoView } from "@portfolio-game/protocol";
import { findInstrument, toEngineInstrument } from "../data/universe.ts";

export interface DemoPeriod {
  id: string;
  /** French, shown as is. Short: it is also the title where room is scarce. */
  title: string;
  /** French, one or two sentences. */
  description: string;
  /** Ids of instruments of the universe. */
  instrumentIds: readonly string[];
  /** First day shown, ISO. */
  start: string;
  /** Last day, inclusive, ISO. */
  end: string;
}

/** What the bot starts a demonstration with. It comes from nowhere: the wallet is never touched. */
export const DEMO_STAKE_EUR = 10_000;

export const DEMOS: readonly DemoPeriod[] = [
  {
    id: "marche-porteur-2024",
    title: "Marché porteur · fin 2024",
    description:
      "D'octobre à décembre 2024, Apple monte et le Bitcoin s'envole, pendant que LVMH hésite. Regarde le bot entrer dans la tendance, remonter ses stop-loss et encaisser un gain sur le Bitcoin.",
    instrumentIds: ["MC.PA", "AAPL", "BTCUSDT"],
    start: "2024-10-01",
    end: "2024-12-31",
  },
  {
    id: "marche-difficile-2018",
    title: "Marché difficile · automne 2018",
    description:
      "De septembre à novembre 2018, tout baisse, le Bitcoin en tête. Sur les mêmes trois actifs, regarde le bot limiter ses pertes avec ses stop-loss, puis rester à l'écart.",
    instrumentIds: ["MC.PA", "AAPL", "BTCUSDT"],
    start: "2018-09-03",
    end: "2018-11-30",
  },
];

export function findDemo(demos: readonly DemoPeriod[], id: string): DemoPeriod | undefined {
  return demos.find((demo) => demo.id === id);
}

/** The period as the client sees it. Throws when it names an instrument outside the universe. */
export function demoPeriodView(demo: DemoPeriod): DemoView {
  return {
    id: demo.id,
    title: demo.title,
    description: demo.description,
    instruments: demo.instrumentIds.map((id) => {
      const instrument = findInstrument(id);
      if (!instrument) throw new Error(`Demo ${demo.id} uses the unknown instrument ${id}`);
      return toEngineInstrument(instrument);
    }),
    start: demo.start,
    end: demo.end,
  };
}
