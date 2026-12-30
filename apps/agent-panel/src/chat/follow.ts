// SPDX-License-Identifier: AGPL-3.0-only
// RULED 14 Dec 2026 (founder: "it glitches up and moves up completely"): the transcript's follow rule, ported (not invented) from use-stick-to-bottom,
// https://github.com/stackblitz-labs/use-stick-to-bottom (commit 8d6a19a), MIT License, Copyright (c) 2024 - present StackBlitz (src/useStickToBottom.ts: STICK_TO_BOTTOM_OFFSET_PX, the
// escape on an upward wheel, on a scroll event that goes up and on a text selection, and the ignoring of scroll events that our own scrolling or a resize caused), with the
// "anchor a just-sent message near the top, the answer fills downward below it with the follow switched off" step of browser-use desktop (ChatTranscript.tsx, MIT).
// Notice: THIRD_PARTY_NOTICES.md. Framework-free: the thread (Messages.tsx) owns the DOM and asks this object when it may move the view.
//
// The rule: the thread follows new content ONLY while the person is at the bottom. It stops following the moment they scroll up (wheel, touch, keys, a drag of the scrollbar,
// or text selection) and follows again when they come back to the bottom or press "jump to latest". A message they just sent is anchored near the top of the view and stays
// there while the answer grows below it. Nothing here ever moves focus.

/** use-stick-to-bottom's STICK_TO_BOTTOM_OFFSET_PX: how close to the bottom still counts as "at the bottom". */
export const NEAR_BOTTOM_PX = 70
/** How far under the top of the view a just-sent message is placed (the thread's own top padding is the rest). */
export const ANCHOR_PAD_PX = 12
/** DSNB2 (RULED 14 Dec 2026, the team, from the founder's run: after a follow-up the view showed only the new message and an empty pane, "the whole conversation looks wiped"): how much of the END of the
 *  previous turn stays visible above an anchored message: its last two lines of text (plus whatever sits between them and the message), at most a quarter of the pane, whichever is smaller. */
export const PEEK_FRACTION = 0.25
export const PEEK_LINES = 2
const FALLBACK_LINE_PX = 22
export function peekAbove(el: HTMLElement, bubble: HTMLElement): number {
  const turn = bubble.closest<HTMLElement>('.ap-turn')
  let prev = turn?.previousElementSibling ?? null
  while (prev && !prev.classList.contains('ap-turn')) prev = prev.previousElementSibling // a notice between two turns is not what the peek shows
  if (!(prev instanceof HTMLElement)) return 0 // the first message of a chat: nothing above it
  const answers = prev.querySelectorAll<HTMLElement>('.ap-bubble--agent')
  const end = answers.length > 0 ? answers[answers.length - 1]! : prev
  const endBox = end.getBoundingClientRect()
  const bubbleTop = bubble.getBoundingClientRect().top
  const gap = bubbleTop - endBox.bottom // the turn's own spacing and its footer: part of what is seen between the last line and the message
  const last = end.lastElementChild instanceof HTMLElement ? end.lastElementChild : end
  const line = parseFloat(getComputedStyle(last).lineHeight)
  const lines = PEEK_LINES * (Number.isFinite(line) && line > 0 ? line : FALLBACK_LINE_PX)
  const height = endBox.height
  const peek = (Number.isFinite(gap) && gap > 0 ? gap : 0) + (Number.isFinite(height) && height > 0 ? Math.min(lines, height) : 0)
  return Math.max(0, Math.min(Math.round(peek), Math.floor(el.clientHeight * PEEK_FRACTION)))
}

/** A scroll event this soon after an input of the person (wheel, key, touch, button held) is theirs. */
const INPUT_MS = 400
/** A scroll event this soon after the content or the pane changed size, with no input of the person, is the layout moving (a clamp, a resize), not them. */
const LAYOUT_MS = 100
/** A scroll event for the very position we set ourselves, this soon after setting it, is ours. */
const OWN_MS = 100

/** Keys that scroll a thread up. */
const UP_KEYS: ReadonlySet<string> = new Set(['ArrowUp', 'PageUp', 'Home'])

// use-stick-to-bottom's module-level mouse tracking: a selection counts only while the button is down (a finished selection must not hold the thread back).
let mouseDown = false
if (typeof document !== 'undefined') {
  document.addEventListener('mousedown', () => { mouseDown = true })
  document.addEventListener('mouseup', () => { mouseDown = false })
  document.addEventListener('click', () => { mouseDown = false })
}

export class Follow {
  /** true once the person left the bottom (or a sent message was anchored): the thread does not follow until they return or press "jump to latest". */
  escaped: boolean
  private lastTop: number | undefined
  private ignoreTop: number | undefined
  private ownAt = 0
  private inputAt = -Infinity
  private layoutAt = -Infinity
  private height = -1
  private client = -1
  private held = false
  /** DSNB12: an expander (the plan card's Options, a Details fold) was pressed: the view stays exactly where it is, whatever the fold does to the thread's height, until the person scrolls themselves. */
  private pinned = false
  private touchY: number | undefined
  /** DSNB8: where the anchor (or our own reveal of the answer) left the view; "untouched" while the view is still exactly there (the person has not scrolled since). */
  private anchoredTop: number | undefined
  /** 14.11 (review): the pane GREW (the composer got shorter) before the thread's content had caught up, so the browser pulled the anchored view up to 0; once the content is as tall as the pane the view goes back to where it was. */
  private restoreTo: number | undefined

  constructor(escaped = false) { this.escaped = escaped }

  get following(): boolean { return !this.escaped }
  distance(el: HTMLElement): number { return el.scrollHeight - el.scrollTop - el.clientHeight }
  isNear(el: HTMLElement): boolean { return this.distance(el) <= NEAR_BOTTOM_PX }
  escape(): void { this.escaped = true }
  /** An expander was pressed (pointer, key, or a click of any other kind): like escape(), and the thread's own clamp when the fold closes (a scroll event near the bottom) must not make it follow again. */
  pin(): void { this.escaped = true; this.pinned = true }
  /** "Jump to latest", or the person came back to the bottom. */
  resume(): void { this.escaped = false; this.pinned = false }

  /** The thread's size (or the pane's) is read: a change opens a short window in which a scroll event without input of the person is the layout moving. */
  note(el: HTMLElement, now = performance.now()): void {
    if (el.scrollHeight !== this.height || el.clientHeight !== this.client) { this.height = el.scrollHeight; this.client = el.clientHeight; this.layoutAt = now }
  }

  /** We moved the view ourselves to its current place: the scroll event it causes is not the person's. */
  markOwn(el: HTMLElement, now = performance.now()): void {
    this.ignoreTop = el.scrollTop
    this.lastTop = el.scrollTop
    this.ownAt = now
  }

  /** Any input of the person (a wheel notch, a key, a pointer, a finger): the scroll events that follow within moments are theirs. */
  input(now = performance.now()): void { this.inputAt = now }
  /** A pointer button went down or up: while it is held (a drag of the scrollbar sends only scroll events) the scrolling is the person's. */
  pointer(down: boolean, now = performance.now()): void { this.held = down; this.inputAt = now; if (down) this.pinned = false }

  /** use-stick-to-bottom: ANY upward wheel over a thread that overflows leaves the bottom at once (the browser would cancel the wheel if we scrolled meanwhile). */
  wheel(el: HTMLElement, deltaY: number, now = performance.now()): void {
    this.inputAt = now
    this.pinned = false
    if (deltaY < 0 && el.scrollHeight > el.clientHeight) this.escaped = true
  }

  /** Keys that scroll up leave the bottom at once. */
  key(key: string, now = performance.now()): void {
    this.inputAt = now
    if (key !== 'Enter' && key !== ' ') this.pinned = false
    if (UP_KEYS.has(key)) this.escaped = true
  }

  /** A finger on the thread: moving it DOWN scrolls the content up. */
  touchStart(y: number, now = performance.now()): void { this.touchY = y; this.inputAt = now }
  touchMove(y: number, now = performance.now()): void {
    this.inputAt = now
    this.pinned = false
    if (this.touchY !== undefined && y > this.touchY + 2) this.escaped = true
  }

  /** use-stick-to-bottom's isSelecting: the button is down and the selection touches the thread. */
  selecting(el: HTMLElement): boolean {
    if (!mouseDown || typeof window === 'undefined') return false
    const selection = window.getSelection()
    if (!selection || !selection.rangeCount) return false
    const range = selection.getRangeAt(0)
    return range.commonAncestorContainer.contains(el) || el.contains(range.commonAncestorContainer)
  }

  /**
   * A scroll event of the thread. Our own scrolling and the layout moving are ignored; otherwise upward leaves the bottom (escape), and coming back to the bottom follows again.
   * Returns true when the person is now far from the bottom (for the "jump to latest" control).
   */
  scroll(el: HTMLElement, now = performance.now()): boolean {
    const top = el.scrollTop
    const last = this.lastTop ?? top
    this.lastTop = top
    const paneWas = this.client
    this.note(el, now)
    if (this.ignoreTop !== undefined && top === this.ignoreTop && now - this.ownAt < OWN_MS) { this.ignoreTop = undefined; return !this.isNear(el) }
    this.ignoreTop = undefined
    if (this.selecting(el)) { this.escaped = true; return !this.isNear(el) }
    const personal = this.held || now - this.inputAt < INPUT_MS
    if (personal) this.restoreTo = undefined
    if (!personal && now - this.layoutAt < LAYOUT_MS) {
      // DSNB13c (REAL51): the thread got SHORTER and the browser pulled the view up to its new end (a block folded away, rows left): the anchor's view is where the browser put it, not where the person scrolled it
      if (this.anchoredTop !== undefined && top < this.anchoredTop && el.clientHeight > paneWas && this.untouchedSince(now)) { this.restoreTo = this.anchoredTop; return !this.isNear(el) }
      if (this.anchoredTop !== undefined && top < this.anchoredTop && top >= el.scrollHeight - el.clientHeight - 1) this.anchoredTop = top
      return !this.isNear(el)
    }
    // 26 Dec 2026: up, and exactly at the end, is the browser pulling the view to a new end (the pane grew as a strip over the box closed, with Return just pressed): nobody went up, so it stays as it was
    if (top < last) { if (this.distance(el) >= 1) this.escaped = true }
    else if (this.isNear(el) && !this.pinned) this.escaped = false
    return !this.isNear(el)
  }

  private untouchedSince(now: number): boolean { return !this.held && now - this.inputAt >= INPUT_MS }
  /** After the thread's room was set for its new pane height: the anchored view goes back to the place the pane's growth pulled it from, once the content is tall enough for it. Never against the person's own scroll. */
  restore(el: HTMLElement, now = performance.now()): void {
    const to = this.restoreTo
    if (to === undefined) return
    if (this.held || now - this.inputAt < INPUT_MS) { this.restoreTo = undefined; return }
    const max = el.scrollHeight - el.clientHeight
    if (max <= 0) return
    const target = Math.min(to, max)
    if (el.scrollTop < target) { el.scrollTop = target; this.markOwn(el, now); this.anchoredTop = el.scrollTop }
    if (max >= to) this.restoreTo = undefined
  }

  /** Runs `move` (which sets the thread's scrollTop) only while the thread follows and nothing is being selected; marks the result as ours. Returns whether it ran. */
  run(el: HTMLElement, move: () => void, now = performance.now()): boolean {
    if (this.escaped) return false
    if (this.selecting(el)) { this.escaped = true; return false }
    move()
    this.markOwn(el, now)
    return true
  }

  /**
   * A message the person just sent: put it near the top of the view (the transcript's top padding is the rest), under it the live line, and let the answer grow downward
   * with the follow switched off. The view is at its end for the moment, so nothing is offered to jump to until the answer is longer than the pane.
   */
  anchor(el: HTMLElement, bubble: HTMLElement, now = performance.now(), peek = 0): void {
    const top = bubble.getBoundingClientRect().top - el.getBoundingClientRect().top + el.scrollTop - ANCHOR_PAD_PX - peek
    el.scrollTop = Math.max(0, top)
    this.markOwn(el, now)
    this.escaped = true
    this.pinned = false
    this.anchoredTop = el.scrollTop
  }

  /**
   * DSNB8 (the answer gets the space): the view is still where the anchor (or an earlier reveal) put it, i.e. the person has not scrolled since their message went out.
   */
  untouched(el: HTMLElement): boolean { return this.anchoredTop !== undefined && Math.abs(el.scrollTop - this.anchoredTop) < 2 }

  private glideTarget = 0
  private glideRaf = 0
  /**
   * DSNB13c (REAL51): like reveal(), for a part that arrives after the end of a task (the receipt row under the answer): the view glides down to the place it needs (about 20% of what is left a frame: a short soft ease-out), it does not step
   * there in one frame. A part that arrives meanwhile moves the target. The glide ends where the view cannot go on, or when the person scrolls (untouched is false), and without Web Animations frames or with reduced motion it is reveal().
   */
  revealSmooth(el: HTMLElement, by: number, now = performance.now()): boolean {
    if (!this.untouched(el) || !(by > 0)) return false
    const reduced = typeof document !== 'undefined' && document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true'
    if (reduced || typeof requestAnimationFrame !== 'function') return this.reveal(el, by, now)
    this.glideTarget = el.scrollTop + by
    if (this.glideRaf) return true
    const frame = (): void => {
      this.glideRaf = 0
      if (!this.untouched(el)) return
      const left = this.glideTarget - el.scrollTop
      if (left <= 0.5) return
      const before = el.scrollTop
      el.scrollTop = before + Math.min(left, Math.max(1.5, left * 0.2))
      this.markOwn(el)
      if (Math.abs(el.scrollTop - before) < 0.1) return // cannot go further (the end of the thread)
      this.anchoredTop = el.scrollTop
      this.glideRaf = requestAnimationFrame(frame)
    }
    this.glideRaf = requestAnimationFrame(frame)
    return true
  }
  /**
   * DSNB8: moves an untouched anchored view down by `by` px so the first lines of the answer are in view (the progress rows above an answer can fill a narrow or low pane, and the answer then
   * began under the fold, half behind the "jump to latest" arrow). Our own move: it is not read as the person's, and the view stays untouched for the next chunk. Returns whether it moved.
   */
  reveal(el: HTMLElement, by: number, now = performance.now()): boolean {
    if (!this.untouched(el) || !(by > 0)) return false
    el.scrollTop += by
    this.markOwn(el, now)
    this.anchoredTop = el.scrollTop
    return true
  }
}
