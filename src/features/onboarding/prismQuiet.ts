/** Words that stand on the setup's light itself (Skip setup, the welcome's lines, the language) stay readable at every moment of the moving scene.
 *
 * An element inside the stage marked `data-prism-quiet` asks the scene to hold its light down where it stands: around its box, in a wide soft pool, the light
 * is let through only up to a fixed brightness (dark) or never falls under one (light). A beam still crosses there in its own colour, it is only dimmer, the way
 * a beam loses strength in thicker haze; nothing is drawn behind the words. The bound holds whatever the time, the language or the window's size, so the inks
 * can be reckoned against it (tests/setup-words-readable.test.ts).
 *
 * PrismField hands the boxes to the shader's last pass; LightField (no WebGL2) lays the same pools over its canvas. */

/** How many boxes the scene takes (a shader array has a fixed length). */
export const QUIET_MAX = 8;
/** Relative luminance the dark scene never passes under the words, and the light scene never falls below. */
export const QUIET_TOP = 0.1;
export const QUIET_FLOOR = 0.62;
/** How far the pool reaches beyond the box before the light is its full self again (CSS px). */
export const QUIET_REACH = 180;
/** A box arrives and leaves within about this time (seconds), with its words. */
const EASE = 0.12;

export type Quiet = {
  /** left, top, right, bottom of each box in CSS px from the canvas's top left. */
  boxes: Float32Array;
  /** 0..1 per box. */
  on: Float32Array;
  /** One frame's step; true while something still moves. */
  step: (dt: number) => boolean;
  stop: () => void;
};

/** Follows the marked elements of the canvas's stage. `changed` is called when a box appeared, moved or went (a still scene paints once more). */
export function trackQuiet(node: HTMLCanvasElement, jump: boolean, changed: () => void): Quiet {
  const stage = node.parentElement || node;
  const boxes = new Float32Array(QUIET_MAX * 4),
    on = new Float32Array(QUIET_MAX),
    held: (HTMLElement | null)[] = Array(QUIET_MAX).fill(null);
  let first = true;
  const read = () => {
    const marked = [...stage.querySelectorAll<HTMLElement>("[data-prism-quiet]")];
    const frame = node.getBoundingClientRect();
    for (let i = 0; i < QUIET_MAX; i++)
      if (held[i] && !marked.includes(held[i]!)) {
        sizes.unobserve(held[i]!);
        held[i] = null;
      }
    for (const el of marked) {
      let slot = held.indexOf(el);
      if (slot < 0) {
        // An empty place, the most faded one first.
        for (let i = 0; i < QUIET_MAX; i++) if (!held[i] && (slot < 0 || on[i] < on[slot])) slot = i;
        if (slot < 0) break;
        held[slot] = el;
        on[slot] = first || jump ? 1 : 0;
        sizes.observe(el);
      }
      const box = el.getBoundingClientRect();
      boxes[slot * 4] = box.left - frame.left;
      boxes[slot * 4 + 1] = box.top - frame.top;
      boxes[slot * 4 + 2] = box.right - frame.left;
      boxes[slot * 4 + 3] = box.bottom - frame.top;
    }
    if (marked.length) first = false;
    changed();
  };
  let pending = 0;
  const later = () => {
    if (!pending) pending = requestAnimationFrame(() => ((pending = 0), read()));
  };
  const sizes = new ResizeObserver(later);
  sizes.observe(node);
  const moves = new MutationObserver(later);
  moves.observe(stage, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["data-prism-quiet"] });
  read();
  return {
    boxes,
    on,
    step: (dt) => {
      let moving = false;
      for (let i = 0; i < QUIET_MAX; i++) {
        const goal = held[i] ? 1 : 0;
        if (on[i] === goal) continue;
        on[i] = jump || Math.abs(goal - on[i]) < 0.004 ? goal : goal + (on[i] - goal) * Math.exp(-dt / EASE);
        moving = true;
      }
      return moving;
    },
    stop: () => {
      cancelAnimationFrame(pending);
      sizes.disconnect();
      moves.disconnect();
    },
  };
}
