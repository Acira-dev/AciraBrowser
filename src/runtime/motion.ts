/**
 * Reduce motion, as the interface and main see it (13.5).
 *
 * The person's own choice always wins. Until they have made one, Reduce motion is on while the window is drawn in software
 * (no graphics acceleration: a glide runs at about 5 frames a second there) and off otherwise. `reducedMotionChosen` is written by the
 * settings reducer the first time anything sets `reducedMotion`; a profile saved before 13.5 has `reducedMotion: false` and no marker,
 * which is read as "never chosen".
 * 14.9 (tester on Windows, 10 Dec: "the animation seems to locked at none because i have them turned off in windows can it be ungrouped
 * from that"): the operating system's own Reduce motion is a DEFAULT too, like software drawing: it turns motion off until the person
 * picks in Settings > Appearance > Animation (or Accessibility > Reduce motion). Before, it won over every pick, so the control could
 * show Premium and nothing moved. A pick of None, or a profile that never picked, is as before.
 */
export interface MotionSettings { reducedMotion?: boolean; reducedMotionChosen?: boolean }

export function effectiveReducedMotion(settings: MotionSettings, osReduced: boolean, softwareDrawing: boolean): boolean {
  return !!(settings.reducedMotion || ((osReduced || softwareDrawing) && !settings.reducedMotionChosen));
}

/** Whether the person has picked motion on (Premium or Fast) over the operating system's Reduce motion: the interface then sets
 * `data-system-motion="ignored"` on its document root, and every rule and check that reads the system's preference directly
 * (`@media (prefers-reduced-motion: reduce)`, sharedMotion's systemReducedMotion) stands aside. A pick of None leaves them as they are. */
export function systemMotionIgnored(settings: MotionSettings): boolean {
  return !!(settings.reducedMotionChosen && !settings.reducedMotion);
}
