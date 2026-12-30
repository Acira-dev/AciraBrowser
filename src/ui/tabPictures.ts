/** All open tabs, the Pictures view (15.1; a member's film of a panel with every open tab as a picture): the sizes, the order and the keys. Pure. Interface px.
 *  Every picture is the same size and every row starts on the same line: the panel is read like a shelf, and a tab never moves because another one is wider. */
export const TILE = { min: 196, max: 236, gap: 6, pad: 6, name: 30, side: 8, head: 38, search: 44, foot: 54, columns: 5, /** the window's height the panel leaves free (ui/popup.ts, a centred pop-up) */ free: 120, /** the flattest picture, as a share of its width */ flat: .5 } as const;
/** The row at the foot: an icon's place, the line between two kinds, and the New tab button at its end. */
export const FOOT = { icon: 36, line: 13, button: 132 } as const;

/** How many pictures stand in a row, how large they are and how much room the panel takes, from the window alone (never from what it shows, so nothing jumps when a search narrows the list). */
export function pictureLayout(count: number, viewport: { width: number; height: number }) {
  const room = Math.max(240, viewport.width - 96) - 2 * TILE.side, most = Math.max(1, Math.min(TILE.columns, Math.floor((room + TILE.gap) / (TILE.min + TILE.gap))));
  // a few tabs get a panel their own size (never narrower than three pictures, where the window has room for three: the search and the row at the foot need it)
  const columns = Math.max(Math.min(3, most), Math.min(most, count <= 6 ? 3 : count <= 12 ? 4 : TILE.columns));
  const cell = Math.min(TILE.max, Math.floor((room - (columns - 1) * TILE.gap) / columns));
  const rows = Math.max(1, Math.ceil(count / columns)), width = cell - 2 * TILE.pad, full = Math.round(width * 10 / 16);
  // when a little less picture shows every tab at once, the pictures give it (a last row cut at its names helps nobody); with more tabs than that the panel scrolls, at the full size
  const each = Math.floor((viewport.height - TILE.free - TILE.head - TILE.search - TILE.foot - 2 - (rows - 1) * TILE.gap) / rows) - 2 * TILE.pad - TILE.name;
  const picture = { width, height: each >= Math.round(width * TILE.flat) ? Math.min(full, each) : full }, row = picture.height + 2 * TILE.pad + TILE.name;
  const list = 2 + rows * row + (rows - 1) * TILE.gap;
  return { columns, cell, picture, row, rows, width: columns * cell + (columns - 1) * TILE.gap + 2 * TILE.side, list, height: TILE.head + TILE.search + list + TILE.foot };
}

/** How many tabs the panel shows (the empty page a close can leave is never one). */
export const panelTabCount = (state: { tabs: readonly { blank?: boolean }[] }) => state.tabs.filter(tab => tab.blank !== true).length;

/** The tab you are on first, then the ones you used last; a tab that was never shown keeps its place in the list, behind them. */
export function recentFirst<T extends { id: string; usedAt?: number }>(tabs: readonly T[], activeId: string): T[] {
  const at = (tab: T) => tab.id === activeId ? Number.POSITIVE_INFINITY : tab.usedAt || 0;
  return tabs.map((tab, index) => ({ tab, index })).sort((a, b) => { const x = at(a.tab), y = at(b.tab); return x === y ? a.index - b.index : y > x ? 1 : -1; }).map(item => item.tab);
}

/** Where a tile stands: its left edge and its top, in any one coordinate space. */
export interface TilePlace { x: number; y: number }
/** Where an arrow key goes from tile `index`, read from where the tiles really stand (so a last row that is shorter, a second grid under a workspace's name and a right-to-left window all come out right).
 *  Left and right follow the reading order; up and down go to the nearest tile of the next row. -1: up from the first row, the search is there. */
export function tileStep(tiles: readonly TilePlace[], index: number, key: string, rtl = false): number {
  const last = tiles.length - 1;
  if (last < 0) return -1;
  if (key === 'Home') return 0;
  if (key === 'End') return last;
  if (index < 0) return 0;
  if (key === 'ArrowLeft' || key === 'ArrowRight') return Math.max(0, Math.min(last, index + ((key === 'ArrowRight') !== rtl ? 1 : -1)));
  if (key !== 'ArrowUp' && key !== 'ArrowDown') return index;
  const here = tiles[index], down = key === 'ArrowDown';
  // the next row on that side: the nearest top that is not this row's own
  const row = tiles.reduce<number | null>((best, tile) => { const away = down ? tile.y - here.y : here.y - tile.y; return away > 4 && (best === null || away < best) ? away : best; }, null);
  if (row === null) return down ? index : -1;
  let to = index, near = Number.POSITIVE_INFINITY;
  tiles.forEach((tile, at) => { const away = down ? tile.y - here.y : here.y - tile.y, off = Math.abs(tile.x - here.x); if (Math.abs(away - row) <= 4 && off < near) { near = off; to = at; } });
  return to;
}

/** The icons that fit at the panel's foot beside New tab, so that none is ever cut: the side panel sites and the pinned extensions keep up to five places each, the Favorites take the rest. */
export function footPlaces(width: number, favorites: number, sites: number, extensions: number): { favorites: number; sites: number; extensions: number } {
  const groups = [favorites, sites, extensions].filter(Boolean).length;
  let room = Math.max(0, Math.floor((width - 2 * TILE.side - FOOT.button - Math.max(0, groups - 1) * FOOT.line) / FOOT.icon));
  const few = Math.min(5, Math.floor(room / Math.max(1, groups))), s = Math.min(sites, few), e = Math.min(extensions, few);
  room -= s + e;
  return { favorites: Math.min(favorites, room), sites: s, extensions: e };
}
