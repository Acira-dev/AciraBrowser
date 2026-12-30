import type { BrowserCommand, Rectangle, ScreenshotKind } from '../runtime/types';

/** Beta 14 R: the three kinds of page screenshot, in the menu's one order (15.1): their numbers 1, 2 and 3 always mean the same. The kind used last is the one Enter picks.
 *  (desktop/page-capture-core.cjs keeps the same list for main; tests/page-capture-core.test.cjs and tests/screenshot-menu.test.ts hold the two together.) */
export const screenshotKinds: readonly ScreenshotKind[] = ['area', 'visible', 'full'];
export const lastScreenshotKind = (last: unknown): ScreenshotKind => (screenshotKinds.includes(last as ScreenshotKind) ? last as ScreenshotKind : screenshotKinds[0]);
/** 1, 2 or 3 pressed while the menu is open: the digit itself (the number pad too), or its key on a keyboard where the digit needs Shift (a French one types & é " there). */
export const screenshotKindForKey = (event: { key: string; code: string; ctrlKey: boolean; metaKey: boolean; altKey: boolean }): ScreenshotKind | undefined => {
  if (event.ctrlKey || event.metaKey || event.altKey) return undefined;
  const digit = /^[1-3]$/.test(event.key) ? event.key : /^Digit([1-3])$/.exec(event.code)?.[1];
  return digit ? screenshotKinds[Number(digit) - 1] : undefined;
};
/** Where the menu opens when a key (not a button) asked for it: at the top of the page, on its middle, like the command palette. `menu` is the menu's own width, which differs between languages: it hangs
 *  from the anchor's left edge (ui/popup.ts), so an anchor of any other width puts it beside the middle. */
export const screenshotMenuAnchor = (page: { x: number; y: number; width: number; height: number } | null | undefined, viewport: { width: number; height: number }, menu: number) => {
  const box = page && page.width > 0 ? page : { x: 0, y: 0, width: viewport.width, height: viewport.height };
  return { x: Math.round(box.x + (box.width - menu) / 2), y: Math.round(box.y + 12), width: Math.round(menu), height: 2 };
};
/** The command every screenshot-menu entry point sends: the More tools row (no bounds: the menu opens at the top of the page) and the sidebar's camera button (its bounds, so the menu opens at it).
 *  One shape, validated by desktop/validation.cjs (tests/menu-tools-validated.test.ts runs every entry point through it): a screenshot menu never borrows a `ui open` with a made-up target tab. */
export const screenshotMenuCommand = (tabId: string, anchor?: Rectangle): Extract<BrowserCommand, { type: 'screenshot-menu' }> => ({ type: 'screenshot-menu', tabId, ...(anchor ? { anchor: { x: anchor.x, y: anchor.y, width: anchor.width, height: anchor.height } } : {}) });
