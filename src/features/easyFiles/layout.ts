import type { EasyFileItem, EasyFilesOffer } from '../../runtime/types';

/** Easy Files layout: pure numbers, no runtime, so the pop-up's geometry (src/ui/popup.ts) can use them. */
export const picturesOf = (items: readonly EasyFileItem[]) => items.filter(item => item.section !== 'downloads');
export const downloadsOf = (items: readonly EasyFileItem[]) => items.filter(item => item.section === 'downloads');

/** A tile (Beta 14.6, a member and the founder: the 112 x 70 row was too small to tell pictures apart): a 96 tall preview, a third of the pop-up wide (about 105), over its file name,
 *  which has room for two 14 px lines. */
export const TILE = { h: 96, gap: 4, name: 28 } as const;
export const TILE_BLOCK = TILE.h + TILE.gap + TILE.name;
/** Every block has a fixed height, so the pop-up knows its height before it opens and never jumps. A grid: 2 above, `rowGap` between rows, 6 below, so each row takes exactly its preview
 *  plus 40 (4 gap, 28 name, 8 row gap) and a grid of n rows is n times that. At most `pictureRows` rows of pictures show; the others are reached by scrolling a whole row at a time. */
export const EF = { chrome: 12, label: 26, columns: 3, rowGap: 8, gridTop: 2, gridBottom: 6, pictureRows: 2, sep: 9, action: 30, width: 360, maxDownloads: 3, previewMin: 72 } as const;
/** A grid's height: `rows` rows of previews `preview` tall (never a part of a row). */
export const rowsBlock = (rows: number, preview: number = TILE.h) => rows * (preview + TILE.gap + TILE.name + EF.rowGap);
export const gridHeight = (count: number) => rowsBlock(Math.ceil(count / EF.columns));
export const picturesHeight = (count: number) => rowsBlock(Math.min(EF.pictureRows, Math.ceil(count / EF.columns)));

export interface EasyFilesFit { height: number; rows: number; picture: number; download: number }
/** The pop-up's layout within a height it may take (founder's rule: no part of a row ever shows). It is the tallest of these that fits, and the pop-up is exactly that tall:
 *    every row it wants, full size;
 *    the same rows with the pictures' previews a little lower (never under 72px);
 *    one row of pictures, full size (the pop-up is then shorter than it could be, never cut);
 *    in the smallest windows, one row with the pictures' and the downloads' previews both lower.
 *  The pop-up's place (ui/popup.ts) and its content use this one function, and the height it gives lays out the same way again. */
export function easyFilesFit(offer: Pick<EasyFilesOffer, 'items' | 'multiple'>, limit = Infinity): EasyFilesFit {
  const pictures = picturesOf(offer.items).length, downloads = Math.min(EF.maxDownloads, downloadsOf(offer.items).length);
  const wanted = pictures ? Math.min(EF.pictureRows, Math.ceil(pictures / EF.columns)) : 0;
  // With several allowed, the "Attach" row keeps its place (dimmed until something is ticked), so the pop-up never changes height.
  const fixed = EF.chrome + (pictures ? EF.label : 0) + (downloads ? EF.label : 0) + (pictures || downloads ? EF.sep : 0) + (offer.multiple ? EF.action : 0) + EF.action;
  const lay = (rows: number, picture: number, download: number): EasyFilesFit => ({ height: fixed + rowsBlock(rows, picture) + (downloads ? rowsBlock(1, download) : 0), rows, picture, download });
  const full = lay(wanted, TILE.h, TILE.h);
  if (limit >= full.height) return full;
  if (wanted) {
    const preview = Math.floor((limit - fixed - (downloads ? rowsBlock(1) : 0)) / wanted) - (rowsBlock(1) - TILE.h);
    if (preview >= EF.previewMin) return lay(wanted, Math.min(TILE.h, preview), TILE.h);
    if (wanted > 1) { const one = lay(1, TILE.h, TILE.h); if (one.height <= limit) return one; }
  }
  const rows = wanted ? 1 : 0, grids = rows + (downloads ? 1 : 0);
  const preview = grids ? Math.max(EF.previewMin, Math.min(TILE.h, Math.floor((limit - fixed) / grids) - (rowsBlock(1) - TILE.h))) : TILE.h;
  return lay(rows, preview, preview);
}

/** The grid as the keyboard sees it: each section's tiles in rows of `columns`, as places in one list (pictures first, then downloads). */
export function gridRows(sections: readonly number[], columns: number = EF.columns): number[][] {
  const rows: number[][] = [];
  let at = 0;
  for (const count of sections) for (let i = 0; i < count; i += columns) { rows.push(Array.from({ length: Math.min(columns, count - i) }, (_, n) => at + i + n)); if (i + columns >= count) at += count; }
  return rows;
}
/** Where a key takes the focus from tile `index`: another tile, or 'below' (the action rows). Left and right are 'previous' / 'next' as the person sees them. */
export function gridStep(rows: readonly (readonly number[])[], index: number, key: 'next' | 'previous' | 'up' | 'down' | 'home' | 'end'): number | 'below' {
  const total = rows.reduce((sum, row) => sum + row.length, 0), row = rows.findIndex(entry => entry.includes(index)), column = row < 0 ? 0 : rows[row].indexOf(index);
  if (key === 'home') return 0;
  if (key === 'end') return Math.max(0, total - 1);
  if (key === 'next') return Math.min(total - 1, index + 1);
  if (key === 'previous') return Math.max(0, index - 1);
  const to = key === 'down' ? row + 1 : row - 1;
  if (to < 0) return index;
  if (to >= rows.length) return 'below';
  return rows[to][Math.min(column, rows[to].length - 1)];
}

/** The offer whose pop-up is being sized and drawn (set by store.ts). */
let shown: Pick<EasyFilesOffer, 'items' | 'multiple'> | null = null;
export const setShownOffer = (offer: Pick<EasyFilesOffer, 'items' | 'multiple'> | null) => { shown = offer; };
export function easyFilesHeight(offer: Pick<EasyFilesOffer, 'items' | 'multiple'> | null = shown): number {
  return offer ? easyFilesFit(offer).height : 120;
}
/** The height the pop-up takes when `limit` is all it may have (ui/popup.ts): the offer on screen, laid out in whole rows. */
export function easyFilesPlacedHeight(limit: number): number {
  return shown ? easyFilesFit(shown, limit).height : Math.min(120, limit);
}
