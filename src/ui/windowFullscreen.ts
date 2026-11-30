import { useSyncExternalStore } from 'react';

/** macOS hides a window's traffic lights in fullscreen, so the corner the Mac layouts keep for them (86px at the left of the toolbar or
 * tab row, platform.css) is blank there. Main says when the window enters or leaves fullscreen (`window-state`, sent again whenever the
 * interface loads in a fullscreen window) and the root carries `data-window-fullscreen` while it is; platform.css stops reserving the
 * corner then, and the row starts at its own gutter as it does on Windows. Pure, for the test: `root` is anything with a dataset. */
export function applyWindowState(root: { dataset: DOMStringMap }, event: { type: string; fullscreen?: boolean; maximized?: boolean; minimizable?: boolean; pointerFromEvents?: boolean }): void {
  if (event.type !== 'window-state') return;
  if (event.fullscreen) root.dataset.windowFullscreen = '';
  else delete root.dataset.windowFullscreen;
  // Wayland (14.7): the pointer is known only from the views' own events, so no floating bar may drag the window (window-caption.css). Only Linux's own
  // full event (it names `maximized`) says either way.
  if (typeof event.maximized === 'boolean') { if (event.pointerFromEvents) root.dataset.pointerFromEvents = ''; else delete root.dataset.pointerFromEvents; }
  // Linux (14.7): Acira draws the window buttons there (components/WindowCaption.tsx), so main also says whether the window is maximised: the middle button is Restore then.
  const nextMaximized = typeof event.maximized === 'boolean' ? event.maximized : maximized;
  // and, on a desktop with no minimise (desktop/platform.cjs desktopHasMinimise), that the button is not to be offered
  const nextMinimizable = typeof event.minimizable === 'boolean' ? event.minimizable : minimizable;
  const next = Boolean(event.fullscreen);
  if (next === fullscreen && nextMaximized === maximized && nextMinimizable === minimizable) return;
  fullscreen = next;
  maximized = nextMaximized;
  minimizable = nextMinimizable;
  listeners.forEach(listener => listener());
}

/** The same fact for code that is not CSS (the native page card's radius): a store, so a layout that depends on it runs again when it flips. */
let fullscreen = false, maximized = false, minimizable = true;
const listeners = new Set<() => void>();
export const subscribeWindowFullscreen = (listener: () => void): (() => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
export const isWindowFullscreen = (): boolean => fullscreen;
export const useWindowFullscreen = (): boolean => useSyncExternalStore(subscribeWindowFullscreen, isWindowFullscreen, () => false);
export const isWindowMaximized = (): boolean => maximized;
export const useWindowMaximized = (): boolean => useSyncExternalStore(subscribeWindowFullscreen, isWindowMaximized, isWindowMaximized);
export const isWindowMinimizable = (): boolean => minimizable;
export const useWindowMinimizable = (): boolean => useSyncExternalStore(subscribeWindowFullscreen, isWindowMinimizable, isWindowMinimizable);

/** Listens from the first script on: main's event at the interface's dom-ready must find the listener in place. */
export function installWindowFullscreen(): () => void {
  // Main's own message, like chrome-edge's (ui/chromeEdge.ts), not part of the browser event union that the reducer narrows.
  return window.acira?.subscribeBrowser?.(raw => applyWindowState(document.documentElement, raw as unknown as { type: string; fullscreen?: boolean })) ?? (() => {});
}
