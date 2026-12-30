/** The page of the agent's LIGHT windows (desktop/agent/glow-window.cjs, glow/light.html): one strip window along the page's bottom edge (the aura and its lit 1 px edge) and one along its top edge (the matching band),
 * each exactly as tall as its band. Built by scripts/build-agent-glow.mjs into desktop/agent/glow/light.js (the kernel is imported from the browser's own source, never re-typed). Main talks to it through glow-preload.cjs only.
 *
 * R101 PERF: the light used to be painted in the one transparent window that covers the whole page (the cursor, the input guard, the pill and the toast live there), at every display frame. Every present of a transparent window
 * is a frame the Windows compositor (dwm) blends over the whole window, so ONE agent run kept dwm at half the GPU of a laptop. Now the animation is confined to two small windows (about a fifth of the page's area together),
 * painted at LIGHT_FPS (the light drifts slowly: the eye cannot tell 20 from 60), and nothing runs at all while the strip is hidden, the window is minimised or not the active one, motion is reduced or the state is not a live one.
 *
 * 28 Dec 2026 (founder: "i thought we had the glowing effect when controlled"): the redesign of 21 Dec had switched this light off for good and left only glow.html's thin line. The light is back, and the line stays as its
 * edge: both show while the agent has the page, arrive together and leave as they came. */

import { createAuraKernel, mixPalettes, PALETTE_EASE_MS, paletteCurve, toLab, toRgb, AURA_CELLX } from '../ui/nowPlayingAura';
import { GLOW, GLOW_TOP, glowPalette, accentFamily, modeLevels, toneForLight, keepReadable, type GlowMode } from '../ui/agentGlow';

/** Settings > Acira > Behaviour > Glow: `off` draws none, `subtle` a quarter of the strength. */
type Intensity = 'off' | 'subtle' | 'full';
const INTENSITY: Readonly<Record<Intensity, number>> = Object.freeze({ off: 0, subtle: .28, full: 1 });
/** Frames a second the light is painted at (a slow drift and a 1.6 s breath). */
export const LIGHT_FPS = 20;
interface LightState { mode: GlowMode; intensity?: Intensity; site?: string | null; accent?: string | null; light?: boolean; theme?: 'light' | 'dark'; reduced?: boolean; /** The browser window is not the active one: the light stays and holds still. */ still?: boolean; hole?: number[] | null }
type Message = ({ type: 'state' } & LightState) | { type: 'reveal' } | { type: 'pause' } | { type: 'rig'; t?: number };
interface Bridge { on(handler: (message: Message) => void): void; ready(): void }
/** The door main opens (glow-preload.cjs) and the test rig's counter, read through a cast so this page declares nothing on the shared Window type (glowPage.ts declares its own bridge). */
const host = window as unknown as { aciraGlow?: Bridge; __glowRig?: { t?: number; frames: number } };

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
/** Which strip this window is: the top one is opened with #top, the bottom one with #bottom. */
const side: 'top' | 'bottom' = location.hash === '#top' ? 'top' : 'bottom';
const root = $('g'), band = $<HTMLCanvasElement>(side === 'top' ? 'band-top' : 'band'), edge = $<HTMLCanvasElement>(side === 'top' ? 'edge-top' : 'edge');
const kernel = createAuraKernel(side === 'top' ? { height: GLOW_TOP.height, crest: GLOW_TOP.crest, fade: GLOW_TOP.fade, gain: GLOW_TOP.gain } : { height: GLOW.height, crest: GLOW.crest, fade: GLOW.fade, gain: GLOW.gain });
root.dataset.side = side;

let probe: CanvasRenderingContext2D | null = null;
/** Any CSS colour as sRGB 0..1 (premultiplied by its alpha), through a 1 x 1 canvas (as ui/useAura.ts). */
function resolve(css: string): number[] {
  probe ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
  if (!probe) return [.5, .5, .5];
  probe.clearRect(0, 0, 1, 1); probe.fillStyle = '#000'; probe.fillStyle = css; probe.fillRect(0, 0, 1, 1);
  const d = probe.getImageData(0, 0, 1, 1).data; return [d[0] / 255, d[1] / 255, d[2] / 255].map(v => v * d[3] / 255);
}

let state: LightState = { mode: 'off' };
/** Main hid this strip (its page is not in front): no frames until the next reveal. Chromium never throttles this window (the page-sized window above it counted as covering it and froze the light), so rest is told, not inferred. */
let paused = false;
/** T: the light's own clock (s), frozen while it holds still. beat: how much of the "waiting for you" heartbeat is in it (0..1), so a question and its answer never step the light. */
let T = 0, beat = 0, last = 0, raf = 0, timer = 0, from: number[][] | null = null, to: number[][] | null = null, c0 = 0, key = '';
let pixels: { band: ImageData; edge: ImageData } | null = null;

/** Reduce motion: main joins Acira's setting and the system's (glow-window.cjs lightReduced), so a pick of Premium or Fast is never undone here. */
const reduced = () => Boolean(state.reduced);
/** The light shows while the agent has the page: it works, or waits for the person's answer. Take over, Stop and the end of the task clear it. */
const lit = () => (state.mode === 'working' || state.mode === 'needs') && state.intensity !== 'off';
/** It drifts only while someone can see it move and wants it to; else it holds its last picture and asks for no frame. */
const drifts = () => lit() && !paused && !state.still && !reduced();

function targetPalette(s: LightState): string[] { return s.mode === 'needs' ? accentFamily(s.accent) : glowPalette(s.site, s.accent); }
function labAt(now: number): number[][] {
  if (!from || !to) return [];
  const k = c0 === 0 ? 1 : c0 < 0 ? 0 : paletteCurve(Math.min(1, (now - c0) / PALETTE_EASE_MS));
  return mixPalettes(from, to, k);
}

function paint(now: number) {
  const W = Math.max(40, window.innerWidth), nx = Math.max(10, Math.round(W / AURA_CELLX));
  const colors = labAt(now).map(toRgb), light = Boolean(state.light), t = host.__glowRig?.t ?? T;
  const strength = INTENSITY[state.intensity ?? 'full'] ?? 1, needs = modeLevels('needs', T, reduced()), level = { band: 1 - (1 - needs.band) * beat, edge: 1 - (1 - needs.edge) * beat };
  const ctx = band.getContext('2d'), ectx = edge.getContext('2d'); if (!ctx || !ectx) return;
  if (band.width !== nx || band.height !== kernel.rows) { band.width = nx; band.height = kernel.rows; pixels = null; }
  if (edge.width !== nx || edge.height !== 1) { edge.width = nx; edge.height = 1; pixels = null; }
  const px = pixels ?? (pixels = { band: ctx.createImageData(nx, kernel.rows), edge: ectx.createImageData(nx, 1) });
  // The top band is the bottom's reversed palette on a clock 7.3 s ahead, so it never mirrors it; the CSS turns its canvases upside down (the strong part of the field sits on the top edge).
  kernel.render({ columns: nx, t: side === 'top' ? t + GLOW_TOP.phase : t, pz: 0, colors: side === 'top' ? [...colors].reverse() : colors, light }, px.band.data, px.edge.data);
  if (light) { toneForLight(px.band.data); toneForLight(px.edge.data); }
  keepReadable(px.band.data, light);
  ctx.putImageData(px.band, 0, 0); ectx.putImageData(px.edge, 0, 0);
  const share = side === 'top' ? GLOW_TOP.share : 1;
  band.style.opacity = String(level.band * share * strength);
  edge.style.opacity = String(Math.min(1, level.edge * share * strength));
  if (host.__glowRig) host.__glowRig.frames++;
}

const FRAME_MS = 1000 / LIGHT_FPS, LEAD_MS = 6, BEAT_S = .6; // the heartbeat comes and goes over this long, inside the colours' own ease
function tick(now: number) {
  raf = 0;
  if (!lit()) { last = 0; return; } // leaving: the last picture fades as it is
  if (last && now - last < FRAME_MS - 2) { kick(); return; } // this frame came before its turn: the next one paints
  const dt = last ? Math.min(.1, Math.max(0, (now - last) / 1000)) : 0; last = now;
  if (c0 === -1) c0 = now;
  if (drifts()) T += dt;
  const asked = state.mode === 'needs' ? 1 : 0; beat = reduced() ? asked : asked > beat ? Math.min(1, beat + dt / BEAT_S) : Math.max(0, beat - dt / BEAT_S);
  try { paint(now); } catch { root.dataset.failed = '1'; return; }
  const easing = c0 > 0 && now - c0 < PALETTE_EASE_MS; // a change of colours is finished even where the light holds still
  if (drifts() || (easing && !paused)) schedule(); else last = 0;
}
/** The next frame FRAME_MS after the last, by a timer LEAD_MS ahead of the frame callback: nothing asks the compositor for the frames in between. A display hands a frame over a few ms after the time
 * it is stamped with, so on a 120 Hz one the timer can still catch the frame before its own (24 pictures a second, measured in the app): tick lets that one pass. */
function schedule() { if (raf || timer) return; timer = window.setTimeout(() => { timer = 0; if (!raf) raf = requestAnimationFrame(tick); }, Math.max(0, last + FRAME_MS - LEAD_MS - performance.now())); }
function kick() { if (lit() && !raf && !timer) raf = requestAnimationFrame(tick); }

function apply(next: LightState) {
  state = { ...state, ...next };
  const palette = targetPalette(state), k = palette.join('|') + (state.mode === 'needs' ? '#n' : '');
  if (k !== key) {
    const nextLab = palette.map(resolve).map(toLab), shown = from && to ? labAt(performance.now()) : null;
    from = shown ?? nextLab; to = nextLab; c0 = shown && !reduced() ? -1 : 0; key = k;
  }
  root.style.transitionDuration = reduced() ? '0ms' : '';
  root.toggleAttribute('data-on', lit());
  root.toggleAttribute('data-light', Boolean(state.light));
  document.documentElement.dataset.theme = state.theme === 'dark' ? 'dark' : 'light';
  cutHole(); kick();
}

/** The in-page pill (the fallback build, ACIRA_AGENT_PILL=page) sits below this window: the light is cut out around it (its own radius 8), so it is never washed by the glow. Main sends the rectangle in this strip's coordinates. */
/* DSN-FIX5 (founder): the light must read as coming from BEHIND the takeover bar, so the hole is a soft mask, not a hard clip: the bar's rounded rectangle (main sends it
 * padded by 4 DIP), with a soft edge: the light falls off over 7 DIP and is 0 at the bar's own edge; the corners fall off as the two edges cross. Under the bar the hole
 * runs to the strip's bottom (main extends it to the page edge), so no line ends against it. Static gradients, set only when the hole or the size changes. */
const HOLE_OUT = 3, HOLE_IN = 4; // the falloff runs from 3 DIP outside the cut's edge (full light) to 4 DIP inside it (none: the bar's own edge, main pads it by 4)
const maskOk = typeof CSS !== 'undefined' && (CSS.supports('mask-image', 'linear-gradient(#000,#000)') || CSS.supports('-webkit-mask-image', 'linear-gradient(#000,#000)'));
/** Gradients only (the page's CSP loads no image): the union of "above the cut", "beside it" and "below it" (only when it ends above the strip's bottom), each with a soft edge. */
function holeMask(H: number, x: number, y: number, w: number, hh: number): string {
  const o = HOLE_OUT, i = HOLE_IN, layers = [
    `linear-gradient(to bottom,#000 ${y - o}px,transparent ${y + i}px)`,
    `linear-gradient(to right,#000 ${x - o}px,transparent ${x + i}px,transparent ${x + w - i}px,#000 ${x + w + o}px)`,
  ];
  if (y + hh < H) layers.push(`linear-gradient(to bottom,transparent ${y + hh - i}px,#000 ${y + hh + o}px)`);
  return layers.join(',');
}
function cutHole() {
  const h = state.hole, s = root.style as CSSStyleDeclaration & { webkitMaskImage?: string };
  if (!h || h.length !== 4 || !h.every(Number.isFinite) || h[2] <= 0 || h[3] <= 0) { root.style.clipPath = ''; s.maskImage = ''; s.webkitMaskImage = ''; return; }
  const W = window.innerWidth, H = window.innerHeight, [x, y, w, hh] = h, r = Math.min(8, w / 2, hh / 2);
  if (maskOk) {
    const img = holeMask(H, x, y, w, hh);
    root.style.clipPath = ''; s.maskImage = img; s.webkitMaskImage = img;
    s.maskSize = s.webkitMaskSize = '100% 100%'; s.maskRepeat = s.webkitMaskRepeat = 'no-repeat'; s.maskComposite = 'add'; // the union of the layers
    return;
  }
  root.style.clipPath = `path(evenodd, 'M0 0H${W}V${H}H0Z M${x + r} ${y}H${x + w - r}A${r} ${r} 0 0 1 ${x + w} ${y + r}V${y + hh - r}A${r} ${r} 0 0 1 ${x + w - r} ${y + hh}H${x + r}A${r} ${r} 0 0 1 ${x} ${y + hh - r}V${y + r}A${r} ${r} 0 0 1 ${x + r} ${y}Z')`;
}

/** Back after a browser popup covered the page (main hid this window): everything returns on a 120 ms fade. */
function reveal() {
  paused = false; kick();
  const body = document.body;
  body.style.transition = 'none'; body.style.opacity = '0';
  requestAnimationFrame(() => requestAnimationFrame(() => { body.style.transition = reduced() ? 'none' : 'opacity 120ms cubic-bezier(.2,0,0,1)'; body.style.opacity = '1'; }));
}

window.addEventListener('resize', () => { cutHole(); kick(); });

host.aciraGlow?.on(message => {
  if (!message || typeof message !== 'object') return;
  if (message.type === 'state') apply(message);
  else if (message.type === 'reveal') reveal();
  else if (message.type === 'pause') paused = true;
  else if (message.type === 'rig') { host.__glowRig = { t: message.t, frames: 0 }; kick(); }
});
host.aciraGlow?.ready();
