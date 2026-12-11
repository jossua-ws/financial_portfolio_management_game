/**
 * The demonstration last opened on this browser. A demonstration left by the home button goes on
 * existing on the server (there is one at a time, until another one replaces it), but the server
 * never lists it: it is not a game of the history. So the page where demonstrations are chosen
 * could not offer to go back to it. Its id is kept here, and that page asks the server whether it
 * is still there (`ApiClient.getSession` answers for a demonstration too).
 *
 * The real application and the development sample share a browser: each keeps its own.
 */
const KEY = "portfolio-game.demo";

function keyOf(base: string): string {
  return `${KEY}${base}`;
}

/** The id of the demonstration to offer again, or null. */
export function rememberedDemo(base: string): string | null {
  try {
    const stored = window.localStorage.getItem(keyOf(base));
    return stored !== null && stored !== "" ? stored : null;
  } catch {
    // Storage can be unavailable (private mode): nothing is offered, nothing breaks.
    return null;
  }
}

export function rememberDemo(base: string, sessionId: string): void {
  try {
    window.localStorage.setItem(keyOf(base), sessionId);
  } catch {
    // Not remembered: the demonstration still runs.
  }
}

/** Forgets the demonstration: it was left for good, it ended, or the server no longer has it. */
export function forgetDemo(base: string): void {
  try {
    window.localStorage.removeItem(keyOf(base));
  } catch {
    // Nothing was kept.
  }
}
