/** The progress line's redraws (14.7, battery). Between two answers the line and its knob glide for 1 s on a straight line (now-playing.css). Run smooth, the
 * compositor drew the window at every refresh for as long as something played with the card open, for a move of about a hundredth of a pixel a frame on a track of
 * a few minutes. The same glide is now walked in steps of at most a quarter of a device pixel, and the compositor draws only when a step is taken: a long track
 * takes a few steps a second, a short one more. The steps are centred on the smooth line (each is taken half a step early), so what is drawn is never more than an
 * eighth of a device pixel from it; a glide that starts while the one before is still running starts from where the line is drawn, another eighth at most.
 * A glide that would need a step at about every refresh (a jump: a seek, a very short sound) is left smooth. A drag has no glide, and a new track's own
 * 420 ms ease is not this one: both are as before. */
export const LINE_STEP_PX = .25;
/** From this many steps a second on (a 120 Hz screen's refreshes), stepping would save nothing: the glide stays smooth. */
export const LINE_SMOOTH_STEPS = 120;
const GLIDE_MS = 1000;

/** The timing for a glide that moves `devicePx` device pixels in its second, or null to leave it as it is. */
export function lineSteps(devicePx: number): { easing: string; delay: number } | null {
  const steps = Math.ceil(Math.abs(devicePx) / LINE_STEP_PX);
  if (!(steps > 0) || steps >= LINE_SMOOTH_STEPS) return null;
  return { easing: `steps(${steps}, end)`, delay: -GLIDE_MS / 2 / steps };
}

/** Called after the card's `--np-pos` has changed, before the frame is drawn: gives the glide that this change started its steps. `ratio` is the new position,
 * 0 to 1. Reading the animations starts the glide, at its first instant, so the knob's place now is where it starts from. */
export function stepTheLine(rail: HTMLElement, ratio: number, scale = window.devicePixelRatio || 1): void {
  const knob = rail.querySelector<HTMLElement>('.np-knob'), fill = rail.querySelector<HTMLElement>('.np-fill');
  if (!knob || !fill || typeof knob.getAnimations !== 'function') return;
  const fresh = [knob, fill].flatMap(el => el.getAnimations()).filter(run => {
    const timing = run.effect?.getTiming();
    return (run as CSSTransition).transitionProperty === 'transform' && timing?.duration === GLIDE_MS && timing.easing === 'linear' && !(Number(run.currentTime) > 1);
  });
  if (!fresh.length) return;
  // The knob's box is the line's whole travel (the knob rides its left edge, the fill's end moves with it). Its width as laid out, unrounded: `offsetWidth` is a
  // whole number, and half a pixel out is as much as the line moves in a second.
  const style = getComputedStyle(knob), from = new DOMMatrixReadOnly(style.transform).m41;
  const timing = lineSteps((ratio * parseFloat(style.width) - from) * scale);
  if (timing) for (const run of fresh) run.effect!.updateTiming(timing);
}
