import { useSyncExternalStore } from 'react';
import { runtime } from '../../runtime/client';
import { STAY, type IslandCode, type IslandTimer } from './islandItems';

/** What main tells the island (15.1): its timers (desktop/island-timer.cjs keeps them, so one outlives its tab and this window's reloads) and a sign-in code from an open inbox (desktop/mail-codes.cjs). A code is held here
 * and nowhere else: not in the browser's state, which the AI agent can read, and not in any list; it is dropped after a minute or once it is copied. */
/** Where this Mac's screen has its camera (desktop/island-notch.cjs), in points of that screen. `notch`: the black housing, which the island hangs from. `camera`: only a small round one, with macOS's own island in its place: ours floats below
 * the menu bar, from `top` on. `here`: this window's island may stand there now. */
export interface Notch { kind: 'notch' | 'camera'; x: number; width: number; height: number; screen: number; top?: number; here: boolean }
interface Told { timers: readonly IslandTimer[]; codes: readonly IslandCode[]; near: number; /** This Mac's screen with the camera in it, if it is there. */ notch: Notch | null }
let told: Told = { timers: [], codes: [], near: 0, notch: null }, off: (() => void) | null = null;
const listeners = new Set<() => void>();
const say = (next: Partial<Told>) => { told = { ...told, ...next }; listeners.forEach(listener => listener()); };

function listen() {
  if (off) return;
  off = runtime.subscribeBrowser(event => {
    if (event.type !== 'island') return;
    if (event.near) say({ near: told.near + 1 });
    if (event.notch !== undefined) say({ notch: event.notch });
    if (event.timers) say({ timers: event.timers });
    if (event.code) { const { id } = event.code; say({ codes: [event.code, ...told.codes.filter(code => code.id !== id && code.code !== event.code!.code)].slice(0, 2) }); window.setTimeout(() => dropCode(id), STAY.code); }
  });
  void runtime.browserCommand({ type: 'timer', tabId: 'interface', action: 'list' }).catch(() => {});
  if (document.documentElement.dataset.platform === 'darwin') void runtime.browserCommand({ type: 'island', tabId: 'interface', action: 'notch' }).then((notch: unknown) => { say({ notch: (notch ?? null) as Notch | null }); }, () => {});   // "none" is an answer too: the menu asks each time it opens, and the lid may be closed since
}
export const subscribe = (listener: () => void) => { listeners.add(listener); listen(); return () => { listeners.delete(listener); if (!listeners.size) { off?.(); off = null; told = { timers: told.timers, codes: [], near: told.near, notch: told.notch }; } }; };
const nothing: Told = { timers: [], codes: [], near: 0, notch: null }, quiet = () => () => {};
export const cameraKind = (): Notch['kind'] | undefined => told.notch?.kind;
export const useIslandTold = (on: boolean): Told => useSyncExternalStore(on ? subscribe : quiet, () => on ? told : nothing);
/** A code is gone: used, a minute old, or (no id) its switch was turned off. */
export const dropCode = (id?: string): void => { if (told.codes.some(code => id === undefined || code.id === id)) say({ codes: id === undefined ? [] : told.codes.filter(code => code.id !== id) }); };
/** For the tests: what is held just now. */
export const heldCodes = (): readonly IslandCode[] => told.codes;

/** The sounds the island shows: the sidebar's cards and the chip beside the tabs leave those to it, so nothing plays in two places. */
let sounds: ReadonlySet<string> = new Set();
const soundListeners = new Set<() => void>();
export function setIslandSounds(ids: readonly string[]): void { if (ids.length === sounds.size && ids.every(id => sounds.has(id))) return; sounds = new Set(ids); soundListeners.forEach(listener => listener()); }
export const useIslandSounds = (): ReadonlySet<string> => useSyncExternalStore(listener => { soundListeners.add(listener); return () => { soundListeners.delete(listener); }; }, () => sounds);

export const timerCommand = (action: 'start' | 'hold' | 'go' | 'more' | 'cancel', rest: { id?: string; seconds?: number; label?: string } = {}): void => { void runtime.browserCommand({ type: 'timer', tabId: 'interface', action, ...rest }).catch(() => {}); };
