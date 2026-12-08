/**
 * Calendar-date helpers. Dates are ISO strings "YYYY-MM-DD", which compare correctly as plain strings.
 * Nothing here reads the clock: callers pass the instant they care about.
 */

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DAY_MS = 86_400_000;

export interface DateRange {
  /** Inclusive. */
  from: string;
  /** Inclusive. */
  to: string;
}

export function isIsoDate(value: string): boolean {
  if (!ISO_DATE.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function assertIsoDate(value: string, label: string): void {
  if (!isIsoDate(value)) throw new RangeError(`${label} must be an ISO date YYYY-MM-DD, got "${value}"`);
}

/** Epoch milliseconds of 00:00 UTC on that date. */
export function isoDateToUtcMs(date: string): number {
  return Date.parse(`${date}T00:00:00Z`);
}

export function utcMsToIsoDate(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function addDays(date: string, days: number): string {
  return utcMsToIsoDate(isoDateToUtcMs(date) + days * DAY_MS);
}

/** Number of calendar days in a range, both ends included: 1 for a single day, 0 or less when inverted. */
export function daysInRange(range: DateRange): number {
  return Math.round((isoDateToUtcMs(range.to) - isoDateToUtcMs(range.from)) / DAY_MS) + 1;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

/**
 * The calendar date of an instant as seen in an IANA time zone.
 * This is how a bar gets its date: Yahoo stamps EUR/USD bars at midnight London time, which is
 * 23:00 UTC of the previous day in summer, so slicing the UTC date would be off by one.
 */
export function isoDateInTimeZone(epochMs: number, timeZone: string): string {
  let formatter = formatters.get(timeZone);
  if (!formatter) {
    // Throws a RangeError on an unknown time zone.
    formatter = new Intl.DateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" });
    formatters.set(timeZone, formatter);
  }
  let year = "";
  let month = "";
  let day = "";
  for (const part of formatter.formatToParts(epochMs)) {
    if (part.type === "year") year = part.value;
    else if (part.type === "month") month = part.value;
    else if (part.type === "day") day = part.value;
  }
  return `${year.padStart(4, "0")}-${month}-${day}`;
}

/**
 * The parts of `target` that no range of `covered` contains, in ascending order.
 * `covered` may be unsorted and overlapping.
 */
export function subtractRanges(target: DateRange, covered: readonly DateRange[]): DateRange[] {
  if (target.from > target.to) return [];
  const sorted = [...covered].sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
  const gaps: DateRange[] = [];
  let cursor = target.from;
  for (const range of sorted) {
    if (cursor > target.to) break;
    if (range.to < cursor) continue;
    if (range.from > target.to) break;
    if (range.from > cursor) gaps.push({ from: cursor, to: addDays(range.from, -1) });
    cursor = addDays(range.to, 1);
  }
  if (cursor <= target.to) gaps.push({ from: cursor, to: target.to });
  return gaps;
}
