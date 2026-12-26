import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type RefObject } from 'react';

/**
 * 14.9 (Live's GPU time, 12 Dec): the New Tab's glass (backdrop blur on the search field, the tiles' icons, the workspace title, the picture's controls...) re-blurred
 * the picture under it every frame while a picture moved there (a theme's Live loop, the person's own video), and a page with any backdrop blur over a moving
 * picture is composited whole each frame: measured on the Mac, the glass alone was 29 to 63 ms/s of GPU time of a playing loop, more than the loop itself.
 * While a picture moves under the page, each glass surface at rest shows the still blurred ONCE instead: a patch under it, its own box and corners, holding what its
 * own glass would show over the still, made as the engine makes it (the still under the box only, carried past the box's edges as a mirror, blurred and saturated
 * with the glass's own values), so nothing from outside the box bleeds in. The surface's own backdrop blur is off (data-frozen); its fill, hover and press are its own.
 * A surface that moves or fades (its entrance, the page gliding, a scroll, any animation on it or around it) keeps its live blur until it rests again.
 * The patches are data: images: the interface's content policy takes images from data: and never from blob: (the first build's blob: copies never drew).
 */

/** The glass surfaces over the picture, with their own blur and saturation (new-tab-page.css, band.css). */
export const FROZEN_GLASS: readonly { selector: string; blur: number; saturate: number }[] = [
  { selector: '.nt-tile-icon', blur: 10, saturate: 1 },
  { selector: '.nt-hide', blur: 10, saturate: 1.2 },
  { selector: '.nt-search', blur: 18, saturate: 1.2 },
  { selector: '.nt-art-controls', blur: 18, saturate: 1.2 },
  { selector: '.nt-workspace-title', blur: 18, saturate: 1 },
  { selector: '.nt-head', blur: 18, saturate: 1 },
  { selector: '.nt-band-card:not([data-style=noel])', blur: 18, saturate: 1 },
];
/** A patch is made at this fraction of its box's size on screen (a blur this wide keeps nothing finer). */
export const FROZEN_SCALE = 0.5;

/** Where object-fit: cover puts a picture of natural size nw x nh in a box of w x h at object-position (px, py as 0..1): its whole drawn rect, which may overflow. Pure. */
export function coverRect(w: number, h: number, nw: number, nh: number, px = 0.5, py = 0.5): { x: number; y: number; w: number; h: number } {
  const scale = Math.max(w / nw, h / nh), cw = nw * scale, ch = nh * scale;
  return { x: (w - cw) * px || 0, y: (h - ch) * py || 0, w: cw, h: ch };
}
/** object-position as two fractions ("50% 30%", "center", "left top"...); anything else is the centre. Pure. */
export function positionFractions(value: string | undefined): [number, number] {
  const words: Record<string, number> = { left: 0, top: 0, center: 0.5, right: 1, bottom: 1 };
  const parts = String(value || '').trim().split(/\s+/).filter(Boolean).slice(0, 2);
  const one = (part: string | undefined): number => { if (part === undefined) return 0.5; if (part in words) return words[part]; const m = /^(-?\d+(?:\.\d+)?)%$/.exec(part); return m ? Number(m[1]) / 100 : 0.5; };
  if (parts.length === 1 && (parts[0] === 'top' || parts[0] === 'bottom')) return [0.5, words[parts[0]]];
  return [one(parts[0]), one(parts[1])];
}
/** How many mirrored copies of a box a pad needs on each side (a pad wider than the box reflects more than once). Pure. */
export const mirrorReach = (pad: number, size: number): number => Math.max(1, Math.ceil(pad / Math.max(1, size)));

/** What a glass box shows over the still, as the engine draws its backdrop blur: the still under the box only (source rect in the picture's own pixels), carried past
 *  the box's edges as a mirror, blurred and saturated with the glass's own values. A data: JPEG of the box at FROZEN_SCALE. */
function patchImage(img: HTMLImageElement, source: { x: number; y: number; w: number; h: number }, box: { w: number; h: number }, spec: { blur: number; saturate: number }): string {
  const w = Math.max(1, Math.round(box.w * FROZEN_SCALE)), h = Math.max(1, Math.round(box.h * FROZEN_SCALE));
  const blur = spec.blur * FROZEN_SCALE, pad = Math.ceil(blur * 3), nx = mirrorReach(pad, w), ny = mirrorReach(pad, h);
  const base = document.createElement('canvas'); base.width = w + 2 * pad; base.height = h + 2 * pad;
  const b = base.getContext('2d'); if (!b) return '';
  // the box's own still, then its mirror images around it (odd steps flipped), far enough to cover the blur's reach
  for (let j = -ny; j <= ny; j++) for (let i = -nx; i <= nx; i++) {
    b.save(); b.translate(pad + i * w + (i % 2 ? w : 0), pad + j * h + (j % 2 ? h : 0)); b.scale(i % 2 ? -1 : 1, j % 2 ? -1 : 1);
    b.drawImage(img, source.x, source.y, source.w, source.h, 0, 0, w, h); b.restore();
  }
  const out = document.createElement('canvas'); out.width = w; out.height = h;
  const c = out.getContext('2d'); if (!c) return '';
  c.filter = `blur(${blur}px) saturate(${spec.saturate})`; c.drawImage(base, -pad, -pad);
  return out.toDataURL('image/jpeg', 0.92);
}

type Patch = { key: string; style: CSSProperties };

/** A surface is at rest when nothing animates it or anything around it inside the page, and it is drawn whole (no fade). */
function atRest(el: Element, page: Element): boolean {
  let opacity = 1;
  for (let n: Element | null = el; n && n !== page; n = n.parentElement) {
    if (n.getAnimations().some(a => a.playState === 'running' || a.pending)) return false;
    opacity *= Number(getComputedStyle(n).opacity);
  }
  return opacity > 0.99;
}

/** The frozen glass layer: rendered by the New Tab while a picture moves under it; ends (and its surfaces blur live again) when it is gone. */
export function FrozenGlass({ page, src, position }: { page: RefObject<HTMLDivElement | null>; src: string; position?: string }) {
  const [still, setStill] = useState<HTMLImageElement | null>(null);
  const [patches, setPatches] = useState<Patch[]>([]);
  const frozen = useRef(new Set<Element>());
  const made = useRef(new WeakMap<Element, { key: string; url: string }>());

  // the still, decoded once for the patches
  useEffect(() => {
    if (!src) return;
    let alive = true; const img = new Image(); img.decoding = 'async'; img.dataset.for = src; img.src = src;
    void img.decode().then(() => { if (alive) setStill(img); }).catch(() => undefined);
    return () => { alive = false; setStill(null); };
  }, [src]);

  const [px, py] = positionFractions(position);
  // the patches under the glass at rest; anything moving keeps its live blur until it rests (placed on layout changes, never per frame)
  useLayoutEffect(() => {
    const root = page.current; if (!root || !still) return;
    let raf = 0, quiet = 0, scrolling = false;
    const thaw = () => { for (const el of frozen.current) delete (el as HTMLElement).dataset.frozen; frozen.current.clear(); setPatches([]); };
    const place = () => {
      raf = 0;
      // the still that is decoded must be the picture shown now (a theme switch or Dark to Light changes it): until then every surface blurs live
      if (scrolling || root.hasAttribute('data-gliding') || still.dataset.for !== src) { thaw(); return; }
      const pr = root.getBoundingClientRect(), art = root.querySelector('.nt-art')?.getBoundingClientRect(); if (!art) { thaw(); return; }
      const cover = coverRect(art.width, art.height, still.naturalWidth, still.naturalHeight, px, py), sx = still.naturalWidth / cover.w, sy = still.naturalHeight / cover.h;
      const next: Patch[] = [], keep = new Set<Element>();
      for (const spec of FROZEN_GLASS) {
        for (const el of root.querySelectorAll(spec.selector)) {
          // only a surface whose own glass is on (not the opaque-glass setting, forced colours, a framed page): the patch stands in for its blur, never adds one
          if (!frozen.current.has(el)) { const own = getComputedStyle(el).backdropFilter; if (!own || own === 'none') continue; }
          const r = el.getBoundingClientRect(); if (r.width < 1 || r.height < 1 || !atRest(el, root)) continue;
          const left = r.left - pr.left, top = r.top - pr.top;
          const source = { x: (r.left - art.left - cover.x) * sx, y: (r.top - art.top - cover.y) * sy, w: r.width * sx, h: r.height * sy };
          const key = `${still.dataset.for}|${Math.round(source.x)},${Math.round(source.y)},${Math.round(source.w)},${Math.round(source.h)}|${Math.round(r.width)}x${Math.round(r.height)}|${spec.blur},${spec.saturate}`;
          let url = made.current.get(el)?.key === key ? made.current.get(el)!.url : '';
          if (!url) { url = patchImage(still, source, { w: r.width, h: r.height }, spec); if (!url) continue; made.current.set(el, { key, url }); }
          keep.add(el);
          next.push({ key: `${spec.selector}:${next.length}`, style: { left, top, width: r.width, height: r.height, borderRadius: getComputedStyle(el).borderRadius,
            // the glass sees the picture through the page's scrim (new-tab-page.css): the same scrim, the part of it this box lies in
            backgroundImage: `var(--nt-scrim), url("${url}")`, backgroundSize: `${art.width}px ${art.height}px, 100% 100%`, backgroundPosition: `${art.left - r.left}px ${art.top - r.top}px, 0 0` } });
        }
      }
      for (const el of frozen.current) if (!keep.has(el)) delete (el as HTMLElement).dataset.frozen;
      for (const el of keep) (el as HTMLElement).dataset.frozen = '';
      frozen.current = keep; setPatches(next);
    };
    const soon = () => { if (!raf) raf = requestAnimationFrame(place); };
    // a colour change (a hover's fill) moves nothing; anything else on a frozen surface or around it (an entrance, a press's scale, a fade) does
    const moving = (event: Event) => {
      const t = event.target as Element, property = (event as TransitionEvent).propertyName ?? '';
      if (/color|shadow|outline|caret|text-decoration|fill|stroke/.test(property)) return;
      if ([...frozen.current].some(el => el === t || t.contains?.(el))) thaw();
      soon();
    };
    const scroll = () => { scrolling = true; thaw(); window.clearTimeout(quiet); quiet = window.setTimeout(() => { scrolling = false; soon(); }, 250); };
    const resize = new ResizeObserver(soon); resize.observe(root);
    const changes = new MutationObserver(soon); changes.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-gliding', 'data-style', 'class', 'hidden'] });
    root.addEventListener('animationstart', moving, true); root.addEventListener('transitionrun', moving, true);
    root.addEventListener('animationend', soon, true); root.addEventListener('transitionend', soon, true); root.addEventListener('transitioncancel', soon, true);
    root.addEventListener('scroll', scroll, true);
    place();
    return () => {
      cancelAnimationFrame(raf); window.clearTimeout(quiet); resize.disconnect(); changes.disconnect();
      root.removeEventListener('animationstart', moving, true); root.removeEventListener('transitionrun', moving, true);
      root.removeEventListener('animationend', soon, true); root.removeEventListener('transitionend', soon, true); root.removeEventListener('transitioncancel', soon, true);
      root.removeEventListener('scroll', scroll, true);
      for (const el of frozen.current) delete (el as HTMLElement).dataset.frozen; frozen.current.clear();
    };
  }, [page, still, src, px, py]);

  return <div className="nt-frozen-glass" aria-hidden="true">{patches.map(p => <i key={p.key} className="nt-frozen-patch" style={p.style} />)}</div>;
}
