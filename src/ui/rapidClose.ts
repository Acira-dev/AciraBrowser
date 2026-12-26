/**
 * Closing tabs in a row with the x, without moving the pointer (14.9, founder, 9 Dec: "the x always when closing tabs etc is so glitchy").
 *
 * After an x press the strip keeps the tab widths while the pointer stays (Chromium's PrepareForCloseAt), so the next tab slides into the closed one's
 * place and its x arrives under the pointer, but only at the end of the slide: its x sits at its far end and travels the width of a tab with it
 * (about 430 ms on the strip's spring at Premium speed). A second press at the same place before that landed on the next tab's title and CHOSE it
 * (a plain press chooses a tab), the current tab's pill flew over, and the next press closed that one: close, choose, close.
 *
 * Chromium's tab strip (TabStrip::CloseTab): "If the tab is already closing, close the next tab. We do this so that the user can rapidly close tabs
 * by clicking the close button and not have the animations interfere with that." Its closing tab keeps its close button under the pointer for the
 * length of its animation; ours shrinks away, so the same rule is put as: while the tab an x press closed is still leaving the strip, a press where
 * that x was (within RAPID_REACH px) closes the next tab of the strip that is still open and not leaving (none: the press does nothing, as in
 * Chromium). The same in an icon-only strip: the closed tab was the current one and the tab shown next is the one before it (13.10's rule), so
 * the tab sliding in under the pointer is not the current one and has no x yet; a press there within the close still means "close again", as in
 * Chromium, whose closing tab keeps its button under the pointer for that time. A pinned tab's x puts it to sleep in place: nothing leaves, nothing follows.
 */
export const RAPID_REACH = 10;

export interface RapidClose {
  /** Where the x was pressed, in the strip's client coordinates. */
  x: number;
  y: number;
  /** The tab that press closed (or the last tab a rapid press closed). */
  id: string;
  /** The strip's tab order when the first of the presses came. */
  order: readonly string[];
}

/** What a press does while a rapid close may be under way: `hit` (the press is the next close: it must not reach the tab under it) and the tab to close (null: none left after it). */
export function rapidCloseTarget(last: RapidClose | null, press: { x: number; y: number }, leaving: (id: string) => boolean, open: (id: string) => boolean): { hit: boolean; next: string | null } {
  if (!last || !leaving(last.id) || !(Math.abs(press.x - last.x) <= RAPID_REACH) || !(Math.abs(press.y - last.y) <= RAPID_REACH)) return { hit: false, next: null };
  const from = last.order.indexOf(last.id);
  if (from < 0) return { hit: true, next: null };
  for (let index = from + 1; index < last.order.length; index++) {
    const id = last.order[index];
    if (open(id) && !leaving(id)) return { hit: true, next: id };
  }
  return { hit: true, next: null };
}
