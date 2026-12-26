/** The now-playing card's motion maths (Beta 14 N), kept free of the window so it can be tested: the card's height curve for opening
 * and folding. (The glow's maths is nowPlayingAura.ts.) */
import { kick, springFor, type SpeedName } from './motionTokens';
import { springEasing } from './springs';

// ── Opening and folding ───────────────────────────────────────────────────────────────────────────────────────────────────
interface Stop { v: number; p: number }
function stopsOf(easing: string): Stop[] | null {
  const m = /^linear\((.*)\)$/.exec(easing); if (!m) return null;
  const raw = m[1].split(',').map(s => s.trim().split(/\s+/)), n = raw.length;
  return raw.map((s, i) => ({ v: Number(s[0]), p: s[1] ? Number.parseFloat(s[1]) / 100 : i / (n - 1) }));
}
/** The house spring stops sampling just short of 1 and then jumps to it: on a 74 px height that last jump was a whole device
 * pixel. The tail is bent so it lands exactly: every stop moves up by (1 - last) x p^3, zero at the start and the full gap at the end. */
export function landed(easing: string): string {
  const m = /^linear\((.*)\)$/.exec(easing); if (!m) return easing;
  const stops = m[1].split(',').map(s => s.trim().split(/\s+/)), n = stops.length; if (n < 3) return easing;
  const gap = 1 - Number(stops[n - 2][0]); if (!(Math.abs(gap) > 0)) return easing;
  return `linear(${stops.map((s, i) => { if (i === 0 || i === n - 1) return s.join(' '); const p = s[1] ? Number.parseFloat(s[1]) / 100 : i / (n - 1); return `${(Number(s[0]) + gap * p * p * p).toFixed(5)} ${s[1] ?? ''}`.trim(); }).join(', ')})`;
}
/** The card's height moves the whole card (the block is anchored to the sidebar's bottom) and layout lands on whole device
 * pixels: in a spring's slow tail the last pixel crossing came two frames after the motion had visibly stopped, a 1 px tick.
 * So the height runs on its own frame-sampled curve: the spring, but never slower than .55 device px per frame, so the last
 * pixels are crossed while it is still visibly moving and it lands on the frame the motion ends. Played backwards it is the same curve. */
export function heightCurve(easing: string, duration: number, travelPx: number, dpr = 1): { easing: string; duration: number } {
  const pts = stopsOf(easing); if (!pts || !(travelPx > 0)) return { easing, duration };
  const at = (p: number) => { for (let i = 1; i < pts.length; i++) if (p <= pts[i].p) { const a = pts[i - 1], b = pts[i], k = b.p > a.p ? (p - a.p) / (b.p - a.p) : 1; return a.v + (b.v - a.v) * k; } return 1; };
  const frames = Math.max(2, Math.round(duration / (1000 / 60))), minStep = .55 / (travelPx * Math.max(1, dpr)), values = [0];
  for (let k = 1; k <= frames && values[values.length - 1] < 1; k++) values.push(Math.min(1, Math.max(at(k / frames), values[k - 1] + minStep)));
  values[values.length - 1] = 1;
  return { easing: `linear(${values.map(v => v.toFixed(5)).join(', ')})`, duration: (values.length - 1) * 1000 / 60 };
}

// ── 14.9 (founder, 10 Dec: "it's a little glitchy ... how it glitches when it collapses and expands") ─────────────────────────────
// One flight moves every part of the card along ONE progress x (0 = compact, 1 = open) on ONE timing, so on every frame the box, the
// artwork, the lines, the dots, the rows and the glow agree. A part is a few stops along x (numbers), turned into CSS by the card.
/** A part's numbers at stops along x (0..1, ascending). */
export interface Track { xs: number[]; vals: number[][] }
/** The part's numbers at x (linear between stops, held beyond the ends). */
export function trackAt(track: Track, x: number): number[] {
  const { xs, vals } = track; if (x <= xs[0]) return [...vals[0]]; if (x >= xs[xs.length - 1]) return [...vals[vals.length - 1]];
  for (let i = 1; i < xs.length; i++) if (x <= xs[i]) { const k = xs[i] > xs[i - 1] ? (x - xs[i - 1]) / (xs[i] - xs[i - 1]) : 1; return vals[i].map((v, j) => vals[i - 1][j] + (v - vals[i - 1][j]) * k); }
  return [...vals[vals.length - 1]];
}
/** The keyframe stops of a flight from x `from` to x `to`: the two ends and every stop of the track strictly between, each with its
 * offset in the flight (0 at `from`, 1 at `to`). One timing for every part, so each part is where its track says at the same x. */
export function flightStops(track: Track, from: number, to: number): { offset: number; x: number; v: number[] }[] {
  if (from === to) return [{ offset: 0, x: from, v: trackAt(track, from) }, { offset: 1, x: to, v: trackAt(track, to) }];
  const inside = track.xs.filter(x => (x - from) * (to - from) > 1e-9 && (to - x) * (to - from) > 1e-9);
  return [from, ...(to > from ? inside : [...inside].reverse()), to].map(x => ({ offset: Math.min(1, Math.max(0, (x - from) / (to - from))), x, v: trackAt(track, x) }));
}
/** The open card's rows (seek, controls) show only once the box's bottom edge has passed their bottom (plus `margin`): a row is never
 * drawn cut by the edge (the "dark dashes" in the founder's frames). The x where it may start to show. */
export function revealAt(rowBottom: number, compactHeight: number, fullHeight: number, margin = 2): number {
  const travel = fullHeight - compactHeight; if (!(travel > 0)) return 1;
  return Math.min(1, Math.max(0, (rowBottom + margin - compactHeight) / travel));
}
/** A row's track: hidden (and 3 px up) until `at`, fully there `span` later (never past the end). */
export function rowTrack(at: number, span = .3): Track {
  const a = Math.min(at, .97), b = Math.min(1, a + span);
  return { xs: [0, a, b, 1], vals: [[0, -3], [0, -3], [1, 0], [1, 0]] };
}
/** The compact card's lining (14.9, founder 10 Dec: "the lining below when it's collapsed, like the lining of the glow"): at its bottom edge
 * the open card's own glow at full strength (an un-squeezed copy of the waves, `canvas.np-aura-line`), easing into the compact card's
 * softer squeezed waves by LINE_FADE px, on the eased ramp LINE_STOPS (a straight 3-to-8 px ramp read as a drawn line on a plain dark
 * sidebar: 62 % of the width stepped more than 10 levels a device pixel; eased to 9 px, 16 %, the artist line's contrast unchanged). The two
 * layers' masks are each other turned round at every moment, so the light adds up to one glow; opening, the band narrows to nothing as the
 * squeeze lets go, so the open card is the waves alone, exactly. */
export const LINE_FADE = 9;
/** The lining's ramp: [where (share of the band), how much of the copy shows]; the squeezed waves show the rest (now-playing.css). */
export const LINE_STOPS: readonly (readonly [number, number])[] = [[0, 1], [.1, 1], [.3, .82], [.5, .5], [.7, .18], [.85, .04], [1, 0]];
/** The lining copy's band through a flight: [its end] in px from the bottom edge. */
export const lineTrack = (): Track => ({ xs: [0, 1], vals: [[LINE_FADE], [0]] });
/** The waves' track through a flight: [scaleY, opacity, the squeezed layer's band end in its own px]. The band is the line's divided by
 * the squeeze, so the two masks meet on screen at every x; open, it closes (0). */
export function wavesTrack(scale0: number, opacity0: number, steps = 24): Track {
  const xs: number[] = [], vals: number[][] = [];
  for (let i = 0; i <= steps; i++) {
    const x = i / steps, s = scale0 + (1 - scale0) * x, o = opacity0 + (1 - opacity0) * x, k = 1 - x;
    xs.push(x); vals.push([s, o, LINE_FADE * k / s]);
  }
  return { xs, vals };
}
/** Folding, the rows dissolve first and the box closes after them (the mirror of opening, where the box grows and the rows form):
 * how long the rows take, from the spring's own length (124 ms in Premium, 44 in Fast). */
export const foldHoldMs = (springSeconds: number): number => Math.round(springSeconds * 1000 * .35);
/** The one timing of a flight (every part, both directions): the house spring of a panel opening with its launch velocity (the first frame
 * already moves), landed, drawn as the box's height curve over this flight's travel; and how long a fold lets the rows dissolve first.
 * Null when motion is off. */
export function flightCurve(speed: SpeedName, travelPx: number, dpr = 1): { easing: string; duration: number; hold: number } | null {
  const spec = speed === 'off' ? null : springFor('panel.expand', speed); if (!spec) return null;
  const spring = springEasing(spec, 1, kick[speed] * (Math.PI * 2) / spec.duration);
  return { ...heightCurve(landed(spring.easing), spring.duration, travelPx, dpr), hold: foldHoldMs(spec.duration) };
}
