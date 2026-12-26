// SPDX-License-Identifier: AGPL-3.0-only
/* The hand-off from the New Tab box to the chat page (audit 99 HND-1 / MOT-1 / PRF-1; .scratch/council/96-native-agent-design.md §4.2, 98-ux-calibration-plan.md A, C.3).
 * R101 W-GLIDE (founder W15, "the search bars and things are fading two times away and then coming back, overlapping"): ONE owner, ONE motion.
 *
 * The person presses Enter and the SAME tab becomes the chat page. The trusted agent view that draws the conversation can only be shown once the chat exists (main: ensure the view, start the
 * run, bind the tab, let the view draw), so the browser paints the first frames itself, from the first millisecond, and the agent view takes over under the same pixels:
 *
 *   0 ms        the box starts gliding to the composer's place (ONE move: left, top, width, height, with the browser's own curve); the page's content (a copy of it) fades within 100 ms; the tab already
 *               is the chat page (NewTabPage dispatches it). The suggestion list the box had open is taken away by main in the same moment (desktop/suggestions-hide.cjs)
 *   0-120 ms    the words leave the box and become the user message at the top of the column (the chat is painted inside the first 150 ms: no frame without the words or the message)
 *   0-300 ms    the box keeps its controls (the drawer: +, which AI, how much to ask) and its send square, which becomes Stop in place: they ride the box to the composer, 3 px over to where the
 *               composer has them, and are NOT faded out and in again when the agent view lands (its composer has the same row)
 *   30-120 ms   a live line "Thinking" with the dot loader under the message
 *   then        main reports the chat drawn: the layer is CUT in that frame (the agent view is drawn over it with the same plate, message and live line at the same pixels: nothing stacks, nothing
 *               cross-fades), or the start failed and the layer says so in place (fail())
 *
 * All of it lives in ONE layer (a div) in the PAGE PANE, not in the New Tab page: the page is swapped for the chat ground while the layer plays, and a layer that was moved with it had every one
 * of its animations cancelled and started again (the second fade of everything). The layer is never moved: its animations are created once, in startHandoff. State: handoffState.ts (idle ->
 * gliding -> swapped; a second start while one is in flight is refused). With reduced motion or the speed Off: no glide, the layer is drawn in its final state at once. Nothing here is sent anywhere;
 * the request itself is unchanged (AciraBox startFromBox). */
import { createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { DotMatrix } from '../../components/DotMatrix';
import { motionScale } from '../../ui/splitMotion';
import { canStart, cutIn, nextHandoff, type HandoffPhase } from './handoffState';
import { systemReducedMotion } from '../../ui/sharedMotion';

/** The chat page's composer slot: width min(640px, page - 48px) (the column, = the New Tab's `--nt-col`), bottom 24px, and the height the panel's one-line composer measures in the page surface
 *  (apps/agent-panel/src/chat/composer.css: 1 + 10 + 22 + 4 + 28 + 8 + 1 = 74; measured in the real app, W-GLIDE). The box that glides in is the New Tab's 48px field (or its 77px composer) and ends exactly on
 *  that plate. */
export const COMPOSER = { column: 640, side: 24, bottom: 24, field: 48, chips: 26, height: 74 } as const;
/** Where the thread starts on the chat page (the first message's top, from the page area's top: the 24px + 32px header row of quiet controls, then the thread's 24px) and the air between the message and the
 *  live line of the same turn (16px: the turn's 10px gap and the run's 6px). Measured against the real panel, in the same page surface (apps/agent-panel/src/ui/page.css, thread.css). */
export const THREAD = { top: 80, gap: 16 } as const;
/** The timeline in ms at animation speed 1 (everything is multiplied by the person's speed): the whole glide 300, content fade 100, words -> message 0-120, live line by 120. One named block. */
export const HANDOFF = { glide: 300, contentFade: 100, textOutAt: 0, textOutFor: 120, messageIn: 120, liveAt: 30, liveIn: 90, giveUp: 9000, giveUpFailed: 60000 } as const;
/** When the last animation of the timeline ends, in ms at speed 1. */
export const HANDOFF_END = Math.max(HANDOFF.glide, HANDOFF.textOutAt + HANDOFF.textOutFor, HANDOFF.liveAt + HANDOFF.liveIn);
/** The composer lays its controls 3px nearer the plate's edges than the New Tab box does (plate padding 8 against the box's 11): the drawer and the send square travel that far during the glide. */
export const CONTROLS_SHIFT = 3;
const EASE_MOVE = 'cubic-bezier(.645, .045, .355, 1)', EASE_OUT = 'cubic-bezier(.16, 1, .3, 1)';

/** Where the composer sits in a page area of `width` x `height`; the glide lands exactly here. */
export function composerRect(width: number, height: number) {
  const w = Math.min(COMPOSER.column, Math.max(0, width - COMPOSER.side * 2));
  return { left: (width - w) / 2, top: height - COMPOSER.bottom - COMPOSER.height, width: w, height: COMPOSER.height };
}

export interface HandoffOptions {
  form: HTMLElement | null;
  page: HTMLElement | null;
  /** The person's words, as sent. */
  text: string;
  /** The words of the live line ("Thinking", translated). */
  thinking: string;
  /** The failure row: its words and its button's. */
  failed: { message: string; retry: string };
  /** "Try again": the caller puts the text back in the New Tab's box and leaves the chat page. */
  onRetry: () => void;
}
export interface Handoff {
  /** The layer: a child of the page pane, where it stays. */
  layer: HTMLElement;
  /** The chat is on screen (the agent view drew it): the layer is cut as soon as the glide has landed. */
  done(): void;
  /** The start failed: the live line becomes the error (the notice main gave, else the generic words), with "Try again". */
  fail(notice?: string): void;
}

let active: (Handoff & { cutNow(): void }) | null = null;
let phase: HandoffPhase = 'idle';
/** Where the hand-off is (tests, and the guard against a second one). */
export const handoffPhase = (): HandoffPhase => phase;
/** True while a hand-off is in flight: another Enter in the box is ignored (never a second request for the same first message). A hand-off whose layer is no longer on any page (the tab was closed or
 *  navigated away while it showed its error) is over: it never blocks the next Enter. */
export function handoffBusy(): boolean {
  if (active && !active.layer.isConnected) active.cutNow();
  return !canStart(phase);
}
/** The hand-off in flight, if any. */
export const activeHandoff = () => active;

function readyMark(name: string) { try { performance.mark(name); } catch { /* no performance timeline */ } }

/** Starts the hand-off of `form` inside `page` (the New Tab's .nt-page); null when nothing can be measured or one is already in flight. */
export function startHandoff(options: HandoffOptions): Handoff | null {
  const { form, page, text } = options;
  if (!form || !page || typeof form.animate !== 'function' || !canStart(phase)) return null;
  const pane = page.closest<HTMLElement>('.page-pane') ?? page;
  const area = pane.getBoundingClientRect(), box = form.getBoundingClientRect();
  if (area.width < 1 || area.height < 1 || box.width < 1) return null;
  const app = page.closest('.app');
  const reduced = app?.getAttribute('data-reduced-motion') === 'true' || systemReducedMotion();
  // The hand-off is one quick move whatever the speed setting: Off is no motion, Fast is faster, Premium is capped at 1 (main holds the agent view back for the same HANDOFF time: panel.cjs TIMELINE_MS).
  const scale = reduced ? 0 : Math.min(1, motionScale());
  const motion = scale > 0;
  const dir = getComputedStyle(page).direction === 'rtl' ? -1 : 1;
  const from = { left: box.left - area.left, top: box.top - area.top, width: box.width, height: box.height }, to = composerRect(area.width, area.height);
  const px = (r: typeof from) => ({ left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
  const doc = page.ownerDocument;
  phase = nextHandoff(phase, 'start');
  const layer = doc.createElement('div');
  // `nt-page`: the layer carries the page's own tokens and rules (the twin is styled as the New Tab's box); composer-box.css makes it transparent and puts it over the pane
  layer.className = 'nt-handoff nt-page';
  for (const name of ['data-style', 'data-art', 'data-glass']) { const value = page.getAttribute(name); if (value !== null) layer.setAttribute(name, value); }
  layer.setAttribute('aria-hidden', 'true');
  layer.setAttribute('inert', '');

  // 1. The New Tab's content, a still copy that fades (the page's own children fade away at once, instantly: the copy is the one on screen). Without the box: the twin is that.
  let content: HTMLElement | null = null;
  if (motion) {
    content = page.cloneNode(true) as HTMLElement;
    for (const node of [content, ...content.querySelectorAll<HTMLElement>('[id],[name],[placeholder]')]) { node.removeAttribute('id'); node.removeAttribute('name'); node.removeAttribute('placeholder'); }
    content.querySelectorAll('.nt-vapor').forEach(node => node.classList.remove('nt-vapor'));
    // The box keeps its place in the copy (hidden, not removed): the twin is the box, and everything under it must not jump up into its slot in the first frame (audit 99 D2).
    content.querySelectorAll<HTMLElement>('.acira-box').forEach(node => { node.style.visibility = 'hidden'; });
    content.querySelectorAll('.nt-handoff').forEach(node => node.remove());
    content.removeAttribute('data-gliding');
    content.classList.add('nt-handoff-content');
    layer.appendChild(content);
  }

  // 2. The twin: the box as it looks now, never interactive, never named (no ids, no placeholder: the real box stays the only one). It keeps its text through the first 120 ms.
  const twin = form.cloneNode(true) as HTMLElement;
  for (const node of [twin, ...twin.querySelectorAll<HTMLElement>('[id],[placeholder],[name]')]) { node.removeAttribute('id'); node.removeAttribute('placeholder'); node.removeAttribute('name'); }
  const typed = form.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea')?.value ?? text, copy = twin.querySelector<HTMLInputElement | HTMLTextAreaElement>('input, textarea'); // the Ask Acira composer's field is a textarea
  if (copy) copy.value = typed;
  twin.classList.remove('nt-vapor'); twin.classList.add('nt-glide');
  twin.setAttribute('aria-hidden', 'true'); twin.setAttribute('inert', '');
  Object.assign(twin.style, px(motion ? from : to));
  // The controls row and the send square stay: they are what the composer has too. The send square becomes Stop in place (no second square fading in over it).
  const drawer = twin.querySelector<HTMLElement>(':scope > .nt-cb-drawer'), submit = twin.querySelector<HTMLElement>(':scope > .nt-submit'), composer = twin.hasAttribute('data-composer');
  if (submit) { const glyph = doc.createElement('span'); glyph.className = 'nt-handoff-stopglyph'; submit.replaceChildren(glyph); submit.setAttribute('data-stop', ''); }
  const leaving = [...twin.children].filter(child => child !== drawer && child !== submit);
  layer.appendChild(twin);

  // 3. The thread: the person's words in the one fill at the column's right edge, then the live line under them.
  const column = Math.min(COMPOSER.column, Math.max(0, area.width - COMPOSER.side * 2)), left = (area.width - column) / 2;
  const thread = doc.createElement('div');
  thread.className = 'nt-handoff-thread';
  Object.assign(thread.style, { left: left + 'px', width: column + 'px', top: THREAD.top + 'px', gap: THREAD.gap + 'px' });
  const bubble = doc.createElement('div');
  bubble.className = 'nt-handoff-bubble';
  const words = doc.createElement('span'); words.className = 'nt-handoff-words'; words.textContent = text; bubble.appendChild(words);
  const live = doc.createElement('div');
  live.className = 'nt-handoff-live';
  // the panel's live line (ui/styles.css .ap-live) is a 20px row (13/20 words, 16px lights, 8px gap): the ghost is the same row, so the words do not move when the panel takes over
  live.style.minHeight = '20px';
  const lights = doc.createElement('span'); lights.className = 'nt-handoff-lights';
  const label = doc.createElement('span'); label.className = 'nt-handoff-live-text'; label.textContent = options.thinking;
  live.append(lights, label);
  thread.append(bubble, live);
  layer.appendChild(thread);
  let lightsRoot: Root | null = createRoot(lights);
  lightsRoot.render(createElement(DotMatrix, { preset: 'loader', size: 16, bare: true, reducedMotion: !motion }));

  const focused = form.contains(doc.activeElement) ? doc.activeElement as HTMLElement : null;
  focused?.blur();
  pane.appendChild(layer);
  page.setAttribute('data-gliding', '');
  const start = performance.now();
  readyMark('acira-handoff-enter');

  // Created ONCE. (Before W-GLIDE the layer was moved into the chat ground and every one of these was cancelled and made again.)
  const animations: Animation[] = [];
  const add = (node: Element, keyframes: Keyframe[], timing: KeyframeAnimationOptions) => { animations.push(node.animate(keyframes, { fill: 'both', ...timing })); };
  const shift = CONTROLS_SHIFT * dir;
  if (motion) {
    const s = scale;
    add(twin, [px(from), px(to)], { duration: HANDOFF.glide * s, easing: EASE_MOVE });
    add(twin, [{ boxShadow: getComputedStyle(twin).boxShadow }, { boxShadow: 'var(--nt-field-rim, none)' }], { duration: HANDOFF.textOutFor * s, delay: HANDOFF.textOutAt * s, easing: 'linear' });
    for (const child of leaving) add(child, [{ opacity: 1 }, { opacity: 0 }], { duration: HANDOFF.textOutFor * s, delay: HANDOFF.textOutAt * s, easing: 'linear' });
    if (drawer) add(drawer, [{ transform: 'none' }, { transform: `translateX(${-shift}px)` }], { duration: HANDOFF.glide * s, easing: EASE_MOVE });
    if (submit) add(submit, [{ transform: 'none' }, { transform: `translate(${shift}px, ${composer ? 0 : -1}px)` }], { duration: HANDOFF.glide * s, easing: EASE_MOVE });
    if (content) add(content, [{ opacity: 1 }, { opacity: 0 }], { duration: HANDOFF.contentFade * s, easing: 'cubic-bezier(.2, 0, 0, 1)' });
    add(bubble, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: HANDOFF.messageIn * s, delay: HANDOFF.textOutAt * s, easing: EASE_OUT });
    add(live, [{ opacity: 0 }, { opacity: 1 }], { duration: HANDOFF.liveIn * s, delay: HANDOFF.liveAt * s, easing: 'linear' });
  } else {
    // no motion: the layer is already in its final state (the twin sits on the composer's plate, its controls where the composer has them, the words gone)
    for (const child of leaving) (child as HTMLElement).style.display = 'none';
    twin.style.boxShadow = 'var(--nt-field-rim, none)';
    if (drawer) drawer.style.transform = `translateX(${-shift}px)`;
    if (submit) submit.style.transform = `translate(${shift}px, ${composer ? 0 : -1}px)`;
  }

  /** The layer is gone: its animations stop, its loader unmounts, the page's own hold is released. */
  const cut = () => {
    window.clearTimeout(give); window.clearTimeout(waiting);
    for (const animation of animations) animation.cancel();
    lightsRoot?.unmount(); lightsRoot = null;
    layer.remove(); page.removeAttribute('data-gliding');
    if (active === handoff) active = null;
    phase = nextHandoff(phase, 'reset');
  };
  let waiting = 0;
  let give = window.setTimeout(() => handoff.done(), HANDOFF.giveUp);
  const handoff: Handoff & { cutNow(): void } = {
    layer,
    cutNow: cut,
    done() {
      if (phase !== 'gliding' && phase !== 'failed') return;
      const wasFailed = phase === 'failed';
      phase = nextHandoff(phase, 'done');
      window.clearTimeout(give);
      readyMark('acira-handoff-chat-visible');
      // never in the middle of the glide: the twin lands first; then the layer is cut, in one frame (the agent view is drawn over the same pixels)
      const wait = wasFailed || !motion ? 0 : cutIn(performance.now() - start, HANDOFF.glide * scale);
      if (wait > 0) waiting = window.setTimeout(cut, wait); else cut();
    },
    fail(notice) {
      if (phase !== 'gliding') return;
      phase = nextHandoff(phase, 'fail');
      window.clearTimeout(give);
      give = window.setTimeout(cut, HANDOFF.giveUpFailed); // the error stays a minute; then the layer goes and the box is free again
      live.replaceChildren();
      live.classList.add('nt-handoff-failed');
      const message = doc.createElement('span'); message.className = 'nt-handoff-live-text'; message.textContent = (notice || '').replace(/\s*Press Enter to try again\.?$/i, '').trim() || options.failed.message;
      const retry = doc.createElement('button'); retry.type = 'button'; retry.className = 'nt-handoff-retry'; retry.textContent = options.failed.retry;
      retry.addEventListener('click', () => { cut(); options.onRetry(); });
      live.append(message, retry);
      layer.removeAttribute('inert');
      layer.removeAttribute('aria-hidden');
      layer.parentElement?.removeAttribute('aria-hidden'); // the ground is decorative, but its error row has a button
      live.setAttribute('role', 'alert');
      lightsRoot?.unmount(); lightsRoot = null;
      submit?.setAttribute('hidden', '');
    },
  };
  active = handoff;
  requestAnimationFrame(() => requestAnimationFrame(() => readyMark('acira-handoff-painted')));
  return handoff;
}
