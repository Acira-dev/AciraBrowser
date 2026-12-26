import { capRow, fieldRow, marginEnds, type AmbientStop, type AmbientStops } from '../../../ui/ambientColours';

/**
 * The still glow in the colour editor's preview, laid as the window lays it (ui/ambient.ts, styles/ambient.css): the sidebar's column from the page's edge (its part
 * above the page turns the corner round it), the toolbar's band from the page's top, the margins round the page as their field rows (ambientColours capRow, fieldRow)
 * and the page's rounded cut-outs lit by the piece beside them. Pure: the pieces are data; `paintGlow` draws them.
 *
 * ONE PICTURE. The pieces are drawn into one canvas on whole pixels and ADDED ('lighter', the window's plus-lighter), every shared edge rounded the same way: two pieces
 * that meet make one light, with no line between them at any zoom (as separate boxes the engine smoothed each edge on its own and left a hairline at each join).
 */
export interface GlowPiece {
  key: string;
  /** the piece's rectangle in the window's own pixels */
  x: number; y: number; w: number; h: number;
  /** its row of stops along `axis`, spread over [from, from + span] px of the piece (the first and last held to the ends) */
  axis: 'x' | 'y'; stops: AmbientStop[]; from: number; span: number;
  /** Ambient's fall-off: from one edge (`flat` px at full first), or round one corner */
  mask?: { kind: 'fall'; from: 'left' | 'right' | 'bottom'; flat: number } | { kind: 'round'; at: 'bottom-left' | 'bottom-right' };
}
export interface GlowPage { left: number; top: number; width: number; height: number }

/** Ambient's fall-off, 100 % at the edge then 70 / 34 / 10 % at the three steps, nothing at the fourth (styles/ambient.css), at the preview's scale. */
export const fallSteps = (fall: readonly number[], flat = 0): [number, number][] => [[0, 1], [flat, 1], [flat + fall[0], .7], [flat + fall[1], .34], [flat + fall[2], .1], [flat + fall[3], 0]];

/** The pieces for a window `w` x `h` with the page at `page`: `top` is tabs along the top (no sidebar), `side` the sidebar's side, `r` the page card's corner radius,
 *  `margin` its margin, `frame` the frame's colour (the margins are held to it, as the window's are). */
export function glowPieces(light: AmbientStops, page: GlowPage, { w, h, top, side, r, margin, frame }: { w: number; h: number; top: boolean; side: 'left' | 'right'; r: number; margin: number; frame: string }): GlowPiece[] {
  const pl = page.left, pt = page.top, pr = page.left + page.width, pb = page.top + page.height, right = side === 'right', edge = margin + r;
  const row = (kind: 'far' | 'bottom' | 'near', span: number) => {
    const ends = marginEnds(light, kind, side, frame), raw = capRow(kind === 'far' ? light.r : kind === 'bottom' ? light.b : light.l, ends.start, ends.end, frame);
    return raw.length ? fieldRow(raw, ends.start, ends.end, span) : [];
  };
  const out: GlowPiece[] = [];
  const push = (piece: GlowPiece) => { if (piece.stops.length && piece.w > 0 && piece.h > 0) out.push(piece); };
  // the margins: a column on each side without a sidebar (as wide as the margin and the corner radius, so it lights the page's cut-outs) down to the page's foot,
  // and the row under the page across the window (it takes the bottom corners' squares)
  const column = (key: 'far' | 'near', x: number) => push({ key, x, y: pt, w: edge, h: pb - pt, axis: 'y', stops: row(key, page.height), from: 0, span: page.height });
  if (top) {
    column(right ? 'far' : 'near', 0); column(right ? 'near' : 'far', w - edge);
    push({ key: 'bottom', x: 0, y: pb, w, h: h - pb, axis: 'x', stops: row('bottom', page.width), from: pl, span: page.width });
    push({ key: 'top', x: 0, y: 0, w, h: pt, axis: 'x', stops: light.t, from: pl, span: page.width, mask: { kind: 'fall', from: 'bottom', flat: 0 } });
    return out;
  }
  if (right) {
    column('far', 0);
    push({ key: 'bottom', x: 0, y: pb, w: pr - r, h: h - pb, axis: 'x', stops: row('bottom', page.width), from: pl, span: page.width });
    push({ key: 'corner', x: pr, y: 0, w: w - pr, h: pt, axis: 'y', stops: light.l, from: pt, span: page.height, mask: { kind: 'round', at: 'bottom-left' } });
    push({ key: 'side', x: pr - r, y: pt, w: w - pr + r, h: h - pt, axis: 'y', stops: light.l, from: 0, span: page.height, mask: { kind: 'fall', from: 'left', flat: r } });
    push({ key: 'top', x: 0, y: 0, w: pr, h: pt, axis: 'x', stops: light.t, from: pl, span: page.width, mask: { kind: 'fall', from: 'bottom', flat: 0 } });
    return out;
  }
  column('far', w - edge);
  push({ key: 'bottom', x: pl + r, y: pb, w: w - pl - r, h: h - pb, axis: 'x', stops: row('bottom', page.width), from: -r, span: page.width });
  push({ key: 'corner', x: 0, y: 0, w: pl, h: pt, axis: 'y', stops: light.l, from: pt, span: page.height, mask: { kind: 'round', at: 'bottom-right' } });
  push({ key: 'side', x: 0, y: pt, w: pl + r, h: h - pt, axis: 'y', stops: light.l, from: 0, span: page.height, mask: { kind: 'fall', from: 'right', flat: r } });
  push({ key: 'top', x: pl, y: 0, w: w - pl, h: pt, axis: 'x', stops: light.t, from: 0, span: page.width, mask: { kind: 'fall', from: 'bottom', flat: 0 } });
  return out;
}

const rgbaOf = (s: AmbientStop, k = 1) => `rgba(${s.rgb[0]}, ${s.rgb[1]}, ${s.rgb[2]}, ${Math.max(0, Math.min(1, s.alpha * k))})`;

/** Draw the pieces into `canvas` at `scale` device pixels per window pixel. `fall` is the fall-off's four steps (px). */
export function paintGlow(canvas: HTMLCanvasElement, pieces: GlowPiece[], { w, h, scale, fall }: { w: number; h: number; scale: number; fall: readonly number[] }) {
  const W = Math.round(w * scale), H = Math.round(h * scale);
  if (canvas.width !== W) canvas.width = W;
  if (canvas.height !== H) canvas.height = H;
  const ctx = canvas.getContext('2d'); if (!ctx) return;
  ctx.clearRect(0, 0, W, H);
  const at = (v: number) => Math.round(v * scale);   // every edge rounded the same way: a shared edge is one pixel line for both pieces
  const scratch = document.createElement('canvas');
  for (const piece of pieces) {
    const x0 = at(piece.x), y0 = at(piece.y), x1 = at(piece.x + piece.w), y1 = at(piece.y + piece.h), pw = x1 - x0, ph = y1 - y0;
    if (pw <= 0 || ph <= 0) continue;
    scratch.width = pw; scratch.height = ph;
    const c = scratch.getContext('2d'); if (!c) continue;
    // the light: its row along the axis (the first and last colours held beyond)
    const n = piece.stops.length, a = piece.from * scale, b = (piece.from + piece.span) * scale;
    const g = piece.axis === 'y' ? c.createLinearGradient(0, a, 0, b) : c.createLinearGradient(a, 0, b, 0);
    piece.stops.forEach((stop, i) => g.addColorStop(n === 1 ? 0 : i / (n - 1), rgbaOf(stop)));
    c.globalCompositeOperation = 'source-over'; c.fillStyle = g; c.fillRect(0, 0, pw, ph);
    // the fall-off
    if (piece.mask) {
      const steps = fallSteps(fall, piece.mask.kind === 'fall' ? piece.mask.flat : 0), reach = steps[steps.length - 1][0] * scale || 1;
      let m: CanvasGradient;
      if (piece.mask.kind === 'round') { const cx = piece.mask.at === 'bottom-right' ? pw : 0; m = c.createRadialGradient(cx, ph, 0, cx, ph, reach); }
      else if (piece.mask.from === 'right') m = c.createLinearGradient(pw, 0, pw - reach, 0);
      else if (piece.mask.from === 'left') m = c.createLinearGradient(0, 0, reach, 0);
      else m = c.createLinearGradient(0, ph, 0, ph - reach);
      for (const [px, alpha] of steps) m.addColorStop(Math.min(1, px * scale / reach), `rgba(0, 0, 0, ${alpha})`);
      c.globalCompositeOperation = 'destination-in'; c.fillStyle = m; c.fillRect(0, 0, pw, ph);
    }
    ctx.globalCompositeOperation = 'lighter';
    ctx.drawImage(scratch, x0, y0);
  }
  ctx.globalCompositeOperation = 'source-over';
}
