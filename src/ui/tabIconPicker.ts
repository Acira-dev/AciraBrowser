import { runtime } from '../runtime/client';
import { MINI_RAIL_WIDTH } from '../runtime/miniSidebar';
import type { Rectangle } from '../runtime/types';
import { favoriteEditTarget } from './favoriteEdit';
import { announceHandover } from './popupHandover';

/** 15.1: "Change icon" in the menu of a pinned tab (`tabId`) or of a Favorite (none: the sidebar left it in the Favorites' hand-off just before it opened that menu). The menu keeps its place until the picker is ready to take over from it. */
export function openTabIconPicker(activeTabId: string, tabId?: string): void {
  announceHandover();
  void runtime.browserCommand({ type: 'ui', tabId: activeTabId, action: 'open', kind: 'tab-icon', ...(tabId ? { targetTabId: tabId } : {}) });
}

const shown = (node: Element) => !node.closest('[inert],.tab-drag-preview') && node.getClientRects().length > 0;
/** Where the picker stands: beside the sidebar at the height of the tab's row or the Favorite's tile (a Favorite folded away: the stack it is in), so neither is covered and the change shows on it at once; under the tab in a strip along the top. Undefined when neither is on screen. */
export function tabIconPlace(tabId?: string): { box: Rectangle; beside: boolean } | undefined {
  const app = tabId ? undefined : favoriteEditTarget()?.appId;
  const node = (tabId ? [`:is(.sb-tab,.browser-tab,.acira-compact-tab)[data-tab-id="${CSS.escape(tabId)}"]`] : app ? [`[data-rail-app="${CSS.escape(app)}"]`, `[data-app-id="${CSS.escape(app)}"]`, '.sb-app-stack', '.sb-apps-region'] : [])
    .map(selector => [...document.querySelectorAll<HTMLElement>(selector)].find(shown)).find(Boolean);
  if (!node) return undefined;
  const box = node.getBoundingClientRect(), bar = node.closest<HTMLElement>('.acira-sidebar');
  if (!bar) return { box: { x: box.x, y: box.y, width: box.width, height: box.height }, beside: false };
  // the closed compact rail is the open sidebar cut to its first pixels (miniRail.css): its box is still the open one's
  const rail = bar.matches('.is-mini:not([data-mini=open])'), side = bar.getBoundingClientRect();
  return { box: { x: rail ? document.documentElement.dataset.sidebarSide === 'right' ? innerWidth - MINI_RAIL_WIDTH : 0 : side.x, y: box.y, width: rail ? MINI_RAIL_WIDTH : side.width, height: box.height }, beside: true };
}
