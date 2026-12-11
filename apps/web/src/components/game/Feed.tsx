/**
 * "Ce qui vient de se passer": the last executions and automatic cancellations, in full sentences.
 * A live region, so that a screen reader hears an order being executed while the days go by.
 */
import { CircleCheck, Info } from "lucide-react";
import type { SessionView } from "@portfolio-game/protocol";
import { gameDayNumber } from "../../lib/sessionView.ts";
import { useGame } from "../../stores/game.ts";
import { ICON } from "../ui.tsx";
import { FEED_ID } from "./layout.ts";

/** Enough for a busy day: a few executions and the protections they create. */
const SHOWN = 5;

export function Feed({ view }: { view: SessionView }) {
  const feed = useGame((state) => state.feed);
  const autoPaused = useGame((state) => state.autoPaused);
  const items = feed.slice(0, SHOWN);
  return (
    // The line under the clock leads here when the game pauses itself: on a phone the margin keeps the
    // title clear of the part of the bar that stays on screen.
    <section
      id={FEED_ID}
      tabIndex={-1}
      aria-labelledby="titre-fil"
      aria-live="polite"
      className={items.length === 0 ? "sr-only" : "scroll-mt-56 outline-none sm:scroll-mt-4"}
    >
      <h2 id="titre-fil" className="text-sm font-semibold text-ink">
        Ce qui vient de se passer
      </h2>
      {autoPaused ? (
        <p className="mt-1 text-xs text-ink-2">
          Un ordre qui attendait son prix vient de s'exécuter : la partie s'est mise en pause pour que tu puisses le lire.
        </p>
      ) : null}
      <ul className="m-0 mt-2 flex list-none flex-col gap-2 p-0">
        {items.map((item) => {
          const number = gameDayNumber(view, item.day);
          return (
            <li key={item.id} className="flex gap-2 text-xs text-ink">
              {item.tone === "fill" ? (
                <CircleCheck {...ICON} className="mt-px flex-none text-ink" />
              ) : (
                <Info {...ICON} className="mt-px flex-none text-ink-2" />
              )}
              <span className="min-w-0">
                {number >= 1 ? <span className="num text-ink-2">Jour {number}. </span> : null}
                {item.text}
              </span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
