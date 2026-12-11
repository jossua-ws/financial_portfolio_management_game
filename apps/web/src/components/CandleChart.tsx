/**
 * Candlestick chart of one asset: everything visible so far (warm-up history included), markers on
 * the player's executions, and a level line for each pending limit or stop order.
 *
 * One price axis. Hovering, or moving with the arrow keys once the chart has focus, reads a day in
 * a tooltip; the latest session is also written out under the chart, so no value needs the tooltip.
 */
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { KeyboardEvent } from "react";
import { CandlestickSeries, ColorType, CrosshairMode, LineStyle, createChart, createSeriesMarkers } from "lightweight-charts";
import type {
  AutoscaleInfo,
  CandlestickData,
  IChartApi,
  IPriceLine,
  ISeriesApi,
  ISeriesMarkersPluginApi,
  MouseEventParams,
  SeriesMarker,
  Time,
  UTCTimestamp,
} from "lightweight-charts";
import type { Bar, Fill, Order } from "@portfolio-game/engine";
import type { InstrumentView } from "@portfolio-game/protocol";
import { readChartPalette } from "../lib/chartPalette.ts";
import { formatDay, formatNumber, formatPct, formatPrice, formatQty, priceDigits } from "../lib/format.ts";
import { ADJUSTED_PRICES_HELP, fillKindLabel, hasAdjustedPrices, orderKindLabel } from "../lib/labels.ts";
import { Delta, cx } from "./ui.tsx";

interface Point {
  /** Index in the session's `days`. */
  day: number;
  iso: string;
  time: UTCTimestamp;
  bar: Bar;
  /** Close of the previous session of this asset, when there is one. */
  previousClose: number | null;
}

function toTimestamp(iso: string): UTCTimestamp {
  return (Date.parse(`${iso}T00:00:00Z`) / 1000) as UTCTimestamp;
}

function timeKey(time: Time): number | null {
  if (typeof time === "number") return time;
  if (typeof time === "string") return Date.parse(`${time}T00:00:00Z`) / 1000;
  return Date.UTC(time.year, time.month - 1, time.day) / 1000;
}

const RANGES = [
  { id: "1m", label: "1 mois", days: 31 },
  { id: "3m", label: "3 mois", days: 92 },
  { id: "6m", label: "6 mois", days: 183 },
  { id: "all", label: "Tout", days: null },
] as const;

type RangeId = (typeof RANGES)[number]["id"];

/** Bars left empty to the right of the last candle, so that it does not stick to the price axis. */
const RIGHT_GAP_BARS = 3;

/**
 * How far beyond the visible candles the price axis stretches to show an order level, as a share
 * of the candles' own range. A level farther than that stays off the chart rather than flatten it.
 */
const LEVEL_REACH = 1;

/** Under this many pixels per candle, the markers keep their arrow and lose their word. */
const MARKER_TEXT_MIN_SPACING = 6;

const HELP_KEY = "portfolio-game.candle-help";

const HELP_TOGGLE = "-my-3 inline-flex min-h-11 items-center rounded-sm text-xs text-accent-soft underline desk:my-0 desk:min-h-0";

/**
 * The explanation of candles is shown until the player says "Compris", and stays hidden afterwards.
 * `null` until the player has chosen: shown then, except in a low window where it would cover the
 * candles it explains (there it waits behind its link).
 */
function readHelpShown(): boolean | null {
  try {
    const stored = window.localStorage.getItem(HELP_KEY);
    return stored === null ? null : stored !== "0";
  } catch {
    return null;
  }
}

interface Hover {
  index: number;
  /** Horizontal position of the day in the chart, in pixels. */
  x: number;
  width: number;
}

export interface CandleChartProps {
  instrument: InstrumentView;
  /** The session's visible days (ISO dates). */
  days: readonly string[];
  /** Bars of this asset aligned on `days`; null when its market was closed. */
  bars: ReadonlyArray<Bar | null>;
  /** The player's executions on this asset. */
  fills: readonly Fill[];
  /** Pending orders on this asset. */
  orders: readonly Order[];
  /** Where the game screen pins its left part (the `pin` variant), take the height the parent leaves instead of a fixed one. */
  fill?: boolean;
  className?: string;
}

export function CandleChart({ instrument, days, bars, fills, orders, fill = false, className }: CandleChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<IChartApi | null>(null);
  const seriesRef = useRef<ISeriesApi<"Candlestick"> | null>(null);
  const markersRef = useRef<ISeriesMarkersPluginApi<Time> | null>(null);
  const linesRef = useRef<IPriceLine[]>([]);
  const levelsRef = useRef<number[]>([]);
  const shownRef = useRef<{ id: string; count: number }>({ id: "", count: 0 });
  const pointsRef = useRef<Point[]>([]);
  const [hover, setHover] = useState<Hover | null>(null);
  /** The period last asked for; null once the player has dragged the chart to a view of their own. */
  const [range, setRange] = useState<RangeId | null>("3m");
  const rangeRef = useRef<RangeId | null>(range);
  rangeRef.current = range;
  const [dense, setDense] = useState(false);
  const [helpShown, setHelpShown] = useState(readHelpShown);
  const helpId = useId();
  const showHelp = (shown: boolean): void => {
    setHelpShown(shown);
    try {
      window.localStorage.setItem(HELP_KEY, shown ? "1" : "0");
    } catch {
      // Not remembered: the choice still holds until the page is reloaded.
    }
  };

  const points = useMemo<Point[]>(() => {
    const list: Point[] = [];
    let previousClose: number | null = null;
    bars.forEach((bar, day) => {
      const iso = days[day];
      if (!bar || iso === undefined) return;
      list.push({ day, iso, time: toTimestamp(iso), bar, previousClose });
      previousClose = bar.c;
    });
    return list;
  }, [bars, days]);
  pointsRef.current = points;

  const currency = instrument.quoteCcy;
  const lastPoint = points.at(-1) ?? null;
  const digits = priceDigits(lastPoint?.bar.c ?? 1);
  // The prices of a share are adjusted for the splits that came later; a cryptocurrency has none.
  const adjusted = hasAdjustedPrices(instrument.assetClass);
  // The link that opens the explanation says that it also answers "why is this price so low?", from
  // 1280px: under it the link shares its line with the period buttons and must not push them down.
  const helpLabel = adjusted ? (
    <>
      <span className="xl:hidden">Comment lire ce graphique ?</span>
      <span className="hidden xl:inline">Comment lire ce graphique et ses cours ?</span>
    </>
  ) : (
    "Comment lire ce graphique ?"
  );

  // The chart is created once; data, markers and level lines are pushed to it by the effects below.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    const palette = readChartPalette();
    const chart = createChart(container, {
      autoSize: true,
      layout: {
        background: { type: ColorType.Solid, color: palette.card },
        textColor: palette.ink2,
        fontSize: 12,
        fontFamily: palette.fontFamily,
        attributionLogo: false,
      },
      grid: {
        vertLines: { visible: false },
        horzLines: { color: palette.grid, style: LineStyle.Solid },
      },
      // `entireTextOnly`: a label that would be cut by the top or the bottom edge is left out.
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.14, bottom: 0.1 }, entireTextOnly: true },
      timeScale: { borderColor: palette.grid, rightOffset: RIGHT_GAP_BARS, minBarSpacing: 1.5, fixLeftEdge: true },
      crosshair: {
        mode: CrosshairMode.Magnet,
        vertLine: { color: palette.hairline, width: 1, style: LineStyle.Solid, labelBackgroundColor: palette.raised },
        horzLine: { color: palette.hairline, width: 1, style: LineStyle.Solid, labelBackgroundColor: palette.raised },
      },
      localization: {
        locale: "fr-FR",
        timeFormatter: (time: Time) => {
          const key = timeKey(time);
          return key === null ? "" : formatDay(new Date(key * 1000).toISOString().slice(0, 10), "weekday");
        },
      },
      // The page scrolls with the wheel and with a vertical swipe; the chart pans with a horizontal drag.
      handleScroll: { mouseWheel: false, pressedMouseMove: true, horzTouchDrag: true, vertTouchDrag: false },
      handleScale: { mouseWheel: false, pinch: true, axisPressedMouseMove: { time: true, price: false }, axisDoubleClickReset: true },
    });
    const series = chart.addSeries(CandlestickSeries, {
      upColor: palette.up,
      downColor: palette.down,
      wickUpColor: palette.up,
      wickDownColor: palette.down,
      borderVisible: false,
      // The last price is drawn as a neutral level line below: white text on the candle colours is too faint.
      priceLineVisible: false,
      lastValueVisible: false,
      // The price axis also makes room for the levels of the pending orders, as long as they are near the candles.
      autoscaleInfoProvider: (original: () => AutoscaleInfo | null) => {
        const info = original();
        if (!info || !info.priceRange) return info;
        let { minValue, maxValue } = info.priceRange;
        const reach = (maxValue - minValue) * LEVEL_REACH;
        for (const level of levelsRef.current) {
          if (level < minValue && level >= minValue - reach) minValue = level;
          if (level > maxValue && level <= maxValue + reach) maxValue = level;
        }
        return { ...info, priceRange: { minValue, maxValue } };
      },
    });
    chartRef.current = chart;
    seriesRef.current = series;
    markersRef.current = createSeriesMarkers(series, []);
    shownRef.current = { id: "", count: 0 };

    const onCrosshair = (param: MouseEventParams<Time>): void => {
      if (param.time === undefined || !param.point) {
        setHover(null);
        return;
      }
      const key = timeKey(param.time);
      const index = pointsRef.current.findIndex((point) => point.time === key);
      if (index < 0) {
        setHover(null);
        return;
      }
      setHover({ index, x: param.point.x, width: container.clientWidth });
    };
    chart.subscribeCrosshairMove(onCrosshair);

    // Zoomed out, candles are a few pixels apart: the words under the markers would pile up.
    const onRange = (visible: { from: number; to: number } | null): void => {
      if (!visible) return;
      const spacing = container.clientWidth / Math.max(1, visible.to - visible.from);
      setDense(spacing < MARKER_TEXT_MIN_SPACING);
    };
    chart.timeScale().subscribeVisibleLogicalRangeChange(onRange);

    // When its box gets wider or narrower the chart keeps the width of its candles, so it would show
    // more or fewer days than the period whose button is pressed: that period is shown again.
    let width = container.clientWidth;
    let frame = 0;
    const resizeObserver = new ResizeObserver(() => {
      if (container.clientWidth === width) return;
      width = container.clientWidth;
      cancelAnimationFrame(frame);
      // One frame later: the chart has taken its new size by then.
      frame = requestAnimationFrame(() => {
        const asked = rangeRef.current;
        if (chartRef.current === chart && asked !== null) showRange(chart, pointsRef.current, asked);
      });
    });
    resizeObserver.observe(container);

    return () => {
      resizeObserver.disconnect();
      cancelAnimationFrame(frame);
      chart.timeScale().unsubscribeVisibleLogicalRangeChange(onRange);
      chart.unsubscribeCrosshairMove(onCrosshair);
      chart.remove();
      chartRef.current = null;
      seriesRef.current = null;
      markersRef.current = null;
      linesRef.current = [];
    };
  }, []);

  // Candles. A new asset replaces the data; new days of the same asset are appended.
  useEffect(() => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series) return;
    const shown = shownRef.current;
    const toData = (point: Point): CandlestickData<Time> => ({
      time: point.time,
      open: point.bar.o,
      high: point.bar.h,
      low: point.bar.l,
      close: point.bar.c,
    });
    if (shown.id !== instrument.id || points.length < shown.count || shown.count === 0) {
      const minMove = 1 / 10 ** digits;
      // On the axis, cents are noise next to a price in the thousands; the exact price is written above the chart.
      const axisDigits = (lastPoint?.bar.c ?? 0) >= 1000 ? 0 : digits;
      series.applyOptions({ priceFormat: { type: "price", precision: digits, minMove } });
      chart.applyOptions({ localization: { priceFormatter: (price: number) => formatNumber(price, { digits: axisDigits }) } });
      series.setData(points.map(toData));
      showRange(chart, points, "3m");
      setRange("3m");
      setHover(null);
    } else {
      for (const point of points.slice(shown.count)) series.update(toData(point));
    }
    shownRef.current = { id: instrument.id, count: points.length };
    // `lastPoint` is read only when the asset changes: its identity changes with every new day.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [instrument.id, points, digits]);

  // Markers on the executions: an arrow and a word, in the text colour. The shape tells buy from sell.
  useEffect(() => {
    const plugin = markersRef.current;
    if (!plugin) return;
    const palette = readChartPalette();
    const known = new Set(points.map((point) => point.day));
    // One marker per day and side: several purchases on the same day read as "Achats ×2", not as a pile of labels.
    const counts = new Map<string, { day: number; side: "buy" | "sell"; count: number }>();
    for (const fill of fills) {
      if (!known.has(fill.day)) continue;
      const key = `${fill.day}-${fill.side}`;
      const entry = counts.get(key);
      if (entry) entry.count += 1;
      else counts.set(key, { day: fill.day, side: fill.side, count: 1 });
    }
    const markers: SeriesMarker<Time>[] = [...counts.values()]
      .sort((a, b) => a.day - b.day)
      .map(({ day, side, count }) => ({
        time: toTimestamp(days[day] ?? ""),
        position: side === "buy" ? ("belowBar" as const) : ("aboveBar" as const),
        shape: side === "buy" ? ("arrowUp" as const) : ("arrowDown" as const),
        color: palette.ink,
        // The arrow alone when the view is too dense for words: up under the candle is a buy, down above it a sale.
        ...(dense ? {} : { text: side === "buy" ? (count > 1 ? `Achats ×${count}` : "Achat") : count > 1 ? `Ventes ×${count}` : "Vente" }),
      }));
    plugin.setMarkers(markers);
  }, [fills, points, days, dense]);

  // Level lines: the last close, then one per pending limit or stop order.
  useEffect(() => {
    const series = seriesRef.current;
    if (!series) return;
    const palette = readChartPalette();
    for (const line of linesRef.current) series.removePriceLine(line);
    const lines: IPriceLine[] = [];
    if (lastPoint) {
      lines.push(
        series.createPriceLine({
          price: lastPoint.bar.c,
          color: palette.hairline,
          lineWidth: 1,
          lineStyle: LineStyle.Dotted,
          axisLabelVisible: true,
          axisLabelColor: palette.raised,
          axisLabelTextColor: palette.ink,
          title: "",
        }),
      );
    }
    const levels: number[] = [];
    for (const order of orders) {
      const price = order.type === "stop" ? order.stopPrice : order.type === "limit" ? order.limitPrice : undefined;
      if (price === undefined) continue;
      levels.push(price);
      lines.push(
        series.createPriceLine({
          price,
          color: palette.ink2,
          lineWidth: 1,
          lineStyle: LineStyle.Dashed,
          axisLabelVisible: true,
          axisLabelColor: palette.raised,
          axisLabelTextColor: palette.ink,
          title: orderKindLabel(order),
        }),
      );
    }
    linesRef.current = lines;
    levelsRef.current = levels;
    // Creating a line already redraws the chart; this asks the price axis to fit the new levels.
    chartRef.current?.priceScale("right").applyOptions({ autoScale: true });
  }, [orders, lastPoint]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    const chart = chartRef.current;
    const series = seriesRef.current;
    if (!chart || !series || points.length === 0) return;
    if (event.key === "Escape") {
      chart.clearCrosshairPosition();
      setHover(null);
      return;
    }
    const current = hover?.index ?? points.length;
    let next: number;
    if (event.key === "ArrowLeft") next = Math.max(0, current - 1);
    else if (event.key === "ArrowRight") next = Math.min(points.length - 1, current + 1);
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = points.length - 1;
    else return;
    event.preventDefault();
    const point = points[next];
    if (!point) return;
    // Bring the day into view before placing the crosshair on it.
    const range = chart.timeScale().getVisibleLogicalRange();
    if (range && (next < range.from || next > range.to)) {
      const span = range.to - range.from;
      const from = Math.max(-0.5, next - span / 2);
      chart.timeScale().setVisibleLogicalRange({ from, to: from + span });
    }
    chart.setCrosshairPosition(point.bar.c, point.time, series);
    const x = chart.timeScale().timeToCoordinate(point.time) ?? 0;
    setHover({ index: next, x, width: containerRef.current?.clientWidth ?? 0 });
  };

  const hovered = hover ? (points[hover.index] ?? null) : null;
  const hoveredFills = hovered ? fills.filter((fill) => fill.day === hovered.day) : [];
  const flip = hover ? hover.x > hover.width * 0.55 : false;

  return (
    <div className={className}>
      <div className="relative mb-2 flex flex-none flex-wrap items-center justify-between gap-2">
        {helpShown !== false ? (
          // In a low window the explanation opens over the top of the chart instead of taking its
          // height, and only once asked for.
          <p
            id={helpId}
            className={cx(
              "max-w-[72ch] text-xs text-ink-2",
              fill ? "short:absolute short:left-0 short:top-full short:z-20 short:mt-1 short:rounded-control short:border short:border-line short:bg-raised short:px-3 short:py-2 short:text-ink short:shadow-float" : null,
              fill && helpShown === null ? "short:hidden" : null,
            )}
          >
            Chaque bougie est une journée : verte si le cours a fini plus haut qu'à l'ouverture, rouge s'il a fini plus bas. Le trait
            fin va du plus bas au plus haut. Touche ou survole une bougie pour lire sa journée (au clavier : flèches gauche et droite).{" "}
            {/* A share price from years ago can look absurdly low: said here, where the price is read, and not only in the footer. */}
            {adjusted ? `${ADJUSTED_PRICES_HELP} ` : null}
            <button type="button" onClick={() => showHelp(false)} className={HELP_TOGGLE}>
              Compris, masquer
            </button>
          </p>
        ) : (
          <button type="button" id={helpId} onClick={() => showHelp(true)} className={HELP_TOGGLE}>
            {helpLabel}
          </button>
        )}
        {fill && helpShown === null ? (
          <span className="hidden short:block">
            <button type="button" onClick={() => showHelp(true)} className={HELP_TOGGLE}>
              {helpLabel}
            </button>
          </span>
        ) : null}
        <div className="flex overflow-hidden rounded-control border border-line short:ml-auto" role="group" aria-label="Période affichée">
          {RANGES.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => {
                const chart = chartRef.current;
                if (chart) showRange(chart, points, option.id);
                setRange(option.id);
              }}
              aria-pressed={option.id === range}
              className={cx(
                "h-11 border-l border-line px-3 text-xs transition-colors duration-150 ease-out",
                "first:border-l-0 hover:bg-raised hover:text-ink focus-visible:focus-ring-inset desk:h-8",
                option.id === range ? "bg-raised font-semibold text-ink" : "font-medium text-ink-2",
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      {/* Where the layout decides the height, the candles take what is left, and never less than 7rem:
          under that the curve of the portfolio gives up its own room first (see the game screen). */}
      <div className={fill ? "relative pin:min-h-[7rem] pin:flex-1" : "relative"}>
        <div
          ref={containerRef}
          tabIndex={0}
          role="group"
          aria-label={`Graphique en chandeliers de ${instrument.name}`}
          aria-describedby={helpId}
          onKeyDown={onKeyDown}
          onPointerMove={(event) => {
            // A drag (mouse button held, or a finger) pans the chart: no preset period describes the view any more.
            if (event.buttons !== 0 && range !== null) setRange(null);
          }}
          onBlur={() => {
            chartRef.current?.clearCrosshairPosition();
            setHover(null);
          }}
          className={cx("h-[280px] w-full rounded-control sm:h-[340px]", fill ? "pin:absolute pin:inset-0 pin:h-auto" : "xl:h-[420px]")}
        />
        {points.length === 0 ? (
          <p className="absolute inset-0 flex items-center justify-center px-6 text-center text-ink-2">
            Cet actif n'a pas encore coté sur la période affichée.
          </p>
        ) : null}
        <div
          role="status"
          className={cx(
            "pointer-events-none absolute top-2 z-10 rounded-control border border-line bg-raised px-2.5 py-2 text-xs shadow-float",
            "transition-opacity duration-100 ease-out",
            hovered ? "opacity-100" : "opacity-0",
          )}
          style={
            hover
              ? flip
                ? { right: Math.max(8, hover.width - hover.x + 14) }
                : { left: Math.max(8, hover.x + 14) }
              : { left: 8 }
          }
        >
          {hovered ? (
            <>
              <p className="mb-1 whitespace-nowrap font-semibold text-ink">{formatDay(hovered.iso, "weekday")}</p>
              <dl className="num grid grid-cols-[auto_auto] gap-x-3 whitespace-nowrap">
                <dt className="text-ink-2">Ouverture</dt>
                <dd className="text-right text-ink">{formatPrice(hovered.bar.o, currency)}</dd>
                <dt className="text-ink-2">Plus haut</dt>
                <dd className="text-right text-ink">{formatPrice(hovered.bar.h, currency)}</dd>
                <dt className="text-ink-2">Plus bas</dt>
                <dd className="text-right text-ink">{formatPrice(hovered.bar.l, currency)}</dd>
                <dt className="text-ink-2">Clôture</dt>
                <dd className="text-right font-semibold text-ink">{formatPrice(hovered.bar.c, currency)}</dd>
                {hovered.previousClose !== null ? (
                  <>
                    <dt className="text-ink-2">Variation</dt>
                    <dd className="flex justify-end">
                      <Delta value={(hovered.bar.c / hovered.previousClose - 1) * 100} digits={1}>
                        {formatPct((hovered.bar.c / hovered.previousClose - 1) * 100)}
                      </Delta>
                    </dd>
                  </>
                ) : null}
              </dl>
              {hoveredFills.map((fill) => (
                <p key={fill.orderId} className="num mt-1 whitespace-nowrap border-t border-line pt-1 text-ink">
                  {fillKindLabel(fill)} : {formatQty(fill.qty)} à {formatPrice(fill.price, currency)}
                </p>
              ))}
            </>
          ) : null}
        </div>
      </div>

      {lastPoint ? (
        // In a low window the candles need this line's room, and the tooltip of the last candle says the same.
        <p className={cx("num mt-2 flex-none text-xs text-ink-2", fill ? "short:hidden" : null)}>
          Dernière séance, {formatDay(lastPoint.iso, "short")} : ouverture {formatPrice(lastPoint.bar.o, currency)}, plus haut{" "}
          {formatPrice(lastPoint.bar.h, currency)}, plus bas {formatPrice(lastPoint.bar.l, currency)}, clôture{" "}
          <span className="font-semibold text-ink">{formatPrice(lastPoint.bar.c, currency)}</span>.
        </p>
      ) : null}
    </div>
  );
}

/** Shows the last `range` of history, ending a few bars after the latest candle. */
function showRange(chart: IChartApi, points: readonly Point[], rangeId: RangeId): void {
  const last = points.at(-1);
  if (!last) return;
  const range = RANGES.find((candidate) => candidate.id === rangeId);
  let first = 0;
  if (range && range.days !== null) {
    const from = last.time - range.days * 86_400;
    const index = points.findIndex((point) => point.time >= from);
    first = index < 0 ? 0 : index;
  }
  chart.timeScale().setVisibleLogicalRange({ from: first - 0.5, to: points.length - 1 + RIGHT_GAP_BARS });
}
