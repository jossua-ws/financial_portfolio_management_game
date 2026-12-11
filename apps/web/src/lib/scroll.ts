/**
 * Moving to another part of the page that is on screen. An anchor link (`href="#analyse"`) does it
 * too, but each click then adds a step to the browser's history, and "back" walks through every
 * part read before it leaves the page. These links are part of the page, not places of their own:
 * they scroll, and the history is left alone.
 */
import type { MouseEvent } from "react";

/**
 * Brings the element of that id into view, in whichever box scrolls it (the page, or the right
 * column of a game), and moves the keyboard focus to it when it can take it (`tabIndex={-1}`), so
 * that the next Tab continues from there.
 */
export function showSection(id: string): void {
  const target = document.getElementById(id);
  if (!target) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  target.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  if (target.tabIndex === -1) target.focus({ preventScroll: true });
}

/**
 * The props of a link to a part of the same page: a real link (it can be copied, and it works
 * before the script does) whose click scrolls without touching the history.
 */
export function sectionLink(id: string): { href: string; onClick: (event: MouseEvent<HTMLAnchorElement>) => void } {
  return {
    href: `#${id}`,
    onClick: (event) => {
      // A click that asks for a new tab or a new window is left to the browser.
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) return;
      event.preventDefault();
      showSection(id);
    },
  };
}
