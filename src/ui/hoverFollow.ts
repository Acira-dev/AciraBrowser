/**
 * The hover follows rows that slide under a pointer at rest (14.9, founder, 9 Dec: "the x always when closing tabs etc is so glitchy").
 *
 * Chromium works out what the pointer is over again on input, on a scroll and after a layout (Blink's MouseEventManager: "content under the mouse
 * changed"), never because something moved by a transform. The sidebar's rows slide on the compositor (useFlip: transform animations, no layout), so
 * after a close (the x, a middle click, Cmd+W) the row that slid away from under a still pointer kept the hover, and its x, while the row now under
 * the pointer had neither, for the whole slide (about 300 ms at Premium speed); then both changed in one frame (measured in the hidden rig:
 * qa/b149-tab-close-x). A second click in that time pressed a row whose x was not there yet.
 *
 * Chromium's own tab strip has the browser window synthesise a mouse move when its tabs have moved (views' SynthesizeMouseMoveEvent). The
 * interface cannot send itself input, but it can give Chromium its reason to look again: while rows slide, one tiny layout per frame, of a 1 px
 * box that is laid out on its own (contain: strict) and drawn nowhere. Chromium then reads :hover again in that frame, at the pointer's place,
 * against where the rows are drawn now, so the hover (and with it the x) moves to the row that is under the pointer in the frame it gets there.
 * Nothing runs while nothing moves or the pointer is not over the list (the caller asks only then); calls during a slide extend it.
 */
let probe: HTMLElement | null = null;
let until = 0;
let frame = 0;
let odd = false;

const make = (doc: Document) => {
  const box = doc.createElement('i');
  box.setAttribute('aria-hidden', 'true');
  Object.assign(box.style, { position: 'fixed', left: '0', top: '0', width: '1px', height: '1px', contain: 'strict', opacity: '0', pointerEvents: 'none', visibility: 'hidden' });
  doc.body.append(box);
  return box;
};

/** Keep the hover on what is under the pointer for the next `ms` milliseconds (a slide's length). */
export function followHover(ms: number, doc: Document = document): void {
  if (!(ms > 0) || !doc.body) return;
  until = Math.max(until, performance.now() + ms);
  if (frame) return;
  const tick = (now: number) => {
    if (!probe || !probe.isConnected) probe = make(doc);
    odd = !odd;
    probe.style.width = odd ? '2px' : '1px';
    frame = now < until ? requestAnimationFrame(tick) : 0;
  };
  frame = requestAnimationFrame(tick);
}

/** For the tests: is a follow running, and until when. */
export const followingHover = () => ({ running: frame !== 0, until });
