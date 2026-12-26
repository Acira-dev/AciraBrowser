// SPDX-License-Identifier: AGPL-3.0-only
/* R101 UI-14: the New Tab box in Ask Acira, as numbers. Pure: no DOM, no React (tests/composer-geometry.test.ts).
 *
 *   rest      the browser's own search box: 48px, one row.
 *   composer  the same box grown to two rows inside its own border: the words on top (15/24, one line is 24px) and the controls row under them (28px).
 *             One line of words = 77px. It adds a line (24px) at a time with the text, up to `maxLines` lines (about 40% of the page, never more than 12 lines), then the words scroll inside.
 *   artwork   the picture under the box gives way when it would be squeezed below `ARTWORK_KEEP` of the height it had at rest, and comes back with
 *             a little hysteresis so it never flickers at the threshold. */

/** The box's own line: 15px type on a 24px line (new-tab-page.css .nt-search). */
export const LINE = 24;
/** From the box's top edge (inside its 1px border) to the first line's top: puts the first line's centre where the 48px box's text sits (24px from the top), so entering Ask Acira moves no word. */
export const ROW_TOP = 18;
/** Between the last line of words and the controls row. */
export const ROW_GAP = 8;
/** The controls row: the panel composer's own 28px keys (+, the AI with its name, the mode, send), so the box and the chat's box are one thing and the hand-off lands on the same keys (24 Dec: they were 40px with corner 14, the send 28 beside them). */
export const CONTROLS = 28;
/** Under the controls row, inside the border. */
export const ROW_BOTTOM = 12;
/** The box has no border any more (the drawing's glass edge is an inset light): the person's Active border still draws its ring over it. */
export const BORDERS = 0;
/** Everything of the composer that is not a line of words. */
export const CHROME = ROW_TOP + ROW_GAP + CONTROLS + ROW_BOTTOM + BORDERS;
/** The resting search box's height. */
export const REST = 48;
/** The most lines the composer shows before the words scroll inside. */
export const MAX_LINES = 12;
/** ... and the most of the page's height it takes (the lines cap above applies too). */
export const MAX_SHARE = 0.4;
/** A page so short that the share would leave less than this many lines still gets this many. */
export const MIN_LINES = 3;

const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value));

/** The most lines of words the composer shows on a page `pageHeight` px tall. */
export function maxLines(pageHeight: number): number {
  const room = Number.isFinite(pageHeight) && pageHeight > 0 ? pageHeight : 0;
  return clamp(Math.floor((room * MAX_SHARE - CHROME) / LINE), MIN_LINES, MAX_LINES);
}

/** The height transition of the box, in ms at animation speed 1 (composer-box.css reads the same number): the box grows into the composer and folds back out of it in this time, and nothing else moves. */
export const BOX_MS = 460;

export interface ComposerBox {
  /** The lines the box shows (what the words need, up to the most). */
  lines: number;
  /** The height of the words' row: from the box's top edge (inside its border) to the controls row (ROW_TOP + the lines + ROW_GAP). The controls sit right under it, and are shown by the box's own height growing past it. */
  row1: number;
  /** The box's height in px, border included: whole lines, so no line is ever cut in half. */
  height: number;
  /** The words need more lines than fit: they scroll inside the box. */
  scrolls: boolean;
  /** The most lines this page allows. */
  max: number;
}

/** The composer's box for words that need `lines` lines on a page `pageHeight` px tall. */
export function composerBox(lines: number, pageHeight: number): ComposerBox {
  const max = maxLines(pageHeight), need = Math.max(1, Math.floor(Number(lines)) || 1), shown = Math.min(need, max);
  return { lines: shown, row1: ROW_TOP + ROW_GAP + shown * LINE, height: CHROME + shown * LINE, scrolls: need > max, max };
}

/** How many lines a block of text `textHeight` px tall is (the mirror's height over the line). */
export const linesOf = (textHeight: number): number => Math.max(1, Math.round((Number(textHeight) || 0) / LINE));

/** The picture's own height at rest on a roomy page: 640px wide, 16:9 (new-tab-page.css .nt-frame-wrap max-width 640). A page with more room than this never shows it taller. */
export const ARTWORK_REST_MAX = 360;
/** The picture keeps this share of the height it had at rest: below it, it is a thumbnail, and it leaves instead (the box takes the room). */
export const ARTWORK_KEEP = 0.75;
/** Once it has left, it needs this much more room to come back. */
export const ARTWORK_HYSTERESIS = 24;

/** The room the picture needs to stay (or to come back when it is gone). `rest`: the room it had with the box at its resting height. */
export function artworkNeed(rest: number, shown: boolean): number {
  return Math.min(ARTWORK_REST_MAX, Math.max(0, rest)) * ARTWORK_KEEP + (shown ? 0 : ARTWORK_HYSTERESIS);
}

/** Does the picture stay? `free`: the room it has with the box at the height it is heading to; `rest`: the room it had at rest; `shown`: whether it is on screen now. */
export function artworkFits(free: number, rest: number, shown: boolean): boolean {
  return free >= artworkNeed(rest, shown);
}

/** The composer's phases: off (the resting box), on (the grown box), folding (the box is shrinking back to 48px with the composer's layout kept: the controls row is covered by the box's own bottom edge as it rises, the words stay where they are; BOX_MS later it is `off`). */
export type ComposerPhase = 'off' | 'on' | 'folding';
/** The phase after `ai` (Ask Acira now) or after the fold's own timer (`folded`). Entering is at once; leaving goes through `folding` so nothing is rebuilt while the box is still shrinking. */
export function nextPhase(phase: ComposerPhase, event: { ai: boolean } | { folded: true }): ComposerPhase {
  if ('folded' in event) return phase === 'folding' ? 'off' : phase;
  if (event.ai) return 'on';
  return phase === 'on' ? 'folding' : phase;
}
