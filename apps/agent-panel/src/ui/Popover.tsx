// SPDX-License-Identifier: AGPL-3.0-only
// Anchored popover. Esc closes it and stops propagation so the panel-level Esc = Stop never fires for a
// dismissal; outside mousedown closes it.
// Audit 99 APR-1: the popover is drawn in the panel's top layer (a portal into #root, `position: fixed`) and placed from the trigger's
// rectangle with a flip (above/below) and a shift (left/right), so it always stays inside the pane with an 8 px margin. A card or sheet
// that scrolls (overflow) can no longer clip it, and a trigger at the left edge opens it towards the right.
import { LEAVE_MS, growFrom, placeTop, shrinkInto } from './topMenu'
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode, type RefObject } from 'react'
import { createPortal } from 'react-dom'
import { motionAllowed, motionScale } from './usePresence'
import { useMenuKeys } from './useMenuKeys'
import { useCloseOnQuestion } from './useCloseOnQuestion'
import { applyMenuSprings } from './motion/d-menu' // MOTION-D row 7: the browser's menu springs, written on the panel root
import './motion/d-menu.css'

/**
 * LISTCLOSE (live68: Rename / Delete on a row of the Chats list closed the whole list a moment later): an anchored popover is drawn through a portal into the panel's top layer, so a popover that
 * opens FROM another popover (the row's More menu inside the chats list) is not inside its parent's DOM, and a press on it counted as a press outside the parent and closed it. A popover now
 * registers its element with the popover it was opened from: presses inside it are inside the parent too, and Escape goes to the top layer first.
 */
interface NestedPopovers { register(el: HTMLElement): () => void }
const NestedPopoversContext = createContext<NestedPopovers | null>(null)
/** A menu that is not a Popover itself but opens from inside one (a Scheduled row's "…"): while `open` it counts as a part of that popover (a press on it is inside, Escape closes it first). */
export function useNestedIn(ref: RefObject<HTMLElement | null>, open: boolean): void {
  const parent = useContext(NestedPopoversContext)
  useEffect(() => (open && parent && ref.current ? parent.register(ref.current) : undefined), [parent, open, ref])
}

export interface PopoverProps {
  open: boolean
  onClose: () => void
  /** Where it opens relative to the trigger wrapper. */
  side?: 'top' | 'bottom'
  align?: 'start' | 'end'
  className?: string
  label?: string
  children: ReactNode
  /** Elements whose mousedown must not count as "outside" (the trigger). It is also the anchor the popover is placed from. */
  triggerRef?: RefObject<HTMLElement | null>
  /** 100 §3.5: place it from THIS element instead of the trigger (the composer's box, so a chip's menu never covers the field), `anchorInset` px in from its left edge. */
  anchorRef?: RefObject<HTMLElement | null>
  anchorInset?: number
  /** The gap to the anchor (default POPOVER_GAP) and the tallest the menu grows before its list scrolls (default POPOVER_MAX_H). */
  gap?: number
  maxH?: number
  /** ASK7: a menu that lies over the chat closes when a new question arrives in it (see useCloseOnQuestion). */
  closeOnQuestion?: boolean
  /** REVIEW H09: the menu stays above this element (the message box's dock), and when it fits on neither side of its trigger it slides along the pane to fit whole, never running over the box. */
  floor?: string
  /** REVIEW H10: as wide as the element it is placed from (anchorRef), on its edges: an ask that replaces a row's menu covers the list's width, never leaving rows peeking out beside it. */
  fitAnchor?: boolean
  /** The focus stays where it is (a field that is being typed in, MenuField): the field walks the rows itself and says which one is on. */
  keepFocus?: boolean
  /** REVIEW H09: the menu is placed inside this element (the Chats list a row's menu belongs to): it flips to stay in it; where it would lie on what was pressed, or is taller than the element, it uses the pane (placeBeside). */
  within?: string
}

const stopLeaving = (e: { preventDefault(): void; stopPropagation(): void }): void => { e.preventDefault(); e.stopPropagation() }

/** The gap kept to the pane's edge and between the trigger and the popover (css px). */
export const POPOVER_MARGIN = 8
export const POPOVER_GAP = 4
/** The tallest a popover grows before it scrolls (the `.ap-pop` max-height in styles.css). */
export const POPOVER_MAX_H = 360

/** `maxHeight`: how tall THIS popover is allowed to be now (its content, up to the room). `room`: the room the chosen side has, whatever the content is today: that is what the CSS
 *  max-height uses (--pop-room), so a menu whose content grows after it opened (a list that fills in) grows with it instead of scrolling in a box frozen at its first height. */
export interface Placement { left: number; top: number; maxHeight: number; room: number; side: 'top' | 'bottom'; align: 'start' | 'end' }

/**
 * Where a popover of `pop` size goes for a trigger rectangle inside a `view`. The preferred side and alignment are used when they fit; a
 * side with too little room flips to the other when that has more; a horizontal overflow flips the alignment first, then shifts. The
 * result is always inside the view, and `maxHeight` says how tall the popover may be on the chosen side (it scrolls past that).
 */
export function placePopover(trigger: { left: number; top: number; right: number; bottom: number }, pop: { w: number; h: number }, view: { w: number; h: number }, side: 'top' | 'bottom', align: 'start' | 'end', gap = POPOVER_GAP, slide = false): Placement {
  const m = POPOVER_MARGIN
  const w = Math.min(pop.w, Math.max(0, view.w - 2 * m))
  const above = Math.max(0, trigger.top - gap - m)
  const below = Math.max(0, view.h - trigger.bottom - gap - m)
  let s = side
  const room = (x: 'top' | 'bottom') => (x === 'top' ? above : below)
  if (pop.h > room(s) && room(s === 'top' ? 'bottom' : 'top') > room(s)) s = s === 'top' ? 'bottom' : 'top'
  // slide (H09): too tall for either side but not for the view: the whole menu, moved along the view until it fits (it may cover its own row)
  const whole = slide && pop.h > room(s) && pop.h <= view.h - 2 * m
  const maxHeight = whole ? pop.h : Math.max(80, Math.min(pop.h, room(s)))
  const h = Math.min(pop.h, maxHeight)
  const top = s === 'top' ? trigger.top - gap - h : trigger.bottom + gap
  let a = align
  const leftFor = (x: 'start' | 'end') => (x === 'start' ? trigger.left : trigger.right - w)
  const fits = (x: 'start' | 'end') => leftFor(x) >= m && leftFor(x) + w <= view.w - m
  if (!fits(a) && fits(a === 'start' ? 'end' : 'start')) a = a === 'start' ? 'end' : 'start'
  const left = Math.min(Math.max(leftFor(a), m), Math.max(m, view.w - m - w))
  return { left, top: Math.min(Math.max(top, m), Math.max(m, view.h - m - h)), maxHeight, room: whole ? pop.h : Math.max(80, room(s)), side: s, align: a }
}

/** MOTION-D row 7: the menu grows out of the button: the origin is the trigger's centre in the menu's own box (the corner when the trigger cannot be measured). */
export function originX(place: Placement, trigger: HTMLElement | null | undefined): string {
  const r = trigger?.getBoundingClientRect()
  if (!r || r.width === 0) return place.align === 'end' ? '100%' : '0'
  return `${Math.max(0, Math.round(r.left + r.width / 2 - place.left))}px`
}

/** MOTION-D2: a menu that was shifted (or flipped) to stay inside the pane never starts from beyond its own edge: the horizontal origin is held inside the menu's box. */
export function originCss(x: string): string {
  return /^\d+px$/.test(x) ? `min(${x}, 100%)` : x
}

/** The pane's top layer: #root carries the theme tokens (`.app`), so the portal keeps the look. */
export function layer(): HTMLElement {
  return document.getElementById('root') ?? document.body
}

/** R101 G-8 (spec 1): a menu never just disappears. The exit is the enter reversed at about 0.7x the time (ap-pop-out, styles.css). Where the browser cannot animate (jsdom) or the person asked for reduced motion the node goes at once. */
export const POPOVER_EXIT_MS = 140

/** placePopover inside a box of the pane (REVIEW H09): the same choices, measured from the box's own edges, so the menu flips or slides to stay in it. */
export function placeWithin(trigger: { left: number; top: number; right: number; bottom: number }, pop: { w: number; h: number }, box: { left: number; top: number; right: number; bottom: number }, side: 'top' | 'bottom', align: 'start' | 'end', gap = POPOVER_GAP): Placement {
  const t = { left: trigger.left - box.left, right: trigger.right - box.left, top: trigger.top - box.top, bottom: trigger.bottom - box.top }
  const p = placePopover(t, pop, { w: box.right - box.left, h: box.bottom - box.top }, side, align, gap, true)
  return { ...p, left: p.left + box.left, top: p.top + box.top }
}

/** A menu of something in a box (a chat's row in the Chats list): in the box where it fits beside what was pressed. Where it would have to lie on that (a row in the middle of the list) it goes past the
 *  box's edge instead, as long as the pane has the room, so what was pressed stays in sight (audit A2-19). */
export function placeBeside(trigger: { left: number; top: number; right: number; bottom: number }, pop: { w: number; h: number }, box: { left: number; top: number; right: number; bottom: number }, view: { w: number; h: number }, side: 'top' | 'bottom', align: 'start' | 'end', gap = POPOVER_GAP, slide = false): Placement {
  const over = (p: Placement) => p.maxHeight < pop.h || (p.top < trigger.bottom && p.top + pop.h > trigger.top)
  const inside = placeWithin(trigger, pop, box, side, align, gap)
  if (!over(inside)) return inside
  const past = placePopover(trigger, pop, view, side, align, gap, slide)
  return over(past) ? inside : past
}

export function Popover({ open, onClose, side = 'top', align = 'start', className = '', label, children, triggerRef, anchorRef, anchorInset = 0, gap = POPOVER_GAP, maxH = POPOVER_MAX_H, closeOnQuestion = false, floor, fitAnchor = false, keepFocus = false, within }: PopoverProps) {
  const ref = useRef<HTMLDivElement>(null)
  const parent = useContext(NestedPopoversContext)
  const nested = useRef(new Set<HTMLElement>())
  const nestedApi = useMemo<NestedPopovers>(() => ({ register: (el) => { nested.current.add(el); return () => { nested.current.delete(el) } } }), [])
  const [place, setPlace] = useState<Placement | undefined>()
  // The chats popover is already a fixed header menu with its own rules (chats.css): it keeps them.
  const anchored = !!triggerRef && !/\bap-chats-pop\b/.test(className)
  /** a menu of the top line (topMenu.ts): it grows out of its button and goes back into it */
  const top = /\bau-top\b/.test(className)
  // derived during render so the node stays mounted through the close (no remount, no flash): closing = it was open a render ago
  const [wasOpen, setWasOpen] = useState(open)
  const [exiting, setExiting] = useState(false)
  const kept = useRef<ReactNode>(children)
  if (open !== wasOpen) { setWasOpen(open); setExiting(!open && (!anchored || place !== undefined) && motionAllowed()) }
  useEffect(() => {
    if (!exiting) return
    const t = window.setTimeout(() => setExiting(false), (top ? LEAVE_MS * Math.min(1, motionScale()) : POPOVER_EXIT_MS * motionScale()) + 20)
    return () => window.clearTimeout(t)
  }, [exiting, top])
  useLayoutEffect(() => {
    if (!top || !triggerRef?.current) return
    if (open) { placeTop(ref.current, triggerRef.current); growFrom(ref.current, triggerRef.current) } else if (ref.current) shrinkInto(ref.current, triggerRef.current)
  }, [open, top, triggerRef])
  useLayoutEffect(() => { if (open) applyMenuSprings(motionScale()) }, [open]) // MOTION-D row 7: a speed change in the browser's Settings reaches the next menu
  useEffect(() => { // while it is on screen (open, or leaving) a popover that was opened from another one is part of it
    const el = ref.current
    if (!parent || !el) return
    return parent.register(el)
  }, [parent, open, exiting])
  useCloseOnQuestion(open, onClose, closeOnQuestion)
  useMenuKeys(ref, open && !keepFocus, triggerRef) // audit 99 KBD-3 (B5): first row takes focus, Up/Down/Home/End, focus back to the trigger
  useEffect(() => {
    if (!open) return
    const onDown = (e: Event) => {
      const t = e.target as Node
      if (ref.current?.contains(t) || triggerRef?.current?.contains(t)) return
      for (const inner of nested.current) if (inner.contains(t)) return // a menu opened from this one (its row's More menu): a press on it is a press inside
      onClose()
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      if (nested.current.size > 0) return // a menu opened from this one is on top: Esc closes that first (its own handler), this one stays
      // MODEL-MENU: a menu with an inner level (the model menu's list of AIs) takes Esc itself: back to its first level; Esc there closes
      if (ref.current?.querySelector('[data-escape-back]')) return
      e.stopPropagation()
      e.preventDefault()
      onClose()
    }
    document.addEventListener('mousedown', onDown)
    document.addEventListener('pointerdown', onDown) // touch and pen presses away close it too (NIGHT2-A row 3)
    // Capture phase so we run before the panel-level Esc handler.
    window.addEventListener('keydown', onKey, true)
    return () => {
      document.removeEventListener('mousedown', onDown)
      document.removeEventListener('pointerdown', onDown)
      window.removeEventListener('keydown', onKey, true)
    }
  }, [open, onClose, triggerRef])
  // Placed before paint, and again when the pane, the trigger or the popover's own content changes size.
  useLayoutEffect(() => {
    if (!open || !anchored) return // the last place is kept while the menu leaves (R101 G-8)
    const el = ref.current
    const trigger = anchorRef?.current ?? triggerRef?.current
    if (!el || !trigger) return
    const run = () => {
      const r = trigger.getBoundingClientRect()
      const t = anchorInset ? { left: r.left + anchorInset, right: r.right - anchorInset, top: r.top, bottom: r.bottom } : r
      const vw = document.documentElement.clientWidth || window.innerWidth
      if (fitAnchor && anchorRef?.current) { el.style.width = `${Math.round(r.width)}px`; el.style.maxWidth = 'calc(100vw - 16px)' } else if (el.style.width) { el.style.width = ''; el.style.maxWidth = '' } // as wide as its box, also where the box is wider than a menu's 320
      const page = document.documentElement.clientHeight || window.innerHeight
      const under = floor ? document.querySelector(floor)?.getBoundingClientRect() : undefined
      const vh = under && under.height > 0 ? Math.min(page, Math.round(under.top)) : page
      // the natural size: the popover's own content height (not the clipped one) and its CSS width
      const pop = { w: el.offsetWidth, h: Math.min(maxH, el.scrollHeight + (el.offsetHeight - el.clientHeight)) }
      const box = within ? el.parentElement?.closest(within)?.getBoundingClientRect() ?? document.querySelector(within)?.getBoundingClientRect() : undefined
      const inBox = box && box.height > 0 && pop.h <= Math.min(box.bottom, vh) - box.top - 2 * POPOVER_MARGIN
      const next = inBox ? placeBeside(t, pop, { left: box.left, top: box.top, right: Math.min(box.right, vw), bottom: Math.min(box.bottom, vh) }, { w: vw, h: vh }, side, align, gap, !!floor) : placePopover(t, pop, { w: vw, h: vh }, side, align, gap, !!floor)
      setPlace(prev => (prev && prev.left === next.left && prev.top === next.top && prev.maxHeight === next.maxHeight && prev.room === next.room && prev.side === next.side ? prev : next))
    }
    run()
    window.addEventListener('resize', run)
    window.addEventListener('scroll', run, true)
    const ro = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(run)
    ro?.observe(el)
    ro?.observe(document.documentElement)
    return () => {
      window.removeEventListener('resize', run)
      window.removeEventListener('scroll', run, true)
      ro?.disconnect()
    }
  }, [open, anchored, side, align, triggerRef, anchorRef, anchorInset, gap, maxH, floor, fitAnchor, within])
  // REVIEW LOGIC L6 (24 Dec): a leaving surface keeps exactly what it had until it is gone. Its owner may already have moved on (a row menu's delete question taken back, a form
  // closed): while it leaves it still shows the content of its last open render, never what that content turned into.
  if (open) kept.current = children
  if (!open && !exiting) return null
  const style: CSSProperties | undefined = anchored
    // i18n-ignore: a code token, never shown as text
    ? { position: 'fixed', left: place?.left ?? 0, top: place?.top ?? 0, right: 'auto', bottom: 'auto', ...(place ? { '--pop-room': `${place.room}px` } : {}), maxWidth: 'min(320px, calc(100vw - 16px))', transformOrigin: place ? `${originCss(originX(place, triggerRef?.current ?? anchorRef?.current))} ${place.side === 'top' ? '100%' : '0'}` : undefined, visibility: place ? undefined : 'hidden' }
    : undefined
  const node = (
    // a leaving plate is not live: inert (nothing in it takes focus or a press), and a press or key that still reaches it is stopped, so a second Enter never repeats its action
    <div ref={ref} className={`ap-pop ap-pop--${side} ap-pop--${align} ${className}`} style={style} role="dialog" aria-label={label} data-popover-open={open || undefined} data-closing={!open || undefined} data-anchored={anchored || undefined}
      inert={!open || undefined} onClickCapture={open ? undefined : stopLeaving} onKeyDownCapture={open ? undefined : stopLeaving}>
      {top ? <div className="au-top__in">{open ? children : kept.current}</div> : open ? children : kept.current}
    </div>
  )
  return <NestedPopoversContext.Provider value={nestedApi}>{anchored ? createPortal(node, layer()) : node}</NestedPopoversContext.Provider>
}
