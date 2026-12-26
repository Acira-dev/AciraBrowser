import { cut, DUR, EZ, flight, hole, moves, pace, rectOf, type Rect } from '../../agent-ui/motion';

/* A box of a page turns into a question and back (the founder's motion rules of 21 Dec 2026: everything comes out of something and goes back into it). It is features/agent-ui/motion.ts's window, for a box that also changes its place:
 *   the glass goes from where it is to where it will be; the new words are seen only through a window that opens out of the pressed button, the old ones are cut away exactly there; the big line stands on the box: it sinks behind it and the
 *   next one comes up from behind it; a face and a provider's sign (data-f) travel. Going back, the glass shrinks into the box or row it came out of, its words go first and what stood there comes back whole.
 * Measured once at the change; transform, opacity, clip-path and the glass's own box only; no loop, no listener that stays. With reduced motion nothing here plays. */

interface Was { box: Rect; words: HTMLElement; head: { node: HTMLElement; rect: Rect } | null; art: Rect | null; things: Map<string, Rect> }
const time = (more: KeyframeAnimationOptions = {}): KeyframeAnimationOptions => ({ duration: DUR * pace(), easing: EZ, ...more });
const q = <T extends HTMLElement>(root: ParentNode, selector: string) => root.querySelector<T>(selector);
const quiet = (node: HTMLElement): HTMLElement => { node.setAttribute('aria-hidden', 'true'); node.inert = true; for (const el of [node, ...node.querySelectorAll('[id]')]) el.removeAttribute('id'); for (const el of node.querySelectorAll('input')) if (el.type === 'password') el.value = ''; return node; };
const things = (root: ParentNode) => new Map([...root.querySelectorAll<HTMLElement>('[data-f]')].filter(n => n.getClientRects().length).map(n => [n.dataset.f!, rectOf(n)] as const));
const at = (a: Rect, b: Rect) => `translate(${a.l - b.l}px, ${a.t - b.t}px)`;
const middle = (r: Rect): Rect => ({ l: r.l + r.w / 2, t: r.t + r.h / 2, r: r.l + r.w / 2, b: r.t + r.h / 2, w: 0, h: 0 });
/** The window ends a little outside the box, so nothing old is left at its edge. */
const past = (r: Rect): Rect => ({ l: r.l - 46, t: r.t - 46, r: r.r + 46, b: r.b + 46, w: r.w + 92, h: r.h + 92 });
const within = (a: Rect, b: Rect) => a.l >= b.l - 2 && a.r <= b.r + 2 && a.t >= b.t - 2 && a.b <= b.b + 2;
const mouth = (button: Rect | null, box: Rect): Rect => (button && within(button, box) ? button : middle(box));

/** What stands in a question now. A password that is being typed is never copied. */
export function remember(stage: HTMLElement): Was | null {
  const box = q(stage, '.sx-q'), words = q(stage, '.sx-q__in'); if (!box || !words) return null;
  const glass = q(box, '.sx-q__glass') ?? box, head = q(stage, '.sx-q__head > *'), art = q(stage, '.sx-q__art');
  return { box: rectOf(glass), words: quiet(words.cloneNode(true) as HTMLElement), head: head && { node: quiet(head.cloneNode(true) as HTMLElement), rect: rectOf(head) }, art: art && rectOf(art), things: things(stage) };
}

/** The question that has just gone, for the one that takes its place in the same moment. */
let gone: (Was & { button: Rect | null }) | null = null;
/** Where the open question came out of: the box or row that was pressed, and the button in it. */
let home: { place: HTMLElement; button: HTMLElement | null } | null = null;

const page = () => document.querySelector<HTMLElement>('.browser-settings');
/** The page steps back while a question is open; what turned into it is not there twice. */
function ask(open: boolean) { const root = page(); if (!root) return; root.toggleAttribute('data-asking', open); if (home?.place) home.place.toggleAttribute('data-turned', open); }

function play(stage: HTMLElement, was: Was, button: Rect | null, first = false) {
  const box = q(stage, '.sx-q')!, words = q(stage, '.sx-q__in')!, glass = q(box, '.sx-q__glass')!;
  for (const old of box.querySelectorAll(':scope > .sx-q__frame')) old.remove();
  for (const a of [...glass.getAnimations(), ...words.getAnimations()]) a.cancel(); // a press in the middle goes on from where the glass was seen (`was`)
  const F0 = was.box, F1 = rectOf(box), S = mouth(button, F0), k = pace();
  glass.animate([{ inset: `${F0.t - F1.t}px ${F1.r - F0.r}px ${F1.b - F0.b}px ${F0.l - F1.l}px` }, { inset: '0px 0px 0px 0px' }], time());
  // the new words, through the window
  const start: Rect = { ...F1, l: F0.l, t: F0.t, r: F0.l + F1.w, b: F0.t + F1.h };
  words.animate([{ transform: at(F0, F1), clipPath: cut(start, S, 15) }, { transform: 'none', clipPath: cut(F1, past(F1), 26) }], time());
  const cy = S.t + S.h / 2 - F0.t;
  [...words.querySelectorAll<HTMLElement>('[data-row]')].map(row => ({ row, far: Math.abs(row.offsetTop - cy) })).sort((a, b) => a.far - b.far).forEach(({ row }, i) =>
    row.animate([{ opacity: 0, translate: '0 6px' }, { opacity: 1, translate: '0 0' }], { duration: 260 * k, delay: (40 + Math.min(i * 22, 176)) * k, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' }));
  // the old ones, cut away exactly there
  // the old words are never seen outside the glass, however much bigger they were: they go inside a frame that is the glass's own place at every moment
  // a card the question grows out of (its face, Edit, Sign in) is not carried at all: only its glass travels, so it never rides inside the opening question (review M05)
  if (!first) {
    const frame = document.createElement('div'), old = was.words; frame.className = 'sx-q__frame'; frame.setAttribute('aria-hidden', 'true'); old.classList.add('sx-q__gone'); Object.assign(old.style, { width: `${F0.w}px`, height: `${F0.h}px` }); frame.append(old); box.append(frame);
    frame.animate([{ inset: `${F0.t - F1.t}px ${F1.r - F0.r}px ${F1.b - F0.b}px ${F0.l - F1.l}px` }, { inset: '0px 0px 0px 0px' }], time());
    const going = old.animate([{ clipPath: hole(F0, S) }, { clipPath: hole(F1, past(F1)) }], time({ fill: 'forwards' }));
    old.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 170 * k, easing: 'ease-out', fill: 'forwards' }); // and they are gone before the edge of the window can be read
    going.onfinish = going.oncancel = () => frame.remove();
  }
  // the big line stands on the box
  const shelf = q(stage, '.sx-q__head'), line = shelf?.firstElementChild as HTMLElement | null, dy = F0.t - F1.t, art = q(stage, '.sx-q__art');
  if (shelf && line) {
    const same = was.head?.node.textContent === line.textContent;
    shelf.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], time());
    if (!same) line.animate([{ transform: `translateY(${line.offsetHeight + 24}px)` }, { transform: 'none' }], { duration: (DUR - 150) * k, delay: 150 * k, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' });
    if (!same && was.head) { const leaving = was.head.node; leaving.classList.add('sx-q__sink'); leaving.style.width = `${was.head.rect.w}px`; shelf.append(leaving); const a = leaving.animate([{ transform: 'none' }, { transform: `translateY(${was.head.rect.h + 24}px)` }], { duration: 190 * k, easing: 'cubic-bezier(.5, 0, .9, .5)', fill: 'forwards' }); a.onfinish = a.oncancel = () => leaving.remove(); }
  }
  if (art) art.animate(was.art ? [{ transform: at(was.art, rectOf(art)) }, { transform: 'none' }] : [{ transform: `translateY(${dy + 40}px)`, opacity: 0 }, { transform: 'none', opacity: 1 }], time(was.art ? {} : { fill: 'backwards' }));
  // the thing itself travels
  for (const el of words.querySelectorAll<HTMLElement>('[data-f]')) { const from = was.things.get(el.dataset.f!) ?? (el.dataset.seed !== undefined && button ? middleOf(button, 36) : undefined); if (from) flight(el, from); }
}
const middleOf = (r: Rect, size: number): Rect => { const m = middle(r); return { l: m.l - size / 2, t: m.t - size / 2, r: m.l + size / 2, b: m.t + size / 2, w: size, h: size }; };

/** The question stands over the page's own column, not over the window. */
export function stand(stage: HTMLElement): void {
  const main = document.querySelector<HTMLElement>('.browser-settings .bs-main'); if (!main || !main.getClientRects().length) return;
  const r = main.getBoundingClientRect(); stage.style.setProperty('--sx-left', `${Math.round(r.left)}px`); stage.style.setProperty('--sx-right', `${Math.round(window.innerWidth - r.right)}px`); stage.style.setProperty('--sx-top', `${Math.round(r.top)}px`);
}
/** A question has been put on the page. */
export function arrive(stage: HTMLElement): void {
  stage.parentElement?.toggleAttribute('data-glass', !!page()?.hasAttribute('data-glass')); stand(stage);
  const before = gone, active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null; gone = null;
  if (before) { ask(true); if (moves()) play(stage, before, before.button); return; }
  const place = active?.closest<HTMLElement>('.browser-settings .sx-hero') ?? active?.closest<HTMLElement>('.browser-settings :is(.st-row, summary)') ?? document.querySelector<HTMLElement>('.browser-settings .sx-hero');
  home = place ? { place, button: active && place.contains(active) ? active : null } : null;
  if (place && moves() && place.getClientRects().length) {
    const words = quiet(place.cloneNode(true) as HTMLElement); words.removeAttribute('data-setting'); words.classList.add('sx-bare');
    const was: Was = { box: rectOf(place), words, head: null, art: null, things: things(place) }, button = home?.button ? rectOf(home.button) : null;
    ask(true); play(stage, was, button, true);
  } else ask(true);
}
/** The same question goes on to its next step: `was` was taken before the change. */
export function step(stage: HTMLElement, was: Was | null, button: Rect | null): void { if (was && moves()) play(stage, was, button); }

/** A question goes. Another may take its place in the same moment; if none does, it goes back into what it came out of. */
export function leave(stage: HTMLElement): void {
  const was = remember(stage); if (!was) { ask(false); return; }
  const active = document.activeElement instanceof HTMLElement && stage.contains(document.activeElement) ? rectOf(document.activeElement) : null, mine = { ...was, button: active };
  gone = mine;
  queueMicrotask(() => { if (gone !== mine) return; gone = null; const from = home; ask(false); home = null; if (from) back(was, from); });
}
function back(was: Was, from: { place: HTMLElement; button: HTMLElement | null }): void {
  // React may have drawn the page anew: what the question came out of is found again by its own name
  const name = from.place.getAttribute('data-setting'), place = from.place.isConnected ? from.place : from.place.matches('[data-hero]') ? document.querySelector<HTMLElement>('.browser-settings .sx-hero') : name ? document.querySelector<HTMLElement>(`.browser-settings [data-setting="${CSS.escape(name)}"]`) : null;
  const host = document.querySelector<HTMLElement>('.app'), button = from.button?.isConnected ? from.button : place && from.button?.dataset.setting ? place.querySelector<HTMLElement>(`[data-setting="${CSS.escape(from.button.dataset.setting)}"]`) : place?.matches('button') ? place : null;
  // the keyboard goes back to what was pressed, unless something else has taken it
  const focus = () => { if (!document.activeElement || document.activeElement === document.body) (button ?? place?.querySelector<HTMLElement>('button:not(:disabled)'))?.focus({ preventScroll: true }); };
  if (!place || !host || !moves() || !place.getClientRects().length) { focus(); return; }
  const F0 = was.box, F1 = rectOf(place), row = !place.matches('.sx-hero'), layer = document.createElement('div'), t = time({ fill: 'both' });
  layer.className = 'au sx sx-return'; layer.setAttribute('aria-hidden', 'true'); if (page()?.hasAttribute('data-glass')) layer.setAttribute('data-glass', '');
  const glass = document.createElement('div'); glass.className = `sx-q__glass${row ? ' sx-q__glass--row' : ''}`; layer.append(glass);
  const frame = document.createElement('div'); frame.className = 'sx-q__frame'; layer.append(frame);
  const now = quiet(place.cloneNode(true) as HTMLElement); now.classList.add('sx-bare'); now.removeAttribute('data-turned');
  for (const [node, r] of [[now, F1], [was.words, F0]] as const) { node.classList.add('sx-q__gone'); Object.assign(node.style, { width: `${r.w}px`, height: `${r.h}px`, margin: '0', visibility: 'visible' }); frame.append(node); }
  if (row) now.remove(); else place.setAttribute('data-turned', ''); // a row's own look belongs to its page: the row itself comes back, not a copy
  host.append(layer);
  const px = (r: Rect) => ({ left: `${r.l}px`, top: `${r.t}px`, width: `${r.w}px`, height: `${r.h}px` });
  glass.animate([px(F0), px(F1)], t); frame.animate([px(F0), px(F1)], t);
  // what stood here before comes back whole, as the question's words go: a window cut in it would leave a hole in the key it closes on
  (row ? place : now).animate([{ opacity: 0 }, { opacity: 1 }], { duration: 200 * pace(), delay: 80 * pace(), easing: 'ease-out', fill: 'both' });
  const last = was.words.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 140 * pace(), easing: 'ease-out', fill: 'both' });
  const end = () => { layer.remove(); place.removeAttribute('data-turned'); focus(); };
  last.finished.catch(() => {}); setTimeout(end, DUR * pace() + 30);
}
