import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { BrowserSnapshot } from '../runtime/types';
import { profilesAsSpaces } from '../runtime/workspaces';
import { animateSpring, motionScale, reducedMotion } from './sharedMotion';
import { pagerActive, pagerBlend, pagerHandoff } from './workspaceSwipe';

/**
 * Switching workspaces (R3-57, R3-26): the colour and the tab list change as one move. The frame crossfades as one layer
 * (a view transition, so the compositor does it and it can't stall mid-switch), while the list the new workspace brings
 * slides in 16px from the side it sits on and fades in on springs (`workspace.slide`, `workspace.fade`). Native page views
 * cannot animate, so the page swaps at once under the crossfade. Both read the animation-speed setting; Off is instant.
 */
type Switching = Pick<BrowserSnapshot, 'activeWorkspaceId' | 'activeBrowserProfileId'> & { settings?: Pick<BrowserSnapshot['settings'], 'spaces'> };
/** True when a new snapshot is the same window showing another workspace: the interface crossfades into it. With profiles as
 * spaces a space is another profile's first workspace, so a change of profile is that switch too (it had no crossfade, and the
 * founder saw every in-between frame of the sidebar); with workspaces a change of profile is not a workspace switch. */
export const workspaceSwitched = (previous: Switching | null | undefined, next: Switching | null | undefined): boolean =>
  !!previous && !!next && !!previous.activeWorkspaceId && !!next.activeWorkspaceId && previous.activeWorkspaceId !== next.activeWorkspaceId
  && (previous.activeBrowserProfileId === next.activeBrowserProfileId || profilesAsSpaces(previous) && profilesAsSpaces(next));

type ViewTransitionStart = (update: () => void) => { ready?:Promise<void>; finished: Promise<void> };
/** A workspace switch's crossfade: one frame crossfade (`data-mode-switch='workspace'`, workspaces.css gives its length). `update` must apply the change synchronously (flushSync). */
export function startWorkspaceTransition(update: () => void): void {
  // 14.11: the switch a swipe over the sidebar committed lands under its moving pages (ui/workspaceSwipe.ts): no view transition; the rest crossfades on its own (below).
  if (pagerHandoff()) { handoffCrossfade(update); return; }
  const start = (document as Document & { startViewTransition?: ViewTransitionStart }).startViewTransition, root = document.documentElement;
  if (!start || reducedMotion() || document.visibilityState !== 'visible' || root.hasAttribute('data-fr-switch') || root.hasAttribute('data-mode-switch')) { update(); return; }
  root.dataset.modeSwitch = 'workspace';
  // The colours land in the same commit as the new list, under the crossfade, so no colour transition has to be found and finished.
  // The switcher row has a layer of its own in this transition, drawn live (workspaces.css), and crossfades in the page so no two labels overlap (switcherRowFade).
  const transition=start.call(document, () => { root.dataset.themeSettle = ''; const still = switcherRowFade(); try { update(); } catch (error) { still?.cancel(); throw error; } const row = still?.start(); if (row) pagerBlend(k => row.step(k), WS_CROSSFADE_MS * motionScale('S'), () => row.end()); });
  void transition.ready?.catch(() => {});
  transition.finished.finally(() => { if (root.dataset.modeSwitch === 'workspace') delete root.dataset.modeSwitch; delete root.dataset.themeSettle; });
}

// ------------------------------------------------------------------------------------------------------------------------------ the swipe's hand-off
/**
 * 14.11 (the team, 17 Dec: "must not change in one frame"): a switch a workspace swipe committed lands under the sidebar's moving pages, so the
 * view-transition crossfade above is not played (it would hold the pages still in a picture). What that crossfade covered besides the pages still
 * crossfades, on its length and curve (130 ms x the speed, cubic-bezier(.16, 1, .3, 1)), on the pages' own clock (ui/workspaceSwipe.ts pagerBlend):
 *   - the colours the open workspace gives the frame (ui/theme.ts frameTintFor: 7 to 8 % of its colour in the sidebar, the toolbar, the tray, the
 *     hover and selection fills): every colour token the switch changed goes from its old value to its new one;
 *   - the switcher row (the pill, the open cell, its name and colour bar): a still of the old row fades out over the new one, which fades in.
 * Transitions are held for that time (`data-theme-settle`), as under the view transition, so no control restarts its own colour transition on each
 * frame. The colours step at most every WS_TOKEN_STEP_MS. A token the interface writes again meanwhile (another theme) is left to it.
 */
export const WS_CROSSFADE_MS = 130;
/** The colours step at most this often (ms), evenly in time over the crossfade's length: a token change restyles the whole interface (measured in a hidden
 * window: 2 ms with 6 tabs on screen, 5 to 13 ms with 60, 7 to 15 ms with 120), so writing them on every frame could cost a 120 Hz screen frames of the glide.
 * 7 to 8 % of a colour over 220 ms is 3 or 4 levels a step, which reads as a fade; the switcher row's fade is opacity, on the crossfade's curve, every frame. */
export const WS_TOKEN_STEP_MS = 40;
const HEX = /^#([\da-f]{6})$/i, TRIPLET = /^\s*(-?[\d.]+)\s+(-?[\d.]+)\s+(-?[\d.]+)\s*$/;
/** One colour token between two values: `#rrggbb` and `r g b` (the `-rgb` tokens) are mixed channel by channel, as a crossfade mixes pixels;
 * anything else changes half way. */
export function mixToken(from: string, to: string, k: number): string {
  if (k <= 0) return from;
  if (k >= 1 || from === to) return to;
  const lerp = (a: number, b: number) => Math.round(a + (b - a) * k);
  const a = HEX.exec(from.trim()), b = HEX.exec(to.trim());
  if (a && b) {
    const ch = (hex: string, i: number) => parseInt(hex.slice(i * 2, i * 2 + 2), 16);
    return '#' + [0, 1, 2].map(i => lerp(ch(a[1], i), ch(b[1], i)).toString(16).padStart(2, '0')).join('');
  }
  const x = TRIPLET.exec(from), y = TRIPLET.exec(to);
  if (x && y) return [1, 2, 3].map(i => lerp(Number(x[i]), Number(y[i]))).join(' ');
  return k < .5 ? from : to;
}
export interface TokenStep { name: string; from: string; to: string }
/** The tokens a switch changed (present before and after, with another value). */
export function tokenBlendPlan(before: Record<string, string>, after: Record<string, string>): TokenStep[] {
  const out: TokenStep[] = [];
  for (const [name, to] of Object.entries(after)) { const from = before[name]; if (from !== undefined && from !== to) out.push({ name, from, to }); }
  return out;
}
/** The custom properties written on an element's own style (the interface's colour tokens on `.app`). */
export function inlineTokens(el: HTMLElement): Record<string, string> {
  const out: Record<string, string> = {}, style = el.style;
  for (let i = 0; i < style.length; i++) { const name = style[i]; if (name && name.startsWith('--')) out[name] = style.getPropertyValue(name); }
  return out;
}
// ------------------------------------------------------------------------------------------------------------------------------ the switcher row
/**
 * The switcher row at a workspace switch (14.11, the team 17 Dec: in a click's switch and the swipe's, the frames read "MWinWork" and "MainWork"):
 * the view transition crossfaded the whole row as one picture, so the label of the workspace left ("Work") and of the one opened ("Main") were drawn
 * over each other, and every glyph the open cell's width pushed aside ("H", "+") was drawn twice. The row now crossfades in the page: a still of the
 * old row over the live new one (a click's view transition gives the row a layer of its own, workspaces.css, drawn live). The pill, the colour bars
 * and every glyph or label that keeps its place and its text crossfade as before; one that moved or changed (a label, a pushed glyph) hands over:
 * the old fades out in the first half of the crossfade, the new fades in during the second, so two of them are never drawn over each other.
 */
export const labelOut = (k: number): number => Math.max(0, 1 - 2 * k);
export const labelIn = (k: number): number => Math.max(0, 2 * k - 1);
const CONTENT = '.sb-ws-identity, .sb-ws-name, .tab-sound-meter, .sb-ws-add > svg';
export interface RowPart { key: string; x: number; y: number; w: number; h: number; text: string }
/** The parts of the old row and of the new one that hand over (by key): any without a twin of the same text at the same place (half a pixel). */
export function handOver(old: readonly RowPart[], now: readonly RowPart[]): { out: Set<string>; in: Set<string> } {
  const same = (a: RowPart, b: RowPart) => a.text === b.text && Math.abs(a.x - b.x) <= .5 && Math.abs(a.y - b.y) <= .5 && Math.abs(a.w - b.w) <= .5 && Math.abs(a.h - b.h) <= .5;
  const twin = (part: RowPart, list: readonly RowPart[]) => list.some(other => other.key === part.key && same(part, other));
  return { out: new Set(old.filter(part => !twin(part, now)).map(part => part.key)), in: new Set(now.filter(part => !twin(part, old)).map(part => part.key)) };
}
/** Each glyph or label of a row's strip, keyed by its workspace (or the + button) and its kind. */
function partsOf(strip: HTMLElement, wsAttr: string): { part: RowPart; el: HTMLElement }[] {
  const out: { part: RowPart; el: HTMLElement }[] = [];
  for (const el of strip.querySelectorAll<HTMLElement>(CONTENT)) {
    const cell = el.closest<HTMLElement>('.sb-ws'), ws = cell?.classList.contains('sb-ws-add') ? '+' : cell?.getAttribute(wsAttr) ?? '?';
    const kind = el.classList.contains('sb-ws-name') ? 'name' : el.classList.contains('sb-ws-identity') ? 'identity' : el.classList.contains('tab-sound-meter') ? 'meter' : 'glyph';
    const box = el.getBoundingClientRect();
    out.push({ part: { key: `${ws}|${kind}`, x: box.left, y: box.top, w: box.width, h: box.height, text: el.textContent ?? '' }, el });
  }
  return out;
}
export interface RowFade { step: (k: number) => void; end: () => void }
/** Call before the switch is drawn: a still of the switcher row's strip laid over it. Returns `start()`, to call once the switch is drawn, which gives
 * the fade's step (k on the crossfade's curve) and its end; null when there is no row on screen. */
export function switcherRowFade(): { start: () => RowFade | null; cancel: () => void } | null {
  if (typeof document === 'undefined') return null;
  const row = document.querySelector<HTMLElement>('.acira-sidebar .sb-workspaces'), strip = row?.querySelector<HTMLElement>(':scope > .sb-ws-strip:not([data-switch-still])');
  if (!row || !strip || !strip.offsetWidth) return null;
  const still = strip.cloneNode(true) as HTMLElement;
  for (const el of [still, ...still.querySelectorAll<HTMLElement>('*')]) {
    const ws = el.getAttribute('data-ws'); if (ws !== null) el.setAttribute('data-ws-was', ws);
    for (const name of ['id', 'role', 'tabindex', 'data-workspace-strip', 'data-ws', 'data-sb-focus']) el.removeAttribute(name);
    el.style.animation = 'none';   // a copy is a new element: the open cell's name would start its own fade-in again (workspaces.css sb-ws-name-in) and vanish
  }
  still.setAttribute('aria-hidden', 'true'); still.inert = true; still.dataset.switchStill = '';
  Object.assign(still.style, { position: 'absolute', margin: '0', pointerEvents: 'none', zIndex: '3', left: `${strip.offsetLeft}px`, top: `${strip.offsetTop}px`, width: `${strip.offsetWidth}px`, height: `${strip.offsetHeight}px` });
  strip.after(still);
  return {
    cancel: () => still.remove(),
    start: () => {
      const live = row.querySelector<HTMLElement>(':scope > .sb-ws-strip:not([data-switch-still])');
      if (!live || !still.isConnected) { still.remove(); return null; }
      const old = partsOf(still, 'data-ws-was'), now = partsOf(live, 'data-ws'), moved = handOver(old.map(p => p.part), now.map(p => p.part));
      const leaving = old.filter(p => moved.out.has(p.part.key)).map(p => p.el), arriving = now.filter(p => moved.in.has(p.part.key)).map(p => p.el);
      return {
        // The strips fade on k (the pill, the bars, what stays put); a part that hands over carries a factor that makes its own opacity labelOut / labelIn.
        // A new part's factor is a filter: the open cell's name plays its own fade-in on its opacity (sb-ws-name-in), which an inline opacity would not
        // override and which a filter multiplies, so it shows no sooner than the hand-over lets it and still arrives on its own curve.
        step: k => {
          still.style.opacity = String(1 - k); live.style.opacity = String(k);
          const outFactor = k < 1 ? labelOut(k) / (1 - k) : 0, inFactor = k > 0 ? labelIn(k) / k : 0;
          for (const el of leaving) el.style.opacity = String(outFactor);
          for (const el of arriving) el.style.filter = `opacity(${inFactor})`;
        },
        end: () => { still.remove(); live.style.removeProperty('opacity'); for (const el of arriving) el.style.removeProperty('filter'); },
      };
    },
  };
}
function handoffCrossfade(update: () => void): void {
  const ms = WS_CROSSFADE_MS * motionScale('S'), root = typeof document !== 'undefined' ? document.documentElement : null, app = root ? document.querySelector<HTMLElement>('.app') : null;
  if (!root || !app || !(ms > 0) || document.visibilityState !== 'visible' || root.hasAttribute('data-mode-switch')) { update(); return; }
  const before = inlineTokens(app), rowStill = switcherRowFade();
  root.dataset.themeSettle = '';
  try { update(); } catch (error) { rowStill?.cancel(); delete root.dataset.themeSettle; throw error; }
  const row = rowStill?.start() ?? null;
  const plan = tokenBlendPlan(before, inlineTokens(app)), written = new Map<string, string>();
  // Ours while it still holds what this blend wrote; a value the interface wrote since (another theme) stays.
  const ours = (name: string) => !written.has(name) || app.style.getPropertyValue(name) === written.get(name);
  let wroteAt = -Infinity;
  pagerBlend((k, elapsed) => {
    row?.step(k);
    if (k > 0 && k < 1 && elapsed - wroteAt < WS_TOKEN_STEP_MS) return;
    wroteAt = elapsed;
    // Even steps in time: the crossfade's curve is 75 % done at 40 ms, which would put most of the change in the first step.
    const even = k >= 1 ? 1 : Math.min(1, elapsed / ms);
    for (const item of plan) if (ours(item.name)) { const value = mixToken(item.from, item.to, even); if (written.get(item.name) !== value) { app.style.setProperty(item.name, value); written.set(item.name, value); } }
  }, ms, () => {
    for (const item of plan) if (ours(item.name) && written.get(item.name) !== item.to) app.style.setProperty(item.name, item.to);
    row?.end();
    if (!root.hasAttribute('data-mode-switch')) delete root.dataset.themeSettle;
  });
}

/** Beta 14.0 (the three-widths sweep's F5 = D66; founder: nothing drawn twice): the list a workspace brings used to slide in WHILE the frame's crossfade was still showing the last workspace's list, so from
 * +17 to +92 ms two lists stood 6 to 12 pt apart (the workspace's name twice, "New tab" twice, "Bookmarks" twice). The list is now a layer of its own in the crossfade (workspaces.css names it for the
 * switch): the last list fades where it stands, over `WS_LIST_OUT_MS` x the speed, and the new one starts its slide when that fade is 85 % done: the last list is under 12 % before the new one, on its
 * E spring, reaches 12 %, so the two hand over and are never on screen together. The rest of the frame (the sidebar's colour, the page, the workspace row) crossfades as before. */
export const WS_LIST_OUT_MS = 50;
/** How long the list a workspace brings waits before it slides in: while a workspace crossfade plays, 85 % of the last list's fade; none when no crossfade plays (reduced motion, a hidden window). */
export const workspaceListHold = (): number => (typeof document !== 'undefined' && document.documentElement.dataset.modeSwitch === 'workspace' ? Math.round(WS_LIST_OUT_MS * motionScale('S') * .85) : 0);

/** Slides a surface (the sidebar's tab list, the strip's tabs; a ref or a selector) in when `workspace` changes: from the right when the new one sits after the old one in `order`, from the left when before. */
export function useWorkspaceSlide(surface: RefObject<HTMLElement | null> | string, workspace: string, order: readonly string[]): void {
  const last = useRef<{ id: string; at: number } | null>(null);
  useLayoutEffect(() => {
    const at = order.indexOf(workspace), was = last.current;
    last.current = { id: workspace, at };
    const el = typeof surface === 'string' ? document.querySelector<HTMLElement>(surface) : surface.current;
    if (!was || was.id === workspace || !el) return;
    if (pagerHandoff() || pagerActive()) return;   // 14.11: the swipe's pages bring the list in themselves
    const side = at === was.at ? 1 : Math.sign(at - was.at);
    // Transform on the S spring and opacity on the E spring; fill 'backwards' leaves nothing behind when they end.
    const delay = workspaceListHold();
    animateSpring(el, [{ transform: `translateX(${side * 16}px)` }, { transform: 'translateX(0)' }], 'workspace.slide', { fill: 'backwards', delay });
    animateSpring(el, [{ opacity: 0 }, { opacity: 1 }], 'workspace.fade', { fill: 'backwards', delay });
  }, [workspace]);// eslint-disable-line react-hooks/exhaustive-deps
}

/** True from the render where a tab strip's list was replaced (another space came on screen: tabStripEntries.stripChange) until two
 * frames after it: the new chips take their places without motion while the strip reads its room. Only that long: held until the
 * list next changed, the strip stayed in reduced motion after every switch (no hover or close fades, a frozen sound meter, a dropped
 * tab snapping back) for as long as nobody opened or closed a tab. */
export function useArrivalStill(replaced: boolean): boolean {
  const [still, setStill] = useState(false), frames = useRef<number[]>([]);
  useLayoutEffect(() => {
    if (!replaced) return;
    frames.current.forEach(cancelAnimationFrame);
    setStill(true);
    frames.current = [requestAnimationFrame(() => { frames.current = [requestAnimationFrame(() => { frames.current = []; setStill(false); })]; })];
  });
  useEffect(() => () => frames.current.forEach(cancelAnimationFrame), []);
  return replaced || still;
}
