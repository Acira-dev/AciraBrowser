// SPDX-License-Identifier: AGPL-3.0-only
/* How the agent's box moves (the founder's design of 21 Dec 2026): everything comes out of something and goes back into it.
 *   A menu opens as a window that grows out of the pressed button (S) to the whole box (F); the old content is cut away exactly where the window opens, so two texts never lie on each other; closing is the same way back.
 *   The thing itself travels: the mode's pill becomes the chosen row, the AI's logo flies to its big place.
 * One curve and one length for all of it. Everything is measured once, at the press; only transform, opacity and clip-path are animated; no loop and no listener stays. With reduced motion nothing here plays. */
import { systemReducedMotion } from '../../ui/sharedMotion';
export const EZ = 'cubic-bezier(.32, .72, 0, 1)';
export const DUR = 460;
export interface Rect { l: number; t: number; r: number; b: number; w: number; h: number }
export const rectOf = (n: Element): Rect => { const r = n.getBoundingClientRect(); return { l: r.left, t: r.top, r: r.right, b: r.bottom, w: r.width, h: r.height }; };

/** Whether anything moves: not in a DOM without paint (tests), not with reduced motion, not with the browser's speed Off. */
export function moves(): boolean {
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function' || /jsdom/i.test(navigator.userAgent)) return false;
  if (systemReducedMotion() || document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true') return false; // the system's preference stands aside for a pick (ui/sharedMotion.ts)
  return pace() > 0;
}
/** The browser's Fast counts; its slower Premium does not: the box answers the finger. */
export const pace = (): number => { const n = Number.parseFloat((document.getElementById('root') ?? document.documentElement).style.getPropertyValue('--motion-scale')); return Number.isFinite(n) && n >= 0 ? Math.min(1, n) : 1; };
const time = (): KeyframeAnimationOptions => ({ duration: DUR * pace(), easing: EZ });

/** One part (p) seen only through the window R. Measured from the part's foot, which stands still: a part that becomes higher during the movement (a line more in it) does not take the window's edge up with it. */
export const cut = (p: Rect, R: Rect, round: number): string => `inset(calc(100% - ${p.b - R.t}px) ${p.r - R.r}px ${p.b - R.b}px ${R.l - p.l}px round ${round}px)`;
/** The opposite: the part without that window. */
export function hole(p: Rect, R: Rect): string {
  const x = R.l - p.l, y = R.t - p.t, X = R.r - p.l, Y = R.b - p.t, at = [[-9, -9], [p.w + 9, -9], [p.w + 9, p.h + 9], [-9, p.h + 9], [-9, -9], [x, y], [X, y], [X, Y], [x, Y], [x, y]];
  return `polygon(evenodd, ${at.map(q => `${q[0]!.toFixed(1)}px ${q[1]!.toFixed(1)}px`).join(', ')})`;
}
export const boxOf = (n: Element | null | undefined): HTMLElement | null => n?.closest<HTMLElement>('.au-box') ?? null;
/** The box at the size it is going to (it stands on its foot), whatever its height does right now. */
export function wholeOf(box: HTMLElement): Rect { const r = rectOf(box), h = box.querySelector<HTMLElement>(':scope > .au-box__in')?.offsetHeight ?? r.h; return { ...r, t: r.b - h, h }; }

/** The key that was pressed last: what it brings comes out of it, also when the engine answers a moment later. */
let hit: { r: Rect; at: number } | null = null;
export const pressedAt = (n: Element): void => { hit = { r: rectOf(n), at: performance.now() }; };
const lastPress = (box: HTMLElement): Rect | null => { if (!hit || performance.now() - hit.at > 2500) return null; const b = rectOf(box), { r } = hit; return r.t >= b.t - 4 && r.b <= b.b + 4 ? r : null; };
/** The box as it stood before this change (Box.tsx keeps its height on it): a part that is drawn already cannot measure that any more. */
const stood = (box: HTMLElement): Rect => { const r = rectOf(box), h = Number(box.dataset.h) || r.h; return { ...r, t: r.b - h, h }; };
/** A plan, a question, an error: it comes into the box out of the key that was pressed, else out of the box as it was; its lines from the top down. */
export function comes(n: HTMLElement | null): void {
  const box = boxOf(n); if (!n || !box || !moves()) return;
  const S = lastPress(box) ?? stood(box); hit = null;
  // what is still leaving (the error, when Try again brings the plan at once) goes as this one opens over it: the box is not empty in between
  const gone = [...box.querySelectorAll<HTMLElement>(':scope > .au-gone')].map(copy => { const r = rectOf(copy); for (const a of copy.getAnimations()) { a.onfinish = a.oncancel = null; a.cancel(); } copy.style.clipPath = ''; return { copy, r }; });
  opened(box, { F: stood(box), gone }, S, [n], true);
  const mine = { box, S }; came = mine; queueMicrotask(() => { if (came === mine) came = null; });
}
/** What came into the box in this very change. */
let came: { box: HTMLElement; S: Rect } | null = null;
/** ... and goes: cut away where the next thing opens. Called as it is taken out of the page, so its copy is put back in the same frame. `stands`: what is under it stood there all the time (the box under an error stays whole): it
 *  is not opened again, the card goes back into the key that was pressed, or fades with the box that closes over it. */
export function leaves(n: HTMLElement | null, stays?: () => boolean, stands = false): void {
  const box = boxOf(n); if (!n || !box || !moves() || n.dataset.passed !== undefined) return;
  const was = before(box, [n]), S = lastPress(box); if (!stands) hit = null; // the plan that follows Try again still comes out of that key
  queueMicrotask(() => {
    if (!box.isConnected || stays?.() || n.dataset.passed !== undefined) return; // (passed: a message goes through it and has taken it away: makesWay)
    const main = [...(box.querySelector(':scope > .au-box__in')?.children ?? [])].filter((c): c is HTMLElement => c instanceof HTMLElement && c.getClientRects().length > 0 && c !== n);
    if (came?.box === box) { for (const g of was.gone) uncover(box, g, came.S, wholeOf(box)); return; }
    if (S && !stands) { opened(box, was, S, main); return; }
    if (S) { closed(box, was, S, []); return; }
    // no key of the card was pressed (Stop, Escape): its words go with the box. They were gone in 120 ms, and the box stood empty over the message line for as long again (film of 25 Dec 2026)
    for (const g of was.gone) {
      const under = g.r.b - Math.min(...main.map(c => rectOf(c).t)); if (under > 0 && under < g.r.h) g.copy.style.clipPath = `inset(0 0 ${under}px 0)`; // where the box's own row stands already the card is gone at once: no two texts are read through each other
      put(box, g.copy, g.r); goes(fades(g.copy), g.copy);
    }
  });
}

/** What is about to change: where the box stands, and a copy of everything that goes. Taken before the change. */
export interface Before { F: Rect; gone: Array<{ copy: HTMLElement; r: Rect; chosen?: { plate: Rect; icon: Rect; words: Rect } }>; logo?: Rect }
const chosenIn = (n: ParentNode): [HTMLElement, HTMLElement, HTMLElement] | null => { const q = (s: string) => n.querySelector<HTMLElement>(s), p = q('.au-slide__plate'), i = q('.au-item[aria-checked="true"] > .au-item__icon'), w = q('.au-item[aria-checked="true"] > .au-item__words'); return p && i && w ? [p, i, w] : null; };
export function before(box: HTMLElement, gone: Array<HTMLElement | null | undefined>): Before {
  for (const old of box.querySelectorAll(':scope > .au-gone, :scope > .au-seed')) old.remove(); // a press in the middle of a movement: what was still leaving is gone, what is there goes on from where it is
  const logo = box.querySelector('.au-ring__ai[aria-checked="true"] > .au-ring__mark, .ap-aibtn > .ap-brand');
  return { F: rectOf(box), logo: logo?.getClientRects().length ? rectOf(logo) : undefined, gone: gone.filter((n): n is HTMLElement => !!n && n.getClientRects().length > 0).map(n => {
    const copy = n.cloneNode(true) as HTMLElement, was = n.querySelectorAll('textarea'); copy.querySelectorAll('textarea').forEach((t, i) => { t.value = was[i]!.value; });
    const c = chosenIn(n);
    return { copy, r: rectOf(n), ...(c ? { chosen: { plate: rectOf(c[0]), icon: rectOf(c[1]), words: rectOf(c[2]) } } : {}) };
  }) };
}
/** What was there is cut away where the new window opens, and goes as it is cut: no half of an old word stands beside half of a new one. */
function uncover(box: HTMLElement, g: Before['gone'][number], S: Rect, whole: Rect): void {
  put(box, g.copy, g.r); goes(g.copy.animate([{ clipPath: hole(g.r, S) }, { clipPath: hole(g.r, whole) }], { ...time(), fill: 'forwards' }), g.copy);
  fades(g.copy);
}
/** The words of a card go with the box that closes: when they are gone it has 4 px of 134 to go, and it never stands empty. */
const fades = (n: Element): Animation => n.animate([{ opacity: 1 }, { opacity: 0, offset: .55 }, { opacity: 0 }], { duration: DUR * pace(), fill: 'forwards' });
/** How far into its time (0 to 1) a movement on EZ has gone the share `p` of its way. */
export function when(p: number): number {
  if (p <= 0) return 0; if (p >= 1) return 1;
  let a = 0, b = 1; for (let i = 0; i < 24; i++) { const s = (a + b) / 2, u = 1 - s; if (3 * u * u * s * .72 + 3 * u * s * s + s * s * s < p) a = s; else b = s; }
  return 3 * (1 - a) * (1 - a) * a * .32 + a * a * a;
}
/** A card that stands over the words as they are sent (an error), with its words as they are at that moment: the app may change them, or take the card out, before the message has started. */
export interface Over { n: HTMLElement; copy: HTMLElement; r: Rect; rows: Rect[] }
const ROWS = '.ac-title, .ac-line, .ac-detail, .ac-end';
export const cardsOver = (field: Element, which: string): Over[] => [...(boxOf(field)?.querySelectorAll<HTMLElement>(which) ?? [])].filter(n => !n.closest('.au-gone') && n.getClientRects().length > 0).map(n => ({ n, copy: n.cloneNode(true) as HTMLElement, r: rectOf(n), rows: [...n.querySelectorAll(ROWS)].map(rectOf) }));
/** The message takes off (chat/sendFly.ts) and rises through that card: every row of it is gone before the message's words get there, the lowest first, and nothing is read through them. Only opacity, begun in the same step as the message:
 *  a frame in which the page is late cannot bring the two together. `from`, `to`: the top of the message's words at the start and at the end of its way of `ms`. The card itself keeps its place unseen until the app takes it out; then the
 *  box closes as before. */
export function makesWay(cards: Over[], box: HTMLElement | null, which: string, from: number, to: number, ms: number): void {
  if (!box || !cards.length || !moves()) return;
  for (const old of box.querySelectorAll(`:scope > .au-gone:is(${which})`)) old.remove(); // it was taken out a moment ago and has begun to leave the other way
  const live = [...box.querySelectorAll<HTMLElement>(which)]; for (const n of new Set([...live, ...cards.map(c => c.n)])) { n.dataset.passed = ''; n.style.visibility = 'hidden'; }
  for (const { copy, r, rows } of cards) {
    const reach = (R: Rect) => Math.max(1, Math.min(.3, when((from - R.b) / (from - to || 1))) * ms) /* a row the message never gets to goes with the others */, parts = [...copy.querySelectorAll<HTMLElement>(ROWS)], all = parts.length ? parts.map((p, i) => ({ p, end: reach(rows[i]!) })) : [{ p: copy, end: reach(r) }];
    put(box, copy, r); for (const { p, end } of all) p.animate([{ opacity: 1 }, { opacity: 0 }], { duration: end, fill: 'forwards' });
    goes(copy.animate([{ opacity: 1 }, { opacity: 1 }], { duration: Math.max(...all.map(a => a.end)) }), copy);
  }
  setTimeout(() => { for (const n of live) if (n.isConnected) { delete n.dataset.passed; n.style.visibility = ''; } }, ms + 80); // still there: the app kept it, so it is seen again
}
/** The copy of what goes, put back where it stood, over nothing and under nothing that can be pressed or read out. */
function put(box: HTMLElement, copy: HTMLElement, r: Rect): void {
  const b = rectOf(box);
  copy.classList.add('au-gone'); copy.setAttribute('aria-hidden', 'true'); copy.inert = true; copy.removeAttribute('data-sheet'); if (copy.style) copy.style.overflow = 'visible';
  // the picture of a question is no question: whoever looks for one that waits (approvals/focus.ts gives the caret back to the message only when none does; Esc closes what is open) must not find this
  // The marks of a card that asks go too (app/keyboard.ts ASKING_CARD: Esc would leave that card and not arm Stop). Every other data-testid stays: the panel's style hides parts of a question by theirs, and those would come into sight.
  for (const el of [copy, ...copy.querySelectorAll('[id], [role], [aria-haspopup], [aria-live], [data-changing], [data-testid="confirm-actions"]')]) for (const a of ['id', 'data-approval-id', 'data-changing', 'aria-haspopup', 'aria-live', ...(/dialog|alert|status/.test(el.getAttribute('role') ?? '') ? ['role'] : []), ...(el.getAttribute('data-testid') === 'confirm-actions' ? ['data-testid'] : [])]) el.removeAttribute(a);
  Object.assign(copy.style, { position: 'absolute', left: `${r.l - b.l}px`, bottom: `${b.b - r.b}px`, width: `${r.w}px`, height: `${r.h}px`, maxHeight: 'none' });
  box.append(copy);
}
const goes = (a: Animation, n: Element) => { a.onfinish = () => n.remove(); a.oncancel = () => n.remove(); };

/** The window that starts in the button and grows into the box (or the way back). It has the box's own tone, so only the light on its edge is seen: never a second, lighter card lying in the box. Its edge is the box's own light,
 *  where the window ends. `over`: it lies on top of the words it passes and is solid until they are covered, so nothing is read through it. */
function seed(box: HTMLElement, S: Rect, F: Rect, back = false, over = false): void {
  const b = rectOf(box), n = document.createElement('div'), w = document.createElement('i'); n.className = 'au-seed'; n.setAttribute('aria-hidden', 'true'); if (over) n.dataset.over = ''; w.className = 'au-seed__w'; n.append(w);
  Object.assign(n.style, { left: `${F.l - b.l}px`, top: `${F.t - b.t}px`, width: `${F.w}px`, height: `${F.h}px` }); box.prepend(n);
  const a: Keyframe[] = [{ clipPath: cut(F, S, 12) }, { clipPath: cut(F, F, 24) }], o: Keyframe[] = [{ opacity: 1 }, { opacity: 1, offset: .5 }, { opacity: 0 }];
  w.animate(back ? a.reverse() : a, { ...time(), fill: 'forwards' });
  goes(n.animate(back ? o.reverse() : o, { duration: DUR * pace(), easing: 'ease-out' }), n);
}
/** A sheet that opens ABOVE the words being typed comes up over them: for the time of the movement it is the upper layer, with its window right under it. */
function lift(sheet: HTMLElement): Rect {
  const r = rectOf(sheet); sheet.style.zIndex = '2'; sheet.style.position = 'relative'; setTimeout(() => { sheet.style.zIndex = ''; sheet.style.position = ''; }, DUR * pace()); return r;
}
/** The pieces of a part that come one after the other: its rows. */
const rowsOf = (n: Element): Element[] => (n.matches('.au-sheet, .au-slide, .au-ai, .au-ai__view, .au-ai__body, .ap-modes, .au-plan, .au-plan__view, .au-rules') ? [...n.children].filter(c => !c.matches('.au-slide__plate, [hidden]')).flatMap(rowsOf) : [n]);
/** Parts opened as one window out of S; the rows nearest to the button come first. */
function open(parts: HTMLElement[], S: Rect, F: Rect, late: number, gap: number, but?: Element | null, down = false): void {
  const cy = S.t + S.h / 2, k = pace();
  for (const p of parts) p.animate([{ clipPath: cut(rectOf(p), S, 12) }, { clipPath: cut(rectOf(p), F, 24) }], time());
  parts.flatMap(p => rowsOf(p).map(row => ({ row, own: row !== p, mid: (r => r.t + r.h / 2)(rectOf(row)) }))).sort((a, b) => (down ? a.mid - b.mid : Math.abs(a.mid - cy) - Math.abs(b.mid - cy))).forEach(({ row, own, mid }, i) => {
    if (row === but) return;
    row.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 * k, delay: (late + 30 + Math.min(i * gap, 150)) * k, easing: 'ease-out', fill: 'backwards' });
    if (own) row.animate([{ translate: `0 ${down ? 12 : Math.max(-26, Math.min(26, (cy - mid) * .16))}px` }, { translate: 'none' }], { ...time(), delay: late * k, fill: 'backwards' });
  });
}
/** The mode's pill and the chosen row are one thing: plate, sign and words go from one to the other. */
function pill(chip: HTMLElement, [plate, icon, words]: [HTMLElement, HTMLElement, HTMLElement], at: { plate: Rect; icon: Rect; words: Rect }, back: boolean): void {
  const c = rectOf(chip), ci = rectOf(chip.querySelector('svg') ?? chip), cw = rectOf(chip.querySelector('.au-tb__word') ?? chip), e = getComputedStyle(plate).transform, here = e === 'none' ? '' : e;
  const run = (n: HTMLElement | null, a: Keyframe[], o: KeyframeAnimationOptions = time()) => n?.animate(back ? a.reverse() : a, { ...o, fill: back ? 'forwards' : 'none' });
  plate.style.transition = 'none';
  // there is one pill: the button is empty while its pill travels, and the pill is solid and on top, so the words it crosses are not read through it
  chip.animate(back ? [{ opacity: 0 }, { opacity: 0, offset: .8 }, { opacity: 1 }] : [{ opacity: 0 }, { opacity: 0, offset: .86 }, { opacity: 1 }], { duration: DUR * pace() });
  const sheet = plate.closest<HTMLElement>('.au-gone, [data-sheet]') ?? plate.parentElement!; sheet.style.zIndex = '2'; if (getComputedStyle(sheet).position === 'static') sheet.style.position = 'relative';
  plate.dataset.solid = '';
  run(plate, [{ transform: `translate(${c.l - at.plate.l}px, ${c.t - at.plate.t}px) ${here} scale(${c.w / at.plate.w}, ${c.h / at.plate.h})`, transformOrigin: '0 0' }, { transform: here || 'none', transformOrigin: '0 0' }]);
  run(icon, [{ translate: `${ci.l - at.icon.l}px ${ci.t - at.icon.t}px` }, { translate: 'none' }]);
  // the words start on the same reading edge as the pill's
  const rtl = getComputedStyle(words).direction === 'rtl';
  run(words, [{ translate: `${rtl ? cw.r - at.words.r : cw.l - at.words.l}px ${cw.t - at.words.t}px` }, { translate: 'none' }]);
  const note = words.querySelector<HTMLElement>('.au-item__note');
  if (back) run(note, [{ opacity: 0 }, { opacity: 1 }], { duration: 120 * pace() }); else run(note, [{ opacity: 0 }, { opacity: 0, offset: .35 }, { opacity: 1 }]);
  if (!back) { requestAnimationFrame(() => { plate.style.transition = ''; }); setTimeout(() => { sheet.style.zIndex = ''; sheet.style.position = ''; delete plate.dataset.solid; }, DUR * pace()); }
}
/** A small sign flies on top of everything, from S to its new place; the real one is shown when it has arrived. `rests`: the part of the time the way takes; for the rest of it the sign stays on its place, because what
 *  uncovers the real one there is still closing (the box that comes back, `closed`). A press before it is over ends the one that was flying: never two. */
export function flight(to: HTMLElement | SVGElement | null | undefined, S: Rect | undefined, rests = 1): void {
  const host = to?.closest('.ap-app') ?? document.body; if (!to || !S) return;
  const r = rectOf(to); if (!r.w || !S.w) return;
  for (const old of host.querySelectorAll(':scope > [data-flies]')) for (const x of old.getAnimations?.() ?? []) x.cancel();
  const g = to.cloneNode(true) as HTMLElement; g.setAttribute('data-flies', '');
  Object.assign(g.style, { position: 'fixed', left: `${r.l}px`, top: `${r.t}px`, width: `${r.w}px`, height: `${r.h}px`, margin: 0, zIndex: 8, pointerEvents: 'none', color: getComputedStyle(to).color });
  g.setAttribute('aria-hidden', 'true'); host.append(g); to.style.visibility = 'hidden';
  const end = () => { to.style.visibility = ''; g.remove(); }, a = g.animate([{ transform: `translate(${S.l + S.w / 2 - r.l - r.w / 2}px, ${S.t + S.h / 2 - r.t - r.h / 2}px) scale(${S.w / r.w})`, easing: EZ }, { transform: 'none', offset: rests }, ...(rests < 1 ? [{ transform: 'none' }] : [])], { duration: DUR * pace() / rests });
  a.onfinish = end; a.oncancel = end;
}
const LOGO = '.au-ring__ai[aria-checked="true"] > .au-ring__mark', SMALL = '.ap-aibtn > .ap-brand';

/** After the change: what is new comes out of `from`; what went is cut away where the window opens. */
export function opened(box: HTMLElement, was: Before, from: HTMLElement | Rect | null | undefined, fresh: Array<HTMLElement | null | undefined>, down = false): void {
  if (!moves()) return;
  const whole = wholeOf(box), S = from instanceof Element ? rectOf(from) : from ?? was.F, parts = fresh.filter((n): n is HTMLElement => !!n);
  // for the time of the movement a list that fits is no scroller: what flies in from the button would be cut at its edge
  for (const p of parts) if (p.scrollHeight <= p.clientHeight + 1) { p.style.overflow = 'visible'; setTimeout(() => { p.style.overflow = ''; }, DUR * pace() + 40); }
  for (const g of was.gone) uncover(box, g, S, whole);
  const chip = from instanceof HTMLElement && from.matches('.ap-mode') ? from : null, row = chip ? parts.map(chosenIn).find(Boolean) : null;
  const above = !chip && !was.gone.length && parts.length === 1 && from instanceof HTMLElement && rectOf(parts[0]!).b <= S.t, F = above ? { ...whole, b: lift(parts[0]!).b } : whole;
  if (chip && row) pill(chip, row, { plate: rectOf(row[0]), icon: rectOf(row[1]), words: rectOf(row[2]) }, false); else seed(box, S, F, false, above);
  open(parts, S, F, row ? 95 : 0, row ? 48 : 22, row?.[1].closest('.au-item'), down);
  const big = parts.map(p => p.querySelector<SVGElement>(LOGO)).find(Boolean); if (big) { flight(big, was.logo); landed(big); }
}
/** The name of an AI comes when its sign has landed: the sign never flies across it. */
function landed(logo: Element): void {
  logo.parentElement?.querySelector('.au-ring__name')?.animate([{ opacity: 0 }, { opacity: 1 }], { delay: DUR * pace(), duration: 160 * pace(), easing: 'ease-out', fill: 'backwards' });
}
/** The hole through which the box's own row comes back is on the button when the movement ends (this part of its time) and closes after it. */
const CLOSES = .78;
/** After the change: what was open goes back into `into`, and what it had taken the place of comes back around it. */
export function closed(box: HTMLElement, was: Before, into: HTMLElement | Rect | null | undefined, fresh: Array<HTMLElement | null | undefined>): void {
  if (!moves()) return;
  const S = into instanceof Element ? rectOf(into) : into ?? null, chip = into instanceof HTMLElement && into.matches('.ap-mode') ? into : null, t = time(), small = box.querySelector<SVGElement>(SMALL), flies = was.gone.some(g => g.copy.querySelector(LOGO)) && !!small?.getClientRects().length;
  for (const g of was.gone) {
    put(box, g.copy, g.r);
    if (!S) { goes(g.copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 120 * pace(), easing: 'ease-out', fill: 'forwards' }), g.copy); continue; }
    g.copy.animate([{ clipPath: cut(g.r, was.F, 24) }, { clipPath: cut(g.r, S, 12) }], { ...t, fill: 'forwards' });
    goes(g.copy.animate([{ opacity: 1 }, { opacity: 1, offset: chip ? .8 : .08 }, { opacity: 0, offset: chip ? .96 : .42 }, { opacity: 0 }], { duration: DUR * pace(), fill: 'forwards' }), g.copy);
    const row = chip && g.chosen ? chosenIn(g.copy) : null; if (chip && row && g.chosen) {
      pill(chip, row, g.chosen, true); const mine = row[2].closest<HTMLElement>('.au-item'); row[0].style.zIndex = '1'; if (mine) mine.style.zIndex = '2'; // the pill is on top of the rows it passes, and they are gone at once
      for (const other of rowsOf(g.copy)) if (other !== mine) other.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 70 * pace(), fill: 'forwards' });
    }
    if (flies) { const big = g.copy.querySelector<SVGElement>(LOGO); if (big) big.style.visibility = 'hidden'; }
  }
  if (S && !chip && fresh.some(Boolean)) seed(box, S, was.F, true); // where the words stood all the time nothing passes over them
  if (flies) flight(small, was.logo, CLOSES); // it lands when the glass does and stays until the hole over its button has closed
  for (const n of fresh) { if (!n) continue; const p = rectOf(n);
    if (S) n.animate([{ clipPath: hole(p, was.F), easing: EZ }, { clipPath: hole(p, S), offset: CLOSES, easing: 'ease-out' }, { clipPath: hole(p, { ...S, t: S.t + S.h / 2, b: S.t + S.h / 2 }) }], { duration: DUR * pace() / CLOSES });
    else n.animate([{ opacity: 0 }, { opacity: 0, offset: .25 }, { opacity: 1 }], { duration: 320 * pace(), easing: 'ease-out' }); }
}
