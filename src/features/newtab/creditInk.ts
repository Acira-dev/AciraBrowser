/** A theme's credit at the bottom left of its own picture ("Quiet Overgrowth · Acira, December 2026"): how strong its white ink is, and how dark the soft
 *  shade under it, from the picture's own light behind the words. Over a dark part of a picture nothing changes (the art lead's .82 and .62, no shade);
 *  over a brighter part the ink rises first, and only a part too bright for full ink gets the shade, as much of it as the words need and no more.
 *  Read once per picture and page size, never per frame, and kept, so the next New Tab has its answer before its first frame. */
import { useLayoutEffect, type RefObject } from 'react';
import { coverPlacement, luminance } from './labelInk';

/** White ink of the name and of the rest, at rest and at full strength (new-tab-page.css draws the same numbers). */
export const CREDIT_INK = { name: [0.82, 1], rest: [0.62, 0.94] } as const;
/** The page's own scrim over the picture (--nt-scrim), from its lower stop to the bottom edge: the light is read under it. */
export const SCRIM = { from: 0.62, top: 0.10, bottom: 0.38 } as const;
/** The contrast the quieter words read at over the lightest flecks behind them: where little ink is needed; with full ink over an even ground (paper, sky: a shade could be seen there, so it
 *  gets no more than it must); with full ink over a flecked one (moss, foam: the shade is lost in it, and a Live picture's light moves most there: 6 on Quiet Overgrowth's still is 4.7 at its
 *  loop's brightest moment, 14 Dec). All above 4.5, the least small type needs. */
export const CREDIT_CONTRAST = { start: 5, even: 5.2, flecked: 6 } as const;
/** How far apart (grey levels) the lightest flecks and the middle of the ground are when it counts as fully flecked. */
const FLECKED = 50;
export const SHADE_MAX = 0.5;
export type CreditLift = { ink: number; shade: number };

const PAD = 2; // css px around the words; read at the screen's own pixels: moss and rain are finer than a css px, and they are what small type is lost in
const grey = (level: number) => luminance(level, level, level);
/** The grey level (0 to 255) that is as light as `value`. */
const levelOf = (value: number) => 255 * (value <= 0.0031308 ? value * 12.92 : 1.055 * value ** (1 / 2.4) - 0.055);

/** Contrast of white ink at `alpha` over a ground of this grey level under a shade. */
export function creditContrast(level: number, alpha: number, shade = 0) {
  const ground = level * (1 - shade);
  return (grey(255 * alpha + ground * (1 - alpha)) + 0.05) / (grey(ground) + 0.05);
}
const least = (max: number, enough: (value: number) => boolean) => {
  if (enough(0)) return 0;
  let low = 0, high = max; if (!enough(high)) return max;
  for (let i = 0; i < 12; i++) { const middle = (low + high) / 2; if (enough(middle)) high = middle; else low = middle; }
  return high;
};
/** The least change that makes the words readable over the ground behind them: its lightest flecks and its middle (relative luminance, the scrim included). */
export function creditLift(light: number, middle = light): CreditLift {
  const level = levelOf(Math.max(0, Math.min(1, light))), [rest, full] = CREDIT_INK.rest;
  const { start, even, flecked } = CREDIT_CONTRAST, top = even + (flecked - even) * Math.max(0, Math.min(1, (level - levelOf(middle)) / FLECKED)), ink = least(1, value => creditContrast(level, rest + (full - rest) * value) >= start + (top - start) * value);
  const shade = ink < 1 ? 0 : least(SHADE_MAX, value => creditContrast(level, full, value) >= top);
  return { ink: Math.round(ink * 100) / 100, shade: Math.round(shade * 100) / 100 };
}
/** What the scrim leaves of a pixel's level at this share of the page's height. */
export const underScrim = (y: number) => 1 - SCRIM.top - (SCRIM.bottom - SCRIM.top) * Math.max(0, Math.min(1, (y - SCRIM.from) / (1 - SCRIM.from)));
/** The lightest flecks behind the words (97th percentile: small type loses its thin strokes to them long before the average says so) and the middle of the ground. */
export function lightOf(values: number[]): { light: number; middle: number } {
  const sorted = [...values].sort((a, b) => a - b), at = (share: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  return { light: at(0.97), middle: at(0.5) };
}

/** The light behind the words, or null when the picture cannot be read. */
export function lightBehind(art: HTMLElement, image: HTMLImageElement, words: HTMLElement): { light: number; middle: number } | null {
  const box = art.getBoundingClientRect(), rect = words.getBoundingClientRect();
  if (!box.width || !box.height || !image.naturalWidth || !rect.width) return null;
  const place = coverPlacement(box, { width: image.naturalWidth, height: image.naturalHeight }, getComputedStyle(image).objectPosition);
  const left = Math.max(0, rect.left - box.left - PAD), top = Math.max(0, rect.top - box.top - PAD), width = Math.min(box.width - left, rect.width + 2 * PAD), height = Math.min(box.height - top, rect.height + 2 * PAD);
  const canvas = document.createElement('canvas'); const dense = Math.min(2, Math.max(1, window.devicePixelRatio || 1)); canvas.width = Math.max(1, Math.round(width * dense)); canvas.height = Math.max(1, Math.round(height * dense));
  const context = canvas.getContext('2d', { willReadFrequently: true }); if (!context || width <= 0 || height <= 0) return null;
  try {
    context.drawImage(image, (left - place.x) / place.scale, (top - place.y) / place.scale, width / place.scale, height / place.scale, 0, 0, canvas.width, canvas.height);
    const { data } = context.getImageData(0, 0, canvas.width, canvas.height), values: number[] = [];
    for (let y = 0; y < canvas.height; y++) { const keep = underScrim((top + (y + 0.5) / dense) / box.height); for (let i = y * canvas.width * 4; i < (y + 1) * canvas.width * 4; i += 4) values.push(luminance(data[i] * keep, data[i + 1] * keep, data[i + 2] * keep)); }
    return lightOf(values);
  } catch { return null; } // a picture from elsewhere
}

const known = new Map<string, CreditLift>();   // picture, page size, words and their width -> the answer (a few dozen at most)
const SETTLED = 160;

/** Keeps the credit of the picture on screen readable: sets --nt-credit-ink and --nt-credit-shade on it. A window being resized is read once it rests, and the words are read again when
 *  their own size changes: the theme's face arrives a moment after the picture, and wider words can reach a bright part the first ones did not (Signal Teal's foam). */
export function useCreditInk(page: RefObject<HTMLElement | null>, src: string, on: boolean) {
  useLayoutEffect(() => {
    const root = page.current; if (!root || !on || !src) return;
    let frame = 0, timer = 0, waiting: HTMLImageElement | null = null;
    const read = (kept = false) => {   // kept: only an answer that is here already (before the page's first frame)
      const credit = root.querySelector<HTMLElement>(':scope > .nt-credit-theme'), words = credit?.querySelector<HTMLElement>('.nt-credit-text'), art = root.querySelector<HTMLElement>(':scope > .nt-art'), image = art?.querySelector<HTMLImageElement>(':scope > img[data-current]');
      if (!credit || !words || !art || !image) return;
      const key = `${src}|${root.clientWidth}x${root.clientHeight}|${words.textContent}|${Math.round(words.offsetWidth)}`; let lift = known.get(key);
      if (!lift) {
        if (kept) return;
        if (!image.complete) { if (waiting !== image) { waiting = image; image.addEventListener('load', soon, { once: true }); } return; }
        const light = lightBehind(art, image, words); lift = light === null ? { ink: 1, shade: 0 } : creditLift(light.light, light.middle);
        if (known.size > 60) known.clear(); if (light !== null) known.set(key, lift);
      }
      credit.style.setProperty('--nt-credit-ink', String(lift.ink)); credit.style.setProperty('--nt-credit-shade', String(lift.shade));
    };
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => read()); };
    read(true); soon();
    let first = true; const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(() => { if (first) { first = false; return; } clearTimeout(timer); timer = window.setTimeout(() => read(), SETTLED); }) : null;
    observer?.observe(root); const words = root.querySelector(':scope > .nt-credit-theme .nt-credit-text'); if (words) observer?.observe(words);
    return () => { cancelAnimationFrame(frame); clearTimeout(timer); observer?.disconnect(); waiting?.removeEventListener('load', soon); };
  }, [page, src, on]);
}
