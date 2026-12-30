/** The player chip at the end of the tab row (components/MediaChip.tsx) takes its room over half a second, and gives it back the same way. The strip reads its own width, so while the chip was growing it saw a
 *  new width on every frame, started every tab's width motion again each time, and the tabs made room only after the chip had stopped: until then the + ran over the last tab and hid it (seen on film, 15.1).
 *  So the strip lays its tabs out for the width it will END with, once, in the frame the chip starts; both then move on one curve (tab-motion.css), and two things that share a curve and fit at both ends fit
 *  all the way. */
let chip: { node: HTMLElement; width: number } | null = null;
const listeners = new Set<() => void>();

/** The chip's slot and the width it is on its way to; null when the slot leaves the row. */
export function takeStripRoom(node: HTMLElement | null, width = 0) { chip = node && { node, width }; listeners.forEach(run => run()); }
export function onStripRoom(run: () => void) { listeners.add(run); return () => { listeners.delete(run); }; }
/** The px the chip has still to take from the strip (more than 0 while it grows, less while it leaves, 0 at rest). */
export function stripRoomPending(read: (node: HTMLElement) => number = node => parseFloat(getComputedStyle(node).width) || 0): number { return chip ? chip.width - read(chip.node) : 0; }

/** The width the strip lays its tabs out for: its own, less what the chip has still to take. While the chip moves, a pixel of rounding is no new width (it would start every tab's motion again): null, keep the last. */
export function stripWidth(own: number, pending: number, last: number): number | null {
  const next = Math.max(0, Math.round(own - pending));
  return Math.abs(pending) > .01 && Math.abs(next - last) < 2 ? null : next;
}
