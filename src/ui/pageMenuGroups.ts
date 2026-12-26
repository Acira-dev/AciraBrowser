import type { PageMenuItem } from '../runtime/types';

/** Where the extensions' items sit in the page's right-click menu (an extension's item id starts with "ext:", desktop/browser-services/context-commands.cjs).
 *  Beta 15 (founder's old ask, Chromium's way): main already groups them as Chromium does (ext-api/context-menus/build.cjs): an extension with several
 *  items gives one row under its name and icon ("ext:<id>:group"), laid out by menuData as a heading followed by its rows one step in; an extension
 *  with one item gives that item as a plain row with the extension's icon. The menu draws each heading as a row that opens a real sub-menu (the menus'
 *  side flyout, MenuFormFlyout) with that extension's rows, and a plain row as itself. (14.6 put every extension behind one "Extensions" row.) */
export type PageMenuEntry = { kind: 'row'; index: number } | { kind: 'group'; index: number; rows: number[] };

const isExtension = (item: PageMenuItem | undefined) => typeof item?.id === 'string' && item.id.startsWith('ext:');
const inside = (item: PageMenuItem | undefined) => isExtension(item) && (item!.depth || 0) > 0;

/** The menu's rows in order: a plain row, or one extension's sub-menu (its heading's index and the rows under it). A separator between two of an
 *  extension's rows belongs to its sub-menu; one after its last row stays in the menu. */
export function pageMenuEntries(items: readonly PageMenuItem[]): PageMenuEntry[] {
  const entries: PageMenuEntry[] = [];
  for (let index = 0; index < items.length; index++) {
    const item = items[index];
    if (!(isExtension(item) && item.header && !item.depth)) { entries.push({ kind: 'row', index }); continue; }
    const rows: number[] = [];
    let at = index + 1;
    for (; at < items.length; at++) {
      if (inside(items[at])) { rows.push(at); continue; }
      if (items[at].type === 'separator') {
        let next = at + 1;
        while (next < items.length && items[next].type === 'separator') next++;
        if (inside(items[next])) { rows.push(at); continue; }
      }
      break;
    }
    entries.push({ kind: 'group', index, rows });
    index = at - 1;
  }
  return entries;
}

/** A row of an extension's sub-menu, one step less in: its rows start at the left of the sub-menu (a deeper heading keeps its own step). */
export const subMenuRow = (item: PageMenuItem): PageMenuItem => ({ ...item, depth: (item.depth || 1) - 1 || undefined });

/** The menu's height before it measures itself: a sub-menu is one row in it. */
export function pageMenuHeight(items: readonly PageMenuItem[], detailRow: number): number {
  return 12 + pageMenuEntries(items).reduce((sum, entry) => { const item = items[entry.index]; return sum + (entry.kind === 'group' ? 30 : item.type === 'separator' ? 9 : item.detail ? detailRow : 30); }, 0);
}
