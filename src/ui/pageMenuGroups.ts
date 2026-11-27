import type { PageMenuItem } from '../runtime/types';

/** Beta 14.6 (a member): where the extensions' items sit in the page's right-click menu (an extension's item id starts with "ext:", desktop/browser-services/context-commands.cjs).
 *  They are drawn as one row, "Extensions", that opens them in a side flyout. `first` and `last` bound the block (separators between two of an extension's items belong to it); null when no extension has an item. */
export function extensionBlock(items: readonly PageMenuItem[]): { first: number; last: number } | null {
  const isExt = (item: PageMenuItem) => typeof item.id === 'string' && item.id.startsWith('ext:');
  const first = items.findIndex(isExt);
  if (first < 0) return null;
  let last = first;
  items.forEach((item, index) => { if (isExt(item)) last = index; });
  return { first, last };
}
