/**
 * The frame, the two columns and the right column of the game screen, shared by a game and a
 * demonstration. With two columns and a window tall enough (the `pin` variant), the frame fills the
 * height the page gives it and nothing in it grows past that: the bar and the messages keep their
 * height, the grid under them takes the rest, and only the right column scrolls.
 */
export const GAME_FRAME = "border-line bg-card shadow-float sm:rounded-card sm:border pin:flex pin:min-h-0 pin:flex-1 pin:flex-col pin:overflow-hidden";
export const GAME_GRID =
  "grid grid-cols-1 sm:grid-cols-[minmax(0,1.6fr)_minmax(280px,1fr)] xl:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] pin:min-h-0 pin:flex-1 pin:grid-rows-[minmax(0,1fr)]";
export const GAME_SIDE = "flex min-w-0 flex-col gap-6 border-t border-line p-3 sm:border-l sm:border-t-0 sm:p-4 pin:min-h-0 pin:scroll-column";

/**
 * What must stay in view at the bottom of the right column while the block above it is read or
 * filled in: the way to go on under a card of the bot, the button of the order ticket with its
 * total and its warnings. It sticks to the bottom of the column where the column scrolls, to the
 * bottom of the window where the page does (a phone), for as long as its block is on screen, and
 * the rest of the block scrolls under it. It spans the padding of the column: the negative margins
 * and the offset undo that padding.
 */
export const SIDE_FOOT = "sticky bottom-0 z-10 -mx-3 border-t border-line bg-card px-3 py-2 sm:-mx-4 sm:px-4 pin:-bottom-4";

/** The parts of the right column a link of the screen leads to (see `lib/scroll.ts`). */
export const TICKET_ID = "ticket";
export const FEED_ID = "fil";
