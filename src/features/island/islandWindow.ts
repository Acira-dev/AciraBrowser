/** The island's page (15.1). What the island draws over a website needs a view above it, and the interface's own view lies under every page. So the interface opens an empty page of its own for it: same
 * origin, same process, no address, no preload and no bridge (desktop/island-view.cjs answers the `window.open` with a see-through view). Everything in it is drawn and heard by the interface's React, with
 * the interface's stylesheets and the marks its look hangs on (`<html>`'s and `.app`'s attributes), which are mirrored here as they change. It lives only while the island needs it. */
export interface IslandWindow { win: Window; /** Wears `.app` with the interface's own attributes: the player card and its glow ask for them. */ app: HTMLElement; /** What the island draws in. */ stage: HTMLElement; ready: Promise<void>; close: () => void }

export const ISLAND_WINDOW = 'acira-island';
/** Marks that belong to the interface's own page and mean nothing here: a view transition's names, and the size of what is not in this page. */
const NOT_MIRRORED = new Set(['data-mode-switch', 'data-edge-float', 'data-theme-settle']);

/** The dark look's ink on black: what the player card and the island's own faces read. */
const NIGHT = '--ink:237 237 239;--text-primary:#ededef;--text-1:#ededef;--text:#ededef;--ed-ink:#ededef;--text-secondary:#a2a3a5;--ed-muted:#a2a3a5;--muted:#a2a3a5;--ed-icon:#a2a3a5;--chrome-fg:#ededef;--chrome-ink:255 255 255;--sb-fg:#ededef;--sb-muted:#a2a3a5;--surface-content:#000;--menu-surface:#000;--menu-rim:none;--sheet:#000;--ed-surface:#000;color-scheme:dark';
function mirror(from: Element, to: Element, own: Record<string, string> = {}): () => void {
  const copy = (name: string) => {
    if (NOT_MIRRORED.has(name) || name in own) return;
    const value = from.getAttribute(name);
    if (value === null) to.removeAttribute(name); else if (to.getAttribute(name) !== value) to.setAttribute(name, value);
  };
  for (const { name } of [...from.attributes]) copy(name);
  for (const [name, value] of Object.entries(own)) to.setAttribute(name, value);
  const watch = new MutationObserver(list => { for (const change of list) if (change.attributeName) copy(change.attributeName); });
  watch.observe(from, { attributes: true });
  return () => watch.disconnect();
}

/** Opens the island's page, or null when main refuses it (a window without a main process: the interface in a plain browser). */
export function openIslandWindow(top?: 'notch' | 'camera'): IslandWindow | null {
  const dark = top === 'notch';
  const source = document.querySelector<HTMLElement>('#root .app') ?? document.querySelector<HTMLElement>('.app');
  if (!source || !window.acira) return null;
  let win: Window | null = null;
  try { win = window.open('about:blank', ISLAND_WINDOW, 'popup'); } catch { return null; }
  if (!win) return null;
  const doc = win.document, stops: (() => void)[] = [];
  doc.title = '';
  const app = doc.createElement('div'), stage = doc.createElement('div');
  app.className = `${source.className} island-app`;
  stage.className = 'island-stage';
  // around the notch the ground is the notch's own black in every look, so the words on it are the dark look's
  const night: Record<string, string> = dark ? { 'data-theme': 'dark', 'data-appearance': 'dark', 'data-chrome': 'dark' } : {}, style = () => `${source.getAttribute('style') ?? ''}${dark ? `;${NIGHT}` : ''}`;
  stops.push(mirror(document.documentElement, doc.documentElement, { ...(top ? { 'data-window-active': 'true' } : {}) /* it is looked at while another app is in front */, ...(dark ? { 'data-native-appearance': 'dark' } : {}) }), mirror(source, app, { class: app.className, style: style(), ...night }));
  // `.app`'s own style carries the look's tokens (colours, the accent): kept as written, without what places the interface in its window.
  const dress = () => { app.setAttribute('style', style()); };
  const styled = new MutationObserver(dress); styled.observe(source, { attributes: true, attributeFilter: ['style'] }); stops.push(() => styled.disconnect());
  // The stylesheets: the same files (the same process: read once, shared), and whatever the interface wrote into the page itself.
  const waits: Promise<unknown>[] = [];
  const bring = (node: Element) => {
    const copy = doc.importNode(node, true) as HTMLLinkElement;
    if (node instanceof HTMLLinkElement) { copy.href = node.href; waits.push(new Promise(done => { copy.onload = copy.onerror = done; })); }
    doc.head.append(copy);
  };
  for (const node of document.querySelectorAll('link[rel=stylesheet],style')) bring(node);
  const added = new MutationObserver(list => { for (const change of list) for (const node of change.addedNodes) if (node instanceof HTMLStyleElement || node instanceof HTMLLinkElement && node.rel === 'stylesheet') bring(node); });
  added.observe(document.head, { childList: true }); stops.push(() => added.disconnect());
  app.append(stage); doc.body.append(app);
  let closed = false;
  const close = () => { if (closed) return; closed = true; stops.forEach(stop => stop()); try { win?.close(); } catch { /* gone */ } };
  return { win, app, stage, ready: Promise.all(waits).then(() => undefined), close };
}
