import type { BrowserDownload, BrowserSnapshot, TabSession } from '../../runtime/types';
import { isLiveDownload } from '../../ui/downloadActivity';

/** What the island shows (15.1), pure so it can be tested: a sound from another tab, a download, a tab opened in the background, a timer, a sign-in code. One at a time: what has just happened, and then again what was going on before it. */
export type IslandMode = 'off' | 'hidden' | 'always';
export const ISLAND_MODES: readonly IslandMode[] = ['off', 'hidden', 'always'];
/** Out of the box: only while there is no sidebar on screen, whose player and downloads say the same things. */
export const islandMode = (settings: { island?: unknown } | null | undefined): IslandMode => settings?.island === 'off' || settings?.island === 'always' ? settings.island : 'hidden';

export interface IslandTimer { id: string; name: string; /** When it ends (ms since 1970); null while it is held, and for a stopwatch. */ endsAt: number | null; /** What is left while held; a stopwatch: what has run. */ held: number | null; /** Its whole length, 0 for a stopwatch. */ length: number; /** A stopwatch: when it began, moved on by its pauses. */ since: number | null; at: number; /** It has run out and waits to be seen. */ over?: boolean }
export interface IslandCode { id: string; code: string; from: string; host: string; at: number }
export type IslandItem =
  | { kind: 'media'; id: string; at: number; tab: TabSession; main: boolean }
  | { kind: 'download'; id: string; at: number; item: BrowserDownload }
  | { kind: 'tab'; id: string; at: number; tab: TabSession }
  | { kind: 'timer'; id: string; at: number; timer: IslandTimer }
  | { kind: 'code'; id: string; at: number; code: IslandCode };

/** How long things stay by themselves, ms: a new background tab's name, a finished download, a sign-in code. */
export const STAY = { tab: 5000, done: 8000, code: 60_000 } as const;
export const MOST = 6;

/** The items in their order: what came last is first; of two that came together the first given. */
export function orderItems(items: readonly IslandItem[]): IslandItem[] { return items.map((item, index) => ({ item, index })).sort((a, b) => b.item.at - a.item.at || a.index - b.index).slice(0, MOST).map(row => row.item); }
/** How long something new stands in front of what was there, ms. */
export const NEWS = 5000;
/** Until when an item is news. A code is wanted for as long as it is there, and a timer that has run out until somebody has seen it. */
export function newsUntil(item: IslandItem): number {
  if (item.kind === 'code' || item.kind === 'timer' && item.timer.over) return Infinity;
  return item.at + (item.kind === 'tab' ? STAY.tab : item.kind === 'download' && !isLiveDownload(item.item) ? STAY.done : NEWS);
}
const goesOn = (item: IslandItem): boolean => item.kind === 'media' ? item.tab.media === 'playing' : item.kind === 'timer' ? item.timer.held === null : item.kind === 'download' && item.item.status !== 'Paused';
/** The one on show. `held`: the pointer is on it or its card is open, so it stays whatever comes. Then the news, the latest first. Then the one that was chosen (the dots, the keys, the wheel). Then what has been going on the
 * longest, which is what stood there before the news; what is paused only when nothing goes on. */
export function currentItem(items: readonly IslandItem[], picked: { id: string; at: number } | null, now: number, held: string | null = null): IslandItem | null {
  if (!items.length) return null;
  const chosen = items.find(item => item.id === picked?.id), fresh = items.find(item => now < newsUntil(item) && !(chosen && item.at <= picked!.at));
  const lasting = items.filter(goesOn), longest = lasting.length ? lasting.reduce((a, b) => b.at < a.at ? b : a) : null;
  return items.find(item => item.id === held) ?? fresh ?? chosen ?? longest ?? items[0];
}
export const stepItem = (items: readonly IslandItem[], id: string, by: 1 | -1): string => { const at = Math.max(0, items.findIndex(item => item.id === id)); return items[(at + by + items.length) % items.length].id; };

/** Tabs that opened behind the one on screen since the last look. A window that is restored, a workspace that is switched to and a folder that is opened bring several at once and are nobody's news; the agent's own tabs neither. */
export function openedBehind(known: ReadonlySet<string> | null, state: Pick<BrowserSnapshot, 'tabs' | 'activeTabId'> & { otherWorkspaceTabs?: readonly TabSession[] }, skip: (tab: TabSession) => boolean = () => false): TabSession | null {
  if (!known) return null;
  const fresh = state.tabs.filter(tab => !known.has(tab.id));
  return fresh.length === 1 && fresh[0].id !== state.activeTabId && !skip(fresh[0]) ? fresh[0] : null;
}
export const tabIds = (state: { tabs: readonly TabSession[]; otherWorkspaceTabs?: readonly TabSession[] }): Set<string> => new Set([...state.tabs, ...state.otherWorkspaceTabs ?? []].map(tab => tab.id));

/** A download has a place while it runs, and for a moment once it is done; one that was finished before the island saw it has none. */
export function downloadStays(item: Pick<BrowserDownload, 'id' | 'status'>, seen: ReadonlyMap<string, { at: number; done?: number }>, now: number): boolean {
  if (isLiveDownload(item)) return true;
  const was = seen.get(item.id);
  return !!was && item.status === 'Ready' && (was.done === undefined || now - was.done < STAY.done);
}

/** m:ss and h:mm:ss of what is left of a timer (rounded up, so it says 0:00 only when it is over) or has run on a stopwatch (rounded down). */
export function timerText(timer: IslandTimer, now: number): string {
  const ms = timerLeft(timer, now), total = Math.max(0, timer.length ? Math.ceil(ms / 1000 - .02) : Math.floor(ms / 1000)), h = Math.floor(total / 3600), m = Math.floor(total % 3600 / 60), s = String(total % 60).padStart(2, '0');
  return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`;
}
export const timerLeft = (timer: IslandTimer, now: number): number => timer.held ?? (timer.length ? Math.max(0, (timer.endsAt ?? now) - now) : Math.max(0, now - (timer.since ?? now)));
/** The ring: the share still to run (a stopwatch: this minute's). */
export const timerShare = (timer: IslandTimer, now: number): number => timer.length ? Math.min(1, timerLeft(timer, now) / timer.length) : timerLeft(timer, now) % 60_000 / 60_000;
