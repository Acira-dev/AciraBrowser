/**
 * 14.11 (founder, 17 Dec: "Put it in"): the sidebar follows the fingers in a workspace swipe.
 *
 * Today a two-finger swipe over the sidebar's body switches the workspace when the fingers lift, and nothing moves before that. Here the
 * workspace's title and tab list move with the fingers, 1:1, and the workspace before or after it comes in beside them, like pages (its own
 * list, drawn by the sidebar from the state the switch will give: AciraSidebar's ghost). At the first or the last workspace the list stretches
 * on a rubber band instead. Let go past the swipe's threshold, or flicked, the pages glide home at the speed the fingers had and the switch lands
 * under them: the switcher's own crossfade and slide stand aside for it (workspaceMotion.ts), so there is one motion and no jump; what that crossfade
 * covered besides the pages (the frame's colours, the switcher row) still crossfades, on the pages' clock (pagerBlend). Otherwise they
 * glide back. Main tells the swipe as it goes (desktop/swipe-nav.cjs, `workspace-swipe` events): the same tracker on a Mac, Windows and Linux.
 *
 * Drawn once per display frame with transform only, on a critically damped spring told the fingers' speed (the arrow's follower in
 * desktop/swipe-nav.html), so a jump in the input is spread over frames and a steady swipe has no lag. Reduced motion: nothing follows (as today).
 * The maths is pure and tested (tests/workspace-swipe.test.ts); `pagerRig` steps it frame by frame for the video rig (only with ACIRA_QA_PAGER on a test profile).
 */

// ------------------------------------------------------------------------------------------------------------------------------ the maths
/** The follower's stiffness (1/s) while the fingers move, and how far ahead (ms) the target goes on at the fingers' speed between messages. */
export const PAGER_FOLLOW = 60, PAGER_LEAD_MS = 24;
/** A release glides home in about this long at the base pace (ms; Fast 0.6 of it): the spring's 98 % time. */
export const PAGER_HOME_MS = 240, PAGER_SETTLE = 5.8;
/** The rubber band's stiffness (the stretch of a scroll view at its end: x · c / size, c = .55). */
export const RUBBER = .55;
/** A commit whose switch has not come after this long (ms) glides back: the pages never stay half way. */
export const PAGER_GIVE_UP_MS = 700;

/** How far content pulled `x` past where it can go is drawn, inside `size`: 1:1 at first, then less and less, never past `size`. */
export const rubberBand = (x: number, size: number, c = RUBBER): number => {
  if (!(size > 0) || !Number.isFinite(x) || x === 0) return 0;
  return Math.sign(x) * (1 - 1 / (Math.abs(x) * c / size + 1)) * size;
};

export interface Spring { x: number; v: number }
/** One frame (`dt` s) of a critically damped spring of stiffness `w` toward a goal moving at `gv`, solved exactly (the same at any frame rate). */
export function springStep(s: Spring, goal: number, gv: number, dt: number, w: number): Spring {
  const e0 = s.x - (goal - gv * dt), b = s.v - gv + w * e0, decay = Math.exp(-w * dt);
  return { x: goal + (e0 + b * dt) * decay, v: gv + (b - w * (e0 + b * dt)) * decay };
}

/** Where the workspace's content is drawn for the fingers' `distance` (px along the swipe): 1:1 toward a neighbour up to its place, on a rubber
 * band past it, with no neighbour (the first or last workspace), or pulled back past where the swipe started. `sign`: 1 when the content moves right. */
export function pagerTarget(distance: number, sign: number, width: number, neighbour: boolean): number {
  if (!(width > 0)) return 0;
  if (distance <= 0 || !neighbour) return sign * rubberBand(distance, width);
  return sign * (distance <= width ? distance : width + rubberBand(distance - width, width));
}
/** The target's speed (px/s) for the fingers' speed at `distance`: the slope of pagerTarget there. */
export function pagerSpeed(distance: number, velocity: number, sign: number, width: number, neighbour: boolean): number {
  const h = .5;
  return (pagerTarget(distance + h, sign, width, neighbour) - pagerTarget(distance - h, sign, width, neighbour)) / (2 * h) * velocity;
}
/** The release spring's stiffness for a pace (1 at the base pace, .6 in Fast). */
export const homeStiffness = (pace: number): number => PAGER_SETTLE * 1000 / (PAGER_HOME_MS * Math.max(.05, pace));

// ------------------------------------------------------------------------------------------------------------------------------ the pager
export interface SwipeMessage { type?: string; phase: 'start' | 'move' | 'commit' | 'cancel'; step?: number; sign?: number; neighbour?: boolean; distance?: number; velocity?: number }
/** What the sidebar draws beside the list: the neighbour's list (before the switch) or the list it came from (after), and on which side. */
export interface PagerView { ghost: string; sign: 1 | -1; swapped: boolean }
interface Nodes { wrap?: HTMLElement | null; title?: HTMLElement | null; list?: HTMLElement | null; ghost?: HTMLElement | null }
interface Session {
  sign: 1 | -1; step: -1 | 1; from: string; neighbour: string | null; phase: 'follow' | 'commit' | 'cancel';
  distance: number; velocity: number; at: number; gap: number; spring: Spring; swapped: boolean; commitAt: number; width: number; lastFrame: number;
}

let session: Session | null = null, nodes: Nodes = {}, frame = 0, manualNow: number | null = null, pace = 1;
const listeners = new Set<(view: PagerView | null) => void>();
const now = () => manualNow ?? (typeof performance !== 'undefined' ? performance.now() : Date.now());
const raf = (fn: (t: number) => void): number => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(fn) : 0);
const caf = (id: number): void => { if (id && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(id); };
const viewOf = (s: Session | null): PagerView | null => (s ? { ghost: s.swapped ? s.from : s.neighbour ?? '', sign: s.sign, swapped: s.swapped } : null);
const tell = () => { const view = viewOf(session); for (const fn of listeners) fn(view && view.ghost ? view : null); };
const widthOf = () => Math.max(1, nodes.wrap?.clientWidth || 240);

// The hand-off's crossfade (14.11): played on the pages' own clock, so the video rig steps it with them.
interface Blend { start: number; ms: number; step: (k: number, elapsed: number) => void; done: () => void }
let blend: Blend | null = null;
/** A CSS cubic-bezier(x1, y1, x2, y2) as a function of progress (0 to 1), solved by Newton's method with a bisection fallback. */
export function cubicBezier(x1: number, y1: number, x2: number, y2: number): (p: number) => number {
  const at = (a: number, b: number, u: number) => 3 * a * u * (1 - u) ** 2 + 3 * b * u * u * (1 - u) + u ** 3;
  const slope = (a: number, b: number, u: number) => 3 * a * (1 - u) ** 2 + 6 * (b - a) * u * (1 - u) + 3 * (1 - b) * u * u;
  return (p: number) => {
    if (!(p > 0)) return 0;
    if (p >= 1) return 1;
    let u = p;
    for (let i = 0; i < 8; i++) { const d = slope(x1, x2, u); if (Math.abs(d) < 1e-6) break; const next = u - (at(x1, x2, u) - p) / d; if (!(next >= 0 && next <= 1)) break; u = next; }
    if (Math.abs(at(x1, x2, u) - p) > 1e-6) { let lo = 0, hi = 1; u = p; for (let i = 0; i < 40; i++) { if (at(x1, x2, u) < p) lo = u; else hi = u; u = (lo + hi) / 2; } }
    return at(y1, y2, u);
  };
}
/** The workspace crossfade's curve (workspaces.css, `[data-mode-switch='workspace']`). */
export const crossfadeCurve = cubicBezier(.16, 1, .3, 1);
function stepBlend(t: number): void {
  const b = blend;
  if (!b) return;
  const p = b.ms > 0 ? Math.min(1, Math.max(0, (t - b.start) / b.ms)) : 1;
  let failed = false;
  try { b.step(crossfadeCurve(p), Math.max(0, t - b.start)); } catch { failed = true; }
  if (p >= 1 || failed) { if (blend === b) blend = null; b.done(); }
}
/** Plays `step(k, elapsed)`, k going from 0 to 1 on the crossfade's curve over `ms` (`elapsed` ms since it began), frame by frame on the pages' clock,
 * then `done()`. `step(0, 0)` runs at once (before the paint). A blend already playing jumps to its end first. */
export function pagerBlend(step: (k: number, elapsed: number) => void, ms: number, done: () => void = () => {}): void {
  const old = blend;
  if (old) { blend = null; try { old.step(1, old.ms); } catch { /* ends anyway */ } old.done(); }
  blend = { start: now(), ms: Math.max(0, ms), step, done };
  stepBlend(now());
  run();
}
/** A blend is playing. */
export const pagerBlending = (): boolean => !!blend;

/** The sidebar listens for the ghost it should draw. */
export function onPager(fn: (view: PagerView | null) => void): () => void { listeners.add(fn); return () => { listeners.delete(fn); }; }
/** The sidebar hands over what moves (every render: the nodes can change). */
export function pagerNodes(next: Nodes): void { nodes = next; if (session) apply(); }
/** A swipe has committed and its switch has not landed yet: the switcher's own motion stands aside for it (workspaceMotion.ts). */
export const pagerHandoff = (): boolean => !!session && session.phase === 'commit' && !session.swapped && !!session.neighbour;
/** The pages are moving (the sidebar keeps the ghost and the clip while they do). */
export const pagerActive = (): boolean => !!session;

function apply(): void {
  const s = session;
  if (!s) return;
  const x = s.spring.x, ghost = s.swapped ? x + s.sign * s.width : x - s.sign * s.width, move = (el: HTMLElement | null | undefined, to: number) => { if (el) el.style.transform = `translate3d(${Math.round(to * 100) / 100}px,0,0)`; };
  if (nodes.wrap) nodes.wrap.dataset.pager = '';
  move(nodes.title, x); move(nodes.list, x); move(nodes.ghost, ghost);
}
function clearNodes(): void {
  for (const el of [nodes.title, nodes.list, nodes.ghost]) if (el) el.style.removeProperty('transform');
  if (nodes.wrap) delete nodes.wrap.dataset.pager;
}
function finish(): void { caf(frame); frame = 0; session = null; clearNodes(); tell(); run(); }

/** One frame at time `t` (ms). */
export function pagerFrame(t: number): void {
  frame = 0;
  stepBlend(t);
  const s = session;
  if (!s) { if (blend && manualNow === null) frame = raf(pagerFrame); return; }
  const dt = Math.min(64, Math.max(0, t - s.lastFrame)) / 1000; s.lastFrame = t;
  s.width = widthOf();
  let goal = 0, gv = 0, w = homeStiffness(pace);
  if (s.phase === 'follow') {
    const age = Math.max(0, t - s.at), reach = Math.min(PAGER_LEAD_MS, s.gap * 1.5), d = s.distance + s.velocity * Math.min(age, reach) / 1000;
    goal = pagerTarget(d, s.sign, s.width, !!s.neighbour); gv = age < reach ? pagerSpeed(d, s.velocity, s.sign, s.width, !!s.neighbour) : 0; w = PAGER_FOLLOW;
  } else if (s.phase === 'commit') {
    if (!s.swapped && t - s.commitAt > PAGER_GIVE_UP_MS) s.phase = 'cancel';
    goal = s.phase === 'commit' ? (s.swapped ? 0 : s.sign * s.width) : 0;
  }
  s.spring = springStep(s.spring, goal, gv, dt, w);
  if (s.phase !== 'follow' && Math.abs(s.spring.x - goal) < .5 && Math.abs(s.spring.v) < 15 && (s.phase === 'cancel' || s.swapped)) { finish(); return; }
  apply();
  if (manualNow === null) frame = raf(pagerFrame);
}
function run(): void { if (manualNow === null && !frame && (session || blend)) { if (session) session.lastFrame = now(); frame = raf(pagerFrame); } }

/** A `workspace-swipe` event from main. `order` is the window's workspaces in the switcher's order, `active` the open one; `motion` false (reduced motion): nothing follows. */
export function pagerMessage(message: SwipeMessage, order: readonly string[], active: string, motion: boolean, speed = 1): void {
  if (!motion) { if (session) finish(); return; }
  pace = speed > 0 ? speed : 1;
  const t = now();
  if (message.phase === 'start') {
    if (session) finish();
    const step = message.step === -1 ? -1 : 1, index = order.indexOf(active), neighbour = message.neighbour && index >= 0 ? order[index + step] ?? null : null;
    session = { sign: message.sign === -1 ? -1 : 1, step, from: active, neighbour, phase: 'follow', distance: 0, velocity: 0, at: t, gap: 16, spring: { x: 0, v: 0 }, swapped: false, commitAt: 0, width: widthOf(), lastFrame: t };
    tell(); apply(); run();
    return;
  }
  const s = session;
  if (!s) return;
  if (message.phase === 'move' && s.phase === 'follow') {
    s.gap = Math.min(40, Math.max(4, t - s.at)); s.at = t;
    s.distance = Number(message.distance) || 0; s.velocity = Number(message.velocity) || 0;
    // The first movement: the content sets off at the fingers' speed rather than from a standstill.
    if (s.spring.x === 0 && s.spring.v === 0) s.spring.v = pagerSpeed(s.distance, s.velocity, s.sign, s.width, !!s.neighbour);
  } else if (message.phase === 'commit' && s.phase === 'follow') {
    if (s.neighbour) { s.phase = 'commit'; s.commitAt = t; } else s.phase = 'cancel';
  } else if (message.phase === 'cancel' && s.phase === 'follow') s.phase = 'cancel';
  run();
}

/** The sidebar rendered another workspace (in its layout effect, before the paint): the swipe's own switch lands under the pages, which go on from
 * where they are (the list now drawn in place of the ghost, the ghost now drawing the list it came from). Any other switch ends the pages. */
export function pagerSwitched(active: string): void {
  const s = session;
  if (!s) return;
  if (s.phase === 'commit' && !s.swapped && active === s.neighbour) {
    s.swapped = true; s.spring = { x: s.spring.x - s.sign * s.width, v: s.spring.v };
    apply(); tell(); run();
    return;
  }
  if (active !== (s.swapped ? s.neighbour : s.from)) finish();
}

// ------------------------------------------------------------------------------------------------------------------------------ the video rig's clock
/** For the frame-by-frame video only (qa/b1411-swipe-follow): time stands still until `frame(t)` moves it; nothing runs on its own. */
export const pagerRig = {
  manual(on: boolean, t = 0): void { manualNow = on ? t : null; caf(frame); frame = 0; if (!on) run(); },
  frame(t: number): void { manualNow = t; pagerFrame(t); },
  setTime(t: number): void { manualNow = t; },
  state: () => (session ? { phase: session.phase, x: session.spring.x, v: session.spring.v, swapped: session.swapped, width: session.width, neighbour: session.neighbour, blending: !!blend } : null),
  /** The hand-off's crossfade is still playing (the rig steps frames until it ends). */
  blending: (): boolean => !!blend,
};
