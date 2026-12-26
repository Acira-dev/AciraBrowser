// SPDX-License-Identifier: AGPL-3.0-only
/* From one waiting question to the next ("‹ 1 of 2 ›"): the plate stays, its inside moves. Forward the next question comes from the right and pushes the last one out to the left; back is the same way played back. The two stand
 * edge to edge the whole time and are cut at the card's own sides, so two texts never lie on each other. Same curve and length as every movement of the box, whose height goes along (chat/Box.tsx; without a box the card's own).
 * The last question is only a picture here: it can't be pressed, focused or read out. Measured once, at the press; reduced motion: at once. */
import { DUR, EZ, moves, pace, rectOf } from '@browser/features/agent-ui/motion'

/** One part of the question that is leaving, where it stood: from the card's left edge, and up from the card's foot (the foot is what stands still). */
interface Part { node: HTMLElement; left: number; up: number; w: number; h: number }
export interface Leaving { dir: 1 | -1; w: number; h: number; parts: Part[] }

/** A helper's question has its line above the card ("Helper 2 · site"); it belongs to the question and goes with it. */
const withLine = (card: HTMLElement): HTMLElement[] => { const line = card.previousElementSibling; return line instanceof HTMLElement && line.matches('.ap-helperask') ? [line, card] : [card] }

function picture(of: HTMLElement): HTMLElement {
  const copy = of.cloneNode(true) as HTMLElement
  const from = [of, ...of.querySelectorAll<HTMLElement>('*')], to = [copy, ...copy.querySelectorAll<HTMLElement>('*')]
  to.forEach((n, i) => {
    const was = from[i]!
    for (const a of ['id', 'data-testid', 'data-approval-id', 'data-choice', 'tabindex', 'role', 'aria-labelledby', 'aria-describedby', 'aria-live', 'for', 'name']) n.removeAttribute(a)
    if (n instanceof HTMLTextAreaElement && was instanceof HTMLTextAreaElement) n.value = was.value // cloning leaves typed words behind
  })
  copy.setAttribute('inert', ''); copy.setAttribute('aria-hidden', 'true'); copy.setAttribute('data-leaving', '')
  return copy
}

/** The question on screen, as a picture, at the press on ‹ or ›. Undefined when nothing moves. */
export function leaving(card: HTMLElement | null, dir: 1 | -1): Leaving | undefined {
  if (!card || !moves()) return undefined
  for (const n of withLine(card)) for (const a of n.getAnimations?.() ?? []) try { a.finish() } catch { /* one that never ends cannot be finished, and the press must still step */ } // a press in the middle of a step: that step is where it was going, and the picture is taken there
  const c = rectOf(card)
  if (c.w < 2 || c.h < 2) return undefined
  return { dir, w: c.w, h: c.h, parts: withLine(card).map(n => { const r = rectOf(n); return { node: picture(n), left: r.l - c.l, up: c.b - r.b, w: r.w, h: r.h } }) }
}

/** What of a part is seen when it has gone `by` px sideways: never more than what lies between the card's two sides. */
export const seen = (left: number, w: number, card: number, by: number): string => `inset(-8px ${(w - card + left + by).toFixed(1)}px -8px ${(-left - by).toFixed(1)}px)` // i18n-ignore: a CSS value

/** The next question comes in and `old` goes out. `still` is called once, when it stands (also when nothing moves). Returns the clean-up; a step in the middle of a step ends the first one where it was going. */
export function stepIn(card: HTMLElement, old: Leaving, still: () => void): () => void {
  const host = card.parentElement
  if (!host || !moves()) { still(); return () => undefined }
  const c = rectOf(card), s = old.dir * (getComputedStyle(card).direction === 'rtl' ? -1 : 1), q = { duration: DUR * pace(), easing: EZ }
  const anims: Animation[] = [], gone: HTMLElement[] = []
  const frames = (left: number, w: number, from: number, to: number): Keyframe[] => [from, to].map(by => ({ transform: `translateX(${by.toFixed(1)}px)`, clipPath: seen(left, w, c.w, by) }))
  for (const n of withLine(card)) { const r = rectOf(n); anims.push(n.animate(frames(r.l - c.l, r.w, s * c.w, 0), q)) }
  for (const p of old.parts) {
    Object.assign(p.node.style, { position: 'absolute', boxSizing: 'border-box', margin: '0', width: `${p.w}px`, height: `${p.h}px`, left: '0', bottom: '0', pointerEvents: 'none' })
    host.append(p.node); gone.push(p.node)
    const r = rectOf(p.node) // where 0/0 is in this host; the foot is the card's foot
    p.node.style.left = `${c.l + p.left - r.l}px`; p.node.style.bottom = `${r.b - (c.b - p.up)}px`
    anims.push(p.node.animate(frames(p.left, p.w, 0, -s * c.w), { ...q, fill: 'forwards' }))
  }
  if (!card.closest('.au-box')) anims.push(card.animate([{ height: `${old.h}px` }, { height: `${c.h}px` }], q)) // inside the box the box itself carries the height
  let over = false
  const end = (): void => { if (over) return; over = true; clearTimeout(late); for (const a of anims) try { a.cancel() } catch { /* gone */ } for (const n of gone) n.remove(); still() }
  const late = setTimeout(end, q.duration + 400) // a movement that never says it is over: the question stands all the same
  anims[0]!.finished.then(end, end) // also when something else cancels it: a card that never stood could never be answered
  return end
}
