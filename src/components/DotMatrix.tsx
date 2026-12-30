import { useEffect,useRef } from 'react';
import { blend,switchedOff,torConnecting,torConnected,torStopped,privateSweep,audioBars,checkLights,downloadFill,progressHeld } from '../ui/matrixShapes';
import { toneColors,type MatrixTone } from '../ui/matrixTone';
import { beat } from '../ui/beat';
import { createSoundLoop } from '../ui/soundLoop';
import { lightsColors } from '../ui/agentLights';

/** The acirabrowser.com status lights, ported from its site.js: a small dot grid showing what an agent is actually doing.
 * Working = loader, Reading = scan, Needs you = heartbeat, Paused = still, Seen = switched off. Round 2: the classic
 * square grid only — Tor and private are patterns of light through the whole grid, never a picture drawn in dots. */
export type MatrixPreset = 'mark' | 'loader' | 'heartbeat' | 'needsYou' | 'weave' | 'pulse' | 'scan' | 'still' | 'idle' | 'bars' | 'off' | 'tor' | 'torConnecting' | 'torStopped' | 'private' | 'audio' | 'check' | 'download' | 'downloadHeld' | 'progress' | 'progressHeld';
export type { MatrixTone };

/** A pattern a feature brings itself (the agent's sign, features/agent-ui/signShapes.ts): the value of a dot over time (-1 = no dot there), whether it holds still, and the moment a still picture of it shows. A stable object. */
export interface MatrixShape { id: string; value: (t: number, r: number, c: number) => number; steady: boolean; rest: number }

const TAU = Math.PI * 2;
const clamp = (value: number, low: number, high: number) => value < low ? low : value > high ? high : value;
function bezier(x1: number, y1: number, x2: number, y2: number) {
  return (x: number) => {
    let t = x;
    for (let i = 0; i < 6; i++) {
      const cx = 3 * x1 * t * (1 - t) * (1 - t) + 3 * x2 * t * t * (1 - t) + t * t * t - x;
      const dx = 3 * x1 * (1 - t) * (1 - 3 * t) + 3 * x2 * t * (2 - 3 * t) + 3 * t * t;
      if (Math.abs(cx) < 1e-4 || !dx) break;
      t = clamp(t - cx / dx, 0, 1);
    }
    return 3 * y1 * t * (1 - t) * (1 - t) + 3 * y2 * t * t * (1 - t) + t * t * t;
  };
}

// Needs you: a 1.6s lub-dub opacity curve; each dot starts 24ms later per unit of distance from the centre.
const heartbeatEase = bezier(.25, 1, .5, 1), heartbeatKeys = [[0, .18], [.06, .95], [.14, .3], [.22, 1], [.34, .2], [.7, .18], [1, .18]];
const rest = (value: number) => Math.max(0, (value - .18) / .82);
function heartbeat(t: number, r: number, c: number, R: number, C: number) {
  const d = Math.hypot(c - (C - 1) / 2, r - (R - 1) / 2), u = (((t - d * .024) % 1.6) + 1.6) % 1.6 / 1.6;
  for (let i = 1; i < heartbeatKeys.length; i++) if (u <= heartbeatKeys[i][0]) {
    const a = heartbeatKeys[i - 1], b = heartbeatKeys[i];
    return rest(a[1] + (b[1] - a[1]) * heartbeatEase((u - a[0]) / (b[0] - a[0])));
  }
  return 0;
}

// Working, as on acirabrowser.com since 22 Oct: a diamond blooms from the centre, a plus hands over to an ex, and a needle
// sweeps eight directions. The three overlap, each starting while the one before fades, so the grid is almost never dark,
// and the loop runs 1.45x faster (about 5s).
type Spec = { dur: number; ease: (x: number) => number; keys: number[][] };
const diamond: Spec = { dur: 2.2, ease: bezier(.16, 1, .3, 1), keys: [[0, 0], [.1, 1], [.55, .85], [1, 0]] };
const plusX: Spec = { dur: 2.2, ease: bezier(.65, 0, .35, 1), keys: [[0, .08], [.14, 1], [.72, .95], [1, .08]] };
const needle: Spec = { dur: 2.4, ease: x => x, keys: [[0, 0], [.08, 1], [.36, .05], [1, 0]] };
function play(spec: Spec, s: number) {
  const k = spec.keys, u = s / spec.dur;
  if (u <= 0) return k[0][1];
  if (u >= 1) return k[k.length - 1][1];
  for (let i = 1; i < k.length; i++) if (u <= k[i][0]) return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * spec.ease((u - k[i - 1][0]) / (k[i][0] - k[i - 1][0]));
  return k[k.length - 1][1];
}
const wSpeed = 1.45, pPlus = 1.8, pNeedle = 4.3, wAll = 7.3;
function working(t: number, r: number, c: number, R: number, C: number) {
  const n = Math.min(R, C) >> 1, dr = r - (R - 1) / 2, dc = c - (C - 1) / 2, ar = Math.abs(dr), ac = Math.abs(dc);
  const u = ((t * wSpeed % wAll) + wAll) % wAll, onPlus = !dr || !dc, onX = ar === ac;
  let v = play(diamond, u - (ar + ac) * .733 / (2 * n));
  const up = u - pPlus;
  if (up > 0) v = Math.max(v, onPlus ? play(plusX, up) : onX ? play(plusX, up - 1.1) : 0);
  const un = u - pNeedle;
  if (un > 0 && (onPlus || onX)) {
    const direction = Math.round(((Math.atan2(dc, -dr) / (Math.PI / 4)) + 8) % 8) % 8;
    v = Math.max(v, !dr && !dc ? play(needle, un) : play(needle, un - direction * .3));
  }
  return v;
}

const presets: Record<MatrixPreset, (t: number, r: number, c: number, R: number, C: number, progress: number) => number> = {
  // Round 101 (H4, spec 105 §2.16; founder, 21 Nov night): the agent's mark at rest: the whole grid, every dot at the same quiet half ink. No lit cluster: at 14 px the old diamond of four dots merged into
  // "a dot in the centre for some reason". It holds still, and it is the same object the lights morph from and back to (loader, scan, the needs-you heartbeat, the check), so the button never swaps one
  // picture for another; "stopped" (off) is the same grid with every light out, so rest and stopped still differ.
  mark: () => .5,
  loader: working,
  heartbeat,
  // 100 section 4, Needs you, for the agent's lights: the same lub-dub (accent on the lit dots only, the unlit grid stays ink), and the centre dot is held lit between beats: the one steady accent pixel that says "wanted".
  needsYou: (t, r, c, R, C) => r === R >> 1 && c === C >> 1 ? 1 : heartbeat(t, r, c, R, C),
  weave: (t, r, c, R, C) => { const head = (t * 9) % (R * C + 6), d = head - (r * C + (r % 2 ? C - 1 - c : c)); return d >= 0 && d < 1 ? 1 : d >= 1 && d < 4 ? .5 : 0; },
  pulse: (t, r, c, R, C) => Math.pow(Math.max(0, Math.sin(Math.hypot(c - (C - 1) / 2, r - (R - 1) / 2) * 1.4 - t * 3.2)), 3),
  idle: (t, r, c, R, C) => Math.hypot(c - (C - 1) / 2, r - (R - 1) / 2) < 1.2 ? .2 + .55 * (.5 + .5 * Math.sin(t * 1.6)) : 0,
  scan: (t, r, c, R, C) => { const pos = (t * 7) % (C + R * .6 + 6) - 3; return Math.max(0, 1 - Math.abs((c + r * .6) - pos) / 1.8); },
  bars: (t, r, c, R) => (R - 1 - r) < Math.max(1, Math.round((.45 + .3 * Math.sin(t * 3.3 + c * .9) + .2 * Math.sin(t * 6.1 + c * 2.1)) * R)) ? 1 : 0,
  // Paused: a pause glyph that breathes slowly, dimming from the edges in.
  still: (t, r, c, R, C) => {
    const dx = Math.abs(c - (C - 1) / 2), dy = Math.abs(r - (R - 1) / 2);
    const bar = C >= 13 ? dx >= Math.round(C * .1) && dx < Math.round(C * .1) + Math.round(C * .14) && dy <= Math.round(R * .28) : dx >= 1 && dx <= (C >= 9 ? 2.5 : 1) && dy <= (R >= 9 ? 2 : 1.5);
    if (!bar) return 0;
    const f = (t / 2.4) % 1, edge = dy / Math.max(1, (R - 1) / 2);
    return f > .62 && f < .9 && edge >= (.9 - f) * 3 ? .5 : 1;
  },
  off: switchedOff,
  // Tor: the square layers fill with real bootstrap progress, then a layer ripples outward while connected.
  torConnecting,
  // Any real progress (an update downloading): the same fill, from the centre outwards, dot by dot, with the next dot blinking.
  progress: torConnecting,
  // A paused update download: the same fill, held still.
  progressHeld,
  tor: torConnected,
  torStopped,
  // Private: a diagonal sweep that leaves the grid dark behind it.
  private: privateSweep,
  // Added: a check stroke lit on the full grid; the loader cross-fades into it, dot by dot.
  check: (_t, r, c, R, C) => checkLights(r, c, R, C),
  // Playing sound (R4-30): equaliser columns, each at its own pace. Electron reports audible yes/no, so it is animated, not measured.
  audio: audioBars,
  // Downloading: the grid fills from the bottom with the real share received while lights fall onto the surface; held while paused.
  download: (t, r, c, R, C, progress) => downloadFill(t, r, c, R, C, progress),
  downloadHeld: (t, r, c, R, C, progress) => downloadFill(t, r, c, R, C, progress, true),
};
/** One cell of one frame of a preset (the tests read the patterns through it). */
export const presetValue = (preset: MatrixPreset, t: number, r: number, c: number, R = 5, C = 5, progress = 0): number => presets[preset](t, r, c, R, C, progress);
// Heartbeat and the loader keep their smooth opacity curves; the rest use two intensities, full or half.
const smooth = (preset: MatrixPreset) => preset === 'heartbeat' || preset === 'needsYou' || preset === 'loader' || preset === 'off';
// Shapes that hold still once drawn; they only repaint while cross-fading in or when the appearance changes.
const steady = (preset: MatrixPreset) => preset === 'mark' || preset === 'off' || preset === 'torStopped' || preset === 'check' || preset === 'downloadHeld' || preset === 'progressHeld';
const FADE = .45;
type Painted = { values: number[]; drawn: number[]; R: number; C: number };
const level = (value: number) => value >= .55 ? 1 : value >= .18 ? .5 : 0;
/** A representative resting frame for reduced motion: the loader's full diamond, heartbeat's beat, the solid pause glyph,
 * Tor's centre layer, the private sweep across the middle diagonal. */
const restingTime: Partial<Record<MatrixPreset, number>> = { mark: 0, loader: .6, heartbeat: .4, needsYou: .4, still: 0, tor: .3, torConnecting: 0, private: 1.2, audio: 47.1, download: .7 };

// One animation loop serves every visible matrix in the window.
// A painter that returns true has drawn its last frame (a steady shape that has settled) and leaves the loop: with nothing left to paint, no timer or frame runs at all.
const painters = new Set<(t: number) => boolean | void>();
let frame = 0;
// A page that never finishes loading keeps its tab's dots going for as long as the tab is open: painted at about 30 per second and woken by a timer ahead of the frame, not at every display frame (75 a second on this display), they read the same
// and neither the page nor the compositor is asked for the frames in between.
let lastPaint = 0, running = false;
const GAP_MS = 32, EARLY_MS = 24;
/** R101 PERF: every paint of a canvas is a frame of the whole window the Windows compositor (dwm) must blend again, whatever the size of the canvas: a window that is large and busy at 30 frames a second costs the whole
 * desktop. The agent's lights (the toolbar mark, the tab lights, the group glyph, the address status: DotMatrix `lights`) and the glow window's pill and toast therefore run at about 12 / 10 frames a second: the dots are
 * small and step slowly, the eye cannot tell, and the window is asked for a third of the frames. Everything else keeps the browser's own 30. */
export const AGENT_GAP_MS = 80, AGENT_PILL_GAP_MS = 100;
/** Those slower painters are in a list of their own, each with its own clock, so the browser's painters keep one clock between them (the window is repainted for all of them at once). Nothing is in it while the agent is off. */
const slow = new Map<(t: number) => boolean | void, { gap: number; last: number }>();
const loop = (now: number) => {
  // A hidden or minimised window paints nothing (the frame callback is throttled there anyway; this is the explicit stop).
  if (now - lastPaint >= GAP_MS - 4 && !document.hidden) { lastPaint = now; for (const paint of [...painters]) if (paint(now / 1000) === true) painters.delete(paint); }
  if (slow.size && !document.hidden) for (const [paint, slot] of [...slow]) if (now - slot.last >= slot.gap - 4) { slot.last = now; if (paint(now / 1000) === true) slow.delete(paint); }
  frame = 0;
  if (painters.size || slow.size) wake(); else running = false;
};
const wake = () => { if (painters.size) frame = window.setTimeout(() => { frame = requestAnimationFrame(loop); }, EARLY_MS); else wakeSlow(); };
const wakeSlow = () => { const gap = Math.min(...[...slow.values()].map(slot => slot.gap)); frame = window.setTimeout(() => { frame = requestAnimationFrame(loop); }, Math.max(EARLY_MS, gap - 8)); };
/** Joins the window's one animation loop (about 30 paints a second, none while the window is hidden); returns the way out. The update's line under the sidebar's address field uses it too. */
export const join = (paint: (t: number) => boolean | void, gapMs: number = GAP_MS) => { if (gapMs > GAP_MS) slow.set(paint, { gap: gapMs, last: 0 }); else painters.add(paint); if (!running) { running = true; frame = requestAnimationFrame(loop); } return () => { painters.delete(paint); slow.delete(paint); }; };

/** The sound bars are not in that loop: they take 10 steps a second in their own (ui/soundLoop.ts). One component, one look: every surface that shows them. */
const soundLoop = createSoundLoop({
  frame: callback => requestAnimationFrame(callback), cancelFrame: id => cancelAnimationFrame(id), later: (callback, ms) => window.setTimeout(callback, ms), cancelLater: id => window.clearTimeout(id),
  now: () => performance.now(), hidden: () => document.hidden, beat,
});

/** Crisp mode (R4-30/R4-38): square dots of whole device pixels on whole-pixel cells, no unlit grid behind them, so a tiny matrix
 * (the sound equaliser) is sharp at 100%, 150% and 200% instead of soft round dots: [dot, gap] in device pixels per scale. */
export const crispSpec = (dpr: number) => dpr < 1.25 ? [2, 1] : dpr < 1.75 ? [3, 2] : [4, 2];

/** The same lights for a host without React (the glow window's pill and toast, desktop/agent/glow): paints a square matrix into `node` and joins this window's one animation
 * loop. The lit colour is the canvas's CSS `color` (tone ink / soft) or its `--ed-blue` (tone accent), read the way DotMatrix reads it. `set` changes the pattern (it cross-fades dot by
 * dot, as the component does); `dispose` leaves the loop. */
interface MountedMatrix { set(next: MountOptions): void; dispose(): void }
interface MountOptions { preset?: MatrixPreset; /** in place of a preset (the agent's sign) */ shape?: MatrixShape; size?: number; tone?: MatrixTone; bare?: boolean; dot?: number; rows?: number; cols?: number; reducedMotion?: boolean; /** Milliseconds between two paints (default: the window's 30 a second). */ gapMs?: number }
export function mountMatrix(node: HTMLCanvasElement, initial: MountOptions = {}): MountedMatrix {
  const context = node.getContext('2d');
  let options: Required<Pick<MountOptions, 'preset' | 'size' | 'tone' | 'bare' | 'dot' | 'reducedMotion'>> & MountOptions = { preset: 'loader', size: 16, tone: 'ink', bare: true, dot: .7, reducedMotion: false, ...initial };
  let painted: Painted | null = null, leave = () => {}, disposed = false;
  const mount = () => {
    leave(); leave = () => {};
    if (!context || disposed) return;
    const { preset, size, tone, bare, dot, reducedMotion } = options;
    const R = options.rows ?? (size >= 24 ? 7 : 5), C = options.cols ?? R, scale = Math.max(2, devicePixelRatio || 1), shape = options.shape, fn = shape?.value ?? presets[preset], raw = shape ? true : smooth(preset), still = shape ? shape.steady : steady(preset);
    const pixels = Math.round(size * scale);
    if (node.width !== pixels || node.height !== pixels) { node.width = pixels; node.height = pixels; }
    node.style.width = node.style.height = `${size}px`;
    const cell = Math.min(node.width / C, node.height / R), radius = cell * dot / 2, ox = (node.width - cell * C) / 2, oy = (node.height - cell * R) / 2;
    const last = painted, from = !reducedMotion && last && last.R === R && last.C === C ? last : null, start = performance.now() / 1000;
    let [on, off] = toneColors(tone, '', ''), read = -Infinity, settled = false;
    const paint = (t: number): boolean | void => {
      const p = from ? Math.min(1, (t - start) / FADE) : 1;
      if (settled && still) return true;
      if (t - read >= 1) { read = t; const style = getComputedStyle(node); [on, off] = toneColors(tone, style.color, style.getPropertyValue('--ed-blue')); }
      context.clearRect(0, 0, node.width, node.height);
      const values: number[] = [], drawn: number[] = [];
      for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
        const i = r * C + c, x = ox + cell * (c + .5), y = oy + cell * (r + .5), v = fn(t, r, c, R, C, 0), shown = v < 0 ? 0 : 1;
        let value = shown ? (raw ? clamp(v, 0, 1) : level(v)) : 0, lit = shown;
        if (from && p < 1) { value = blend(from.values[i], value, p); lit = blend(from.drawn[i], shown, p); }
        values.push(value); drawn.push(lit);
        if (lit && !bare) { context.globalAlpha = lit; context.fillStyle = off; context.beginPath(); context.arc(x, y, radius, 0, TAU); context.fill(); }
        if (value) { context.globalAlpha = value; context.fillStyle = on; context.beginPath(); context.arc(x, y, radius, 0, TAU); context.fill(); }
      }
      context.globalAlpha = 1;
      painted = { values, drawn, R, C };
      settled = p >= 1;
      return settled && still;
    };
    paint(reducedMotion ? shape?.rest ?? restingTime[preset] ?? .6 : start);
    if (!reducedMotion) leave = join(paint, options.gapMs);
  };
  mount();
  return { set(next) { options = { ...options, ...next }; mount(); }, dispose() { disposed = true; leave(); leave = () => {}; } };
}

/** An ink colour (`rgba(r,g,b,a)` from toneColors) at another share. */
export const withShare = (color: string, share: number) => color.replace(/,\s*[\d.]+\)$/, `,${+share.toFixed(3)})`);

export function DotMatrix({ preset = 'loader', shape, size = 16, width, height, snap = false, rows, cols, tone = 'ink', reducedMotion = false, label, className = '', progress = 0, state, bare = false, lights = false, dot = .7, unlit }: {
  preset?: MatrixPreset; /** in place of a preset */ shape?: MatrixShape; size?: number; /** A non-square canvas (the audio meter): the grid stays square-celled and centred in it. */ width?: number; height?: number;
  /** Crisp mode: the canvas is exactly the grid (its CSS size follows the screen's pixel density), dots are square and pixel-aligned. */ snap?: boolean;
  /** No unlit grid behind the lights: only the lit dots are drawn. */ bare?: boolean;
  /** 100 section 4: the agent's lights: the browser's own loader rendering (round dots, `dot` .7, 2x backing store), the unlit grid ALWAYS drawn in the ink at --dm-unlit (set by agent-presence.css per theme), lit dots in the ink or, for tone accent, the accent (--ed-accentInk). `size` is the matrix's edge in CSS px (14). */ lights?: boolean;
  /** The ink's share for the unlit dots of an ink matrix that is not the agent's lights (default LIGHTS.unlitLight): a mark with smaller dots takes more, so its empty grid weighs on the toolbar what the agent's resting matrix weighs beside it (UpdateMark). */ unlit?: number;
  /** How much of its cell a dot fills (its diameter over the cell), .7 by default. A small matrix takes less, so the gap between dots stays a clear two device pixels on a 2x screen instead of closing into bars. */ dot?: number;
  rows?: number; cols?: number; tone?: MatrixTone; reducedMotion?: boolean; label?: string; className?: string;
  /** Real progress, 0–1, for the patterns that show it (torConnecting); each step cross-fades its new dots in. */ progress?: number;
  /** Passed through as data-state for the owner's styling (Tor's error ink). */ state?: string;
}) {
  const canvas = useRef<HTMLCanvasElement>(null), painted = useRef<Painted | null>(null);
  // The site uses 5x5 for inline icons and 7x7 for larger state marks.
  const R = rows ?? (size >= 24 ? 7 : 5), C = cols ?? R, step = Math.round(Math.min(1, Math.max(0, progress)) * 100) / 100;
  const crisp = snap, density = crisp && typeof devicePixelRatio === 'number' ? Math.max(1, devicePixelRatio) : 1, [dotPx, gapPx] = crispSpec(density);
  const gridW = C * (dotPx + gapPx) - gapPx, gridH = R * (dotPx + gapPx) - gapPx;
  useEffect(() => {
    const node = canvas.current, context = node?.getContext('2d');
    if (!node || !context) return;
    const scale = Math.max(2, devicePixelRatio || 1), fn = shape?.value ?? presets[preset], raw = shape ? true : smooth(preset), still = shape ? shape.steady : steady(preset), restAt = shape?.rest ?? restingTime[preset] ?? .6;
    // Lights take the surrounding text color (ink, soft) or the finish accent, so they read on light, dark and every
    // finish. Re-read now and then so an appearance change reaches running lights.
    let [on, off] = toneColors(tone, '', ''), read = 0;
    const accent = (t: number) => {
      if (t - read < 1) return;
      read = t; const style = getComputedStyle(node);
      if (lights) [on, off] = lightsColors(tone, style.color, style.getPropertyValue('--ed-accentInk').trim() || style.getPropertyValue('--ed-blue'), parseFloat(style.getPropertyValue('--dm-unlit')));
      else { [on, off] = toneColors(tone, style.color, style.getPropertyValue('--ed-blue')); if (unlit !== undefined && tone === 'ink') off = withShare(on, unlit); }
    };
    if (crisp) { node.width = gridW; node.height = gridH; } else { node.width = Math.round((width ?? size) * scale); node.height = Math.round((height ?? size) * scale); }
    const cell = crisp ? dotPx + gapPx : Math.min(node.width / C, node.height / R), radius = cell * dot / 2;
    const ox = (node.width - cell * C) / 2, oy = (node.height - cell * R) / 2;
    // A change of state cross-fades from the last frame shown, dot by dot; the first frame of a matrix just appears.
    const last = painted.current, from = !reducedMotion && last && last.R === R && last.C === C ? last : null, start = performance.now() / 1000;
    let settled = false;
    const gapMs = lights ? AGENT_GAP_MS : GAP_MS;
    const paint = (t: number): boolean | void => {
      const p = from ? Math.min(1, (t - start) / FADE) : 1;
      if (settled && still) return true;
      accent(t);
      context.clearRect(0, 0, node.width, node.height);
      const values: number[] = [], drawn: number[] = [];
      for (let r = 0; r < R; r++) for (let c = 0; c < C; c++) {
        const i = r * C + c, x = ox + cell * (c + .5), y = oy + cell * (r + .5), v = fn(t, r, c, R, C, step), shown = v < 0 ? 0 : 1;
        let value = shown ? (raw ? clamp(v, 0, 1) : level(v)) : 0, dot = shown;
        if (from && p < 1) { value = blend(from.values[i], value, p); dot = blend(from.drawn[i], shown, p); }
        values.push(value); drawn.push(dot);
        if (crisp) {
          if (value) { context.globalAlpha = value; context.fillStyle = on; context.fillRect(c * cell, r * cell, dotPx, dotPx); }
          continue;
        }
        if (dot && !bare) { context.globalAlpha = dot; context.fillStyle = off; context.beginPath(); context.arc(x, y, radius, 0, TAU); context.fill(); }
        if (value) { context.globalAlpha = value; context.fillStyle = on; context.beginPath(); context.arc(x, y, radius, 0, TAU); context.fill(); }
      }
      context.globalAlpha = 1;
      painted.current = { values, drawn, R, C };
      settled = p >= 1;
      return settled && still;
    };
    read = -Infinity; paint(reducedMotion ? restAt : start);
    // Still lights repaint when the appearance changes; moving lights pick it up in their loop.
    let leave = () => {}, visible = false;
    const enter = preset === 'audio' ? () => soundLoop.join(t => { paint(t); return !settled; }, !settled) : () => join(paint, shape ? gapMs : GAP_MS);
    // A steady shape that left the loop rejoins it for an appearance change, to repaint in the new colours.
    const repaint = () => { read = -Infinity; settled = false; if (reducedMotion) paint(restAt); else if (visible) { leave(); leave = enter(); } }, themed = new MutationObserver(repaint);
    const app = node.closest('.app'); if (app) themed.observe(app, { attributes: true, attributeFilter: ['style', 'class', 'data-theme', 'data-finish'] });
    // The open site can colour the toolbar the agent's mark stands on (Settings > Site color, ui/siteBar.ts), with the theme untouched: the mark takes the bar's new ink with it, and once more when the button's own change of colour is through.
    const bar = lights ? node.closest('.browser-shell') : null, button = bar && node.closest('button'), turned = (event: TransitionEvent) => { if (event.target === button && event.propertyName === 'color') repaint(); };
    if (bar) themed.observe(bar, { attributes: true, attributeFilter: ['data-site-bar', 'data-site-turn'] });
    button?.addEventListener('transitionend', turned);
    const unthemed = () => { themed.disconnect(); button?.removeEventListener('transitionend', turned); };
    if (reducedMotion) return unthemed;
    const observer = new IntersectionObserver(([entry]) => { leave(); visible = Boolean(entry?.isIntersecting); leave = visible ? enter() : () => {}; });
    observer.observe(node);
    return () => { observer.disconnect(); unthemed(); leave(); };
  }, [preset, shape, size, width, height, snap, lights, dotPx, gapPx, R, C, tone, reducedMotion, step, bare, dot, unlit]);
  return <canvas ref={canvas} className={`dot-matrix ${className}`} style={crisp ? { width: gridW / density, height: gridH / density } : { width: width ?? size, height: height ?? size }} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true} data-preset={shape ? shape.id : preset} data-state={state} data-lights={lights || undefined} />;
}
