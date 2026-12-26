/* A tab that is the person's alone: a payment page, the billing portal or a sign-in Acira opened for them, and what such a page opens. It is so for as long as it shows a page of its FLOW, and an ordinary tab after it.
 * The rule is where a page came from, never its address, site or company:
 *  - the flow is every page the tab shows, and every page those open (core.ts tab.new, `fromTab`), until the tab is put on a New Tab page. Only the person can do that (a page cannot open an acira:// address), and main closes the
 *    page with its own Back list before the tab changes (main.cjs leavesNativePage). When the person sends the tab to another address themself, the interface takes the same way (personLeave.ts), so there is ONE way a flow ends;
 *  - links, redirects, scripts and forms never end it, nor does anything else that sends the tab to an address without a New Tab page in between;
 *  - Back, Forward or a stop of the tab's own list that is a page of the flow makes the tab the person's again, and so does a page that comes back with a Back list into the flow (flowCameBack);
 *  - a page never crosses that New Tab page by itself, in either direction (staysInStretch): only the person does.
 * The reducer keeps the answer on the tab at the end of every action (settlePersonTabs), because main.cjs, Rewind, sync and the agent's host read it there: `personOnly` while the tab shows the flow, `personFlow` (the pages it left
 * behind) once that is over. Never both. */
import type { BrowserSnapshot, TabSession } from './types';

const NEW_TAB = 'acira://new';
type Flow = Pick<TabSession, 'history'> & Partial<Pick<TabSession, 'historyIndex' | 'personOnly' | 'personFlow'>>;

const listOf = (tab: Flow): string[] => Array.isArray(tab.history) ? tab.history : [];
/** Where the flow's pages stand in the tab's own list: from its first page to the New Tab page after it. */
function flowSpan(tab: Flow): [number, number] {
  const list = listOf(tab), first = list.findIndex(url => url !== NEW_TAB), end = first < 0 ? -1 : list.indexOf(NEW_TAB, first);
  return first < 0 ? [0, 0] : [first, end < 0 ? list.length : end];
}
/** The place of the New Tab page behind (or at) the page on screen that ended the flow, or -1: the tab shows the flow. */
export function personFlowEnd(tab: Flow): number {
  const list = listOf(tab), at = Number.isInteger(tab.historyIndex) ? tab.historyIndex as number : list.length - 1, [, end] = flowSpan(tab);
  return end < list.length && end <= at && end > 0 ? list.lastIndexOf(NEW_TAB, at) : -1;
}
/** Does this tab show a page that is the person's alone right now? The answer `personOnly` holds between two actions; inside one, after the tab's list has changed, this is the one to ask. */
export const personOnlyNow = (tab: Flow | undefined): boolean => !!tab && (tab.personOnly === true || !!tab.personFlow) && personFlowEnd(tab) < 0;

/** A page goes to an address by itself: may that be the place `stop` of the tab's own list, or is it a new one? A stop on the other side of the New Tab page that ends the flow never is. */
export const staysInStretch = (tab: Flow, stop: number): boolean => {
  if (!tab.personOnly && !tab.personFlow) return true;
  const end = personFlowEnd(tab);
  return end < 0 ? stop < flowSpan(tab)[1] : stop > end;
};
/** After the flow: does the page's own list (`pages`, on screen the one at `at`) hold a page of it that the tab has not opened since? The browser then brought a closed page back with its Back list
 * (main.cjs loadPage: the address the flow ended on, opened again in the same tab), and the flow goes on in it: the New Tab page in between goes out of the tab's list. */
export function flowCameBack(tab: TabSession, pages: string[] | undefined, at: number | undefined): void {
  if (!tab.personFlow || !pages?.some((url, i) => i !== at && tab.personFlow!.includes(url))) return;
  const behind = tab.history.slice(0, tab.historyIndex + 1).filter(url => url !== NEW_TAB);
  tab.history = [...behind, ...tab.history.slice(tab.historyIndex + 1)]; tab.historyIndex = behind.length - 1;
}

/** core.ts, at the end of every action. */
export function settlePersonTabs(tabs: TabSession[]): TabSession[] {
  let changed = false;
  const next = tabs.map(tab => {
    if (!tab.personOnly && !tab.personFlow) return tab;
    const { personOnly, personFlow, ...rest } = tab;
    if (personOnlyNow(tab)) { if (personOnly && !personFlow) return tab; changed = true; return { ...rest, personOnly: true as const }; }
    // a page the tab opened again after the flow (the site a sign-in ended on) is an ordinary page now
    const list = listOf(tab), [from, to] = flowSpan(tab), since = new Set(list.slice(to)), left = [...new Set(list.slice(from, to))].filter(url => !since.has(url));
    if (!personOnly && personFlow && personFlow.length === left.length && left.every((url, i) => url === personFlow[i])) return tab;
    changed = true; return { ...rest, personFlow: left };
  });
  return changed ? next : tabs;
}

/** The mark a bookmark made now gets: the tab in front decides when it shows the address, else any tab of the window that does (a tab dragged onto the bar). The person's list is unchanged; the agent's search skips it. */
export function personBookmark(s: BrowserSnapshot, url: string): { personOnly?: true } {
  const front = s.tabs.find(tab => tab.id === s.activeTabId);
  return (front?.url === url ? front.personOnly : s.tabs.some(tab => tab.url === url && tab.personOnly)) ? { personOnly: true } : {};
}

/** The person opens a link of this tab in a new window (Shift+click, the page menu): does it open beside the tab instead, as the person's alone (core.ts tab.new marks it)? So while the tab shows the flow, and for a page of that flow
 * afterwards. `tab` is the tab as it is NOW, read from the window's state: a flow ends and comes back (Back) while the page's own code still holds the tab it was made for. */
export const opensBeside = (tab: Partial<Pick<TabSession, 'personOnly' | 'personFlow'>> | undefined, url: string): boolean => !!tab && (tab.personOnly === true || !!tab.personFlow?.includes(url));

/** The same page: http or https, and wherever on it. */
const pageOf = (address: string): string => { try { const url = new URL(address); return /^https?:$/.test(url.protocol) ? url.host + url.pathname + url.search : address; } catch { return address; } };
/** Is `url` (a resolved address) no page of the flow this tab shows? Then the person who sends the tab there starts afresh. */
export const leavesPersonFlow = (tab: Flow | undefined, url: string): boolean => {
  if (!tab || !personOnlyNow(tab) || url === NEW_TAB) return false;
  const page = pageOf(url);
  return !listOf(tab).slice(...flowSpan(tab)).some(item => pageOf(item) === page);
};
