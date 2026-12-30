// SPDX-License-Identifier: AGPL-3.0-only
// The two menus of the top line, your chats and this chat (MOTION rule 6): they open under their own button; the glass itself grows from the button's size to the menu's, its rows come down one after the other, and it goes back
// into the button the same way. The menu keeps its place from its stylesheet; its content (`.au-top__in`) keeps its full size while the glass around it grows, so no line of it is ever laid out again.
import { DUR, EZ, moves, pace, rectOf, type Rect } from '@browser/features/agent-ui/motion'

const at = (r: Rect, round: number, opacity: number): Keyframe => ({ left: `${r.l}px`, top: `${r.t}px`, width: `${r.w}px`, height: `${r.h}px`, borderRadius: `${round}px`, opacity })
const FIXED: Partial<CSSStyleDeclaration> = { position: 'fixed', right: 'auto', bottom: 'auto', margin: '0', maxHeight: 'none', maxWidth: 'none', minWidth: '0', minHeight: '0' }
/** What gives a menu its own style back and ends the movement that is under way (once), and where a menu stood when that happened before its time: the next movement goes on from there. */
const under = new WeakMap<HTMLElement, () => void>(), stood = new WeakMap<HTMLElement, { r: Rect; round: number; opacity: number }>()
/** A press in the middle of a movement (a second press, Escape, a press beside it). FIRST where the menu is now, THEN its own style back; only after that is anything read or set. A movement that began
 *  while another was under way took that one's working style for the menu's own and gave it back for ever: the "..." and the account menu, which stay in the page, were an empty bar from then on (A2-01). */
export function halt(menu: HTMLElement | null): void {
  const back = menu && under.get(menu); if (!menu || !back) return
  const look = getComputedStyle(menu)
  stood.set(menu, { r: rectOf(menu), round: parseFloat(look.borderTopLeftRadius) || 24, opacity: Number(look.opacity) })
  back()
}
/** One menu pressed while another one is open: the open one does not go back into its button first (two plates lay over each other for a quarter of a second, A2-09). It goes out where it stands, in this time, and the new
 *  one starts when it is out. Which of the two hears of the press first depends on the menu and the pointer, so either way round is meant. */
export const AWAY_MS = 120
/** The menus that are leaving now; and the one that has just begun to open, with its animations. */
const leaving = new Set<HTMLElement>()
let coming: { menu: HTMLElement; at: number; all: Animation[] } | null = null
const seen = (menu: HTMLElement): boolean => Number(getComputedStyle(menu).opacity) > .02
function goesOut(menu: HTMLElement): void {
  const a = menu.animate([{ opacity: Number(getComputedStyle(menu).opacity) }, { opacity: 0 }], { duration: AWAY_MS * pace(), easing: 'ease-out', fill: 'forwards' })
  a.onfinish = () => { menu.setAttribute('data-gone', ''); under.get(menu)?.() }
}
function waits(next: NonNullable<typeof coming>): void {
  const ms = AWAY_MS * pace()
  for (const a of next.all) a.currentTime = -ms
  next.menu.animate([{ opacity: 0 }, { opacity: 0 }], { duration: ms })
}
/** For the time of the movement the menu is a plain box at the given places; afterwards it is the stylesheet's again. */
function run(menu: HTMLElement, full: Rect, frames: Keyframe[], ms: number, end?: () => void, done?: () => void): Animation {
  const inner = menu.querySelector<HTMLElement>(':scope > .au-top__in'), had = menu.getAttribute('style'), kept = inner?.getAttribute('style') ?? null
  for (const a of [...(menu.getAnimations?.() ?? []), ...(inner?.getAnimations?.() ?? [])]) a.cancel()
  Object.assign(menu.style, FIXED)
  const rtl = getComputedStyle(menu).direction === 'rtl', look = getComputedStyle(menu), pad = parseFloat(look.paddingLeft) + parseFloat(look.paddingRight), padV = parseFloat(look.paddingTop) + parseFloat(look.paddingBottom)
  if (inner) Object.assign(inner.style, { position: 'absolute', top: look.paddingTop, [rtl ? 'left' : 'right']: look.paddingRight, width: `${full.w - pad}px`, height: `${full.h - padV}px` })
  const put = (n: HTMLElement | null, v: string | null) => { if (!n) return; if (v === null) n.removeAttribute('style'); else n.setAttribute('style', v) }
  const a = menu.animate(frames, { duration: ms, easing: EZ, fill: 'both' })
  const back = () => {
    if (under.get(menu) !== back) return
    under.delete(menu); leaving.delete(menu); if (coming?.menu === menu) coming = null
    // the cut under another menu (ui/holeUnder.ts: a row's "…" over the Chats list) is that helper's, as it is NOW: the list that turned into the delete question took a cut from before the
    // turn for its own style and stood with an empty hole in the menu's shape from then on (the founder, 26 Dec)
    const cut = menu.style.getPropertyValue('clip-path')
    put(menu, had); put(inner, kept)
    if (cut) menu.style.setProperty('clip-path', cut); else if (menu.style.getPropertyValue('clip-path')) menu.style.removeProperty('clip-path')
    for (const x of new Set([a, ...(menu.getAnimations?.() ?? [])])) x.cancel()
    end?.()
  } // once: a cancel is told a turn later, when the next movement has its own style on already
  under.set(menu, back)
  a.onfinish = () => { back(); done?.() }; a.oncancel = back // `done` only when it played to the end, never when an open cut it short
  return a
}
/** Where the menu stood when its last movement was cut short, asked for once. */
const cutShort = (menu: HTMLElement) => { halt(menu); const at0 = stood.get(menu); stood.delete(menu); return at0 }
/** Under its own button, its far edge a little past the button's, and inside the pane. `row`: the button is a list row's, not the top line's: without room under it the menu stands above it. */
export function placeTop(menu: HTMLElement | null, button: HTMLElement | null, row = false): void {
  if (!menu || !button) return
  halt(menu)
  menu.removeAttribute('data-gone') // opened again: the mark of the last leave goes (REVIEW H36)
  const b = button.getBoundingClientRect(), w = menu.offsetWidth, vw = document.documentElement.clientWidth || window.innerWidth, rtl = getComputedStyle(menu).direction === 'rtl'
  if (!w) return
  const left = rtl ? b.left - 6 : b.right - w + 6
  const h = menu.offsetHeight, vh = document.documentElement.clientHeight || window.innerHeight
  const top = !row || b.bottom + 6 + h <= vh - 12 ? b.bottom + 6 : Math.max(12, Math.min(b.top - 6 - h >= 12 ? b.top - 6 - h : vh, vh - h - 12))
  Object.assign(menu.style, { left: `${Math.round(Math.max(12, Math.min(left, vw - w - 12)))}px`, top: `${Math.round(top)}px`, right: 'auto', bottom: 'auto' })
}
export function growFrom(menu: HTMLElement | null, button: HTMLElement | null): void {
  if (!menu || !button) return
  menu.removeAttribute('data-gone')
  const cut = cutShort(menu)
  if (!moves()) return
  const full = rectOf(menu), from = rectOf(button); if (!full.w || !from.w) return
  // its rows, of a long list of chats only those in sight: every chat there ever was had a movement of its own, below the fold too (A2-07)
  let below = false
  const rows = cut ? [] : [...menu.querySelectorAll('.ap-menu-item, .au-item, .ap-search, .ap-chats-seg, .ap-chatrow, .acira-menu-row, .ap-menu-note')].filter(n => !n.matches('.ap-chatrow') || !(below ||= rectOf(n).t >= full.b))
  const plate = run(menu, full, [cut ? at(cut.r, cut.round, cut.opacity) : at(from, 11, 1), at(full, 24, 1)], DUR * pace())
  if (cut) return // opened again while it was leaving: its rows are still in it
  const lines = rows.map((n, i) => n.animate([{ opacity: 0, translate: '0 -10px' }, { opacity: 1, translate: 'none' }], { duration: 300 * pace(), delay: (50 + Math.min(i * 24, 170)) * pace(), easing: 'ease-out', fill: 'backwards' }))
  coming = { menu, at: performance.now(), all: [plate, ...lines] }
  const others = [...leaving].filter(m => m.isConnected && seen(m))
  if (others.length) { others.forEach(goesOut); waits(coming) }
}
export const LEAVE_MS = DUR * .85
export function shrinkInto(menu: HTMLElement | null, button: HTMLElement | null, end?: () => void): void {
  const cut = menu ? cutShort(menu) : undefined
  if (!menu || !button || !moves()) { end?.(); return }
  const full = rectOf(menu), into = rectOf(button); if (!full.w || !into.w) { end?.(); return }
  // REVIEW LOGIC L6 (24 Dec): a leaving surface keeps exactly what it had until it is gone: its content stays whole while the glass goes back into the button and fades with it
  // (the content's own 170 ms fade left the shrinking glass an empty plate)
  // REVIEW H36: at the end of the leave the menu's own style comes back (the stylesheet's place and full opacity) while its owner still holds the node for a few ms: it is marked gone, so it
  // never shows again between the end of the movement and its removal (or, for this chat's menu that stays in the page, until it opens again: placeTop / growFrom take the mark off)
  const o = cut?.opacity ?? 1
  run(menu, full, [cut ? at(cut.r, cut.round, o) : at(full, 24, 1), { opacity: o, offset: .6 }, at(into, 11, 0)], LEAVE_MS * pace(), end, () => menu.setAttribute('data-gone', ''))
  leaving.add(menu)
  if (coming && coming.menu !== menu && performance.now() - coming.at < AWAY_MS) { goesOut(menu); waits(coming) }
}
/** A menu just before its content turns into another (the Chats list into the New schedule form, and back): its rectangle, and a still copy of what it shows (scroll places and typed
 *  words kept), to fade out over the new content as that comes in, so the glass is never an empty plate in between (the model menu's turning). Reduced motion: only the rectangle. */
export interface Snapshot { r: Rect; copy?: HTMLElement; at?: { l: number; t: number; w: number; h: number }; scrolls?: Array<[number, number]> }
export function snapshot(menu: HTMLElement | null): Snapshot | null {
  if (!menu) return null
  const r = rectOf(menu), inner = menu.querySelector<HTMLElement>(':scope > .au-top__in')
  if (!inner || !moves()) return { r }
  const ir = rectOf(inner), copy = inner.cloneNode(true) as HTMLElement
  copy.classList.add('au-top__was'); copy.setAttribute('aria-hidden', 'true'); copy.inert = true
  for (const el of [copy, ...copy.querySelectorAll('[id]')]) el.removeAttribute('id')
  const fields = inner.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea'), copies = copy.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea')
  copies.forEach((c, i) => { c.value = fields[i]?.value ?? c.value })
  const all = [...inner.querySelectorAll<HTMLElement>('*')], scrolls = all.flatMap((n, i): Array<[number, number]> => (n.scrollTop > 0 ? [[i, n.scrollTop]] : []))
  return { r, copy, at: { l: ir.l - r.l, t: ir.t - r.t, w: ir.w, h: ir.h }, scrolls }
}
/** ... and turns: the glass goes from the size it had to the size it has now on the curve and length of its opening, the old content fades out on top while the new one comes in. */
export function reshape(menu: HTMLElement | null, from: Snapshot | null): void {
  if (!menu || !from || !moves()) return
  cutShort(menu) // the picture was taken where the menu stood; its own size is read once it has its own style
  const full = rectOf(menu); if (!full.w || !from.r.w) return
  const inner = menu.querySelector<HTMLElement>(':scope > .au-top__in')
  if (Math.abs(full.h - from.r.h) >= 1 || Math.abs(full.w - from.r.w) >= 1) run(menu, full, [at(from.r, 24, 1), at(full, 24, 1)], DUR * pace())
  const { copy, at: place } = from
  if (copy && place) {
    Object.assign(copy.style, { position: 'absolute', left: `${place.l}px`, top: `${place.t}px`, width: `${place.w}px`, height: `${place.h}px`, margin: '0', zIndex: '1', pointerEvents: 'none', overflow: 'hidden' })
    menu.append(copy)
    const all = [...copy.querySelectorAll<HTMLElement>('*')]
    for (const [i, top] of from.scrolls ?? []) if (all[i]) all[i]!.scrollTop = top
    const a = copy.animate([{ opacity: 1 }, { opacity: 0 }], { duration: 220 * pace(), easing: 'ease-out', fill: 'forwards' })
    a.onfinish = () => copy.remove(); a.oncancel = () => copy.remove()
  }
  inner?.animate([{ opacity: 0, translate: '0 6px' }, { opacity: 1, translate: 'none' }], { duration: 280 * pace(), easing: 'ease-out', fill: 'backwards' })
}
/** A whole-pane view (Replay) comes out of what was pressed and goes back into it (review: "the thing you press becomes the surface, and goes back into it"): it is seen through a window that
 *  opens from that key's rectangle to the whole view on the menus' curve and length, and closes the same way back. With nothing to come from (or go back to) it fades. Reduced motion: at once. */
const windowOf = (v: Rect, r: Rect, round: number): string => `inset(${Math.max(0, r.t - v.t)}px ${Math.max(0, v.r - r.r)}px ${Math.max(0, v.b - r.b)}px ${Math.max(0, r.l - v.l)}px round ${round}px)` // i18n-ignore: a CSS value, never shown as text
export function openFrom(view: HTMLElement | null, from: Rect | null): void {
  if (!view || !moves()) return
  const v = rectOf(view)
  if (!from || !from.w || !v.w) { view.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 220 * pace(), easing: 'ease-out' }); return }
  view.animate([{ clipPath: windowOf(v, from, 11) }, { clipPath: windowOf(v, v, 0) }], { duration: DUR * pace(), easing: EZ })
}
export function closeInto(view: HTMLElement | null, into: Rect | null): void {
  if (!view || !moves()) return
  const v = rectOf(view)
  if (!into || !into.w || !v.w) { view.animate([{ opacity: 1 }, { opacity: 0 }], { duration: LEAVE_MS * pace(), easing: 'ease-out', fill: 'forwards' }); return }
  view.animate([{ clipPath: windowOf(v, v, 0), opacity: 1 }, { opacity: 1, offset: .7 }, { clipPath: windowOf(v, into, 11), opacity: 0 }], { duration: LEAVE_MS * pace(), easing: EZ, fill: 'forwards' })
}
