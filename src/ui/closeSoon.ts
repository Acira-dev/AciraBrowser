const CLOSE_BUTTONS = '.tab-close,.sb-tab-close,.acira-compact-tab-close,.standard-tab-icon-close';
/** Where a tab's row (or its tab in the strip, or its tile) stands in the window: the closing page goes back to it, or to the edge when it is scrolled out. Undefined when there is none. */
export function tabPlace(id: string, root: Pick<Document, 'querySelectorAll'> = document): { x: number; y: number; width: number; height: number } | undefined {
  for (const row of root.querySelectorAll('[data-tab-id]')) {
    if (row.getAttribute('data-tab-id') !== id) continue;
    const box = row.getBoundingClientRect(); if (box.width > 8 && box.height > 8) return { x: Math.max(0, box.left), y: Math.max(0, box.top), width: box.width, height: box.height };
  }
  return undefined;
}
/** The close button of a tab, or the middle button on it, is pressed: main gets the closing page's picture ready before the click comes, so that the next page waits for nothing (desktop/tab-travel.cjs `soon`). */
export function closeSoon(event: Pick<PointerEvent, 'button' | 'target'>): string | null {
  const target = event.target as Element | null; if (!target || typeof target.closest !== 'function') return null;
  if (event.button !== 1 && !(event.button === 0 && target.closest(CLOSE_BUTTONS))) return null;
  return target.closest('[data-tab-id]')?.getAttribute('data-tab-id') || null;
}
