import { useEffect } from 'react';
import type { BrowserSnapshot } from '../runtime/types';
import { isClickNotDrag, type PointerAt } from './sidebarClickAway';
import { sidePanelRequest, sitesOf, useSidePanelState } from './sidePanelSites';

/**
 * 14.9 (a member's ask): "close sidepanel by clicking anywhere outside sidepanel window", a setting that is off by default. With it on, a click anywhere in Acira's
 * interface (the sidebar, the tabs, the toolbar, Acira's own pages) closes the open side panel site; clicks on a website are main's half (side-panel-sites.cjs
 * `pointer`). The panel's card is not part of this document, and neither are its menus and pop-ups (they are layers of their own), so what is left to leave alone is
 * what opens, switches or closes panels here and the player card of a panel's own sound. Only a press and release of the main button that stayed within a few pixels
 * counts: a drag (a tab, the sidebar's edge, a selection) never closes it. Nothing is prevented: what was pressed does what it always does.
 */
export const SIDE_PANEL_OWN = '.sb-sp-row,.sb-sp-mini,.sb-sp-icon,.sb-sp-add,.toolbar-site';

interface ElementLike { closest(selector: string): { getAttribute(name: string): string | null } | null }
/** Is this press outside everything of the side panel's that the interface draws? Pure (needs only `closest`). */
export function isOutsideSidePanel(target: unknown, siteIds: ReadonlySet<string>): boolean {
  const element = target as ElementLike | null;
  if (!element || typeof element.closest !== 'function' || element.closest(SIDE_PANEL_OWN)) return false;
  const card = element.closest('.np-wrap[data-media-tab]');
  return !card || !siteIds.has(card.getAttribute('data-media-tab') ?? '');
}

/** Listens only while the choice is on and a panel is open here. */
export function useClickOutsideSidePanel(state: BrowserSnapshot): void {
  const on = state.settings.sidePanelCloseOnOutside === true, open = Boolean(useSidePanelState().open), ids = sitesOf(state).map(site => site.id).join(' ');
  useEffect(() => {
    if (!on || !open) return;
    const own = new Set(ids.split(' '));
    let down: (PointerAt & { outside: boolean }) | null = null;
    const press = (event: PointerEvent) => { down = { x: event.clientX, y: event.clientY, button: event.button, outside: isOutsideSidePanel(event.target, own) }; };
    const release = (event: PointerEvent) => {
      const was = down; down = null;
      if (was?.outside && isClickNotDrag(was, { x: event.clientX, y: event.clientY, button: event.button })) void sidePanelRequest({ type: 'sidepanel.dismiss' });
    };
    const drop = () => { down = null; };
    const listen = [['pointerdown', press], ['pointerup', release], ['pointercancel', drop], ['dragstart', drop]] as const;
    for (const [type, handler] of listen) document.addEventListener(type, handler as EventListener, true);
    return () => { for (const [type, handler] of listen) document.removeEventListener(type, handler as EventListener, true); };
  }, [on, open, ids]);
}
