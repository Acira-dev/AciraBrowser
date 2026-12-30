import { isWebsite } from '../runtime/newTabPage';
import { pinnedCloseOffered } from '../runtime/pinnedClose';
import { sidebarOn } from '../runtime/shelf';
import { tabIsPinned } from '../runtime/tabGroups';
import { mayOfferSleep } from '../runtime/tabSleepMenu';
import type { BrowserSnapshot, TabSession } from '../runtime/types';
import { canPin, pinAction, sitesOf } from './sidePanelSites';

/** The rows of the tab menu (App.tsx tab-context) that came after its height was last counted, each on the condition it is drawn on: Add to side panel, Add to or Remove from Favorites, Put to sleep. The menu opened
 *  at an estimate 30 px too short for each of them (a pinned website: 484 for 574). */
export function tabMenuPlaceRows(state: BrowserSnapshot, tab: TabSession): number {
  const web = isWebsite(tab), panel = canPin(state, tab) && !sitesOf(state).some(site => site.url === pinAction(tab).url.split(/[?#]/)[0]);
  const asleep = mayOfferSleep(state, tab) || web && pinnedCloseOffered(tab, tabIsPinned(state, tab));
  return (panel ? 1 : 0) + (sidebarOn(state.settings) && web && !tab.privacy ? 1 : 0) + (asleep ? 1 : 0);
}
