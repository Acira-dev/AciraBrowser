import { useSyncExternalStore } from 'react';
import type { ServiceResult, ThemePackIndex, ThemePackPart, ThemePackState, ThemePacksStatus } from '../runtime/types';
import { loopsFrom, type TemplateLive } from '../templates/catalog';

/**
 * 14.9: downloaded themes, as the interface sees them (desktop/theme-packs.cjs does the work in main). One store for the window: asked once, then kept current by
 * main's `theme-pack` events (a state and its bytes, at most every 200 ms while a part comes down). Nothing here fetches anything itself.
 */
let status: ThemePacksStatus = {}, started = false, index: ThemePackIndex | null = null, lives = new Map<string, TemplateLive>();
/** The runtime client, loaded on first use (it reads the window when it loads; this store is also read by code that runs outside the interface, in tests). */
let client: Promise<typeof import('../runtime/client')['runtime']> | null = null;
const runtimeNow = () => (client ??= import('../runtime/client').then(m => m.runtime));
const listeners = new Set<() => void>();
/**
 * How much a theme still has to download: its missing pictures and its missing loops, less every byte that is here already (a whole file, the start of one). The Live part
 * says this number before it is pressed, and pressing it makes it the progress's total (`goals`), so the two are the same and both are what comes over the line.
 */
const toCome = (part: ThemePackState | undefined): number => (part && part.state !== 'ready' && part.state !== 'none' ? Math.max(0, part.total - part.received) : 0);
export const leftToGet = (name: string, from: ThemePacksStatus = status): number => toCome(from[name]?.base) + toCome(from[name]?.live);
const goals = new Map<string, number>();
/** Live is switched on, or a theme is got with it: what is still to come now is what the progress counts to. */
export const beginGet = (name: string): void => { goals.set(name, leftToGet(name)); };
/** How far it is: of what was still to come when it began (a dropped line and its next try are one run), how much has come since. */
export function getProgress(name: string, from: ThemePacksStatus = status): { done: number; total: number } { const left = leftToGet(name, from), total = Math.max(goals.get(name) ?? 0, left); return { done: total - left, total }; }
/** A download nobody pressed for here (a start that goes on with one, a newer index, a theme worn elsewhere) counts from when it is first seen; a run ends when all of it is here
 *  or nothing of it is asked for any more (a failed one goes on by itself: the same run). */
function follow(name: string): void {
  const left = leftToGet(name), goal = goals.get(name) ?? 0, parts = status[name];
  const going = [parts?.base?.state, parts?.live?.state].some(s => s === 'downloading' || s === 'failed');
  if (!left || !going) goals.delete(name); else if (left > goal) goals.set(name, left);
}
const changed = () => { for (const listener of listeners) listener(); };
/** Main's whole answer (theme-packs.status, .get, .delete) replaces what the store holds. */
export const receivePacks = (next: ThemePacksStatus | undefined, nextIndex?: ThemePackIndex | null): void => {
  if (!next && !nextIndex) return;
  if (next) status = next;
  // a new index (another serial): the loops are drawn from it from now on; the status object is new too, so every page re-renders
  // (other files may be still to come now: what is counted starts again from here)
  if (nextIndex && nextIndex.serial !== index?.serial) { index = nextIndex; lives = new Map(); status = { ...status }; goals.clear(); }
  for (const name of Object.keys(status)) follow(name);
  changed();
};
const take = (result: ServiceResult | undefined): void => receivePacks(result?.themePacks, result?.packIndex);
const ask = (): void => { void runtimeNow().then(runtime => runtime.service({ type: 'theme-packs.status' })).then(take, () => undefined); };
function start(): void {
  if (started) return; started = true;
  void runtimeNow().then(runtime => {
  ask();
  runtime.subscribeBrowser(event => {
    // a newer index is in use: parts may have come, changed or gone; ask for the whole of it again
    if (event.type === 'theme-packs-index') { ask(); return; }
    if (event.type !== 'theme-pack') return;
    // the whole of the part's state as main says it (its `loops` too: the ones that can play while the rest comes)
    const { type: _type, name, part, ...state } = event; void _type;
    status = { ...status, [name]: { ...(status[name] ?? {}), [part]: state } }; follow(name);
    changed();
  });
  }, () => undefined);
}
export function subscribePacks(listener: () => void): () => void { start(); listeners.add(listener); return () => { listeners.delete(listener); }; }
export const packsNow = (): ThemePacksStatus => status;
/** The whole status, kept current (re-renders when any part changes). */
export const usePacks = (): ThemePacksStatus => useSyncExternalStore(subscribePacks, packsNow);
export const packState = (name: string, part: ThemePackPart, from: ThemePacksStatus = status): ThemePackState | undefined => from[name]?.[part];
export const packReady = (name: string, part: ThemePackPart, from: ThemePacksStatus = status): boolean => packState(name, part, from)?.state === 'ready';
/**
 * 14.10: a theme removed (deletePack with no part) is not fetched again by itself: Remove deletes its files while the theme still reads as yours for a moment
 * (the patch that takes it off comes after the closing morph), and the shop's "a loop is missing, bring it" saw the deleted loop as missing and downloaded all
 * 48 MB of it again, so the removed theme kept its loop on the disk and its Live part said 6 MB. Only a press (Get, Live) asks for it again: getPack.
 */
const dropped = new Set<string>();
/** Whether what is missing of this theme may come down by itself (not after a Remove, until a press asks for it). */
export const mayFetchItself = (name: string): boolean => !dropped.has(name);
/** Bring a part down (queued in main). The state follows through the store. */
export const getPack = (name: string, part: ThemePackPart): Promise<void> => (dropped.delete(name), runtimeNow()).then(runtime => runtime.service({ type: 'theme-packs.get', name, part })).then(result => take({ themePacks: result.themePacks }), () => undefined);
/** The theme open in the shop, or '' : what it needs comes right after the worn theme's, before any other theme's. */
export const openPack = (name: string): Promise<void> => runtimeNow().then(runtime => runtime.service({ type: 'theme-packs.open', name })).then(() => undefined, () => undefined);
/** Delete a part, or the whole theme: frees the space. */
export const deletePack = (name: string, part?: ThemePackPart): Promise<void> => (goals.delete(name), part || dropped.add(name), runtimeNow()).then(runtime => runtime.service({ type: 'theme-packs.delete', name, ...(part ? { part } : {}) })).then(result => take({ themePacks: result.themePacks }), () => undefined);
/** Themes opened: ask main to look for a newer pack index (at most once in 5 minutes; a newer one comes as an event). */
export const refreshPacks = (): Promise<void> => runtimeNow().then(runtime => runtime.service({ type: 'theme-packs.refresh' })).then(take, () => undefined);
/** A theme's published loops, from the pack index in use (none until main has said, and none once withdrawn): the same object while the index stays. */
export function packLive(name: string): TemplateLive | undefined {
  const entry = index?.live[name]; if (!entry) return undefined;
  let live = lives.get(name); if (!live) { live = loopsFrom(name, entry.version, entry.loops, entry.marks); lives.set(name, live); }
  return live;
}
/** The loops that can play now: each as soon as its own files are here, whatever else of the part is still coming down. */
export function liveHere(name: string, from: ThemePacksStatus = status): TemplateLive | undefined {
  const live = packLive(name), state = packState(name, 'live', from); if (!live || !state) return undefined;
  if (state.state === 'ready') return live;
  return state.loops?.length ? { ...(live.night && state.loops.includes('night') ? { night: live.night } : {}), ...(live.day && state.loops.includes('day') ? { day: live.day } : {}) } : undefined;
}
/** The pack index in use, or null until main has said. */
export const packIndexNow = (): ThemePackIndex | null => index;
/** A size for people, in the downloads' own megabytes (features/downloadText.ts: 1,000,000 bytes): "13 MB"; while it comes down, `wholeMegabytes` of it. */
export const megabytes = (bytes: number): string => `${Math.max(1, Math.round(bytes / 1e6))} MB`;
export const wholeMegabytes = (bytes: number): string => String(Math.floor(bytes / 1e6));
