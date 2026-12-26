/**
 * Beta 14.4 live wallpaper (founder 24 Nov 00:15): the person's own video behind the New Tab, where the picture is (features/newtab/LiveVideo.tsx).
 * Battery is this release's first aim, so it plays ONLY while everything says it should, and costs what a still costs otherwise:
 *   - the New Tab is the visible tab of the active window (`data-window-active`, the page visible);
 *   - the person touched the browser in the last IDLE_MAINS_MS (2 min) on mains power, IDLE_BATTERY_MS (30 s) on battery: a wallpaper that freezes
 *     while a person simply looks at it reads as a fault, so the edge light's 10 s is not used (the team, 00:25); it resumes on the next input
 *     from the same frame;
 *   - motion is not Off (Acira's Reduce motion or the system's);
 *   - macOS Low Power Mode is off;
 *   - on battery only when "Play on battery" is on AND the engine said on import that it decodes this file efficiently (mediaCapabilities powerEfficient).
 * A pause keeps the frame where it is. After RELEASE_AFTER_MS paused while the page cannot be seen (releaseWhen), the frame is kept as a still and the
 * decoder is released (LiveVideo.tsx); on resume the still stays until the video plays again from the same place.
 */
export interface LivePlayInputs {
  /** The New Tab with the video is the tab shown and the page is visible (not minimised, not covered). */ visible: boolean;
  /** This window is the active one (main's `window-active`). */ windowActive: boolean;
  /** How long nobody has touched the browser, in ms (0 while input comes). */ quietMs: number;
  reducedMotion: boolean;
  lowPower: boolean;
  onBattery: boolean;
  /** Settings: "Play on battery" (off by default). */ playOnBattery: boolean;
  /** On import the engine said it decodes this file efficiently. */ powerEfficient: boolean;
}
export type LivePauseReason = 'hidden' | 'inactive' | 'idle' | 'reduced-motion' | 'low-power' | 'battery' | 'not-efficient';
export const IDLE_MAINS_MS = 2 * 60 * 1000;
export const IDLE_BATTERY_MS = 30 * 1000;
/** Paused this long while the page cannot be seen, the video gives its decoder back (its frame stays as a still). */
export const RELEASE_AFTER_MS = 30 * 1000;
/** Whether a pause for this reason lets the decoder go after RELEASE_AFTER_MS: only while nobody can see the page (minimised, covered, the interface
 * hidden). Measured (3 x 60 s, hidden window): a paused video costs what no video costs (CPU 2.2-3.3 % vs 2.2-3.1 %, wakeups 489-543 vs 472-543 a second),
 * and the kept frame comes through a canvas, a few levels off the compositor's own picture of the video: swapping it in where it can be seen would show. */
export const releaseWhen = (reason: LivePauseReason | ThemeLiveReason | 'playing'): boolean => reason === 'hidden';

/**
 * 14.9: a theme's live picture (features/newtab/ThemeLive.tsx) plays by the same rules, stricter in three ways: never on battery (no "Play on battery" for a theme);
 * never where the engine does not decode the loop with the machine's video hardware (`efficient`, mediaCapabilities powerEfficient; null while it is being asked);
 * and after a decode error it tries once more, THEME_LIVE_RETRY_MS later, then stays the still for that page.
 */
export interface ThemeLiveInputs extends Omit<LivePlayInputs, 'playOnBattery' | 'powerEfficient'> { efficient: boolean | null; failures: number }
export type ThemeLiveReason = LivePauseReason | 'checking' | 'failed';
export const THEME_LIVE_RETRIES = 1;
export const THEME_LIVE_RETRY_MS = 10 * 1000;
export function themeLivePlay(i: ThemeLiveInputs): { play: true } | { play: false; reason: ThemeLiveReason } {
  if (i.efficient === null) return { play: false, reason: 'checking' };
  if (!i.efficient) return { play: false, reason: 'not-efficient' };
  if (i.failures > THEME_LIVE_RETRIES) return { play: false, reason: 'failed' };
  return livePlay({ ...i, playOnBattery: false, powerEfficient: true });
}
export const idleLimit = (onBattery: boolean): number => onBattery ? IDLE_BATTERY_MS : IDLE_MAINS_MS;

/** Whether the video plays, and if not, the first reason it does not. Pure. */
export function livePlay(i: LivePlayInputs): { play: true } | { play: false; reason: LivePauseReason } {
  if (!i.visible) return { play: false, reason: 'hidden' };
  if (!i.windowActive) return { play: false, reason: 'inactive' };
  if (i.reducedMotion) return { play: false, reason: 'reduced-motion' };
  if (i.lowPower) return { play: false, reason: 'low-power' };
  if (i.onBattery && !i.playOnBattery) return { play: false, reason: 'battery' };
  if (i.onBattery && !i.powerEfficient) return { play: false, reason: 'not-efficient' };
  if (i.quietMs >= idleLimit(i.onBattery)) return { play: false, reason: 'idle' };
  return { play: true };
}

/** The caption under the frame: the file's own name without its ending ("Sea at dusk.mp4" -> "Sea at dusk"). */
export const videoTitle = (name: string): string => { const base = String(name || '').trim(); const cut = base.replace(/\.(mp4|m4v|mov|webm)$/i, '').trim(); return cut || base || 'Video'; };

/** The id a video stands under among the New Tab's pictures. */
export const videoPictureId = (id: string): string => 'video:' + id;
export const isVideoPicture = (id: string | undefined): boolean => typeof id === 'string' && id.startsWith('video:');
/**
 * Which of a theme's loops are drawn with the pictures on screen (NewTabPage.tsx ArtLayer, ThemesPage.tsx). A loop belongs to its own picture:
 * - another picture (night to day, another theme): the loop stays as it is on the picture it belongs to, `under` the new one, which fades in over both. Never over the new
 *   picture (a night sea on a day sky), and never cut while its own picture still shows.
 * - the same picture, switched off: `now` with `active` false, the picture's own fade back to the still; another loop for the same picture: the old one is `leaving` the same way.
 * - the same loop again (a newer index that left its files as they were; the full-size picture in place of its stand-in): nothing changes, it goes on playing.
 * `key` is new for every start, so a page keeps each one's element for as long as it is drawn and never moves it.
 */
export interface DrawnLoop<L> { key: string; loop: L; active: boolean }
export interface DrawnLoops<L> { picture: string; turn: number; under: DrawnLoop<L> | null; leaving: DrawnLoop<L> | null; now: DrawnLoop<L> | null }
export const noLoops = <L>(picture = ''): DrawnLoops<L> => ({ picture, turn: 0, under: null, leaving: null, now: null });
/** What is drawn once the page shows `picture` with `loop`: `was` itself when nothing changes. Pure. */
export function drawLoops<L>(was: DrawnLoops<L>, picture: string, loop: L | null, id: (loop: L) => string): DrawnLoops<L> {
  if (!picture) return was.picture || was.now || was.under || was.leaving ? { ...noLoops<L>(), turn: was.turn } : was;
  const same = !!was.now && !!loop && id(was.now.loop) === id(loop), turn = was.turn + 1, start = (): DrawnLoop<L> | null => loop && { key: `${id(loop)}#${turn}`, loop, active: true };
  if (picture === was.picture) {
    if (same) return was.now!.active && was.now!.loop === loop ? was : { ...was, now: { ...was.now!, loop: loop!, active: true } };
    if (!loop) return was.now?.active ? { ...was, now: { ...was.now, active: false } } : was;
    return { ...was, turn, leaving: was.now && { ...was.now, active: false }, now: start() };
  }
  if (same) return { ...was, picture, under: null, leaving: null, now: { ...was.now!, loop: loop!, active: true } };
  return { picture, turn, under: was.now, leaving: null, now: start() };
}
/** Whether something drawn is only on its way out, and what stays once it is gone. Pure. */
export const loopsLeaving = <L>(d: DrawnLoops<L>): boolean => !!(d.under || d.leaving || (d.now && !d.now.active));
export const loopsSettled = <L>(d: DrawnLoops<L>): DrawnLoops<L> => ({ ...d, under: null, leaving: null, now: d.now?.active ? d.now : null });
/** A loop on its way out is drawn this long: the picture's own fade (600 ms), and a little. */
export const LOOP_GONE_MS = 800;
/** The picture's own box (object-fit: cover at its focal point): a 16:9 box as wide and as tall as the parent at least, placed at `position` (shares) of the room left over. Pure. */
export function coverBox(width: number, height: number, position: readonly [number, number] = [0.5, 0.5]): { left: number; top: number; width: number; height: number } {
  const k = Math.max(width / 16, height / 9), w = 16 * k, h = 9 * k;
  return { left: (width - w) * position[0], top: (height - h) * position[1], width: w, height: h };
}
