/**
 * French spacing that must not break a line. In French a space comes before ":", ";", "?", "!" and
 * "»", after "«", inside a number ("10 000") and before its unit ("10 000 €", "21 %"); a line that
 * ends on that space starts the next one with a lone ":" or cuts an amount in two.
 *
 * The sentences of the interface are written with ordinary spaces, as anyone types them, in the
 * components, in the wording modules and by the server. Rather than ask every one of them to carry
 * invisible characters, the rule is applied once, where the text reaches the screen: every text
 * node of the page gets its ties (`keepSpacesTied`). The amounts written by `lib/format.ts`
 * already carry theirs.
 */

import { NBSP } from "./format.ts";

/**
 * - a space before ":", ";", "?", "!" or "»", when it follows a word;
 * - the space after "«";
 * - the space between the groups of a number, and between a number and "€", "$" or "%".
 */
const BREAKABLE = /(?<=\S) (?=[:;?!»])|(?<=«) (?=\S)|(?<=\d) (?=\d{3}(?!\d))|(?<=\d) (?=[€$%])/g;

/** The same text with a non-breaking space wherever French spacing forbids a line break. */
export function tieSpaces(text: string): string {
  return text.includes(" ") ? text.replace(BREAKABLE, NBSP) : text;
}

function tieNode(node: Node): void {
  if (node.nodeType === Node.TEXT_NODE) {
    const text = node.nodeValue ?? "";
    const tied = tieSpaces(text);
    // Written only when something changes: the observer below hears its own writes.
    if (tied !== text) node.nodeValue = tied;
    return;
  }
  if (node.nodeType !== Node.ELEMENT_NODE) return;
  const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT);
  for (let current = walker.nextNode(); current !== null; current = walker.nextNode()) tieNode(current);
}

/**
 * Ties the spaces of every text shown under `root`, now and whenever a text appears or changes.
 * Only text nodes are touched, and only their spaces: React never reads a text back from the page,
 * so what it renders next is not affected, and a text it writes again is tied again before the
 * browser paints it. Returns the function that stops it.
 */
export function keepSpacesTied(root: Node): () => void {
  tieNode(root);
  const observer = new MutationObserver((records) => {
    for (const record of records) {
      if (record.type === "characterData") tieNode(record.target);
      else for (const added of record.addedNodes) tieNode(added);
    }
  });
  observer.observe(root, { subtree: true, childList: true, characterData: true });
  return () => observer.disconnect();
}
