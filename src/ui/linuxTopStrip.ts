import { captionHost } from './windowCaption';

/** Linux (14.9): the strip that holds nothing but Acira's own window buttons hides at rest and comes out at the window's top edge, the way the hidden top bar does in Seamless
 * (chromeEdge.ts, desktop/edge-reveal.cjs). Which layouts have such a strip, and where it stands in each (the state table; tests/linux-top-strip.test.ts holds it):
 *   'beside'   Sidebar + address, the sidebar docked on the left: the strip stands above the page column, beside the sidebar, the buttons at its right (36 px).
 *   'across'   Sidebar + address, the sidebar away or a Mini rail: the strip stands across the page column (36 px).
 *   'seamless' Seamless + address: nothing along the top at all (no toolbar, the sidebar floats in from its edge); the buttons were never shown there.
 *   'sidebar'  Sidebar + address, the sidebar docked on the right: the buttons are in the sidebar's top room (sidebar-right.css), no strip over the page; they come with the top edge, nothing moves.
 *   'none'     every layout with a toolbar along the top (the buttons are in it), full screen, a bookmarks bar under the strip (a real bar along the top), and every platform but Linux.
 * Seamless without the address in the sidebar and Hide the toolbar are 'none' on purpose: they hide their bar, and the buttons with it, already (14.8). */
/** The buttons' height (CSS px): Windows' caption overlay's, 40 (`--caption-h`, window-caption.css). The pointer on them is on the strip. */
export const STRIP_BUTTONS_HEIGHT = 40;
export type StripPlace = 'beside' | 'across' | 'seamless' | 'sidebar' | 'none';
export interface StripInput { platform: string; addrWanted: boolean; seamless: boolean; fullscreen: boolean; docked: boolean; side: 'left' | 'right'; bookmarks?: boolean }
export interface StripPlan {
  place: StripPlace;
  /** The strip hides at rest and comes out at the top edge. */
  hides: boolean;
  /** It lies over the page when it is out (the interface floats it: topSeam), as the Seamless top bar does; false where the buttons stand over the sidebar, a layer the interface draws itself. */
  floats: boolean;
}
export function linuxStrip(input: StripInput): StripPlan {
  const none: StripPlan = { place: 'none', hides: false, floats: false };
  if (captionHost(input.platform) !== 'interface' || !input.addrWanted || input.fullscreen) return none;
  if (input.seamless) return { place: 'seamless', hides: true, floats: true };
  if (input.docked && input.side === 'right') return { place: 'sidebar', hides: true, floats: false };
  // A bookmarks bar under the strip is a real bar along the top: the page column keeps today's strip above it (the buttons are its row's), nothing hides.
  if (input.bookmarks) return none;
  return { place: input.docked ? 'beside' : 'across', hides: true, floats: true };
}

export type DragKind = 'drag' | 'none';
/** What drags the window in the strip's places. `fromEvents` is Wayland's pointer source (desktop/pointer-point.cjs: main knows the pointer only from the views' own events). The buttons never drag.
 * - rest: the 6 px that remain at the top while the strip is hidden. On Wayland a drag area sends no pointer events (found on real Linux, 14.7), so there the trigger zone could never be reached: no drag.
 * - out: the strip itself. A bar that floats over the page does not drag on Wayland either (window-caption.css), the desktop's own Super + drag does. */
export function stripDrag(input: { fromEvents: boolean }): { rest: DragKind; out: DragKind; buttons: 'no-drag' } {
  return { rest: input.fromEvents ? 'none' : 'drag', out: input.fromEvents ? 'none' : 'drag', buttons: 'no-drag' };
}
