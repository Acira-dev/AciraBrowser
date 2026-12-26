// SPDX-License-Identifier: AGPL-3.0-only
// The one box at the bottom of the chat (the founder's design of 21 Dec 2026): it becomes whatever is needed. Its foot never moves: it grows upward, and THE CHAT STANDS ON IT: when the box gets 200 px higher the chat goes up by
// 200 px in the same frames, as one body (one translateY), so the space between the last line and the box is the same at every moment and nothing is ever covered. For a menu that is all that happens to the chat (it goes back
// down with it); when the box itself has become higher (more words, a notice, a question) the chat is laid out for it, and the same movement takes it from where it was. What opens and closes inside: features/agent-ui/motion.ts.
// Everything is measured, nothing guessed; an interrupted move goes on from where it is; with reduced motion or the browser's Off it is simply the new size.
import { forwardRef, useCallback, useImperativeHandle, useLayoutEffect, useRef, type ReactNode } from 'react'
import { DUR, EZ, moves, pace } from '@browser/features/agent-ui/motion'
import { paneOf } from './Messages'
import { partsRide, SETTLED, tallOf, toEnd, type Settled } from './rise'
import { flying } from './sendFly'

export interface BoxHandle { el(): HTMLDivElement | null }
/** The last thing of the chat that stands on the box. */
const footOf = (chat: HTMLElement): Element | null => { const list = chat.querySelector('.ap-messages'); return list ? list.lastElementChild : chat.querySelector('.ap-chat__body > .ap-start:last-child') }
const num = (v: string): number => { const n = Number.parseFloat(v); return Number.isFinite(n) ? n : 0 }

export const Box = forwardRef<BoxHandle, { children: ReactNode; className?: string; /** a menu is open in the box: the chat rides up with it and is not laid out again */ over?: boolean } & { [data: `data-${string}`]: string | undefined }>(function Box({ children, className = '', over, ...rest }, ref) {
  const box = useRef<HTMLDivElement>(null), inner = useRef<HTMLDivElement>(null), sheet = useRef(over)
  /** the box's height, its height without a menu, what else stands in the dock, and the room a sheet has: as they were set the last time */
  const was = useRef({ h: 0, base: 0, others: 0, over: false, tall: 0, clear: 0 })
  sheet.current = over
  useImperativeHandle(ref, () => ({ el: () => box.current }), [])
  const settle = useCallback(() => {
    const el = box.current, body = inner.current, w = was.current
    if (!el || !body) return
    const dock = el.closest<HTMLElement>('.ap-dock'), chat = el.closest<HTMLElement>('.ap-chat'), open = !!sheet.current
    // the pane's height less the head's air: what a sheet may use before its rows scroll
    if (chat && chat.clientHeight !== w.tall) { w.tall = chat.clientHeight; el.style.setProperty('--au-room', `${Math.max(160, Math.round(w.tall - 210))}px`) }
    const h = body.offsetHeight, others = dock ? [...dock.children].reduce((sum, n) => sum + (n === el || n.contains(el) ? 0 : (n as HTMLElement).offsetHeight), 0) + Math.max(0, dock.children.length - 1) * num(getComputedStyle(dock).rowGap) : 0
    // join 5 (22 Dec 2026): the dock rises above the browser's own toast (--ap-bottom-clear, its bottom margin); the chat's words end above the box there too, never drawn through it
    const clear = dock ? num(getComputedStyle(dock).getPropertyValue('--ap-bottom-clear')) : 0 // the target (the margin itself moves on a curve)
    if (h === w.h && others === w.others && open === w.over && clear === w.clear) return
    const onlyClear = h === w.h && others === w.others && open === w.over // only the toast's clearance changed: the box rises on its own curve (CSS), the chat does not glide with it
    w.clear = clear
    if (others !== w.others) el.style.setProperty('--au-others', `${Math.round(others)}px`) // what stands over the box is not there for a sheet in it
    const first = w.h === 0, running = (el.getAnimations?.() ?? []).some(a => a.id === 'box' && a.playState === 'running'), from = running ? el.getBoundingClientRect().height : w.h, move = !first && moves()
    if (h !== w.h) {
      el.getAnimations?.().forEach(a => { if (a.id === 'box') a.cancel() })
      if (move && Math.abs(from - h) > .6) el.animate([{ height: `${from}px` }, { height: `${h}px` }], { duration: DUR * pace(), easing: EZ, id: 'box' })
    }
    el.dataset.h = String(h)
    Object.assign(w, { h, others, over: open, ...(open ? {} : { base: h }) })
    const lane = chat?.querySelector<HTMLElement>('.ap-chat__body')
    if (!chat || !lane || !dock) return
    let shift = 0
    if (!open) {
      const pad = num(getComputedStyle(dock).paddingBottom) + clear, list = chat.querySelector<HTMLElement>('.ap-messages'), foot = footOf(chat), y = foot?.getBoundingClientRect().bottom ?? 0
      const ended = !!list && tallOf(list) - list.scrollTop - list.clientHeight < 2
      chat.style.setProperty('--au-dock', `${h + others + pad}px`)
      // something else stands over the box (a notice, a card): the chat's words end above it instead of passing behind it; under the box alone they pass under its edge, seen through the glass, and are gone before the first thing that stands in it
      // (the page chip, a card's title, the line you type in): they used to go on for 52 px and were read through all three
      // 14.12 clarity (FIX 4, seen after a restart): a message waiting in the box's tray stands at the box's top, where the words would pass behind the glass: they fade out and end above
      // the box instead, so no word is ever drawn under the tray's words
      const tray = !!body.querySelector('.ap-queue__row')
      chat.style.setProperty('--au-cut', `${others > 24 ? h + others + pad : tray ? h + pad : Math.max(0, h + pad - 8)}px`)
      chat.style.setProperty('--au-fade', others > 24 ? '1px' : '40px')
      if (list) { if (list.style.getPropertyValue('--ap-room')) list.style.setProperty('--ap-room', `${paneOf(list)}px`); if (ended) toEnd(list) }
      const went = foot?.isConnected ? foot.getBoundingClientRect().bottom - y : 0
      chat.dispatchEvent(new CustomEvent<Settled>(SETTLED, { detail: { went, rides: move && !onlyClear } })) // how far the chat went for the box itself (rise.ts: the rest of a move is a line that came or went, and what stands above is not thrown along)
      shift = onlyClear ? 0 : went
    }
    const now = typeof DOMMatrix === 'undefined' ? 0 : new DOMMatrix(getComputedStyle(lane).transform).m42, to = open ? (w.base - h) / (chat.dataset.empty === undefined ? 1 : 2) : 0, /* the start stays in the middle of what is free: half the way */ start = now - shift
    lane.getAnimations?.().forEach(a => { if (a.id === 'lift') a.cancel() })
    lane.style.transform = to ? `translateY(${to}px)` : ''
    // what stands in the chat goes behind the box, and is not read through its edge while that moves: the chat ends where the box begins, in every frame
    const view = chat.querySelector<HTMLElement>('.ap-chat__window'); view?.getAnimations?.().forEach(a => { if (a.id === 'edge') a.cancel() })
    if (move && !open && view && !flying(chat) && Math.abs(from - h) > .6) { const pad = num(getComputedStyle(dock).paddingBottom) + others; view.animate([{ clipPath: `inset(0 0 ${from + pad}px 0)` }, { clipPath: `inset(0 0 ${h + pad}px 0)` }], { duration: DUR * pace(), easing: EZ, id: 'edge' }) }
    if (move && !onlyClear && Math.abs(start - to) > .6) {
      // a message is on its way out of the box: the chat's parts ride, not the chat as a whole, whose lower edge would go up with it (by the height of the error that leaves) and cut the message off where it starts (films of 25 Dec 2026)
      const list = open || !flying(chat) ? null : chat.querySelector<HTMLElement>('.ap-messages'); if (list) { partsRide(list, start); return }
      const ride = { duration: DUR * pace(), easing: EZ }
      lane.animate([{ transform: `translateY(${start}px)` }, { transform: `translateY(${to}px)` }], { ...ride, id: 'lift' })
      // the start that is just leaving goes where it stood: the plan opens in the box while it fades, and it must not ride with the chat
      const left = chat.querySelector<HTMLElement>('.ap-chat--ghost'); left?.getAnimations?.().forEach(a => { if (a.id === 'stay') a.cancel() })
      left?.animate([{ translate: `0 ${-start}px` }, { translate: `0 ${-to}px` }], { ...ride, id: 'stay' })
    }
  }, [])
  // what the panel itself changes is settled as it is drawn; the observer is for what it does not hear of (a list inside a menu, a picture that arrives, the pane's size)
  useLayoutEffect(settle)
  useLayoutEffect(() => {
    const el = box.current, body = inner.current
    if (!el || !body || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(settle), chat = el.closest('.ap-chat'), dock = el.closest('.ap-dock'), seen = new Set<Element>()
    watch.observe(body); if (chat) watch.observe(chat)
    // what else stands in the dock; never the dock itself, whose height is this box's own doing
    const others = () => { for (const n of dock?.children ?? []) if (!n.contains(el) && !seen.has(n)) { seen.add(n); watch.observe(n) } for (const n of seen) if (n.parentNode !== dock) { seen.delete(n); watch.unobserve(n) } settle() }
    others()
    const rows = dock && typeof MutationObserver !== 'undefined' ? new MutationObserver(others) : null; rows?.observe(dock!, { childList: true })
    window.addEventListener('resize', settle) // the toast's clearance is told by a resize (app/App.tsx bottom-clear)
    return () => { watch.disconnect(); rows?.disconnect(); window.removeEventListener('resize', settle) }
  }, [settle])
  // the light on the edge follows the pointer while it is over the box: two numbers on the box, no frame of its own
  const lit = (e: React.PointerEvent<HTMLDivElement>) => { const el = box.current; if (!el || e.pointerType === 'touch') return; const r = el.getBoundingClientRect(); el.style.setProperty('--mx', `${Math.round(e.clientX - r.left)}px`); el.style.setProperty('--my', `${Math.round(e.clientY - r.top)}px`); el.dataset.lit = '' }
  return <div ref={box} className="au-box" onPointerMove={lit} onPointerLeave={() => { if (box.current) delete box.current.dataset.lit }}><div ref={inner} className={`au-box__in ${className}`.trim()} {...rest}>{children}</div></div>
})
