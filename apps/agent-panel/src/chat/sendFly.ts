// SPDX-License-Identifier: AGPL-3.0-only
// Sending (MOTION rule 8; 24 Dec 2026, the founder: "in and out morphism"): the message is taken out of the box and IS the bubble from its first frame. The words are the same words all the way: they start exactly where they stood in the
// field and end in the bubble, while the bubble's plate closes around them, from the field's size to its own. Only the bubble that is really in the chat moves (no copy of it, nothing on screen twice), by transform and opacity, so the
// chat is laid out once, at once. The box lies over the chat's foot: for the time of the flight the chat is the upper layer (look.css, data-flying), or the words would start behind the glass. That is only done when nothing else of
// the chat is under the box; a send that shows no bubble within a second leaves nothing behind.
// A flight belongs to ONE chat and ONE message (24 Dec 2026, security review): it is kept with the chat's id and the words that were sent, and only the bubble of that chat with those words takes it. A send that was refused, went to the queue or was
// followed by a switch to another chat used to leave its start behind for a second, and the next bubble anywhere flew in from a place it never stood in.
import { cardsOver, EZ, makesWay, moves, pace, type Over } from '@browser/features/agent-ui/motion'

interface Start { left: number; right: number; top: number; field: DOMRect; at: number; box: HTMLElement | null; over: Over[]; chat: HTMLElement | null; chatId: string; words: string }
let from: Start | undefined, over: ReturnType<typeof setTimeout> | undefined
/** What can stand over the field as a message is sent, and goes with it. */
const ERROR = '.ap-error'
const px = (v: string): number => Number.parseFloat(v) || 0
const land = (chat: HTMLElement | null): void => { clearTimeout(over); if (chat) delete chat.dataset.flying }
/** The bubble that is under way: an older one that lands while a newer one flies does not take the chat out from under it. */
let last: HTMLElement | undefined
/** While this is true nothing cuts the chat off at the box's edge (Box.tsx, rise.ts). */
export const flying = (chat: Element | null | undefined): boolean => chat instanceof HTMLElement && chat.dataset.flying !== undefined

/** The field, as its words are sent in this chat. */
export function noteSend(field: HTMLElement | null, chatId: string, words: string): void {
  forgetSend()
  if (!field || !moves()) return
  const r = field.getBoundingClientRect(), look = getComputedStyle(field), chat = field.closest<HTMLElement>('.ap-chat'), list = chat?.querySelector<HTMLElement>('.ap-messages')
  from = { left: r.left + px(look.paddingLeft), right: r.right - px(look.paddingRight), top: r.top + px(look.paddingTop) - field.scrollTop, field: r, at: performance.now(), box: field.closest<HTMLElement>('.au-box'), over: cardsOver(field, ERROR), chat, chatId, words: words.trim() }
  if (!chat || (list && list.scrollHeight - list.scrollTop - list.clientHeight > 2)) return
  land(chat); chat.dataset.flying = ''; over = setTimeout(() => land(chat), 1000)
}
/** The send came to nothing here (refused, queued, an error): no bubble may take its flight, and the chat goes back under the box at once. */
export function forgetSend(): void { const start = from; from = undefined; if (start && !last?.isConnected) land(start.chat) }
export const FLY_MS = 520
/** What stands under the message in its turn: it waits for the message to arrive (look.css, data-landing) and then comes up. */
const UNDER = ':scope > :is(.ap-live--pending, .ap-run, .ap-bubble--agent)'
/** The new bubble takes the flight, before its first paint and once the chat is laid out for it. Returns true when it flies. */
export function takeFlight(bubble: HTMLElement | null, chatId: string, sent: string): boolean {
  const start = from, words = bubble?.querySelector<HTMLElement>('.ap-bubble__text')
  if (!bubble || !words || !start || start.chatId !== chatId || start.words !== sent.trim()) return false
  from = undefined
  if (performance.now() - start.at > 1000 || typeof bubble.animate !== 'function') return false
  const b = bubble.getBoundingClientRect(), w = words.getBoundingClientRect(), f = start.field, rtl = getComputedStyle(words).direction === 'rtl'
  if (b.width < 1) return false
  const time = { duration: FLY_MS * pace(), easing: EZ }, plate = { ...time, pseudoElement: '::before' }
  const turn = bubble.closest<HTMLElement>('.ap-turn'); bubble.dataset.flying = ''; last = bubble; if (turn) turn.dataset.landing = ''
  const way = words.animate([{ transform: `translate(${rtl ? start.right - w.right : start.left - w.left}px, ${start.top - w.top}px)` }, { transform: 'none' }], time)
  bubble.animate([{ transform: `translate(${f.right - b.right}px, ${f.bottom - b.bottom}px) scale(${f.width / b.width}, ${f.height / b.height})` }, { transform: 'none' }], plate)
  makesWay(start.over, start.box, ERROR, start.top, w.top, FLY_MS * pace()) // the message rises through the error: its words and keys are gone before it gets there
  bubble.animate([{ opacity: 0 }, { opacity: 1, offset: .42 }, { opacity: 1 }], { ...plate, easing: 'linear' })
  clearTimeout(over)
  const end = () => { delete bubble.dataset.flying; if (last === bubble) { last = undefined; land(start.chat) } if (turn?.dataset.landing !== undefined) { delete turn.dataset.landing; for (const n of turn.querySelectorAll<HTMLElement>(UNDER)) n.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 240 * pace(), easing: 'ease-out' }) } }
  way.onfinish = end; way.oncancel = end
  return true
}
