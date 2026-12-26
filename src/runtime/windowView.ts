import type { Settings, WindowUi } from './types';
import { toolbarLayout } from './toolbarLayout';

/** R3-68 + R3-65: one dial for how much chrome a window shows, replacing the Toolbar select, the Focus switch and the hidden
 * "Hide until needed" flag (docs/launch/research/SEAMLESS_MODE_SPEC.md §3). Ordered by how much is on screen:
 *  - full      everything, always visible
 *  - compact   a smaller toolbar; everything is still there
 *  - focus     only what you need to read and navigate
 *  - seamless  just the page; point at an edge for the toolbar or the sidebar
 * Tabs in a strip or in the sidebar is a separate, unchanged choice. Pure and shared: the renderer, the reducer and (through
 * the runtime bundle) the main process all read it from here. */
export const windowViews = ['full', 'compact', 'focus', 'seamless'] as const;
export type WindowView = (typeof windowViews)[number];
export const isWindowView = (value: unknown): value is WindowView => typeof value === 'string' && (windowViews as readonly string[]).includes(value);

/** Which edges reveal chrome while the view is Seamless. Both on unless the person turns one off. */
export interface SeamlessEdges { top: boolean; side: boolean }
export const seamlessEdgesOf = (settings: { seamlessEdges?: Partial<SeamlessEdges> } | null | undefined): SeamlessEdges => ({ top: settings?.seamlessEdges?.top !== false, side: settings?.seamlessEdges?.side !== false });

/** R5 (founder: "if I close the sidebar, it must not open automatically when the mouse nears the edge, especially in Full
 * view"): outside Seamless, whether a closed sidebar shows when the pointer rests at the left edge is a switch per view.
 * Full keeps a closed sidebar closed; Compact and Focus show it, as before. Seamless has its own switch (`seamlessEdges.side`). */
export type PeekView = Exclude<WindowView, 'seamless'>;
export const peekViews = ['full', 'compact', 'focus'] as const satisfies readonly PeekView[];
export type SidebarPeek = Record<PeekView, boolean>;
export const sidebarPeekDefaults: Readonly<SidebarPeek> = { full: false, compact: true, focus: true };
/** The marker restoreSnapshot writes once a profile has had the per-view defaults (`settings.sidebarPeekDefault`). */
export const SIDEBAR_PEEK_DEFAULT = 1;
export const sidebarPeekOf = (settings: { sidebarPeek?: Partial<SidebarPeek> } | null | undefined): SidebarPeek => {
  const saved = settings?.sidebarPeek && typeof settings.sidebarPeek === 'object' ? settings.sidebarPeek : {};
  return { full: typeof saved.full === 'boolean' ? saved.full : sidebarPeekDefaults.full, compact: typeof saved.compact === 'boolean' ? saved.compact : sidebarPeekDefaults.compact, focus: typeof saved.focus === 'boolean' ? saved.focus : sidebarPeekDefaults.focus };
};

/** "Hide the toolbar" (Settings › Appearance › Layout, 13.3): with tabs in a sidebar (but not Sidebar mode, which has no toolbar to hide) the Full, Compact and Focus toolbar goes the way
 * Seamless's does: nothing over the page until the pointer rests at the top edge. The view stays what it is and the sidebar behaves as it does there; only the toolbar's hiding and its reveal are
 * Seamless's. Seamless itself never needs it (it hides the toolbar already). Pure and shared with main, which watches the top edge for it. */
export const hideToolbarOn = (settings: { hideToolbar?: boolean; verticalTabs?: boolean; addressInSidebar?: boolean } | null | undefined, view: WindowView): boolean =>
  settings?.hideToolbar === true && settings.verticalTabs === true && settings.addressInSidebar !== true && view !== 'seamless';

/** Linux (14.9): with the address in the sidebar nothing but Acira's own window buttons stands along the top (Linux has no system title bar, desktop/platform.cjs windowChrome), so the strip that holds them
 * hides at rest and comes out at the window's top edge as the hidden top bar does (the Seamless reveal, edge-reveal.cjs). Layouts with a toolbar along the top keep their buttons in it, and
 * Seamless without the address in the sidebar and Hide the toolbar already hide the bar with the buttons. Pure and shared with main, which watches the top edge for it. The Mac's lights and Windows'
 * caption are never this strip: `platform` is the process' (main) or the interface's (data-platform). */
export const linuxStripOn = (settings: { verticalTabs?: boolean; addressInSidebar?: boolean } | null | undefined, platform: string): boolean =>
  platform === 'linux' && settings?.addressInSidebar === true && settings.verticalTabs === true;

/** Sidebar + address (tabs and the address bar both in the sidebar) used to HOLD ITS SIDEBAR OPEN (13.5: the address field, Back, Reload, Forward and the window's own buttons sit in it, so no button, key or command
 * closed it, and a saved window that had it closed got it open again). Beta 14 F2 (co-founder notes, 17 Nov) drops the rule: the sidebar closes there like in every sidebar layout, with the sidebar button back at the
 * end of the Back / Reload / Forward row, and what a closed sidebar is follows "When the sidebar is closed" (Mini or Hidden; with Hidden or Seamless it comes back from the window's edge, Ctrl/Cmd+Shift+E or Ctrl/Cmd+L).
 * Nothing is held open any more. The function and the three that use it (`sidebarHeldOpenIn`, `withSidebarHeldOpen`, `patchKeepingSidebarOpen`) stay as the one place a rule like this would live, answering "no" for
 * every layout, so each caller (the reducer, main, the interface, Settings) keeps its shape; they can be deleted in 14.1. Pure and shared: the renderer, the reducer and main (through the runtime bundle) read it from here. */
export const sidebarHeldOpen = (_settings: { verticalTabs?: boolean; addressInSidebar?: boolean } | null | undefined, _view: WindowView): boolean => false;

/** `sidebarHeldOpen` for a window: an installed web app's window (windowUi.app, set by main) shows no sidebar whatever the layout says (it is the bare, chromeless window an app is), so nothing holds it open there. */
export const sidebarHeldOpenIn = (settings: { verticalTabs?: boolean; addressInSidebar?: boolean } & Legacy | null | undefined, windowUi: Pick<WindowUi, 'view' | 'app'>): boolean =>
  windowUi.app !== true && sidebarHeldOpen(settings, effectiveView(settings, windowUi));

/** A window's UI with the sidebar open when `sidebarHeldOpenIn` says it must be. The same object back when it already is (nothing to re-render, no layout change). */
export function withSidebarHeldOpen<T extends Pick<WindowUi, 'view' | 'app' | 'workspaceOpen' | 'webWorkspaceOpen'>>(settings: Legacy | null | undefined, windowUi: T): T {
  if (windowUi.workspaceOpen && windowUi.webWorkspaceOpen) return windowUi;
  return sidebarHeldOpenIn(settings, windowUi) ? { ...windowUi, workspaceOpen: true, webWorkspaceOpen: true } : windowUi;
}

/** A `ui.update` patch with whatever would close a held-open sidebar taken out of it (the window's view after the patch decides). The same object when nothing has to go. */
export function patchKeepingSidebarOpen<P extends { view?: WindowView | null; focusMode?: boolean; workspaceOpen?: boolean; webWorkspaceOpen?: boolean }>(settings: Legacy | null | undefined, windowUi: Pick<WindowUi, 'view' | 'app'>, patch: P): P {
  if (patch.workspaceOpen !== false && patch.webWorkspaceOpen !== false) return patch;
  const own = Object.hasOwn(patch, 'view') ? patch.view : Object.hasOwn(patch, 'focusMode') ? viewForFocus(settings, windowUi, patch.focusMode === true) : windowUi.view;
  if (!sidebarHeldOpenIn(settings, { view: own ?? undefined, app: windowUi.app })) return patch;
  const kept: Record<string, unknown> = { ...patch };
  if (patch.workspaceOpen === false) delete kept.workspaceOpen;
  if (patch.webWorkspaceOpen === false) delete kept.webWorkspaceOpen;
  return kept as P;
}

type Legacy = Partial<Settings> & { automaticCompact?: boolean; pinExpanded?: boolean };

/** The default view for every window. Settings written before the dial existed carry only the Toolbar choice: its
 * "automatic" (or the older automaticCompact flag) was Compact, everything else Full. */
export function windowViewOf(settings: Legacy | null | undefined): WindowView {
  // A settings object that still carries the oldest flags and no Toolbar choice is being migrated: they decide.
  if (settings && settings.automaticCompact !== undefined && settings.toolbarLayout === undefined) return toolbarLayout(settings) === 'automatic' ? 'compact' : 'full';
  if (isWindowView(settings?.windowView)) return settings.windowView;
  return toolbarLayout(settings ?? {}) === 'automatic' ? 'compact' : 'full';
}

/** This window's view: its own choice (persisted with the session) or else the default. */
export function effectiveView(settings: Legacy | null | undefined, windowUi: Pick<WindowUi, 'view'> | null | undefined): WindowView {
  return isWindowView(windowUi?.view) ? windowUi.view : windowViewOf(settings);
}

/** What `windowUi.view` becomes when `mode` is toggled for this window. Toggling the mode in force returns to the default
 * (null), or to Full when the default is that mode; toggling another mode replaces this one, so views never stack.
 * `null` clears the window's own choice. */
export function toggleView(settings: Legacy | null | undefined, windowUi: Pick<WindowUi, 'view'> | null | undefined, mode: WindowView): WindowView | null {
  if (effectiveView(settings, windowUi) !== mode) return mode;
  return windowViewOf(settings) === mode ? 'full' : null;
}

/** The old Focus switch (`ui.update { focusMode }`, routines, shortcuts) in terms of the dial. Turning Focus off leaves any
 * other view alone. */
export function viewForFocus(settings: Legacy | null | undefined, windowUi: Pick<WindowUi, 'view'> | null | undefined, on: boolean): WindowView | null {
  if (on) return 'focus';
  return effectiveView(settings, windowUi) === 'focus' ? toggleView(settings, windowUi, 'focus') : isWindowView(windowUi?.view) ? windowUi.view : null;
}

/** The old Toolbar setting kept in step with the dial for everything that still reads it (usage facts, layout diffing). */
export const toolbarLayoutFor = (view: WindowView): 'expanded' | 'automatic' => view === 'compact' ? 'automatic' : 'expanded';

/** A settings patch with the dial and its legacy mirror reconciled: a patch that names `windowView` wins; an old writer that
 * only names `toolbarLayout` (setup, the Appearance panel of an older build, the shortcut) moves Compact on or off and leaves
 * Focus and Seamless as they were. Patches that name neither pass through untouched. */
export function windowViewPatch(settings: Legacy, patch: Partial<Settings>): Partial<Settings> {
  let view: WindowView | undefined;
  if (isWindowView(patch.windowView)) view = patch.windowView;
  else if (patch.toolbarLayout !== undefined) {
    const current = windowViewOf(settings);
    view = patch.toolbarLayout === 'automatic' ? 'compact' : current === 'compact' ? 'full' : current;
  }
  return view ? { ...patch, windowView: view, toolbarLayout: toolbarLayoutFor(view) } : patch;
}

/** Hide until needed (the renderer-only localStorage flag of UF-008) is Seamless: once, at boot. Returns the settings patch
 * to apply and whether to tell the person (the sidebar now hides too). Nothing happens when the flag is off; when the
 * default is already Seamless the flag is only cleared, with no notice. */
export function migrateAutoHide(settings: Legacy, flag: boolean): { patch: Partial<Settings> | null; notify: boolean } {
  if (!flag || windowViewOf(settings) === 'seamless') return { patch: null, notify: false };
  return { patch: { windowView: 'seamless' }, notify: true };
}
