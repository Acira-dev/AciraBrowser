/** Where the toast stack stands over the page (the native overlay's bounds, src/App.tsx). */
export interface PlaceBox { x: number; y: number; width: number; height: number }

/** The gap between the stack and the page's bottom edge, and between the stack and page text it stands above. */
export const TOAST_PAGE_BOTTOM = 20, TOAST_CLEAR_GAP = 12;

/**
 * 14.10: the stack is centred over the page card itself (not the whole window: the sidebar's column is not the page), 20 px above its bottom,
 * as the in-page slot (.t-solo) always was. A page whose own text sits along its bottom (the New Tab's caption: the painting's name or the theme's
 * name, with its controls) names those boxes in `keepClear`: the stack then stands above them instead of over them.
 */
/** 14.10: the page card without the share an open agent side panel takes on its right (CSS px): what the chrome places over the page is centred on what is still the page. */
export function besidePanel(page: PlaceBox, insetCss: number): PlaceBox {
  const cut = Number.isFinite(insetCss) && insetCss > 0 ? Math.min(insetCss, Math.max(0, page.width - 1)) : 0;
  return cut ? { ...page, width: page.width - cut } : page;
}

export function toastPlace(page: PlaceBox, width: number, height: number, keepClear: readonly PlaceBox[] = []): PlaceBox {
  const x = Math.round(page.x + (page.width - width) / 2);
  let bottom = page.y + page.height - TOAST_PAGE_BOTTOM;
  const boxes = keepClear.filter(box => box.width > 0 && box.height > 0 && box.x < x + width && box.x + box.width > x).sort((a, b) => b.y - a.y);
  for (const box of boxes) if (box.y < bottom && box.y + box.height > bottom - height) bottom = box.y - TOAST_CLEAR_GAP;
  // never above the page's own top (a very short window): the bottom-most place wins then
  if (bottom - height < page.y) bottom = Math.min(page.y + page.height - TOAST_PAGE_BOTTOM, page.y + height);
  return { x, y: Math.round(bottom - height), width, height };
}

/** How high the agent's own things stand over a page it works on, from the page's bottom edge (CSS px of the page, before its zoom): the working pill (glow.html #pill, 24 + 56)
 *  and the takeover bar after Take over (overlay.cjs .bar, 8 + 56, and its note row). A toast stands above this band whenever the tab in front has the agent on it, so the two never cover each other. */
export const AGENT_BAND = 100;
/** The band as a box over `page` (the stack keeps clear of it like any page text), at the page's zoom. */
export function agentBand(page: PlaceBox, zoom = 1): PlaceBox {
  const h = Math.round(AGENT_BAND * (Number.isFinite(zoom) && zoom > 0 ? zoom : 1));
  return { x: page.x, y: page.y + page.height - h, width: page.width, height: h };
}

/** The page without that band: the stack is placed over what is left, so it stands above the pill and the bar (toastPlace keeps its own 20 px above that edge). `zoom` 0: no band (the agent is not on the tab). */
export function aboveBand(page: PlaceBox, zoom = 1): PlaceBox {
  if (!zoom) return page;
  const band = agentBand(page, zoom);
  return { ...page, height: Math.max(0, band.y - page.y) };
}

/** The boxes of the active New Tab's bottom text (its caption row), in the interface's own coordinates; none when the page holds no New Tab. */
export function newTabCaptionBoxes(page: HTMLElement | null): PlaceBox[] {
  if (!page) return [];
  return [...page.querySelectorAll<HTMLElement>('.nt-credit')].map(el => el.getBoundingClientRect()).filter(r => r.width > 0 && r.height > 0).map(r => ({ x: r.left, y: r.top, width: r.width, height: r.height }));
}
