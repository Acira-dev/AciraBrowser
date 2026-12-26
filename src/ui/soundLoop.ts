import type { Beat } from './beat';

/** The sound bars' own loop (14.7, battery, the founder's choice): 10 steps a second, wherever they are shown, one loop for all of them. A step is every third beat of
 * the shared beat (ui/beat.ts), so it falls in a frame the Now Playing card's glow is drawn in too. Between steps the loop sleeps on a timer and asks for no frame.
 * Bars that are cross-fading (coming back after the window was away, or after a change of appearance) are painted on every beat until they have landed. */
export const SOUND_BEATS = 3;
/** The sleeping loop wakes this long before its step, in time to ask for the frame the step falls on. */
export const SOUND_WAKE_MS = 10;

/** Paints at this time in seconds; true while it still cross-fades. */
export type SoundPainter = (seconds: number) => boolean;

export interface SoundLoopHost {
  frame(callback: (now: number) => void): number; cancelFrame(id: number): void;
  later(callback: () => void, ms: number): number; cancelLater(id: number): void;
  now(): number; hidden(): boolean; beat: Beat;
}

export function createSoundLoop(host: SoundLoopHost) {
  const painters = new Set<SoundPainter>();
  let frame = 0, timer = 0, beatDone = -1, stepDone = -1, fading = false;
  const stop = () => { if (frame) host.cancelFrame(frame); if (timer) host.cancelLater(timer); frame = timer = 0; };
  const ask = () => { frame = host.frame(loop); };
  const sleep = () => {
    if (!painters.size || frame || timer) return;
    const wait = host.beat.timeOf(fading ? beatDone + 1 : (stepDone + 1) * SOUND_BEATS) - host.now() - SOUND_WAKE_MS;
    if (wait > 4) timer = host.later(() => { timer = 0; ask(); }, wait); else ask();
  };
  const loop = (now: number) => {
    frame = 0;
    const n = host.beat.at(now), step = Math.floor(n / SOUND_BEATS);
    if (fading ? n !== beatDone : step !== stepDone) {
      beatDone = n; stepDone = step; fading = false;
      // a hidden or minimised window paints nothing
      if (!host.hidden()) for (const paint of [...painters]) if (paint(now / 1000)) fading = true;
    }
    sleep();
  };
  return {
    /** Joins the loop; `fadingNow` for bars that start with a cross-fade. Returns the way out; with the last one gone nothing at all is left waiting. */
    join(paint: SoundPainter, fadingNow = false): () => void {
      painters.add(paint);
      if (fadingNow) { fading = true; stop(); ask(); } else sleep();
      return () => { painters.delete(paint); if (!painters.size) stop(); };
    },
  };
}
