import { useEffect, useState } from 'react';
import { DotMatrix } from '../components/DotMatrix';
import type { BrowserSnapshot } from '../runtime/types';
import { PageGround } from '../features/settings/look/PageGround';
import { RootMirror } from './rootMirror';
import { usePageBlank } from './chromeEdge';
import { leavingGround } from '../runtime/personLeave';

/** How long a page may stay blank before the loader shows: a page that draws within this never shows it (at 150 ms every ordinary load blinked one). */
export const PAGE_WAIT_MS = 400;

/**
 * D151 (founder, 23 Nov: "if it's gonna take time because I haven't loaded it for a long time, at least put maybe just like a loading
 * [state]"): while the page on show has nothing to show yet (a tab restored or woken that loads on a slow line; main's `page-blank`,
 * desktop/page-blank.cjs), the page area is its own one surface, and once it has been blank for PAGE_WAIT_MS the tab row's own loader
 * stands at its centre: the same 5 x 5 DotMatrix loader in the same colour and motion, at twice its size (28 px for the row's 14). It fades in
 * over 150 ms (page-loading.css) and goes with the page's first content, in the same switch as the cover. Under a floating sidebar the surface
 * covers the page hole (sidebar-overlay.css); docked, it shows through the page view that has not drawn. Nothing runs before it shows (the
 * matrix is not mounted during the wait) or while the window is hidden (the DotMatrix loop stops). Reduce Motion: the loader's still frame.
 */
/* 14.9, Beta 15: while a NEW page has not drawn yet, the page area stands on exactly the ground Acira's own pages stand on (features/settings/look/PageGround.tsx, from
 * groundSource): your own colours, one or a gradient, the theme's picture, plain glass or the plain ground, Matte or Glass, dark or light, private, all as Settings shows them, so a link
 * opened in a new tab, or a tab that wakes, waits on the window's own ground instead of on a surface of its own. PageGround decides everything; nothing here chooses. It comes in softly
 * after a moment (page-loading.css), so a page that is there at once never blinks it, and it goes with the page's first content. Reduce Motion: it stands there, in a cut, when the loader does. */
export function PageLoading({ tabId, reduced, state }: { tabId: string; reduced: boolean; state?: BrowserSnapshot }) {
  const drawn = usePageBlank(tabId), blank = drawn || leavingGround(tabId) /* a payment page the person left has gone, the next page is not there yet */, [late, setLate] = useState(false);
  useEffect(() => {
    if (!blank) { setLate(false); return; }
    const timer = window.setTimeout(() => setLate(true), PAGE_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [blank]);
  if (!blank) return null;
  const loader = late && (globalThis as unknown as { __pageWaitOff?: boolean }).__pageWaitOff !== true /* rig only: the blank page without the loader, for the CPU comparison */;
  const profileId = state?.tabs.find(item => item.id === tabId)?.browserProfileId;
  return <>{state && (late || !reduced) && <div className="page-ground" aria-hidden="true"><PageGround state={state} profileId={profileId}/><RootMirror name="wait-ground"/></div>}
    {loader && <span className="page-wait" aria-hidden="true"><DotMatrix preset="loader" size={28} rows={5} cols={5} reducedMotion={reduced} /></span>}</>;
}
