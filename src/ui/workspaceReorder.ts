import { springTo } from './sharedMotion';
import { HIDE_TIP_EVENT } from './tipEvents';
/** Drag to reorder the workspaces in the switcher's grid (14.7). Pure geometry: where the cells stand for an order, which place the pointer is nearest, the order a move makes, and the shifts the other cells take
 * to make room. WorkspaceSwitcher.tsx moves the real cells with these numbers on the grid's own spring; the drop saves through `workspace.move` (the store Move left / Move right use). */
export interface Spot { x: number; y: number }
export const WS_LINE = 28;
/** Where each cell stands when `widths` (in order) wrap greedily into lines `line` px wide, `height` px tall each: the switcher's own flow (flex-wrap, no gap). A cell wider than the line stands alone. */
export function gridSpots(widths: readonly number[], line: number, height = WS_LINE): Spot[] {
  const spots: Spot[] = []; let x = 0, y = 0;
  for (const width of widths) {
    if (x > 0 && x + width > line + .5) { x = 0; y += height; }
    spots.push({ x, y }); x += width;
  }
  return spots;
}
/** The list with the item at `from` taken out and put back at `to` (both clamped to the list). */
export function moved<T>(list: readonly T[], from: number, to: number): T[] {
  const next = [...list]; if (from < 0 || from >= next.length) return next;
  const [item] = next.splice(from, 1); next.splice(Math.max(0, Math.min(next.length, to)), 0, item); return next;
}
/** The place (index among `spots`) the pointer means: first the LINE whose middle is nearest its height (far below the grid is the last line, far above the first), then the cell on that line whose centre is nearest across.
 * `widths` are the cells' widths in the same order, `height` their height. */
export function nearestSpot(spots: readonly Spot[], widths: readonly number[], point: Spot, height = WS_LINE): number {
  let line = Infinity, gap = Infinity;
  for (const spot of spots) { const d = Math.abs(point.y - (spot.y + height / 2)); if (d < gap - .5) { gap = d; line = spot.y; } }
  let best = 0, across = Infinity;
  spots.forEach((spot, index) => { if (spot.y !== line) return; const d = Math.abs(point.x - (spot.x + (widths[index] ?? WS_LINE) / 2)); if (d < across) { across = d; best = index; } });
  return best;
}
/** How far each cell is from where it stands now when the cell at `from` is carried to `to`: the carried cell is left alone (it follows the pointer), the others take the place the order gives them. Keyed by the cell's index in the CURRENT order. */
export function makeRoom(widths: readonly number[], line: number, from: number, to: number, height = WS_LINE): Spot[] {
  const now = gridSpots(widths, line, height), order = widths.map((_, index) => index), next = moved(order, from, to), after = gridSpots(next.map(index => widths[index]), line, height);
  const shifts: Spot[] = widths.map(() => ({ x: 0, y: 0 }));
  next.forEach((index, place) => { shifts[index] = { x: after[place].x - now[index].x, y: after[place].y - now[index].y }; });
  return shifts;
}
/** A press that moves less than this is a click (the cell is chosen, nothing is carried). */
export const REORDER_THRESHOLD = 4;

/* ── The drag itself: the real cells move, on the grid's own spring (`workspace.pill`, the one the pill and the cells glide on). ── */
const TOKEN = 'workspace.pill' as const;
/** What a drop leaves behind until main's new order has arrived: where every cell was drawn, so the cells that are already in place settle at once and the carried one glides from where it was let go. */
export interface Pending { id: string; visual: Map<string, Spot>; pill: Spot | null; timer: number }
export interface ReorderRun {
  /** The press has turned into a drag. */
  begun(): boolean;
  /** Put everything back where the layout has it (a count change, Escape, a lost pointer); nothing is saved. */
  abort(): void;
  /** The drop waiting for the new order, if any. */
  pending(): Pending | null;
  /** The new order has arrived: the cells are the layout's again (their transforms are cleared; the pill is left where it was drawn for the row to glide it on). */
  land(): void;
}
/** Arms a press on the workspace cell `id` (the row's own pointerdown; the press has already chosen the workspace, as before). Nothing is carried until the pointer has moved REORDER_THRESHOLD px, so a click stays a click.
 *  Moving: the cell follows the pointer, the others take the places the order gives them, the open pill follows its workspace. Release: `commit(id, to)` saves the move (workspace.move); Escape or a lost pointer puts everything back. */
export function armReorder(options: { host: HTMLElement; pill: HTMLElement; id: string; pointerId: number; x: number; y: number; commit: (id: string, to: number) => void; done: () => void }): ReorderRun {
  const { host, pill, id, pointerId, commit, done } = options;
  let begun = false, pending: Pending | null = null, giveUp: () => void = () => undefined, cells: HTMLElement[] = [], ids: string[] = [], widths: number[] = [], base: Spot[] = [], line = 0, from = 0, to = 0, shifts: Spot[] = [], at: Spot = { x: 0, y: 0 };
  const stripBox = () => host.querySelector<HTMLElement>('.sb-ws-strip')!;
  const openIndex = () => cells.findIndex(cell => cell.getAttribute('aria-checked') === 'true');
  const begin = () => {
    cells = [...host.querySelectorAll<HTMLElement>('[data-ws]')]; ids = cells.map(cell => cell.dataset.ws ?? ''); from = ids.indexOf(id); if (from < 0) return false;
    to = from; widths = cells.map(cell => cell.offsetWidth); base = cells.map(cell => ({ x: cell.offsetLeft, y: cell.offsetTop })); line = stripBox().clientWidth; shifts = cells.map(() => ({ x: 0, y: 0 }));
    const carried = cells[from]; carried.getAnimations().forEach(animation => animation.cancel()); pill.getAnimations().forEach(animation => animation.cancel());
    carried.setAttribute('data-carried', ''); host.setAttribute('data-reordering', ''); window.dispatchEvent(new Event(HIDE_TIP_EVENT)); begun = true; return true;
  };
  const place = (event: PointerEvent) => {
    const dx = event.clientX - options.x, dy = event.clientY - options.y; at = { x: dx, y: dy };
    cells[from].style.translate = `${dx}px ${dy}px`;
    const next = nearestSpot(base, widths, { x: base[from].x + widths[from] / 2 + dx, y: base[from].y + WS_LINE / 2 + dy });
    if (next !== to) { to = next; shifts = makeRoom(widths, line, from, to); cells.forEach((cell, index) => { if (index !== from) void springTo(cell, shifts[index], TOKEN); }); }
    const open = openIndex();
    if (open === from) { pill.style.translate = `${base[from].x + dx}px ${base[from].y + dy}px`; }
    else if (open >= 0) void springTo(pill, { x: base[open].x + shifts[open].x, y: base[open].y + shifts[open].y }, TOKEN);
  };
  const visual = (): Map<string, Spot> => new Map(ids.map((cellId, index) => [cellId, index === from ? { x: base[index].x + at.x, y: base[index].y + at.y } : { x: base[index].x + shifts[index].x, y: base[index].y + shifts[index].y }]));
  const clear = () => { window.removeEventListener('pointermove', move, true); window.removeEventListener('pointerup', up, true); window.removeEventListener('pointercancel', lost, true); window.removeEventListener('blur', lost); window.removeEventListener('keydown', key, true); done(); };
  const restore = () => {
    if (!begun) return;
    cells.forEach((cell, index) => { cell.removeAttribute('data-carried'); void springTo(cell, { x: 0, y: 0 }, TOKEN, { from: index === from ? at : shifts[index] }); });
    const open = openIndex(); if (open >= 0) void springTo(pill, { x: base[open].x, y: base[open].y }, TOKEN, { from: open === from ? { x: base[from].x + at.x, y: base[from].y + at.y } : { x: base[open].x + shifts[open].x, y: base[open].y + shifts[open].y } });
    host.removeAttribute('data-reordering'); begun = false;
  };
  const move = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (!begun) { if (Math.hypot(event.clientX - options.x, event.clientY - options.y) < REORDER_THRESHOLD || !begin()) return; }
    if (event.buttons === 0) { lost(); return; }   // the release was lost (a native dialog, Cmd-Tab)
    place(event);
  };
  const up = (event: PointerEvent) => {
    if (event.pointerId !== pointerId) return;
    if (!begun) { clear(); return; }
    place(event);
    if (to === from) { restore(); clear(); return; }
    // The order is saved through main; until it answers the cells stay where the preview put them.
    const seen = visual(), open = openIndex();
    cells.forEach(cell => cell.removeAttribute('data-carried')); host.removeAttribute('data-reordering'); begun = false;
    const fallback = () => { const p = pending; if (!p) return; pending = null; window.clearTimeout(p.timer); ids.forEach((cellId, index) => { const v = p.visual.get(cellId)!; void springTo(cells[index], { x: 0, y: 0 }, TOKEN, { from: { x: v.x - base[index].x, y: v.y - base[index].y } }); }); if (open >= 0) void springTo(pill, { x: base[open].x, y: base[open].y }, TOKEN, { from: p.pill ?? undefined }); };
    pending = { id, visual: seen, pill: open >= 0 ? seen.get(ids[open]) ?? null : null, timer: window.setTimeout(fallback, 1200) }; giveUp = fallback;
    commit(id, to); clear();
  };
  const lost = () => { restore(); clear(); };
  const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && begun) { event.preventDefault(); event.stopPropagation(); lost(); } };
  window.addEventListener('pointermove', move, true); window.addEventListener('pointerup', up, true); window.addEventListener('pointercancel', lost, true); window.addEventListener('blur', lost); window.addEventListener('keydown', key, true);
  return {
    begun: () => begun, abort: () => { if (begun) restore(); giveUp(); clear(); },
    pending: () => pending,
    land: () => {
      const p = pending; if (!p) return; pending = null; window.clearTimeout(p.timer);
      // Cells already drawn in their new place are the layout's again (no travel); the carried one glides on from where it was let go (the row's own FLIP does that from `visual`).
      cells.forEach(cell => { cell.getAnimations().forEach(animation => animation.cancel()); void springTo(cell, { x: 0, y: 0 }, TOKEN, { from: { x: 0, y: 0 } }); });
      if (p.pill) void springTo(pill, { x: p.pill.x, y: p.pill.y }, TOKEN, { from: { x: p.pill.x, y: p.pill.y } });
    },
  };
}
