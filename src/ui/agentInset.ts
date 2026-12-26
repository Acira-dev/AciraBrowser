/** 14.10: what the open agent side panel takes from the page card's right, in CSS pixels (0 with the panel closed). The agent's side-pane code writes it (features/newtab/agentSidePane.ts);
 *  the chrome reads it for what it places over the page, its toasts and the rating card, which were centred on the whole card, so beside the panel (or one opened after they
 *  appeared) they lay across the page and the panel. A neutral store: the browser's own bundle does not load the agent's code for it. */
let insetCssNow = 0;
const listeners = new Set<() => void>();
export const agentInsetCss = (): number => insetCssNow;
export function onAgentInset(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
export function setAgentInset(css: number): void {
  const next = Number.isFinite(css) && css > 0 ? Math.round(css * 100) / 100 : 0;
  if (next === insetCssNow) return;
  insetCssNow = next;
  for (const listener of listeners) listener();
}
