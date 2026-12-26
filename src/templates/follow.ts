import { systemReducedMotion } from '../ui/sharedMotion';
/**
 * THE ONE MOTION of a template (the art lead's layer/template-follow.js of 7 Dec, made to start and stop): a band of light on the open row follows the pointer while
 * it is over the docked sidebar. It sets three things on that row and nothing else: data-tpl-follow (the mark that lets the band exist), --tpl-fx (px: the band's left
 * edge, so its middle is under the pointer), --tpl-fs (0..1: how near the pointer is). Nothing runs at rest: no timer, no loop; one frame of work per pointer move, and
 * when the pointer leaves, the band fades and the mark is removed. Off with Reduce motion (the system's or Acira's switch), Animation speed Off, and while the loader
 * has set data-template-still (battery saver).
 *
 * WHAT A POINTER MOVE COSTS. Reading a style or a box makes the engine bring every style up to date on the spot; a write right after makes it do so again for the frame
 * (the art lead measured 371 style passes against Acira's 167 in a two-second sweep). So what does not change from one move to the next is read once and kept: whether
 * motion is allowed (re-read when the pointer comes into the sidebar and once a second), and the open row's box and the band's width (re-read when the open row changes,
 * after a scroll or a resize, when the pointer comes in again, and four times a second at most). A move only looks the open row up and writes two values.
 */
const OPEN_ROW = 'html[data-sidebar-side=left] .acira-sidebar:is(.is-mini-docked, :not(.is-mini)):is(:not(.is-peek), .is-lit) .sb-tab[aria-current=true]:not([data-glide])';
export function startFollow(): () => void {
  const root = document.documentElement, REACH = 140, EDGE = 0.02;
  let frame = 0, px = 0, py = 0, inside = false, row: HTMLElement | null = null, off = 0;
  let calm: boolean | null = null, calmAt = 0, box: { left: number; top: number; bottom: number; width: number } | null = null, boxOf: Element | null = null, boxAt = 0, band = .34;
  const still = () => !root.hasAttribute('data-template') || root.hasAttribute('data-template-still') || systemReducedMotion()
    || !!document.querySelector('.app.style-acira[data-reduced-motion=true]') || parseFloat(getComputedStyle(document.querySelector('.app.style-acira') || root).getPropertyValue('--motion-scale') || '1') === 0;
  const forget = () => { box = null; boxOf = null; };
  const clear = () => { if (row) { row.removeAttribute('data-tpl-follow'); row.style.removeProperty('--tpl-fx'); row.style.removeProperty('--tpl-fs'); row = null; } };
  const apply = (now: number) => {
    frame = 0;
    if (inside && (calm === null || now - calmAt > 1000)) { calm = still(); calmAt = now; }
    const cur = inside && !calm ? document.querySelector<HTMLElement>(OPEN_ROW) : null;
    if (row && cur && row !== cur) clear();   // another row became the open one: the old one lets go at once; leaving the sidebar fades below, then clears
    if (!cur) { if (row) { row.style.setProperty('--tpl-fs', '0'); window.clearTimeout(off); off = window.setTimeout(clear, 420); } return; }
    if (boxOf !== cur || !box || now - boxAt > 250) { const b = cur.getBoundingClientRect(); box = { left: b.left, top: b.top, bottom: b.bottom, width: b.width }; boxOf = cur; boxAt = now;
      band = (parseFloat(getComputedStyle(cur).getPropertyValue('--tpl-sheen-w')) || 34) / 100; }
    const r = box, dy = py < r.top ? r.top - py : py > r.bottom ? py - r.bottom : 0;
    const near = Math.max(0, 1 - dy / REACH), s = near * near * (3 - 2 * near);
    const bw = r.width * band, x = Math.min(r.width * (1 - EDGE) - bw, Math.max(r.width * EDGE, px - r.left - bw / 2));
    window.clearTimeout(off); row = cur;
    if (s <= 0) { if (cur.hasAttribute('data-tpl-follow')) { cur.style.setProperty('--tpl-fs', '0'); off = window.setTimeout(clear, 420); } return; }
    if (!cur.hasAttribute('data-tpl-follow')) cur.setAttribute('data-tpl-follow', '');
    cur.style.setProperty('--tpl-fx', x.toFixed(1) + 'px'); cur.style.setProperty('--tpl-fs', s.toFixed(3));
  };
  const ask = () => { if (!frame) frame = requestAnimationFrame(apply); };
  // (capture: the band must not depend on Acira's own handlers letting a move through)
  // The band answers a pointer that is only LOOKING. With a button down the hand is doing something else (dragging the sidebar's width, carrying a row, pressing), and on the
  // width handle it is about to: there the band lets go, as if the pointer had left, and comes back with the first free move. (The loader's real frames, 7 Dec: the band followed
  // the handle through a whole width drag, 86 frames drawn for 48 moves against Acira's 45.)
  const move = (e: PointerEvent) => { const t = e.target instanceof Element ? e.target : null, sb = !!t && e.buttons === 0 && !t.closest('.sb-resize') && !!t.closest('.acira-sidebar'); if (!sb && !inside) return; if (sb && !inside) { calm = null; forget(); } inside = sb; px = e.clientX; py = e.clientY; ask(); };
  const down = () => { if (inside) { inside = false; ask(); } };
  // The pointer has left the sidebar only when it goes to something outside it, or out of the window (no related target). NOT when it leaves one element for another
  // inside the sidebar: the engine sends those events also while the pointer rests and what lies under it changes (a row's close button coming in), with no move after
  // them, and a listener that took any of them for "left" switched the band off under a resting pointer (the art lead, 7 Dec: gone about half a second after the pointer stopped).
  const out = (e: PointerEvent) => { if (!inside) return; const to = e.relatedTarget; if (to instanceof Element && to.closest('.acira-sidebar')) return; inside = false; ask(); };
  const blur = () => { if (inside) { inside = false; ask(); } };
  document.addEventListener('pointermove', move, { passive: true, capture: true });
  document.addEventListener('pointerdown', down, { passive: true, capture: true });
  document.addEventListener('pointerout', out, { passive: true, capture: true });
  document.addEventListener('scroll', forget, { passive: true, capture: true });   // what was read about the open row's box no longer holds after these
  window.addEventListener('resize', forget, { passive: true });
  window.addEventListener('blur', blur);
  return () => {
    document.removeEventListener('pointermove', move, true); document.removeEventListener('pointerdown', down, true); document.removeEventListener('pointerout', out, true);
    document.removeEventListener('scroll', forget, true); window.removeEventListener('resize', forget); window.removeEventListener('blur', blur);
    if (frame) cancelAnimationFrame(frame); window.clearTimeout(off); clear();
  };
}
