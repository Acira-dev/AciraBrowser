// SPDX-License-Identifier: AGPL-3.0-only
// Design audit A3-06: what a Settings search result (or a "Settings >" link) does on an agent page, in one place so it can be tested. The row it names may lie inside a fold that is
// closed ("Advanced" on the Model page): every closed fold round it is opened first, then the row is brought to the middle and the focus is set on its control, as the
// browser's own pages do. A whole section (the block a page is made of) is only scrolled to its start; it takes no focus and opens nothing.
const FOCUSABLE = 'input:not([disabled]),button:not([disabled]),select:not([disabled]),textarea:not([disabled]),[role="switch"]:not([disabled]),[role="combobox"],[tabindex]:not([tabindex="-1"])'

/** The control a row's anchor stands for: the anchor itself, the first control inside it, or the first one after a heading anchor (before the next heading). */
export function controlFor(node: Element): HTMLElement | null {
  if (node.matches(FOCUSABLE)) return node as HTMLElement
  const inside = node.querySelector<HTMLElement>(FOCUSABLE)
  if (inside) return inside
  for (let next = node.nextElementSibling; next; next = next.nextElementSibling) {
    if (/^H[1-6]$/.test(next.tagName)) break
    if (next.matches(FOCUSABLE)) return next as HTMLElement
    const control = next.querySelector<HTMLElement>(FOCUSABLE)
    if (control) return control
  }
  return null
}

/** True once the anchor was on the page and has been shown; false while it is not there (the caller looks again a moment later). */
export function revealAnchor(doc: Document, anchor: string): boolean {
  const node = doc.getElementById(anchor)
  if (!node) return false
  if (node.tagName === 'SECTION') { node.scrollIntoView({ block: 'start' }); return true }
  for (let fold = node.closest('details'); fold; fold = fold.parentElement?.closest('details') ?? null) if (!fold.open) fold.open = true
  node.scrollIntoView({ block: 'center' })
  try { controlFor(node)?.focus({ preventScroll: true }) } catch { /* a control that cannot take the focus: the row is in view all the same */ }
  return true
}

/** The page has settled once nothing in it changed size for QUIET_MS after the landing, and at the latest SETTLE_MAX_MS after it. */
export const QUIET_MS = 700
export const SETTLE_MAX_MS = 4000
/** How long the page is looked at for the anchor (once per frame) before giving up. */
export const LOOK_MS = 1200
const PERSON = ['wheel', 'touchstart', 'keydown', 'pointerdown'] as const

/** The box that scrolls the node: its nearest ancestor that scrolls, else the document's own scroller. */
function scrollerOf(node: Element, win: Window): HTMLElement | null {
  for (let p = node.parentElement; p; p = p.parentElement) {
    const y = win.getComputedStyle(p).overflowY
    if (y === 'auto' || y === 'scroll' || y === 'overlay') return p
  }
  return win.document.scrollingElement as HTMLElement | null
}

/**
 * A Settings search result (or a "Settings >" link) on a page that is still drawing (25 Dec: "Plan and usage" from the search was left at the window's foot when the search changed the page).
 * The sheet calls this before paint. The anchor is revealed at once if it is there; until it is, every change of the page's content (`root`, the scroller, observed from the start) tries again
 * in the frame the change is drawn, and a look once per frame stands behind that (LOOK_MS). That reveal is the one landing a person sees. Afterwards, while the page settles, the blocks above may
 * still grow or shrink (they load their rows) and a row inside a fold that was just opened only gets its height a moment later: each change is answered in the SAME frame, after layout and
 * before paint, by putting the anchor where the landing means it to be (a section at its start, a row in the middle), with an instant scroll (never smooth, so reduced motion is the same), and
 * so is the first frame after the landing. A block that stands where it should is not moved, so no second scroll is ever seen. The person's first wheel, touch, key or press ends it, and so
 * does the page settling (QUIET_MS without a change, SETTLE_MAX_MS at most). Returns the stop (the sheet calls it when the page or the anchor changes).
 */
export function followAnchor(win: Window, anchor: string, root?: HTMLElement | null): () => void {
  const doc = win.document
  const Observer = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver ?? globalThis.ResizeObserver
  let done = false, landed = false, quiet = 0, cap = 0, frame = 0, look = 0
  let observer: ResizeObserver | null = null
  const theirs = () => stop()
  const stop = (): void => {
    if (done) return
    done = true
    if (look) { win.cancelAnimationFrame?.(look); win.clearTimeout(look) }
    win.clearTimeout(quiet); win.clearTimeout(cap)
    if (frame) win.cancelAnimationFrame?.(frame)
    observer?.disconnect(); observer = null
    for (const k of PERSON) win.removeEventListener(k, theirs, { capture: true })
  }
  const settle = () => { win.clearTimeout(quiet); quiet = win.setTimeout(stop, QUIET_MS) }
  // where the landing puts it: a whole section at its start, a row in the middle (revealAnchor's own rule); a no-op while it stands there
  const place = (): void => {
    const node = doc.getElementById(anchor)
    if (!node) return stop()
    node.scrollIntoView({ block: node.tagName === 'SECTION' ? 'start' : 'center', behavior: 'instant' as ScrollBehavior })
  }
  const watch = (box: Element): void => {
    if (observer || typeof Observer !== 'function') return
    observer = new Observer(() => { if (done) return; if (!landed) { tryLand(); return } place(); settle() })
    observer.observe(box)
    for (const child of Array.from(box.children)) observer.observe(child) // the page's content: it grows when any block in it does
  }
  const tryLand = (): boolean => {
    if (done || landed) return landed
    if (!revealAnchor(doc, anchor)) return false
    landed = true
    if (look) { win.cancelAnimationFrame?.(look); win.clearTimeout(look); look = 0 }
    const node = doc.getElementById(anchor)
    const box = root ?? (node ? scrollerOf(node, win) : null)
    if (!box || typeof Observer !== 'function') { stop(); return true }
    watch(box)
    if (win.requestAnimationFrame) frame = win.requestAnimationFrame(() => { frame = 0; if (!done) place() })
    settle()
    cap = win.setTimeout(stop, SETTLE_MAX_MS)
    return true
  }
  for (const k of PERSON) win.addEventListener(k, theirs, { capture: true, passive: true })
  if (root) watch(root)
  // until it is there: once per frame (as well as on every change of the content), about LOOK_MS at most
  const until = Date.now() + LOOK_MS
  const next = (): void => { look = 0; if (done || landed) return; if (tryLand()) return; if (Date.now() > until) return stop(); look = win.requestAnimationFrame ? win.requestAnimationFrame(next) : win.setTimeout(next, 16) }
  if (!tryLand()) next()
  return stop
}
