/* R101 UI-10 (R3, founder: "two different sections… rounded on the edges… as if they are some type of split view"): beside the agent's side panel the page area is a pane of
   the browser's own docked split. Main trims a native page to that card (desktop/agent/panel.cjs `trim`: 6 px from the window's left and bottom edges where it touched them, the
   split's 6 px gap before the panel, the page card's radius 8); a page the chrome draws itself (the New Tab page) is cut here by exactly the same rectangle, and the page area's
   own ground steps aside so the window's frame shows between the two panes, as it does around the browser's sidebar card. The cut moves with the pane (S14: enter 240 ms,
   exit 160 ms at the speed's pace, the pane's own timing in desktop/agent/panel.cjs), and is gone, attribute and all, once a
   close has landed: with the panel closed the page area is exactly what the browser draws. Main says where the panel is (`side`, `panelInset`: what the card gives up on its right,
   in window pixels); the left and bottom cuts are the same rule as main's, read from the page area here. */
import {rawAgentBridge} from '../settings/agentSwitch';
import '../../styles/agent-side-pane.css';
import { systemReducedMotion } from '../../ui/sharedMotion';
import { setAgentInset } from '../../ui/agentInset';

/** The frame of the browser's sidebar card (seamless.css `margin: 0 6px 6px`), in window pixels. */
export const PANE_FRAME = 6;
/** The page card's corner radius beside the panel (main's pageRadius: at least 8). */
export const PANE_RADIUS = 8;
/** panel-policy.cjs panelOverlays, in the chrome's units: the page area (CSS pixels) is too small for the page's minimum (320 interface pixels), the 6 px gap and the panel's own minimum (320 window pixels): the panel then lies OVER the page, which is not cut. Pure. */
export const PANEL_MIN = 320, PAGE_MIN = 320;
export function panelLiesOver(areaCssWidth: number, scale = 1): boolean {
  const f = Number.isFinite(scale) && scale > 0 ? scale : 1;
  return Number.isFinite(areaCssWidth) && areaCssWidth * f - PANE_FRAME < Math.round(PAGE_MIN * f) + PANEL_MIN;
}
/** How long main may take to cover the see-through pane before a page lies under it (two frames, and room for a busy one). */
const COVERED_IN = 160;
export type PaneCuts = {left: number; right: number; bottom: number};

/** The cuts of the page area `rect` (CSS pixels) beside a panel that takes `insetDip` window pixels on its right, in a window `viewportHeight` CSS pixels tall, at interface
 *  scale `scale` (window pixels per CSS pixel). Mirrors main's trim: the left and bottom frame only where the page area touches the window's edge. Pure. */
export function paneCutsFor(rect: {left: number; bottom: number}, viewportHeight: number, insetDip: number, scale = 1): PaneCuts {
  const f = Number.isFinite(scale) && scale > 0 ? scale : 1, frame = PANE_FRAME / f;
  const right = Math.max(0, (Number(insetDip) || 0) / f);
  const left = rect.left < frame ? frame - Math.max(0, rect.left) : 0;
  const bottom = Math.max(0, rect.bottom - (viewportHeight - frame));
  return {left: Math.round(left * 100) / 100, right: Math.round(right * 100) / 100, bottom: Math.round(bottom * 100) / 100};
}

/** S17: whether a change of the panel's place moves (true) or applies at once. It moves only when the person opened or closed it on the tab in front: a change that comes
 *  with a tab switch (the tab in front changed within the last `SWITCH_QUIET` ms, a new tab, a profile switch) applies at once. Pure. */
export const SWITCH_QUIET = 250;
export function paneChangeAnimates(msSinceTabChange: number): boolean {
  return !Number.isNaN(msSinceTabChange) && msSinceTabChange > SWITCH_QUIET; // Infinity: no switch yet
}

type SideState = {side?: boolean; panelInset?: number};
type Bridge = {onState?: (listener: (state: SideState) => void) => void | (() => void); state?: () => SideState | undefined};

let installed = false;
export function installAgentSidePane(): void {
  if (installed || typeof window === 'undefined' || typeof document === 'undefined') return;
  const api = rawAgentBridge<Bridge>();
  if (!api || typeof api.onState !== 'function') return;
  installed = true;
  const root = document.documentElement;
  let inset = 0, closing = 0, beside = false, heldUntil = 0;
  /** A layout morph has already changed the band's tone once (place): it keeps it until the morph ends. */
  let morphToned = false;
  const appStyle = () => getComputedStyle(document.querySelector('.app') ?? root);
  const scale = () => Number.parseFloat(appStyle().getPropertyValue('--interface-scale')) || 1;
  /** The slide's length now (the longer, opening one: 240 ms at the speed's pace), 0 with reduced motion or the speed Off. */
  const slideMs = () => {
    const app = document.querySelector<HTMLElement>('.app'), style = appStyle();
    const motionScale = Number.parseFloat(style.getPropertyValue('--motion-scale')), pace = Number.parseFloat(style.getPropertyValue('--motion-pace'));
    if (app?.dataset.reducedMotion === 'true' || motionScale === 0 || systemReducedMotion()) return 0;
    return Math.round(240 * (Number.isFinite(pace) && pace > 0 ? pace : 1));
  };
  /** Written only when it changes, so watching the root's own style (the theme writes its tokens there) never loops on these writes. */
  const setVar = (name: string, value: string) => { if (root.style.getPropertyValue(name) !== value) root.style.setProperty(name, value); };
  const setCuts = (cuts: PaneCuts, round: number) => {
    setVar('--agent-cut-l', `${cuts.left}px`);
    setVar('--agent-cut-r', `${cuts.right}px`);
    setVar('--agent-cut-b', `${cuts.bottom}px`);
    setVar('--agent-cut-round', `${round}px`);
  };
  const clear = () => { delete root.dataset.agentSide; for (const name of ['--agent-cut-l', '--agent-cut-r', '--agent-cut-b', '--agent-cut-round', '--agent-frame']) root.style.removeProperty(name); };
  const place = () => {
    const area = document.querySelector<HTMLElement>('.browser-body > .page-area');
    if (!inset || !area) return;
    const r = area.getBoundingClientRect();
    // the panel lies over a page too narrow for both: the native page is not trimmed (panel.cjs trim), so a page drawn here is not cut either; it only leaves room (the New Tab pads by the inset)
    // The pane beside the page is see-through (desktop/agent/panel.cjs syncCover): a page that is about to lie under it keeps its cut until main has covered the pane.
    const lies = panelLiesOver(r.width, scale());
    if (!lies) { beside = true; heldUntil = 0; }
    else if (beside) { beside = false; if (root.dataset.agentSide === 'open') { heldUntil = performance.now() + COVERED_IN; window.setTimeout(place, COVERED_IN + 4); } }
    // Beta 15 (K24 follow-up, filmed): in a layout switch or a sidebar slide the page's view glides to its new place (main, about 300 ms) while this card is cut to its final edge at once. Where the page's
    // far edge is moving TOWARDS the chat (the sidebar opening: the chat gets narrower), the card ran ahead of the page: up to 36 px of the card beside the page, under the see-through chat that stands
    // beside the page. So a cut that gets SMALLER during a switch (<html data-mode-switch>) waits for the switch to end (the page's view grows over the card, which is under it); a cut that gets larger
    // applies at once (the card steps back under the page that is still there). Read again when the switch ends (the observer on data-mode-switch below).
    const cutsBeside = paneCutsFor(r, innerHeight, inset, scale()), cutNow = Number.parseFloat(root.style.getPropertyValue('--agent-cut-r'));
    const held = root.dataset.modeSwitch !== undefined && Number.isFinite(cutNow) && cutsBeside.right < cutNow - 0.5 ? { ...cutsBeside, right: cutNow } : cutsBeside;
    const cutBeside = () => setCuts(held, PANE_RADIUS / scale());
    if (lies && performance.now() < heldUntil) cutBeside();
    else if (panelLiesOver(r.width, scale())) setCuts({ left: 0, right: 0, bottom: 0 }, 0); else cutBeside();
    // The band around the two panes continues what sits directly above the page area (founder S9: the frame showed as ears and a strip of another tone under the
    // toolbar). Where the toolbar paints its own surface there (the top-tabs layout), the band takes that surface, so the toolbar runs down between and around the
    // panes as the browser's own frame runs around its sidebar card; where nothing paints there (the frame itself is the toolbar's ground) it stays the frame.
    // K24 (build 36): one change of the band per layout morph. The tone is read from where the toolbar stands, and a morph moves the toolbar: going to Along the top the band was taken at the
    // morph's first read (about +30 ms), given up at the next (the toolbar had been put at its start place), and taken again at about +190 ms: in Light a whitish flash under the side chat for
    // 15 to 35 ms, 10 switches of 10 (measured on build 35 and after). While a morph runs (<html data-mode-switch=morph>) the first change stands; the tone is read afresh when the morph ends.
    const tone = toneAbove(area, r);
    if (root.dataset.modeSwitch !== 'morph') { morphToned = false; setVar('--agent-frame', tone); }
    else if (!morphToned && root.style.getPropertyValue('--agent-frame') !== tone) { morphToned = true; setVar('--agent-frame', tone); }
  };
  // read again on the next frame and once the chrome's own colour transition has landed (the toolbar eases to a new theme; a reload paints it late)
  let later = 0;
  const retone = () => { if (!inset) return; requestAnimationFrame(place); clearTimeout(later); later = window.setTimeout(() => { place(); later = window.setTimeout(place, 600); }, 300); };
  /** The first painted background above the page area's top edge, up to (not including) the window's own ground; 'transparent' when there is none. */
  const toneAbove = (_area: HTMLElement, r: DOMRect): string => {
    // ONE SURFACE (24 Dec): with a colour field on the window (your colours, your picture's: <html data-frame-field>), the side chat and the band round the panes are
    // that field, never the top bar's own surface (it was white beside a coloured page in Light with tabs on top, Glass and Matte alike)
    const pageBand = document.documentElement.dataset.pageBand;
    if (pageBand === 'field') return 'var(--page-field)';   // light, a colour on: the page's own field in place, so the chat beside it is the same surface
    if (pageBand === 'clear' || document.documentElement.hasAttribute('data-frame-field')) return 'transparent';
    // build 36: light on Glass, a website beside the chat too: the row above is part of the glass there, so the band is the glass itself, as beside Acira's own pages
    if (document.documentElement.hasAttribute('data-frame-glass') && document.querySelector<HTMLElement>('.app')?.dataset.chrome !== 'dark') return 'transparent';
    // the browser's toolbar row when it sits right on the page area's top edge (a hit test would land on whatever overlay or transition layer is there at the moment)
    for (const bar of document.querySelectorAll<HTMLElement>('.browser-shell .browser-toolbar, .browser-shell')) {
      const b = bar.getBoundingClientRect();
      if (b.height < 1 || Math.abs(b.bottom - r.top) > 2 || b.right <= r.left || b.left >= r.right) continue;
      const bg = getComputedStyle(bar).backgroundColor;
      if (bg && bg !== 'transparent' && !/rgba\([^)]*,\s*0\)$/.test(bg)) return bg;
    }
    return 'transparent';
  };
  // S17 (founder: "when I switch tabs… a section gets faded out in a very bad way… nothing should appear when I switch tabs"): the cut moves ONLY when the panel is opened or
  // closed on the tab the person is on. Another tab, a new tab, a profile switch: the destination's cut applies at once. The browser's own state says which tab is in front.
  // The panel's state and the browser's (which tab is in front) arrive on two channels in either order: a change that could be the person's open or close waits ONE frame,
  // and if the tab in front changed meanwhile it is a switch and applies at once.
  let tabNow: string | null = null, tabChangedAt = -Infinity, pending: number | null = null, pendingAt = 0;
  const apply = (state?: SideState) => {
    const next = state?.side === true ? Math.max(0, Math.min(2000, Math.round(Number(state.panelInset) || 0))) : 0;
    if (next === (pending ?? inset)) return;
    if (!paneChangeAnimates(performance.now() - tabChangedAt) || !slideMs() || (inset && next)) { pending = null; commit(next, false); return; }
    pending = next; pendingAt = performance.now();
    requestAnimationFrame(() => { if (pending === null) return; const n = pending; pending = null; commit(n, !(tabChangedAt >= pendingAt)); });
  };
  const commit = (next: number, animate: boolean) => {
    if (next === inset) return;
    const was = inset; inset = next;
    setAgentInset(next / scale()); // 14.10: the chrome places its toasts beside the panel (ui/agentInset.ts)
    clearTimeout(closing);
    const ms = animate ? slideMs() : 0;
    if (next) {
      if (!was && ms) {
        // opening (or turning back while it closed): the cut moves from where it is on the slide ('moving'); a cut that starts from nothing has that "from" applied first
        if (root.dataset.agentSide !== 'closing') { root.dataset.agentSide = 'moving'; setCuts({left: 0, right: 0, bottom: 0}, 0); void document.querySelector('.browser-body > .page-area > .page-content')?.getBoundingClientRect(); }
        root.dataset.agentSide = 'moving';
        place(); retone();
        closing = window.setTimeout(() => { if (inset && root.dataset.agentSide === 'moving') root.dataset.agentSide = 'open'; }, ms + 32);
        return;
      }
      // in place, or a width the person drags: the cut follows at once (no transition outside the slide)
      if (root.dataset.agentSide !== 'moving') root.dataset.agentSide = 'open';
      place(); retone();
      return;
    }
    if (!ms) { clear(); return; } // gone at once: no 'closing' cut, no frame strip
    root.dataset.agentSide = 'closing'; setCuts({left: 0, right: 0, bottom: 0}, 0);
    closing = window.setTimeout(() => { if (!inset && root.dataset.agentSide === 'closing') clear(); }, ms + 32);
  };
  // the tab in front, from the browser's own state; a tab change that lands after the panel's state (the two arrive on separate channels) snaps a cut still moving
  try {
    const browser = (window as Window & {acira?: {subscribe?: (fn: (s: {activeTabId?: string}) => void) => unknown}}).acira;
    browser?.subscribe?.((s) => {
      const id = typeof s?.activeTabId === 'string' ? s.activeTabId : null;
      if (id === tabNow) return;
      const first = tabNow === null; tabNow = id;
      if (first) return;
      tabChangedAt = performance.now();
      if (pending !== null) { const n = pending; pending = null; commit(n, false); } // the change that waited was the switch's: at once, in this frame
      if (root.dataset.agentSide === 'moving' || root.dataset.agentSide === 'closing') { clearTimeout(closing); if (inset) { root.dataset.agentSide = 'open'; place(); } else clear(); }
    });
  } catch { /* no browser bridge */ }
  try { apply(api.state?.()); } catch { /* no state yet */ }
  try { api.onState(apply); } catch { /* bridge without onState */ }
  // the page area moves with the browser's own layout (a sidebar docks, the window resizes): the left and bottom cuts follow it
  // R101 PERF: wait for the page area WITHOUT a frame loop. This file runs in every browser document; one that never has a page area (the overlay document, a popup) used to poll with requestAnimationFrame for as long as it lived (about 75 frame callbacks
  // a second, forever, in a window of the browser). A mutation observer fires only when the document changes, and is gone once the element is found.
  const whenFound = (selector: string, found: (node: HTMLElement) => void) => {
    const look = () => document.querySelector<HTMLElement>(selector);
    const now = look(); if (now) { found(now); return; }
    const observer = new MutationObserver(() => { const node = look(); if (node) { observer.disconnect(); found(node); } });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  };
  whenFound('.browser-body > .page-area', (area) => new ResizeObserver(() => place()).observe(area));
  addEventListener('resize', () => place());
  // the theme, the material or the layout changes while the panel is open: the band takes the new tone (one read per change, only while open)
  new MutationObserver(retone).observe(root, {attributes: true, attributeFilter: ['data-theme', 'data-material', 'data-window-fullscreen', 'data-frame-field', 'data-page-band', 'data-frame-glass', 'data-mode-switch', 'class', 'style']}); // data-mode-switch: a layout morph has ended (or begun): the band is read again
  whenFound('.app', (app) => new MutationObserver(retone).observe(app, {attributes: true, attributeFilter: ['class', 'data-chrome', 'style']}));
}
