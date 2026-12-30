import { useLayoutEffect, useRef, type RefObject } from 'react';
import { AURA_CELLX, createAuraKernel, mixPalettes, PALETTE_EASE_MS, paletteCurve, pauseEase, stepPause, SWELL, toLab, toRgb, type AuraKernel, type AuraSize } from './nowPlayingAura';
import { motionSpeed } from './sharedMotion';
import { beat } from './beat';

/** Hooks for rigs, read only when a rig sets it: `t` freezes the wave clock at that second, `cost` collects the script time of every
 * painted frame (the glow's per-frame budget is in tests/now-playing-aura.test.ts and the report). Nothing here runs in normal use. */
declare global { interface Window { __npAura?: { t?: number; cost?: { frames: number; ms: number }; /** a rig's glow size in place of the caller's (pictures of sizes side by side) */ size?: AuraSize; /** the wave at this strength, 0 to 1 (pictures with and without it) */ swell?: number } } }

/** Any CSS colour (oklch(...), rgb(... / a)) as premultiplied sRGB 0..1, through a 1 x 1 canvas. */
let probe: CanvasRenderingContext2D | null | undefined;
function resolve(css: string): number[] {
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probe) return [.5, .5, .5];
  probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255].map(v => v * d[3] / 255);
}

/** One kernel per glow size (the Now Playing card's is its own since 14.9; the new tab's tip keeps the default). */
const kernels = new Map<string, AuraKernel>();
const kernelFor = (size: AuraSize): AuraKernel => { const key = JSON.stringify(size); let k = kernels.get(key); if (!k) { k = createAuraKernel(size); kernels.set(key, k); } return k; };

interface State { T: number; u: number; /** The compact card's travelling wave: 0 none, 1 all of it (linear; eased where it is drawn). */ sw: number; last: number; raf: number; running: boolean; from: number[][] | null; to: number[][] | null; c0: number; key: string; rgb: number[][] | null; rgbOf: number[][] | null }

/** Draws the card's glow (src/ui/nowPlayingAura.ts) into the canvases inside `.np-wrap`: the waves (`canvas.np-aura`), the lit
 * bottom border (`canvas.np-aura-edge`) and, on the Now Playing card, the same waves again for the compact card's lining (`canvas.np-aura-line`). One rAF loop while the glow is shown and the sound plays; it also runs through the 1 s pause
 * ease and a 0.9 s colour ease, then stops: paused, nothing is painted. Not shown (`live` false), nothing is painted or scheduled; with
 * motion off it paints once. 14.9: the Now Playing card shows it compact as well as open, so the card's loop also leaves while its canvas
 * is not on screen (the closed Mini rail hides it, a long list scrolls it away) and comes back with it. The loop writes
 * two tiny canvases (56 x 36 and 56 x 1 on a standard card) that the compositor scales: no layout, no style, no window repaint.
 * 15.1: with `swell` (the Now Playing card while compact) a slow wave runs along the glow (nowPlayingAura.ts SWELL). It comes and goes over 0.7 s when the card folds and
 * opens, on the same clock, so it too holds still while paused, while the window is not the active one and with motion off.
 * 14.7 (battery, the founder's choice): the Now Playing card's glow is a new picture 30 times a second, on the shared beat (ui/beat.ts), not at every refresh; its clock
 * and its eases run by the time that has passed, so it moves as fast as before. The new tab's tip draws at every refresh as before.
 * No 2D context or any error while painting: `data-aura="css"` on the wrap and a still CSS band takes over. */
export function useAura(wrap: RefObject<HTMLDivElement | null>, colors: string[], live: boolean, playing: boolean, still: boolean, size: AuraSize = {}, swell = false) {
  const st = useRef<State>({ T: 0, u: playing ? 0 : 1, sw: swell ? 1 : 0, last: 0, raf: 0, running: false, from: null, to: null, c0: 0, key: '', rgb: null, rgbOf: null });
  const key = colors.join('|');
  useLayoutEffect(() => {
    const el = wrap.current; if (!el) return;
    const s = st.current, cv = el.querySelector<HTMLCanvasElement>('canvas.np-aura'), ce = el.querySelector<HTMLCanvasElement>('canvas.np-aura-edge');
    const ctx = cv?.getContext('2d'), ectx = ce?.getContext('2d');
    // 14.9: the Now Playing card's compact lining is an un-squeezed copy of the same waves (now-playing.css `.np-aura-line`); optional (the new tab's tip has none).
    const cl = el.querySelector<HTMLCanvasElement>('canvas.np-aura-line'), lctx = cl?.getContext('2d') ?? null;
    if (!cv || !ce || !ctx || !ectx) { el.dataset.aura = 'css'; return; }
    // The colours: resolved when they change, eased to from what is shown (or started there).
    const labAt = (now: number): number[][] => {
      if (!s.from || !s.to) return [];
      const k = s.c0 === 0 ? 1 : s.c0 < 0 ? 0 : paletteCurve(Math.min(1, (now - s.c0) / PALETTE_EASE_MS));
      return mixPalettes(s.from, s.to, k);
    };
    if (s.key !== key) {
      const next = colors.map(resolve).map(toLab), shown = s.to && s.from ? labAt(performance.now()) : null;
      s.from = shown ?? next; s.to = next; s.c0 = shown ? -1 : 0; s.key = key; s.rgb = null;
    }
    // Settled colours are converted once; only an ease converts every frame.
    const colorsAt = (now: number): number[][] => {
      const settled = s.c0 === 0 || (s.c0 > 0 && now - s.c0 >= PALETTE_EASE_MS);
      if (settled && s.rgb && s.rgbOf === s.to) return s.rgb;
      const rgb = labAt(now).map(toRgb);
      if (settled) { s.rgb = rgb; s.rgbOf = s.to; }
      return rgb;
    };
    const target = playing ? 0 : 1, waving = swell ? 1 : 0;
    let img: ImageData | null = null, eimg: ImageData | null = null;
    const paint = (now: number) => {
      const hook = window.__npAura, kernel = kernelFor(hook?.size ?? size), rows = kernel.rows;
      const W = Math.max(40, el.clientWidth), nx = Math.round(W / AURA_CELLX);
      if (cv.width !== nx || cv.height !== rows) { cv.width = nx; cv.height = rows; ce.width = nx; ce.height = 1; }
      if (cl && (cl.width !== nx || cl.height !== rows)) { cl.width = nx; cl.height = rows; }
      if (!img || img.width !== nx || img.height !== rows) { img = ctx.createImageData(nx, rows); eimg = ectx.createImageData(nx, 1); }
      const light = el.closest('.app')?.getAttribute('data-appearance') === 'light';
      kernel.render({ columns: nx, t: hook?.t ?? s.T, pz: pauseEase(s.u), colors: colorsAt(now), light, swell: hook?.swell ?? pauseEase(s.sw) }, img.data, eimg!.data);
      ctx.putImageData(img, 0, 0); ectx.putImageData(eimg!, 0, 0); lctx?.putImageData(img, 0, 0);
    };
    const safe = (now: number) => { try { paint(now); return true; } catch { el.dataset.aura = 'css'; return false; } };
    delete el.dataset.aura;
    cancelAnimationFrame(s.raf); s.running = false; s.last = 0;
    const off = !motionSpeed() || motionSpeed() === 'off';
    if (off) { s.u = target; s.sw = waving; s.c0 = 0; }
    const cleanups: (() => void)[] = [() => cancelAnimationFrame(s.raf)];
    // A folded card paints nothing (its glow is invisible and its last frame stays for the fold). Open: one frame now, and a frame again
    // when the card is resized or the theme changes while the loop is not running.
    if (!live) return () => cleanups.forEach(c => c());
    if (!safe(performance.now())) return () => cleanups.forEach(c => c());
    const repaint = () => { if (!s.running) safe(performance.now()); };
    const resize = new ResizeObserver(repaint); resize.observe(el); cleanups.push(() => resize.disconnect());
    const app = el.closest('.app');
    if (app) { const theme = new MutationObserver(repaint); theme.observe(app, { attributes: true, attributeFilter: ['data-appearance'] }); cleanups.push(() => theme.disconnect()); }
    if (off) return () => cleanups.forEach(c => c());
    const onBeat = el.dataset.glowBeat !== undefined;   // the Now Playing card says so in its markup
    let drawn = -1;
    const tick = (now: number) => {
      if (onBeat) { const n = beat.at(now); if (n === drawn) { s.raf = requestAnimationFrame(tick); return; } drawn = n; }
      const cost = window.__npAura?.cost, t0 = cost ? performance.now() : 0;
      const dt = s.last ? Math.min(.1, Math.max(0, (now - s.last) / 1000)) : 0; s.last = now;
      if (s.c0 === -1) s.c0 = now;   // the colour ease starts on the first frame
      if (s.u !== target) s.u = stepPause(s.u, target, dt);   // there already (a colour or the wave still easing): it stays, exactly
      s.sw = waving > s.sw ? Math.min(1, s.sw + dt * 1000 / SWELL.ms) : Math.max(waving, s.sw - dt * 1000 / SWELL.ms);
      if (!still) s.T += dt * (1 - pauseEase(s.u));
      if (!safe(now)) { s.running = false; return; }
      if (cost) { cost.frames++; cost.ms += performance.now() - t0; }
      if (more(now)) s.raf = requestAnimationFrame(tick); else s.running = false;
    };
    // Is there still something to move: sound playing (and not resting), the pause ease on its way, or colours easing.
    function more(now: number) { return (playing && !still) || s.u !== target || s.sw !== waving || s.c0 === -1 || (s.c0 > 0 && now - s.c0 < PALETTE_EASE_MS); }
    const start = () => { s.running = true; s.last = 0; s.raf = requestAnimationFrame(tick); };
    start();
    if (onBeat && typeof IntersectionObserver === 'function') {
      const view = new IntersectionObserver(([entry]) => {
        if (!entry?.isIntersecting) { cancelAnimationFrame(s.raf); s.running = false; return; }
        if (!s.running) { if (more(performance.now())) start(); else safe(performance.now()); }
      });
      view.observe(cv); cleanups.push(() => view.disconnect());
    }
    return () => cleanups.forEach(c => c());
  }, [wrap, key, live, playing, still, swell, JSON.stringify(size)]);// eslint-disable-line react-hooks/exhaustive-deps
}
