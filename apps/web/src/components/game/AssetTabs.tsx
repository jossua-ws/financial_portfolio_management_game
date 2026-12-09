/**
 * One tab per asset: its last price in its own currency, the day's change (sign, arrow and colour),
 * or "Fermé" when that market has no session on the current day.
 */
import { useRef } from "react";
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
    <span className="inline-flex h-5 items-center rounded-full bg-raised px-2 text-xs font-medium text-ink-2" title="Ce marché est fermé aujourd'hui">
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
      className="grid gap-1.5"
      style={{ gridTemplateColumns: "repeat(auto-fit, minmax(104px, 1fr))" }}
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
              "flex min-h-11 min-w-0 flex-col items-start gap-0.5 rounded-control border px-2 py-2 text-left",
              "transition-colors duration-150 ease-out",
              selected ? "border-line bg-raised" : "border-transparent hover:bg-raised",
            )}
          >
            {/* A name in two words ("Schneider Electric") takes two lines on a narrow tab: never cut short. */}
            <span className={cx("w-full text-sm leading-tight [overflow-wrap:anywhere]", selected ? "font-semibold text-ink" : "font-medium text-ink-2")}>
              {instrument.name}
            </span>
            <span className="num text-sm text-ink">{quote ? formatPrice(quote.price, instrument.quoteCcy) : "–"}</span>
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
