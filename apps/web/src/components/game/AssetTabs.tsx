/**
 * One tab per asset: its last price in its own currency, the day's change (sign, arrow and colour),
 * or "Fermé" when that market has no session on the current day.
 *
 * The tabs always hold on one row, whatever their number, so that their height never depends on
 * the game: the charts under them keep theirs. A tab is as wide as its name (never cut short, never
 * on two lines); when the row is wider than the screen it scrolls sideways, and the tab on screen is
 * brought into view. In a low window (the `short` variant) the three lines are set tighter.
 */
import { useEffect, useRef } from "react";
import type { KeyboardEvent } from "react";
import type { SessionView } from "@portfolio-game/protocol";
import { formatPct, formatPrice } from "../../lib/format.ts";
import { quoteOf } from "../../lib/sessionView.ts";
import { Delta, cx } from "../ui.tsx";

export function tabId(instrumentId: string): string {
  return `actif-${instrumentId.replace(/[^a-zA-Z0-9_-]/g, "-")}`;
}

export const ASSET_PANEL_ID = "panneau-actif";

export function ClosedTag() {
  return (
    <span className="inline-flex h-5 items-center rounded-full bg-raised px-2 text-xs font-medium text-ink-2 short:h-4" title="Ce marché est fermé aujourd'hui">
      Fermé
    </span>
  );
}

export function AssetTabs({
  view,
  selectedId,
  onSelect,
}: {
  view: SessionView;
  selectedId: string;
  onSelect: (instrumentId: string) => void;
}) {
  const listRef = useRef<HTMLDivElement | null>(null);
  const count = view.instruments.length;

  // The selected tab is brought into view inside the row. Only the row moves: `scrollIntoView` would
  // also scroll the page, and the selection can change without the player (a demonstration shows the
  // asset its card is about).
  useEffect(() => {
    const list = listRef.current;
    const tab = list?.querySelector<HTMLElement>(`#${CSS.escape(tabId(selectedId))}`);
    if (!list || !tab) return;
    const start = tab.offsetLeft - list.offsetLeft;
    const end = start + tab.offsetWidth;
    if (start < list.scrollLeft) list.scrollLeft = Math.max(0, start - 8);
    else if (end > list.scrollLeft + list.clientWidth) list.scrollLeft = end - list.clientWidth + 8;
  }, [selectedId, count]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const ids = view.instruments.map((instrument) => instrument.id);
    const current = ids.indexOf(selectedId);
    let next: number;
    if (event.key === "ArrowRight") next = (current + 1) % ids.length;
    else if (event.key === "ArrowLeft") next = (current - 1 + ids.length) % ids.length;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = ids.length - 1;
    else return;
    event.preventDefault();
    const id = ids[next];
    if (id === undefined) return;
    onSelect(id);
    listRef.current?.querySelector<HTMLElement>(`#${CSS.escape(tabId(id))}`)?.focus();
  };

  return (
    <div
      ref={listRef}
      role="tablist"
      aria-label="Actifs de la partie"
      onKeyDown={onKeyDown}
      // The padding and its negative margin give the focus ring of a tab the room a scrolling box would clip.
      className="relative -m-1 flex flex-none gap-1.5 p-1 scroll-row"
    >
      {view.instruments.map((instrument) => {
        const quote = quoteOf(view, instrument.id);
        const selected = instrument.id === selectedId;
        return (
          <button
            key={instrument.id}
            id={tabId(instrument.id)}
            type="button"
            role="tab"
            aria-selected={selected}
            aria-controls={ASSET_PANEL_ID}
            tabIndex={selected ? 0 : -1}
            onClick={() => onSelect(instrument.id)}
            className={cx(
              "flex min-h-11 min-w-[104px] flex-[1_0_auto] flex-col items-start gap-0.5 whitespace-nowrap rounded-control border px-2 py-2 text-left",
              // In a low window the three lines keep their width (six tabs still hold side by side from 1280px) and lose their air.
              "short:gap-0 short:py-1",
              "transition-colors duration-150 ease-out",
              selected ? "border-line bg-raised" : "border-transparent hover:bg-raised",
            )}
          >
            {/* Never cut short and never on two lines: the tab takes the width of its name ("Schneider Electric"). */}
            <span className={cx("text-sm leading-tight", selected ? "font-semibold text-ink" : "font-medium text-ink-2")}>{instrument.name}</span>
            <span className="num text-sm text-ink short:leading-tight">{quote ? formatPrice(quote.price, instrument.quoteCcy) : "–"}</span>
            {quote && !quote.openToday ? (
              <ClosedTag />
            ) : quote && quote.changePct !== null ? (
              <Delta value={quote.changePct} digits={1} className="text-xs">
                {formatPct(quote.changePct)}
              </Delta>
            ) : (
              <span className="text-xs text-ink-2">Pas encore coté</span>
            )}
          </button>
        );
      })}
    </div>
  );
}
