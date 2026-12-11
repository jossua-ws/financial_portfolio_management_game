/**
 * The period of a custom or a quick game, and how it is written for the player.
 * Dates are ISO strings "YYYY-MM-DD"; nothing here reads the clock.
 */
import { addDays, isoDateToUtcMs, utcMsToIsoDate } from "../data/dates.ts";

/**
 * The same day of the month, `months` later (or earlier when negative). A month too short to have
 * that day gives its last one: 31 January plus one month is 28 or 29 February.
 */
export function addMonths(date: string, months: number): string {
  const from = new Date(isoDateToUtcMs(date));
  const firstOfTarget = Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + months, 1);
  const target = new Date(firstOfTarget);
  const lastDay = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0)).getUTCDate();
  target.setUTCDate(Math.min(from.getUTCDate(), lastDay));
  return utcMsToIsoDate(target.getTime());
}

/** Last day of a game that starts on `start` and lasts `months`: the eve of the same day, `months` later. */
export function periodEnd(start: string, months: number): string {
  return addDays(addMonths(start, months), -1);
}

/** The latest start whose period of `months` still ends on or before `latestEnd`. */
export function latestStart(latestEnd: string, months: number): string {
  let start = addMonths(addDays(latestEnd, 1), -months);
  // Months differ in length: the same day, months earlier, can be a few days off either way.
  // Step back until the period really fits...
  while (periodEnd(start, months) > latestEnd) start = addDays(start, -1);
  // ...then forward as long as it still does. The 29th, the 30th and the 31st of January all end
  // their month on the last day of February: counting back from that day only finds the first of them.
  for (let next = addDays(start, 1); periodEnd(next, months) <= latestEnd; next = addDays(next, 1)) start = next;
  return start;
}

const FRENCH_DATE = new Intl.DateTimeFormat("fr-FR", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

/** "3 mars 2015", "2 sept. 2015": the way the interface writes its own dates. */
export function formatFrenchDate(date: string): string {
  return FRENCH_DATE.format(isoDateToUtcMs(date));
}

/** "3 mars 2015 – 2 sept. 2015" */
export function formatPeriod(start: string, end: string): string {
  return `${formatFrenchDate(start)} – ${formatFrenchDate(end)}`;
}
