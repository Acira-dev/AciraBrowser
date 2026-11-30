/** One beat, 30 a second, for the small things that keep moving while sound plays. Each draws on a beat and not at every refresh of the screen, and because they all
 * ask the same beat their pictures land in the same frames: the window is drawn once for all of them, not once for each.
 * By time, never by counting frames: 30 a second on a 60, 90, 120 or 144 Hz screen. The grid starts on a frame and is kept on the screen's own frames, so no beat falls
 * between two of them where a hair of jitter would move it to one or the other (an uneven step is what a person would see). */
export const BEAT_MS = 1000 / 30;
/** A frame this little before a beat is that beat's frame: half the time between two frames of a 120 Hz screen. */
export const BEAT_EARLY_MS = 4;
/** Nobody has asked for this long: the grid starts again on the next frame that asks. */
export const BEAT_FORGET_MS = 250;

export interface Beat {
  /** The number of the beat that the frame with this time (the time `requestAnimationFrame` gives) belongs to. The same time gives the same answer to every caller, and
   * the number never goes back. */
  at(now: number): number;
  /** About when beat `n` falls, to sleep until it. */
  timeOf(n: number): number;
}

export function createBeat(): Beat {
  let anchor = 0, seen = -Infinity, index = -1;
  return {
    at(now) {
      if (now === seen) return index;
      if (now - seen > BEAT_FORGET_MS) anchor = now - (index + 1) * BEAT_MS;   // this frame is a beat, and the numbers go on
      seen = now;
      const n = Math.floor((now - anchor + BEAT_EARLY_MS) / BEAT_MS), off = now - anchor - n * BEAT_MS;
      if (Math.abs(off) <= BEAT_EARLY_MS) anchor += off / 8;   // follow the screen: its refresh is never exactly what it says
      return index = Math.max(index, n);
    },
    timeOf: n => anchor + n * BEAT_MS,
  };
}

/** The window's one beat. */
export const beat = createBeat();
