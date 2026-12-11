/**
 * French number and date formats. Every amount carries a non-breaking space before its unit
 * and a real minus sign, never a hyphen.
 */
import type { Currency } from "@portfolio-game/engine";

export const NBSP = " ";
export const MINUS = "−";

const numberFormats = new Map<number, Intl.NumberFormat>();

function fixed(digits: number): Intl.NumberFormat {
  let format = numberFormats.get(digits);
  if (!format) {
    format = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: digits, maximumFractionDigits: digits });
    numberFormats.set(digits, format);
  }
  return format;
}

/** Rounds to `digits` decimals and turns a negative zero into a plain zero. */
function rounded(value: number, digits: number): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor + 0;
}

/** -1, 0 or 1 once the value is rounded the way it is displayed: "−0,0 %" never appears. */
export function directionOf(value: number, digits = 2): -1 | 0 | 1 {
  if (!Number.isFinite(value)) return 0;
  const shown = rounded(value, digits);
  return shown > 0 ? 1 : shown < 0 ? -1 : 0;
}

/**
 * How many decimals two different numbers need to be seen to differ, starting from `digits`.
 * A figure shown beside the level it is compared with must not contradict the comparison: "le RSI
 * (79,6) reste sous 80", never "(80) reste sous 80". Two numbers that are the same (to a rounding
 * error), or that no reasonable number of decimals tells apart, keep `digits`.
 */
export function digitsApart(a: number, b: number, digits: number, extra = 4): number {
  if (!Number.isFinite(a) || !Number.isFinite(b)) return digits;
  if (Math.abs(a - b) <= 1e-9 * Math.max(Math.abs(a), Math.abs(b))) return digits;
  for (let candidate = digits; candidate <= digits + extra; candidate++) {
    if (rounded(a, candidate) !== rounded(b, candidate)) return candidate;
  }
  return digits;
}

interface NumberOptions {
  digits?: number;
  /** Writes "+" in front of a positive value. A negative value always carries its minus sign. */
  signed?: boolean;
}

export function formatNumber(value: number, { digits = 2, signed = false }: NumberOptions = {}): string {
  if (!Number.isFinite(value)) return "–";
  const direction = directionOf(value, digits);
  const body = fixed(digits).format(Math.abs(rounded(value, digits)));
  if (direction < 0) return MINUS + body;
  return signed && direction > 0 ? `+${body}` : body;
}

const SYMBOLS: Record<Currency, string> = { EUR: "€", USD: "$" };

/** "1 240,00 €", "352,53 $", "−12,40 €". */
export function formatMoney(value: number, currency: Currency, options: NumberOptions = {}): string {
  return `${formatNumber(value, options)}${NBSP}${SYMBOLS[currency]}`;
}

export function formatEur(value: number, options: NumberOptions = {}): string {
  return formatMoney(value, "EUR", options);
}

/** A quoted price: two decimals, four under one unit (XRP trades around 0,25 $). */
export function formatPrice(value: number, currency: Currency): string {
  return formatMoney(value, currency, { digits: priceDigits(value) });
}

export function priceDigits(value: number): number {
  return Math.abs(value) >= 1 ? 2 : 4;
}

/** "+4,2 %", "−2,8 %", "0,0 %". Signed by default: a percentage is almost always a change. */
export function formatPct(value: number, { digits = 1, signed = true }: NumberOptions = {}): string {
  return `${formatNumber(value, { digits, signed })}${NBSP}%`;
}

/** A fee or interest rate given as a fraction: 0.001 becomes "0,1 %". */
export function formatRate(fraction: number): string {
  return `${rateFormat.format(rounded(fraction * 100, 2))}${NBSP}%`;
}

const rateFormat = new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: 2 });

const quantityFormats = [0, 2, 4, 6].map(
  (digits) => new Intl.NumberFormat("fr-FR", { minimumFractionDigits: 0, maximumFractionDigits: digits }),
);

/** Fractional quantities: as many decimals as the size needs, no trailing zeros. */
export function formatQty(qty: number): string {
  if (!Number.isFinite(qty)) return "–";
  const size = Math.abs(qty);
  const format = size >= 1000 ? quantityFormats[1] : size >= 1 ? quantityFormats[2] : quantityFormats[3];
  return (qty < 0 ? MINUS : "") + (format ?? fixed(4)).format(size);
}

/** A whole amount with its unit, for suggested amounts and axis ticks: "10 000 €". */
export function formatEurWhole(value: number): string {
  return formatMoney(value, "EUR", { digits: 0 });
}

/* ------------------------------------------------------------------------------------------- dates */

const dayFormats = {
  /** "3 févr." */
  short: new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", timeZone: "UTC" }),
  /** "3 févr. 2020" */
  medium: new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" }),
  /** "lun. 3 févr." */
  weekdayShort: new Intl.DateTimeFormat("fr-FR", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" }),
  /** "lun. 3 févr. 2020" */
  weekday: new Intl.DateTimeFormat("fr-FR", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
    timeZone: "UTC",
  }),
  /** "lundi 3 février 2020" */
  long: new Intl.DateTimeFormat("fr-FR", {
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }),
  /** "févr. 2020" */
  month: new Intl.DateTimeFormat("fr-FR", { month: "short", year: "numeric", timeZone: "UTC" }),
};

export type DayStyle = keyof typeof dayFormats;

function parseIsoDay(iso: string): Date | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const ms = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(ms) ? new Date(ms) : null;
}

/** Formats an ISO day ("2020-02-03"). A label that is not a date (a mystery game's "Jour 12") is returned as is. */
export function formatDay(iso: string, style: DayStyle = "medium"): string {
  const date = parseIsoDay(iso);
  return date ? dayFormats[style].format(date) : iso;
}

const timestampFormat = new Intl.DateTimeFormat("fr-FR", {
  day: "numeric",
  month: "short",
  year: "numeric",
  hour: "2-digit",
  minute: "2-digit",
});

/** A wallet movement or a game's end, in the player's own time zone: "8 déc. 2026 à 20:29". */
export function formatTimestamp(iso: string): string {
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? timestampFormat.format(new Date(ms)) : iso;
}

/* ------------------------------------------------------------------------------------------ inputs */

/**
 * Reads what a French speaker types in an amount field: "1 234,56", "1234.56", "500".
 * Returns null when the text is empty or is not a number.
 */
export function parseDecimal(text: string): number | null {
  const compact = text.replace(/[\s  ]/g, "").replace(/[€$]/g, "");
  if (compact === "") return null;
  if (!/^\d*([.,]\d*)?$/.test(compact) || !/\d/.test(compact)) return null;
  const value = Number(compact.replace(",", "."));
  return Number.isFinite(value) ? value : null;
}

export type MoneyProblem =
  | "empty"
  /** Letters, several separators, anything that is not a number. */
  | "invalid"
  | "negative"
  | "zero"
  /** "1.500": fifteen hundred, or one and a half? The field asks instead of guessing. */
  | "ambiguous"
  /** More than two decimals: an amount in euros goes to the cent. */
  | "too_precise";

export type MoneyInput = { ok: true; value: number } | { ok: false; problem: MoneyProblem };

/**
 * The rule of every amount in euros typed in the interface:
 * - the decimal separator is the comma ("12,50"); spaces may group thousands ("1 500");
 * - a dot is accepted as a decimal separator when one or two digits follow it ("12.5", as a
 *   numeric keypad types it), but a dot followed by exactly three digits is refused as ambiguous;
 * - an amount goes to the cent, and is strictly positive.
 */
export function parseMoney(text: string): MoneyInput {
  const compact = text.replace(/[\s  ]/g, "").replace(/€/g, "");
  if (compact === "") return { ok: false, problem: "empty" };
  if (/^[-−]/.test(compact) && /^[-−]\d*([.,]\d*)?$/.test(compact)) return { ok: false, problem: "negative" };
  if (!/^\d*([.,]\d*)?$/.test(compact) || !/\d/.test(compact)) return { ok: false, problem: "invalid" };
  if (/^\d+\.\d{3}$/.test(compact)) return { ok: false, problem: "ambiguous" };
  if (/[.,]\d{3,}$/.test(compact)) return { ok: false, problem: "too_precise" };
  const value = Number(compact.replace(",", "."));
  if (!Number.isFinite(value)) return { ok: false, problem: "invalid" };
  return value > 0 ? { ok: true, value } : { ok: false, problem: "zero" };
}

/** What to tell the player about an amount that cannot be read. `example` is a valid amount for this field. */
export function moneyProblemText(problem: MoneyProblem, example: string): string {
  switch (problem) {
    case "empty":
      return `Indique un montant en euros, par exemple ${example}.`;
    case "negative":
      return "Un montant ne peut pas être négatif : écris-le sans le signe moins.";
    case "zero":
      return "Indique un montant supérieur à zéro.";
    case "ambiguous":
      return "Avec un point, ce montant peut se lire de deux façons. Écris 1500 pour mille cinq cents euros, ou 1,50 pour un euro cinquante.";
    case "too_precise":
      return "Un montant en euros va jusqu'au centime : deux chiffres après la virgule au maximum.";
    case "invalid":
      return `Écris le montant en chiffres, avec une virgule pour les centimes, par exemple ${example}.`;
  }
}

/** The text an amount field shows for a number: French decimal comma, no grouping, no trailing zeros beyond need. */
export function toInputText(value: number, maxDigits = 2): string {
  if (!Number.isFinite(value)) return "";
  const factor = 10 ** maxDigits;
  const floored = Math.floor(value * factor + 1e-9) / factor;
  return String(floored).replace(".", ",");
}

/**
 * A title as the server writes it ("Partie libre · 15 juil. 2008 – 14 janv. 2009"), tied where it
 * must not break: each separator stays with the word before it, and each date stays in one piece.
 * When the title takes several lines, none starts with "·" or "–" and none splits a date.
 */
export function tieSeparators(title: string): string {
  return title.replace(/(\d{1,2}(?:er)?) (\p{L}+\.?) (\d{4})/gu, "$1 $2 $3").replace(/ ([·–—]) /g, " $1 ");
}

/** The text a euro field shows for an amount: whole euros as they are, cents always on two digits ("6301,10"). Never rounded up. */
export function toMoneyInputText(value: number): string {
  if (!Number.isFinite(value)) return "";
  const cents = Math.floor(value * 100 + 1e-6);
  return cents % 100 === 0 ? String(cents / 100) : (cents / 100).toFixed(2).replace(".", ",");
}
