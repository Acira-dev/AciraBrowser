// THE WAY HOME (the founder, 24 Dec 2026: leaving is the opening played back). A pop-up grows out of the pressed place: its clip opens on a spring from a small seed there to 104 px beyond the plate.
// So the plate is whole as soon as the clip has passed its farthest edge, and what the spring does after that is settling nobody sees. Closing plays exactly the seen part backwards: the same
// keyframes, the same curve, reversed, starting where the opening had just uncovered the plate, so the clip moves on the plate from the first frame after the press and ends in the pressed place.
// (It used to wait 65 ms while only the rows dimmed, and then the empty plate went at full size in 25 to 45 ms: tests/menu-close-rows-first.test.ts, filmed on C3.)
import { springAt, springEasing, type SpringSpec } from './springs';

/** The numbers one may want to turn. `homePlateFadeFrom`: the share of the way home after which the plate begins to fade (it stays dense until the clip is nearly home, so no word of the page is seen
 *  through the rows, M01; its fade ends with the clip, so no stub stands at the button). `homeRowsGoneBy`: the rows dim over the way and are gone by this share, never later than the plate begins to
 *  thin. `homeMinMs`: a small pop-up still takes a time one sees. `homeStretch`: the length, as a share of the opening's own. */
export const homePlateFadeFrom = .7, homeRowsGoneBy = .7, homeMinMs = 96, homeStretch = 1;
/** A close that begins while the pop-up is still opening goes on from where the clip stands (read from the running animation) on this curve: it starts moving at once and ends in the pressed place. */
export const homeTurn = [.4, 0, 1, 1] as const;

export interface Homeward { /** How long the way home takes: what one sees. */ ms: number; /** The opening's whole spring, stretched as the way home is. */ duration: number; /** Its hidden settling, skipped: the reversed animation starts this far in. */ skip: number; /** The opening's own curve. */ easing: string }

/** The way home for a pop-up of `width` x `height` that opened from `origin` (0..1 on each axis) with this spring and kick: `seed` is the clip's size at the pressed place, `reach` how far beyond the
 *  plate it opens. */
export function homeward(spec: SpringSpec, velocity: number, width: number, height: number, origin: { x: number; y: number }, seed: number, reach: number): Homeward {
  const { duration, easing } = springEasing(spec, 1, velocity), kick = Math.round(velocity * 20) / 20; // the same rounding as the curve's own
  // the farthest edge of the plate from the pressed place: when the clip has passed it, the plate is whole
  const far = Math.max(0, Math.max(origin.x * width, (1 - origin.x) * width, origin.y * height, (1 - origin.y) * height) - seed / 2), edge = far / (far + reach);
  let shown = duration;
  for (let t = 0; t <= duration; t += 1) if (springAt(spec, 0, 1, t / 1000, kick).value >= edge) { shown = t; break; }
  const by = Math.max(1, homeMinMs / Math.max(1, shown)) * homeStretch;
  return { ms: Math.round(shown * by), duration: duration * by, skip: (duration - shown) * by, easing };
}
