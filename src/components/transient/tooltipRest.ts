/** A tooltip opens only for a pointer that really moved onto its control (trial 38, the founder's window pictures: the sidebar button folded the
 * sidebar to Mini, the toolbar slid, the All open tabs button came to lie under the pointer that never moved, and half a second later its tip
 * opened over the address). Chromium sends a pointerover when the layout moves a control under a resting pointer, at the pointer's last
 * position; a pointer that moves onto a control sends it at a new position. So: a pointerover where the pointer already was arms nothing and
 * the control waits; the next real move while the pointer is still on it arms it as usual (no new pointerover is sent then). A press forgets
 * the waiting control. The spot is the pointer's place on the screen, not in the page: a zoom or a moved window under a resting pointer is not
 * a move either. Keyboard focus and the info buttons' clicks never pass through here. */
export interface PointerSpot { x: number; y: number }

const STILL = .5;
const same = (a: PointerSpot | null, b: PointerSpot) => a !== null && Math.abs(a.x - b.x) < STILL && Math.abs(a.y - b.y) < STILL;

export function restGate<T>() {
  let last: PointerSpot | null = null, waiting: T | null = null;
  return {
    /** A pointerover on a control: 'arm' when the pointer moved there; 'wait' when the control came under a pointer that stayed where it was. */
    over(el: T, spot: PointerSpot): 'arm' | 'wait' {
      if (same(last, spot)) { waiting = el; return 'wait'; }
      last = spot; waiting = null;
      return 'arm';
    },
    /** A pointermove: the waiting control, once the pointer really moved and is still on it (`on`); null otherwise. */
    move(spot: PointerSpot, on: (el: T) => boolean): T | null {
      const moved = !same(last, spot);
      last = spot;
      if (!moved || waiting === null) return null;
      const el = waiting;
      waiting = null;
      return on(el) ? el : null;
    },
    /** A press: the pointer is here, and nothing waits. */
    press(spot: PointerSpot): void { last = spot; waiting = null; },
    /** The control that waits, if any. */
    waiting(): T | null { return waiting; },
  };
}
