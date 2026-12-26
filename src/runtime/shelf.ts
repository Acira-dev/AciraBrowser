import { SIDEBAR_SIZES, SIDEBAR_SIZE_ORDER, sizeOf, type SidebarSize } from './sidebarSizes';

/** Beta 14, section K: "Top + sidebar", the Shelf.
 *
 * Tabs along the top exactly as today, plus a sidebar that never lists tabs: Favorites, workspaces, Bookmarks, Reading list, History, Downloads, the now-playing card
 * and the profile button. It is the fourth answer of the Tabs choice (ui/sidebarMode.ts).
 *
 * How it is stored. `verticalTabs` stays what it always was: where the TABS live. In the Shelf it is off, so everything that reads it for the tab strip (the strip row, the
 * Ctrl+Tab order, the per-profile switch `layoutRepair` keeps in line, the tab drag targets, the "new tab to the right" wording) keeps treating the window as tabs on top, with
 * no change. A second setting says there is a sidebar anyway:
 *   shelf        a sidebar beside the page, with no tab list in it (only while `verticalTabs` is off: tabs in the sidebar win)
 *   sidebarRail  retired in 14.7: the Shelf's old 52 px rail size; read only to open such a profile closed to Mini (core.ts)
 * Neither needs a default: not set reads as off, so no profile is migrated.
 *
 * Pure and shared: the renderer, the reducer and (through the runtime bundle) main read it from here. */
export interface ShelfSettings { verticalTabs?: boolean; shelf?: boolean; sidebarRail?: boolean }

/** The Shelf is on: tabs along the top and a sidebar beside the page. */
export const shelfOn = (settings: ShelfSettings | null | undefined): boolean => !!settings && settings.shelf === true && settings.verticalTabs !== true;
/** A sidebar exists in this layout: tabs in it (vertical), or the Shelf. This is the question every "is there a sidebar to open, to peek, to size" check asks; where the TABS are is `verticalTabs`. */
export const sidebarOn = (settings: ShelfSettings | null | undefined): boolean => !!settings && (settings.verticalTabs === true || shelfOn(settings));
/** 14.7 (founder 28 Nov, his recording of "Rail": "what the hell is a rail"): the Shelf's own 52 px rail size (and `railOn`) is gone. Top + sidebar has the three sizes every layout has, and its only narrow state is Mini (the closed
 * sidebar, runtime/miniSidebar.ts). A profile saved on the rail is opened closed to Mini (core.ts restoreSnapshot, `retiredRail`); the `sidebarRail` key is only read for that and never written true again. */
/** A profile saved on the retired rail size: the Shelf with `sidebarRail` on. */
export const retiredRail = (settings: ShelfSettings | null | undefined): boolean => shelfOn(settings) && settings?.sidebarRail === true;

/** What a layout change writes for the Shelf. Tabs in the sidebar and the Shelf never stand together, so a layout with tabs in the sidebar always writes it off. The rail choice is left alone:
 * a person who folded the Shelf to its rail finds it folded again when they come back to the Shelf. */
export const shelfPatch = (next: { tabs: boolean; shelf?: boolean }): { shelf: boolean } => ({ shelf: next.shelf === true && !next.tabs });

/** The Shelf's sizes: the three every layout has (14.7: the rail is gone). The width setting is one of Narrow 168, Standard 240, Wide 312. */
export type ShelfSize = SidebarSize;
export const SHELF_SIZE_ORDER: readonly ShelfSize[] = SIDEBAR_SIZE_ORDER;
export const shelfSizeOf = (settings: ShelfSettings & { sidebarWidth?: number }): ShelfSize => sizeOf(settings.sidebarWidth);
/** The next smaller (-1) or larger (+1) size; the ends stay where they are. */
export const steppedShelfSize = (size: ShelfSize, direction: -1 | 1): ShelfSize => SHELF_SIZE_ORDER[Math.max(0, Math.min(SHELF_SIZE_ORDER.length - 1, SHELF_SIZE_ORDER.indexOf(size) + direction))];
/** The settings patch that makes the Shelf a size (it also clears a saved rail). */
export const shelfSizePatch = (size: ShelfSize): { sidebarRail: boolean; sidebarWidth: number } => ({ sidebarRail: false, sidebarWidth: SIDEBAR_SIZES[size] });
