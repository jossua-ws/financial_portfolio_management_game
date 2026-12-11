/**
 * How figures, dates and lists are written in the French sentences of the debrief: the conventions of
 * the interface (apps/web/src/lib/format.ts), so that a figure reads the same in the analysis and on
 * the rest of the page. A comma for decimals, a narrow no-break space between thousands, a no-break
 * space before "€", "$", "%" and a counted noun, and a real minus sign ("−"), never the hyphen of the
 * keyboard. A value that rounds to zero is written without a sign: "−0,0 %" never appears.
 */
import type { BotProfileId, Currency } from "@portfolio-game/engine";
import { formatFrenchDate } from "../sessions/period.ts";

/** No-break space (U+00A0): between a number and its unit. */
export const NBSP = " ";
/** Narrow no-break space (U+202F): what `Intl` puts between thousands in French. */
export const NARROW_NBSP = " ";
/** The minus sign (U+2212). */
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

/**
 * A number with `digits` decimals. The sign is decided on the value as it is displayed, and written
 * by hand: `Intl` would write a hyphen, and a sign in front of a zero. With `signed`, a positive
 * value carries its "+".
 */
function number(value: number, digits: number, signed = false): string {
  const factor = 10 ** digits;
  const shown = Math.round(value * factor) / factor;
  const body = fixed(digits).format(Math.abs(shown));
  if (shown < 0) return MINUS + body;
  return signed && shown > 0 ? `+${body}` : body;
}

/** Whether an amount is written without its cents: from 100 EUR on, or when it has none. */
function isWhole(amountEur: number): boolean {
  return Math.abs(amountEur) >= 100 || Number.isInteger(amountEur);
}

/**
 * "1 234 €", "12,34 €": a rounded amount, for a stake, a portfolio or an estimate. Cents are only
 * written under 100 EUR, where they matter. What a sale brought is written with `money` instead.
 */
export function euros(amountEur: number): string {
  return `${number(amountEur, isWhole(amountEur) ? 0 : 2)}${NBSP}€`;
}

/**
 * "384,70 €", "1 240,00 €": an amount to the cent, the way the interface writes every one of its
 * own. For the result of a sale, which the player can find to the cent in the list of orders.
 */
export function money(amountEur: number): string {
  return `${number(amountEur, 2)}${NBSP}€`;
}

/** The same with its sign: "+384,70 €", "−133,65 €". Zero has none. */
export function signedMoney(amountEur: number): string {
  return `${number(amountEur, 2, true)}${NBSP}€`;
}

/** "5,2 %", "100 %". The value is already a percentage: 5.2 means 5.2 %. A round value is written without its decimal. */
export function percent(value: number): string {
  const round = Math.abs(value - Math.round(value)) < 0.05;
  return `${number(value, round ? 0 : 1)}${NBSP}%`;
}

/** "60 %": for a threshold of the rules, which is a round number. */
export function wholePercent(value: number): string {
  return `${number(value, 0)}${NBSP}%`;
}

/** "+5,2 %", "−3,4 %", "0,0 %". */
export function signedPercent(value: number): string {
  return `${number(value, 1, true)}${NBSP}%`;
}

/** A difference between two percentages: "2,1 points", "1,0 point". */
export function points(value: number): string {
  const size = Math.abs(value);
  return `${number(size, 1)}${NBSP}${size < 2 ? "point" : "points"}`;
}

/** A plain figure with at most one decimal: "2", "2,5". */
export function figure(value: number): string {
  return number(value, Number.isInteger(value) ? 0 : 1);
}

/** A price in the currency the asset is quoted in: "63 328 $", "68,40 $", "0,5123 $". */
export function price(value: number, currency: Currency): string {
  const size = Math.abs(value);
  return `${number(value, size >= 1000 ? 0 : size >= 1 ? 2 : 4)}${NBSP}${currency === "USD" ? "$" : "€"}`;
}

/** "3 mars 2020", the way the interface writes its dates. */
export function day(isoDate: string): string {
  return formatFrenchDate(isoDate);
}

/** "3 jours", "1 jour": `count` with the right form of the noun. */
export function count(value: number, singular: string, plural: string): string {
  return `${number(value, 0)}${NBSP}${value < 2 ? singular : plural}`;
}

/** "une fois", "3 fois"; with `capital`, "Une fois" to open a sentence. */
export function times(value: number, capital = false): string {
  if (value === 1) return capital ? "Une fois" : "une fois";
  return `${number(value, 0)}${NBSP}fois`;
}

/** "Apple", "Apple et LVMH", "Apple, LVMH et Bitcoin". */
export function list(items: readonly string[]): string {
  if (items.length <= 1) return items[0] ?? "";
  return `${items.slice(0, -1).join(", ")} et ${items.at(-1)}`;
}

const BOT_NAMES: Record<BotProfileId, string> = { prudent: "Prudent", balanced: "Équilibré", aggressive: "Agressif" };

/** "Prudent", "Équilibré", "Agressif": the names the interface gives the three bots. */
export function botName(profile: BotProfileId): string {
  return BOT_NAMES[profile];
}

/**
 * A text somebody else wrote (an AI), set the way the server writes its own: the hyphen that stands
 * for a minus in front of a number becomes the minus sign, and the space before "€", "$" and "%"
 * no longer breaks. Nothing else is touched: a hyphen inside a word ("stop-loss") or between two
 * figures stays what it is.
 */
export function typeset(text: string): string {
  return text.replace(/(^|[^\p{L}\p{N}])-(?=\d)/gu, `$1${MINUS}`).replace(/(\d) (?=[€$%])/g, `$1${NBSP}`);
}

/**
 * `text` cut to `max` characters, on a word when it can be, with an ellipsis. The debrief's fields
 * have a maximal length in the protocol: nothing longer may be stored or sent.
 */
export function clip(text: string, max: number): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > max * 0.6 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}
