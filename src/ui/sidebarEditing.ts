/** 14.9 (founder, 10 Dec 01:15, Seamless: the sidebar's right-click menu > Customize sidebar..., "it disappeared"): whether an editor that lives in the sidebar itself (Customize sidebar) is open in this window.
 * The edge holds (ui/chromeEdge.ts sendEdgeFlags) keep a floating sidebar out while it is: a module of its own so the sidebar, which is drawn in more than one renderer, does not load the edge machinery. */
let editing = false;
const listeners = new Set<() => void>();
export const sidebarEditing = (): boolean => editing;
export function setSidebarEditing(on: boolean): void { if (editing === on) return; editing = on; for (const listener of [...listeners]) listener(); }
export function onSidebarEditing(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
