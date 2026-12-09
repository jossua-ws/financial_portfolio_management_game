/**
 * "Valeur du portefeuille": the value of the portfolio at the close of each played day.
 *
 * One y-axis in euros, on the left. The player's line is solid; a second series (the bot, in
 * milestone 2) is dashed, gets a legend and its own end label, so identity never depends on colour
 * alone. Text is always in the text colours; only the marks carry the series colours.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent, PointerEvent } from "react";
import { formatDay, formatEur, formatEurWhole, formatPct } from "../lib/format.ts";
import { Delta, cx } from "./ui.tsx";

export interface EquitySeries {
  id: "player" | "bot";
  name: string;
  /** Value at the close of each day; index 0 is the starting point, before the first played day. */
  values: readonly number[];
}

export interface EquityChartProps {
  series: readonly EquitySeries[];
  /** One label per point: an ISO date, or any text. Missing labels fall back to "Jour N". */
  labels?: readonly string[] | undefined;
  /** The stake: the reference every value is compared to. */
  baseline: number;
  /** Shown instead of the reading help while there is no line yet (a single point). */
  emptyHint: string;
  /** Height of the plot, x-axis band included. */
  height?: number;
  /**
   * Where the game screen pins its left part (the `pin` variant), take the height the layout gives
   * instead of a fixed one: the plot then shrinks from 168px down to 96px when the window is short.
   */
  fill?: boolean;
  className?: string;
}

const STYLE = {
  player: { stroke: "stroke-series-player", fill: "fill-series-player", dash: undefined },
  bot: { stroke: "stroke-series-bot", fill: "fill-series-bot", dash: "6 4" },
} as const;

const DEFAULT_HEIGHT = 208;
const TOP = 14;
const BOTTOM = 26;
/** Room on the right for the label at the end of each line ("Toi +12,4 %"). */
const RIGHT = 92;
/** The x-axis always spans at least this many days, so that the first days do not stretch across the plot. */
const MIN_SPAN = 20;

/** Rough width of a 12px label: enough to size the axis gutter. */
function textWidth(text: string): number {
  return text.length * 6.9;
}

/** The smallest round step (1, 2, 2.5 or 5 times a power of ten) that puts at most `maxTicks` values on the axis. */
function tickStep(range: number, maxTicks: number): number {
  if (!(range > 0)) return 1;
  const power = 10 ** Math.floor(Math.log10(range / maxTicks));
  for (const unit of [1, 2, 2.5, 5]) {
    if (range / (unit * power) <= maxTicks) return unit * power;
  }
  return 10 * power;
}

function pointLabel(labels: readonly string[] | undefined, index: number, style: "short" | "weekday"): string {
  const label = labels?.[index];
  if (label !== undefined) return index === 0 && style === "weekday" ? `Départ, ${formatDay(label, "medium")}` : formatDay(label, style);
  return index === 0 ? "Départ" : `Jour ${index}`;
}

export function EquityChart({ series, labels, baseline, emptyHint, height = DEFAULT_HEIGHT, fill = false, className }: EquityChartProps) {
  const wrapRef = useRef<HTMLDivElement | null>(null);
  const [width, setWidth] = useState(0);
  const [measuredHeight, setMeasuredHeight] = useState(0);
  const [active, setActive] = useState<number | null>(null);
  const titleId = useId();

  useEffect(() => {
    const element = wrapRef.current;
    if (!element) return;
    const measure = (): void => {
      setWidth(Math.round(element.clientWidth));
      setMeasuredHeight(Math.round(element.clientHeight));
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  // A fixed height is known at once; a height given by the layout is read from the box.
  const HEIGHT = fill && measuredHeight > 0 ? measuredHeight : height;

  const count = Math.max(0, ...series.map((item) => item.values.length));
  const player = series.find((item) => item.id === "player") ?? series[0];

  const geometry = useMemo(() => {
    const plotHeight = HEIGHT - TOP - BOTTOM;
    const all = series.flatMap((item) => [...item.values]);
    all.push(baseline);
    let low = Math.min(...all);
    let high = Math.max(...all);
    if (high - low < baseline * 0.004) {
      // A flat curve (nothing invested yet) still gets a readable band around the stake.
      low -= baseline * 0.01;
      high += baseline * 0.01;
    }
    const pad = (high - low) * 0.14;
    low -= pad;
    high += pad;
    const y = (value: number): number => TOP + (1 - (value - low) / (high - low)) * plotHeight;

    // Round values on the axis, and always the stake itself; a tick too close to the stake gives way to it.
    // A shorter plot carries fewer of them: about one every 32px, five at most.
    const step = tickStep(high - low, Math.min(5, Math.max(2, Math.floor(plotHeight / 32))));
    const ticks: number[] = [];
    for (let value = Math.ceil(low / step) * step; value <= high; value += step) {
      if (Math.abs(y(value) - y(baseline)) >= 15) ticks.push(value);
    }
    const left = Math.ceil(Math.max(textWidth(formatEurWhole(baseline)), ...ticks.map((value) => textWidth(formatEurWhole(value))))) + 10;

    const plotWidth = Math.max(0, width - left - RIGHT);
    const span = Math.max(count - 1, MIN_SPAN);
    const x = (index: number): number => left + (plotWidth * index) / span;
    return { left, x, y, ticks, step: plotWidth / span };
  }, [series, baseline, width, count, HEIGHT]);

  const { left, x, y, ticks } = geometry;
  const baselineY = y(baseline);
  const lastIndex = count - 1;

  const indexAt = (clientX: number): number | null => {
    const element = wrapRef.current;
    if (!element || count === 0) return null;
    const offset = clientX - element.getBoundingClientRect().left - left;
    return Math.min(lastIndex, Math.max(0, Math.round(offset / (geometry.step || 1))));
  };

  const onPointerMove = (event: PointerEvent<HTMLDivElement>): void => setActive(indexAt(event.clientX));

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (count === 0) return;
    let next: number;
    if (event.key === "ArrowLeft") next = active === null ? lastIndex : Math.max(0, active - 1);
    else if (event.key === "ArrowRight") next = active === null ? lastIndex : Math.min(lastIndex, active + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = lastIndex;
    else {
      if (event.key === "Escape") setActive(null);
      return;
    }
    event.preventDefault();
    setActive(next);
  };

  // End labels: one per series, pushed apart when the lines end close to each other.
  // A series that has not moved yet (a single point) gets none: there is no line to label.
  const endLabels = series
    .filter((item) => item.values.length > 1)
    .map((item) => {
      const value = item.values.at(-1) ?? baseline;
      const text = `${item.name} ${formatPct((value / baseline - 1) * 100)}`;
      return { item, text, dotX: x(item.values.length - 1), dotY: y(value), labelY: y(value) };
    });
  if (endLabels.length === 2) {
    const [first, second] = endLabels;
    if (first && second && Math.abs(first.labelY - second.labelY) < 15) {
      const middle = (first.labelY + second.labelY) / 2;
      const direction = first.labelY <= second.labelY ? -1 : 1;
      first.labelY = middle + direction * 8;
      second.labelY = middle - direction * 8;
    }
  }

  const playerLast = player?.values.at(-1);
  const summary =
    playerLast === undefined
      ? "Valeur du portefeuille : aucune donnée pour l'instant."
      : `Valeur du portefeuille : ${formatEur(playerLast)} au dernier jour joué, soit ${formatPct((playerLast / baseline - 1) * 100)} par rapport à la mise de ${formatEur(baseline)}.`;

  const flip = active !== null && x(active) > width * 0.5;

  return (
    <div className={cx(fill ? "pin:flex pin:min-h-0 pin:flex-1 pin:flex-col" : null, className)}>
      {series.length >= 2 ? (
        <ul className="mb-1.5 flex flex-none list-none flex-wrap gap-x-4 gap-y-1 p-0 text-xs text-ink-2">
          {series.map((item) => (
            <li key={item.id} className="inline-flex items-center gap-1.5">
              <svg viewBox="0 0 22 8" width="22" height="8" aria-hidden="true">
                <path d="M0 4h22" className={STYLE[item.id].stroke} strokeWidth="2" strokeDasharray={STYLE[item.id].dash} fill="none" />
              </svg>
              {item.name}
            </li>
          ))}
        </ul>
      ) : null}

      <div
        ref={wrapRef}
        tabIndex={0}
        role="group"
        aria-labelledby={titleId}
        onPointerMove={onPointerMove}
        onPointerLeave={() => setActive(null)}
        onKeyDown={onKeyDown}
        onBlur={() => setActive(null)}
        className={cx("relative touch-pan-y rounded-control", fill ? "h-[208px] pin:h-auto pin:min-h-24 pin:flex-[1_1_168px]" : null)}
        style={fill ? undefined : { height }}
      >
        <p id={titleId} className="sr-only">
          {summary} Utilise les flèches gauche et droite pour lire chaque jour.
        </p>
        {width > 0 ? (
          // Out of the flow: the drawing follows the size of its box and never decides it.
          <svg width={width} height={HEIGHT} viewBox={`0 0 ${width} ${HEIGHT}`} aria-hidden="true" className="absolute left-0 top-0 block">
            {ticks.map((value) => (
              <g key={value}>
                <line x1={left} x2={width - RIGHT} y1={y(value)} y2={y(value)} className="stroke-line/45" />
                <text x={left - 8} y={y(value) + 4} textAnchor="end" className="num fill-ink-2 text-xs">
                  {formatEurWhole(value)}
                </text>
              </g>
            ))}
            {/* The stake: the one grid line at full strength, its amount in the main text colour. */}
            <line x1={left} x2={width - RIGHT} y1={baselineY} y2={baselineY} className="stroke-line" />
            <text x={left - 8} y={baselineY + 4} textAnchor="end" className="num fill-ink text-xs font-medium">
              {formatEurWhole(baseline)}
            </text>

            {[...series].reverse().map((item) => {
              const style = STYLE[item.id];
              const path = item.values.map((value, index) => `${index === 0 ? "M" : "L"}${x(index).toFixed(1)} ${y(value).toFixed(1)}`).join(" ");
              return item.values.length > 1 ? (
                <path
                  key={item.id}
                  d={path}
                  fill="none"
                  className={style.stroke}
                  strokeWidth="2"
                  strokeLinejoin="round"
                  strokeLinecap="round"
                  strokeDasharray={style.dash}
                />
              ) : null;
            })}

            {active !== null ? <line x1={x(active)} x2={x(active)} y1={TOP} y2={HEIGHT - BOTTOM} className="stroke-ink-2/60" /> : null}

            {endLabels.map(({ item, text, dotX, dotY, labelY }) => (
              <g key={item.id}>
                <circle cx={dotX} cy={dotY} r="4" className={cx(STYLE[item.id].fill, "stroke-card")} strokeWidth="2" />
                <text x={dotX + 10} y={labelY + 4} className={cx("num fill-ink text-xs", item.id === "player" ? "font-semibold" : "font-normal")}>
                  {text}
                </text>
              </g>
            ))}

            {active !== null
              ? series.map((item) => {
                  const value = item.values[active];
                  return value === undefined || (active === item.values.length - 1 && item.values.length > 1) ? null : (
                    <circle key={item.id} cx={x(active)} cy={y(value)} r="4" className={cx(STYLE[item.id].fill, "stroke-card")} strokeWidth="2" />
                  );
                })
              : null}

            <text x={left} y={HEIGHT - 7} className="fill-ink-2 text-xs">
              {pointLabel(labels, 0, "short")}
            </text>
            {lastIndex > 0 && x(lastIndex) - left > 96 ? (
              <text x={x(lastIndex)} y={HEIGHT - 7} textAnchor="middle" className="fill-ink-2 text-xs">
                {pointLabel(labels, lastIndex, "short")}
              </text>
            ) : null}
          </svg>
        ) : null}

        <div
          role="status"
          className={cx(
            "pointer-events-none absolute top-1 z-10 rounded-control border border-line bg-raised px-2.5 py-2 text-xs shadow-float",
            "transition-opacity duration-100 ease-out",
            active !== null ? "opacity-100" : "opacity-0",
          )}
          style={active === null ? { left: 8 } : flip ? { right: Math.max(8, width - x(active) + 12) } : { left: x(active) + 12 }}
        >
          {active !== null ? (
            <>
              <p className="mb-1 whitespace-nowrap font-semibold text-ink">{pointLabel(labels, active, "weekday")}</p>
              <ul className="m-0 flex list-none flex-col gap-1 p-0">
                {series.map((item) => {
                  const value = item.values[active];
                  if (value === undefined) return null;
                  const changePct = (value / baseline - 1) * 100;
                  return (
                    <li key={item.id} className="flex items-center gap-2 whitespace-nowrap">
                      <svg viewBox="0 0 14 8" width="14" height="8" aria-hidden="true">
                        <path d="M0 4h14" className={STYLE[item.id].stroke} strokeWidth="2" strokeDasharray={STYLE[item.id].dash} fill="none" />
                      </svg>
                      <span className="num font-semibold text-ink">{formatEur(value)}</span>
                      <span className="text-ink-2">{item.name}</span>
                      <Delta value={changePct} digits={1} className="ml-auto pl-2">
                        {formatPct(changePct)}
                      </Delta>
                    </li>
                  );
                })}
              </ul>
            </>
          ) : null}
        </div>
      </div>

      <p className="mt-1 flex-none text-xs text-ink-2">
        {count <= 1
          ? emptyHint
          : `Le trait horizontal est ta mise de départ (${formatEurWhole(baseline)}) : au-dessus, tu gagnes ; en dessous, tu perds.`}
      </p>
    </div>
  );
}
