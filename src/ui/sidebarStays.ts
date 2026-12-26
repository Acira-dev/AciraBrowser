import { useEffect, useState } from 'react';

/** 14.9 (tester on Linux, 14.8, Discord thread "Sidebar should not disappear while typing in url bar"): with the address in the sidebar and the sidebar
 * away (it comes out at the window's edge and floats over the page), a click in the address field and a few letters, then the pointer off the sidebar:
 * the sidebar went away under the person's typing. Only Seamless held it (App.tsx `askSide && addressFocused`); Full, Compact and Focus with the sidebar
 * closed held nothing, so the edge controller's grace ran as soon as the pointer left the sidebar (desktop/edge-reveal.cjs: holds keep what is shown).
 *
 * The rule now, in every view: while the sidebar FLOATS (Seamless, or not docked) and a field in it has the keyboard (the address field, or any text field
 * of the sidebar's own) or the address field's suggestions are open, the sidebar stays out wherever the pointer is. It goes the way any hold ends: the
 * field lets go (Enter, Escape, a click in the page, another window) and the pointer is not on the sidebar. A hold never brings the sidebar out by itself.
 * A docked sidebar needs none (it is not going anywhere). */
export interface FieldHoldInput {
  /** The address field lives in the sidebar (Sidebar + address). */
  addrWanted: boolean;
  /** The window's view is Seamless (the sidebar always floats there). */
  seamless: boolean;
  /** The sidebar is docked for this tab (workspaceOpen). Outside Seamless a docked sidebar does not float. */
  docked: boolean;
  /** The address field has the keyboard. */
  addressFocused: boolean;
  /** The address field's suggestions are open. */
  suggestions: boolean;
  /** A text field of the sidebar's own has the keyboard (useSidebarFieldFocus). */
  sidebarField: boolean;
}
export function fieldHoldsSidebar(input: FieldHoldInput): boolean {
  if (!input.seamless && input.docked) return false;
  return input.sidebarField || (input.addrWanted && (input.addressFocused || input.suggestions));
}

export const TEXT_FIELD = 'textarea, select, [contenteditable]:not([contenteditable="false"]), input:not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]):not([type="reset"]):not([type="range"]):not([type="color"]):not([type="file"]):not([type="image"])';
/** Where the sidebar's own fields live: the sidebar, and with the address in the sidebar the toolbar laid over its top (address-in-sidebar.css). */
export const SIDEBAR_PARTS = '.acira-sidebar, .browser-root.addr-side .acira-persistent-toolbar';

/** Is this element a text field in the sidebar (or in the address block over it)? */
export function isSidebarField(element: Element | null | undefined): boolean {
  if (!element || typeof (element as Element).matches !== 'function') return false;
  const editable = element.matches(TEXT_FIELD) || (element as HTMLElement).isContentEditable === true;
  return editable && element.closest(SIDEBAR_PARTS) !== null;
}

/** Whether a text field of the sidebar has the keyboard now: the interface must hold the focus (document.hasFocus: a click in the page or another window lets go). */
export function sidebarFieldFocused(doc: Pick<Document, 'activeElement' | 'hasFocus'> = document): boolean {
  return doc.hasFocus() && isSidebarField(doc.activeElement);
}

/** The same, as React state: read again on every focus change of the interface (focusin, and focusout a tick later, when the new owner is known) and when the interface itself gains or loses the keyboard. */
export function useSidebarFieldFocus(): boolean {
  const [focused, setFocused] = useState(false);
  useEffect(() => {
    let timer = 0;
    const read = () => { window.clearTimeout(timer); setFocused(sidebarFieldFocused()); };
    const later = () => { window.clearTimeout(timer); timer = window.setTimeout(read, 0); };
    document.addEventListener('focusin', read, true);
    document.addEventListener('focusout', later, true);
    window.addEventListener('blur', later);
    window.addEventListener('focus', later);
    read();
    return () => { window.clearTimeout(timer); document.removeEventListener('focusin', read, true); document.removeEventListener('focusout', later, true); window.removeEventListener('blur', later); window.removeEventListener('focus', later); };
  }, []);
  return focused;
}

/** 14.9, a window that does not hold the keyboard (another app in front, the pointer on this window: desktop/edge-reveal.cjs `pointerOver`): main knows the pointer is on the
 * window only from the pointer events its views get, and a drag area of a frameless window gets none (Windows, X11; Wayland's are switched off, window-caption.css). The
 * floating sidebar's drag areas are said to main while it is out, so a pointer resting in one keeps it as a pointer resting on its rows does. Window CSS px: [x, y, width, height]. */
const DRAG_PARTS = '.acira-sidebar.is-peek :is(.ed-rail-brand, .sb-apps-region, .sb-caption, .sb-top-space, .sb-foot), .browser-shell[data-sb-float] > .acira-persistent-toolbar';
export function floatingDragRects(doc: Pick<Document, 'querySelectorAll' | 'querySelector'> = document, style: (element: Element) => Pick<CSSStyleDeclaration, 'getPropertyValue'> = element => getComputedStyle(element)): number[][] {
  const out: number[][] = [];
  const box = (element: Element) => { const r = element.getBoundingClientRect(); return r.width >= 1 && r.height >= 1 ? [Math.floor(r.x), Math.floor(r.y), Math.ceil(r.width), Math.ceil(r.height)] : null; };
  for (const element of Array.from(doc.querySelectorAll(DRAG_PARTS))) {
    const css = style(element), region = (css.getPropertyValue('-webkit-app-region') || css.getPropertyValue('app-region')).trim();
    const rect = region === 'drag' ? box(element) : null;
    if (rect) out.push(rect);
    if (out.length >= 23) break;
  }
  // the sidebar's own top strip on the right (sidebar-right.css: its ::before, which no box of its own measures): its first 42 px
  const right = doc.querySelector('html[data-sidebar-side="right"]:is([data-platform="win32"], [data-platform="linux"]) .acira-sidebar.is-peek');
  const top = right ? box(right) : null;
  if (top) out.push([top[0], top[1], top[2], Math.min(top[3], 42)]);
  return out;
}

/** Says the floating sidebar's drag areas to main while it is out (read once it has landed, and again a moment later), and that there are none when it goes. */
export function useSidebarDragReport(out: boolean, send: (rects: number[][]) => void): void {
  useEffect(() => {
    if (!out) { send([]); return; }
    const read = () => send(floatingDragRects());
    const first = window.setTimeout(read, 450), again = window.setTimeout(read, 1500);
    return () => { window.clearTimeout(first); window.clearTimeout(again); };
  }, [out, send]);
}
