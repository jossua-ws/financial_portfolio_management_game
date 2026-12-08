/**
 * Colours for the canvas chart, read from the design tokens at run time.
 * A canvas cannot use CSS variables, and no component writes a colour by hand.
 */

export interface ChartPalette {
  up: string;
  down: string;
  ink: string;
  ink2: string;
  line: string;
  card: string;
  raised: string;
  /** Grid lines: the border colour, attenuated. */
  grid: string;
  /** Crosshair hairlines: the secondary text colour, attenuated. */
  hairline: string;
  fontFamily: string;
}

const TOKENS = {
  up: "--chart-up",
  down: "--chart-down",
  ink: "--chart-ink",
  ink2: "--chart-ink-2",
  line: "--chart-line",
  card: "--chart-card",
  raised: "--chart-raised",
} as const;

/** Resolves a custom property to an `rgb(r, g, b)` string the chart library can parse. */
function resolve(probe: HTMLElement, property: string): [number, number, number] {
  probe.style.color = `var(${property})`;
  const match = /rgba?\(\s*(\d+)[,\s]+(\d+)[,\s]+(\d+)/.exec(getComputedStyle(probe).color);
  if (!match) return [0, 0, 0];
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function rgb([r, g, b]: [number, number, number], alpha = 1): string {
  return alpha >= 1 ? `rgb(${r}, ${g}, ${b})` : `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

let cached: ChartPalette | null = null;

export function readChartPalette(): ChartPalette {
  if (cached) return cached;
  const probe = document.createElement("span");
  probe.style.display = "none";
  document.body.appendChild(probe);
  const read = (key: keyof typeof TOKENS): [number, number, number] => resolve(probe, TOKENS[key]);
  const line = read("line");
  const ink2 = read("ink2");
  const palette: ChartPalette = {
    up: rgb(read("up")),
    down: rgb(read("down")),
    ink: rgb(read("ink")),
    ink2: rgb(ink2),
    line: rgb(line),
    card: rgb(read("card")),
    raised: rgb(read("raised")),
    grid: rgb(line, 0.45),
    hairline: rgb(ink2, 0.6),
    fontFamily: getComputedStyle(document.body).fontFamily,
  };
  probe.remove();
  cached = palette;
  return palette;
}
