// SPDX-License-Identifier: AGPL-3.0-only
// The chat stands on the box (MOTION.md 1 and 8): what is new comes at its foot and everything above goes up by exactly that much, in one glide and as one body, never in one frame. The newest turn is laid out at the foot at once
// (thread.css: its content stands at the end of the pane); what it moved is taken from where it was. Measured only when something has changed its size; nothing runs at rest.
import { cut, DUR, EZ, moves, pace, rectOf, type Rect } from '@browser/features/agent-ui/motion'
import { flying } from './sendFly'

/** Box.tsx has laid the chat out for a new height of the box and moves it itself: how far the chat's foot went, and whether the chat rides that way in a glide. */
export const SETTLED = 'au-settled'
export interface Settled { went: number; rides: boolean }
const glide = (n: Element, by: number): void => { n.animate([{ translate: `0 ${by}px` }, { translate: 'none' }], { duration: DUR * pace(), easing: EZ, composite: 'add' }) }
/** A new line comes up from BEHIND the box: until it has arrived the chat ends where the box begins (Box.tsx does the same while the box itself moves). */
const behind = (el: HTMLElement): void => { const chat = el.closest<HTMLElement>('.ap-chat'), view = el.closest<HTMLElement>('.ap-chat__window'), dock = chat?.style.getPropertyValue('--au-dock'); if (!view || !dock || flying(chat) || view.getAnimations().some(a => a.id === 'edge')) return; const at = { clipPath: `inset(0 0 ${dock} 0)` }; view.animate([at, at], { duration: DUR * pace(), id: 'edge' }) }
const placeOf = (el: HTMLElement, n: HTMLElement): number => n.offsetTop - el.scrollTop
/** Where what stands in a part of the chat begins. A turn that was sent here is as tall as the pane and its words stand at its foot (thread.css): its own top says nothing about them, and the next send takes that height from it (film of
 *  25 Dec 2026: they stood 340 px higher, or were gone, in the first frame). A turn that is gliding is the frame its parts are measured in. */
const headOf = (el: HTMLElement, n: HTMLElement): number => { const f = [...n.children].find((c): c is HTMLElement => c instanceof HTMLElement && c.offsetHeight > 0); return placeOf(el, n) + (!f ? 0 : f.offsetParent === n ? f.offsetTop : f.offsetTop - n.offsetTop) }

/** How tall the chat is as it is laid out: the browser's own count, except while something in it moves and is held below its end for a moment (a message on its way out of the box), which the browser counts too: the view went that
 *  far, and fell back in one frame when the movement was over (films of 25 Dec 2026: 7 px, 0.3 s after a message was sent). At rest it is always the browser's count. */
export function tallOf(el: HTMLElement): number {
  const all = el.scrollHeight, last = el.lastElementChild, px = (v: string): number => Number.parseFloat(v) || 0
  if (!(last instanceof HTMLElement) || !last.offsetHeight || last.offsetParent !== el || !el.getAnimations?.({ subtree: true }).length) return all
  const own = last.offsetTop + last.offsetHeight + px(getComputedStyle(last).marginBottom) + px(getComputedStyle(el).paddingBottom)
  return all - own > 2 /* less is rounding */ ? own : all
}
export function toEnd(el: HTMLElement): void { const tall = tallOf(el); el.scrollTop = tall < el.scrollHeight ? tall - el.clientHeight : tall }

/** The chat rides with the box by its parts (Box.tsx, while a message is on its way): the newest turn by what stands in it, because a turn that moves itself would be the frame its parts are measured in (placeOf). */
export function partsRide(el: HTMLElement, by: number): void {
  const turn = [...el.querySelectorAll('.ap-turn')].at(-1)
  for (const n of [...el.children, ...(turn?.children ?? [])]) if (n !== turn) glide(n, by)
}

/** The newest turn's carrier (ridesUp), for the moment its parts change sides or its task ends (Messages.tsx, flip.ts). The way is measured there from what is on screen, so the chat rides that way and ridesUp counts from the new place:
 *  each of them used to carry the message the whole way, and in the first frame it stood lower or higher by that way (film of 25 Dec 2026: 96 px down as a result came; measured: up to 131 px there, 256 px up at Stop). */
const carriers = new WeakMap<Element, (by: number) => void>()
export function carry(turn: HTMLElement | null, were: ReadonlyMap<string, number>): void {
  const n = turn?.querySelector<HTMLElement>('[data-flip]'), was = n ? were.get(n.dataset.flip!) : undefined
  if (turn && n && was !== undefined) carriers.get(turn)?.(was - n.getBoundingClientRect().top)
}

/** What stands above the newest turn, after the chat was carried by `carried` as one body: it goes only as far as it was really moved. The newest turn is as tall as the pane, so a line in it, or a higher box under it, moves nothing above it: the
 *  end of the turn before, at the top of the pane, was thrown down by the whole way in one frame and glided back (25 Dec 2026, measured: 44 px for a line, 130 px for an error, 150 px as one left with the message). `were`: placesOf before. */
function above(el: HTMLElement, turn: HTMLElement, were: ReadonlyMap<Element, number>, carried: number): void {
  for (const n of el.children) { const was = were.get(n); if (n === turn || was === undefined || !(n instanceof HTMLElement)) continue; const by = was - headOf(el, n) - carried; if (Math.abs(by) > 1 && Math.abs(by) < el.clientHeight) glide(n, by) }
}

/** While `turn` is the newest: as it grows, a thread that follows stays at its end and rides up. Returns the end of it. */
export function ridesUp(el: HTMLElement, turn: HTMLElement, follows: () => boolean, end: () => void): () => void {
  if (typeof ResizeObserver === 'undefined') return () => undefined
  const first = () => (turn.firstElementChild as HTMLElement | null) ?? turn
  let at = placeOf(el, first()), tall = el.scrollHeight, parts = new Map<Element, number>(), older = placesOf(el)
  const note = () => { at = placeOf(el, first()); tall = el.scrollHeight; older = placesOf(el); parts = new Map([...turn.children].filter((n): n is HTMLElement => n instanceof HTMLElement).map(n => [n, placeOf(el, n)])) }
  note()
  const grew = () => {
    if (follows()) end()
    const by = at - placeOf(el, first()), were = parts, stood = older; note()
    const lane = el.closest('.ap-messages-wrap')
    if (!lane || Math.abs(by) < 1 || Math.abs(by) >= el.clientHeight || !follows() || !moves()) return
    if (by > 0) { behind(el); glide(lane, by); above(el, turn, stood, by); return }
    sinks(were, 0); above(el, turn, stood, 0)
  }
  // a line is gone: what stood above it comes down into its place; what stands on the box does not stir
  const sinks = (were: ReadonlyMap<Element, number>, box: number) => {
    for (const n of turn.children) { if (!(n instanceof HTMLElement)) continue; const d = (were.get(n) ?? placeOf(el, n) - box) - placeOf(el, n) + box; if (d < -1) glide(n, d) }
  }
  // the box changed in the same moment (the plan opens where "Thinking" stood): Box.tsx carries the chat along with the box; what the line that went leaves is still taken from where it was
  const settled = (e: Event) => {
    const { went: box, rides } = (e as CustomEvent<Settled>).detail, by = at + box - placeOf(el, first()), were = parts, stood = older; note()
    if (!moves()) return
    const far = Math.abs(by) >= el.clientHeight || !follows()
    if (rides) above(el, turn, stood, (!far && by >= 1 ? by : 0) - box)
    if (far) return
    // ... and a line that came in the same moment ("Thinking", as the error goes with the message just sent) pushes the chat up in a glide too: it was lost here, and the message leapt by that line's height in one frame (films of 25 Dec 2026)
    const lane = el.closest('.ap-messages-wrap'); if (by >= 1 && lane) { behind(el); glide(lane, by); return }
    sinks(were, box)
  }
  // the parts were measured on screen (carry, above): up is one ride of the whole chat; down is each part's own way (flip.ts), nothing here
  const mine = (by: number) => { const stood = older; note(); const lane = el.closest('.ap-messages-wrap'); if (lane && by >= 1 && by < el.clientHeight && follows() && moves()) { behind(el); glide(lane, by); above(el, turn, stood, by) } }
  carriers.set(turn, mine)
  const sizes = new ResizeObserver(grew), seen = new Set<Element>()
  const watch = () => { for (const n of [turn, ...turn.children]) if (!seen.has(n)) { seen.add(n); sizes.observe(n) } }
  watch()
  const rows = typeof MutationObserver === 'undefined' ? null : new MutationObserver(watch); rows?.observe(turn, { childList: true })
  const chat = el.closest('.ap-chat')
  // the browser pulled the view along because the chat itself became shorter: that is a change of size, told above in this same frame, not somebody scrolling (it was lost here, 5 px as a result came)
  const scrolled = () => { if (el.scrollHeight === tall || !follows()) note() }
  el.addEventListener('scroll', scrolled, { passive: true }); chat?.addEventListener(SETTLED, settled)
  return () => { if (carriers.get(turn) === mine) carriers.delete(turn); sizes.disconnect(); rows?.disconnect(); el.removeEventListener('scroll', scrolled); chat?.removeEventListener(SETTLED, settled) }
}
/** A message was sent: what stood in the chat goes up to make room for it, from where it was; sent from far up in the chat, the last page of the way. */
export function makeRoom(el: HTMLElement, turn: HTMLElement, were: ReadonlyMap<Element, number>): void {
  if (!moves()) return
  for (const n of el.children) { const was = were.get(n); if (n === turn || was === undefined || !(n instanceof HTMLElement)) continue; const by = was - headOf(el, n); if (Math.abs(by) > 1 && placeOf(el, n) + n.offsetHeight > -el.clientHeight) glide(n, Math.max(-el.clientHeight, Math.min(el.clientHeight, by))) }
}
export const placesOf = (el: HTMLElement): Map<Element, number> => new Map([...el.children].filter((n): n is HTMLElement => n instanceof HTMLElement).slice(-4).map(n => [n, headOf(el, n)]))

/** Where the picture of the page a live task works on stands right now (run/WorkLog.tsx), if it is in sight. Read while the result is being drawn: the line of the work is still in the page then. */
export function workPictureAt(): Rect | null {
  if (typeof document === 'undefined') return null
  const n = [...document.querySelectorAll('.ap-log[data-live] .ap-log__pic')].at(-1), view = n?.closest('.ap-chat__window')
  if (!n || !view) return null
  const r = rectOf(n), v = rectOf(view)
  return r.w > 0 && r.h > 0 && r.b > v.t && r.t < v.b ? r : null
}
/** The result comes: the picture it worked on goes to its place in the result and opens to its whole height there; with no such picture in sight it opens as a window from its own foot, where the chat comes from. Its title and
 *  its keys follow it, one after the other. The same curve and length as Send, Run and the cards; once, then nothing runs. Started from an observer, so the chat has already begun to ride up (ridesUp above) and is counted in. */
export function resultComes(card: HTMLElement, from: Rect | null): () => void {
  if (!moves() || typeof ResizeObserver === 'undefined') return () => undefined
  const played: Animation[] = [], time = { duration: DUR * pace(), easing: EZ }
  const once = new ResizeObserver(() => {
    once.disconnect()
    const pic = card.querySelector<HTMLElement>('.ap-result__pic')
    if (pic) {
      const to = rectOf(pic), whole = 'inset(0% 0% 0% 0% round 12px)' // i18n-ignore: a CSS value
      if (from && to.w > 0) {
        const by = from.w / to.w, below = Math.max(0, 100 - (100 * from.h) / (to.h * by))
        pic.style.transformOrigin = '0 0'
        played.push(pic.animate([{ transform: `translate(${from.l - to.l}px, ${from.t - to.t}px) scale(${by})`, clipPath: `inset(0% 0% ${below}% 0% round 12px)` }, { transform: 'none', clipPath: whole }], time))
      } else played.push(pic.animate([{ transform: 'scale(1.08)', clipPath: cut(to, { l: to.l + to.w * .3, r: to.r - to.w * .3, t: to.b - 24, b: to.b, w: to.w * .4, h: 24 }, 12), opacity: 0 }, { opacity: 1, offset: .3 }, { transform: 'none', clipPath: cut(to, to, 12), opacity: 1 }], time))
    }
    // the line of the work stood over that picture and stands under it now: it goes and comes back in its new place, never across the picture
    if (pic && from) { const line = card.nextElementSibling; if (line) played.push(line.animate([{ opacity: 0 }, { opacity: 1 }], { ...time, duration: 200 * pace(), delay: 250 * pace(), fill: 'backwards' })) }
    ;[...card.children].filter(n => n !== pic).forEach((n, i) => { played.push(n.animate([{ translate: '0 16px', opacity: 0 }, { translate: '0 0', opacity: 1 }], { ...time, delay: (pic ? 110 + i * 70 : i * 70) * pace(), fill: 'backwards' })) })
  })
  once.observe(card)
  return () => { once.disconnect(); for (const a of played) a.cancel() }
}
