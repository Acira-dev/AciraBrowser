/* The person sends a tab that is theirs alone (a payment or sign-in page: personPages.ts) to another address from the browser's own controls: the address bar (typed, or its menu's "Paste and go"), a bookmark, a visit in the history. That starts a fresh, ordinary page.
 * The page of the flow has to be gone first: its own Back list holds the payment addresses, and it stays on screen until the next one arrives. So the interface puts the tab on a New Tab page, which makes main close the page (and ask
 * about unsaved changes, as ever), and opens the address once the tab is there. Every other sender of `tab.navigate` (an error page, a dropped link, main's own loads, an extension) says nothing and the flow goes on. */
import { reduceBrowser } from './core';
import { resolveNavigation } from './navigation';
import { leavesPersonFlow } from './personPages';
import type { BrowserAction, BrowserRuntime, BrowserSnapshot } from './types';

const NEW_TAB = 'acira://new';
type Navigate = Extract<BrowserAction, { type: 'tab.navigate' }>;
type Browser = Pick<BrowserRuntime, 'dispatch' | 'subscribe' | 'subscribeBrowser' | 'browserCommand'>;

/** What opens once the page has gone: an address, or a local file only main can open (`shows`: how the interface draws that meanwhile). */
type Next = Navigate | { open: () => Promise<unknown>; shows: BrowserAction };
const picture = (next: Next): BrowserAction => 'open' in next ? next.shows : next;
/** The addresses still waiting for their page to go, by tab. */
const waiting = new Map<string, { next: Next; answered: boolean; stop: () => void }>();
/** How the interface draws a tab on this way: the person sees one step, as with any other address. From the first frame the address is the new one, and once the page has gone the page area waits for the next one on its own quiet ground; the New Tab
 * page in between is never drawn. `asking`: the page asks "Leave without saving?", so everything stands as it is until the person answers. `since`: the state (its revision) in which the tab had reached the New Tab page. */
interface Way { next: Next; asking: boolean; since?: number }
const ways = new Map<string, Way>(), watchers = new Set<() => void>();
let version = 0;
const redraw = () => { version++; for (const fn of [...watchers]) fn(); };
const forget = (tabId: string, way: Way) => { if (ways.get(tabId) === way) { ways.delete(tabId); redraw(); } };
/** For useSyncExternalStore (client.ts). */
export const onLeaving = (fn: () => void): (() => void) => { watchers.add(fn); return () => { watchers.delete(fn); }; };
export const leavingVersion = (): number => version;
const reached = (way: Way, state: BrowserSnapshot) => way.since !== undefined && state.revision >= way.since;
/** The state as the interface draws it. Only the drawing: main's state, and what the interface decides by, stay as they are. */
export function drawLeaving(state: BrowserSnapshot): BrowserSnapshot {
  if (!ways.size) return state;
  let changed = false;
  const tabs = state.tabs.map(tab => {
    const way = ways.get(tab.id);
    if (!way || tab.url !== NEW_TAB && (way.asking || reached(way, state))) return tab;
    changed = true;
    const next = reduceBrowser({ ...state, tabs: [tab], browsingHistory: [] }, picture(way.next)).tabs.find(item => item.id === tab.id) ?? tab;
    return tab.url === NEW_TAB ? next : { ...tab, url: next.url }; // the page is still there and may yet ask: only the address is new, nothing loads
  });
  return changed ? { ...state, tabs } : state;
}
/** `state` is about to be drawn: the ways that have come to their end in it are over. */
export function leavingDrawn(state: BrowserSnapshot): void {
  for (const [id, way] of ways) if (reached(way, state) && state.tabs.find(tab => tab.id === id)?.url !== NEW_TAB) ways.delete(id);
}
/** The payment page has gone and the next one is not there yet: the page area stands on its quiet ground (ui/PageLoading.tsx). */
export const leavingGround = (tabId: string): boolean => ways.get(tabId)?.since !== undefined;
const failed = (error: unknown) => console.error('Browser action failed', error);

/** Closes the page of `tabId`, then opens `next`. Given up when the person stays on the page: nothing may open later, when they put the tab on a New Tab page for another reason. */
export function goAfresh(browser: Browser, tabId: string, next: Next, wait: { closing: number; answered: number; opening?: number } = { closing: 10_000, answered: 1_500 }): void {
  const before = waiting.get(tabId);
  if (before && !before.answered) { before.next = next; const way = ways.get(tabId); if (way) { way.next = next; redraw(); } return; } // the page is on its way out already: a newer address takes the place of the older
  before?.stop();
  const offs: (() => void)[] = [], stop = () => { clearTimeout(timer); for (const off of offs.splice(0)) off(); if (waiting.get(tabId) === own) waiting.delete(tabId); if (way.since === undefined) forget(tabId, way); };
  const own = { next, answered: false, stop }, way: Way = { next, asking: false };
  let timer = setTimeout(stop, wait.closing);
  waiting.set(tabId, own); ways.set(tabId, way); redraw();
  offs.push(browser.subscribe(state => {
    const tab = state?.tabs?.find(item => item.id === tabId);
    if (tab && tab.url !== NEW_TAB) return;
    if (tab) way.since = state.revision;
    stop();
    // (an address that does not open after all: a moment later the tab is drawn as it is, on its New Tab page)
    if (tab) void ('open' in own.next ? own.next.open() : browser.dispatch(own.next)).then(() => browser.browserCommand({ type: 'focus', tabId })).catch(failed).finally(() => setTimeout(() => forget(tabId, way), wait.opening ?? 600));
  }));
  offs.push(browser.subscribeBrowser(event => { // "Leave without saving?" takes as long as the person needs
    if (event.type !== 'dialog') return;
    if (event.op === 'show') { clearTimeout(timer); if (!way.asking) { way.asking = true; redraw(); } } else if (event.op === 'hide') { own.answered = true; clearTimeout(timer); timer = setTimeout(stop, wait.answered); }
  }));
  void browser.dispatch({ type: 'tab.navigate', url: NEW_TAB, tabId }).catch(error => { stop(); failed(error); });
}

/** Every `tab.navigate` of the interface goes through here (client.ts). `byHand` (the person did this themself) is a word between the interface's own parts: it is taken off before main hears of the action.
 * `popup`: a list or menu of the popup layer, a page of its own, sends it. It hands the address to the window, so one place waits for the page and draws the way. */
export function sendTabTo(browser: Browser, state: BrowserSnapshot, { byHand, ...action }: Navigate, popup = false): void {
  const tabId = action.tabId || state.activeTabId, tab = state.tabs.find(item => item.id === tabId);
  if (byHand && tab?.personOnly) {
    const target = resolveNavigation(action.url, state.settings.searchEngine, state.settings.searchProviders || undefined, state.websiteLanguage);
    if (!target.error && leavesPersonFlow(tab, target.url)) {
      if (popup) void browser.browserCommand({ type: 'ui', tabId, action: 'address-commit', goTo: { tabId, text: action.url, ...(action.httpsFirst ? { httpsFirst: true } : {}) } }).catch(failed);
      else goAfresh(browser, tabId, { ...action, tabId });
      return;
    }
  }
  waiting.get(tabId)?.stop();
  void browser.dispatch(action).catch(failed);
}
