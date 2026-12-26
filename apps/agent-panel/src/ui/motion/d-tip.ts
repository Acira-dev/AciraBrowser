// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D3 row 19: ONE small tip for the panel's icon-only buttons that glides from one button to its neighbour instead of re-popping (Bencho "glide-tip": motion only). It replaces the OS
// `title` tooltip only where it is wired (an icon-only button of the panel with a name); the button keeps its accessible name; the tip is role="tooltip", pointer-events none, never takes
// focus, never sits on the button it describes, and is never offered on the Stop control or inside an approval card. The springs are the browser's menu tokens (imported, never copied).
import { springFor } from '@browser/ui/motionTokens'
import { springEasing } from '@browser/ui/springs'
import { motionAllowed, motionScale } from '../usePresence'
import { speedOf } from './d-menu'

/** The pause before a first tip (hover). A keyboard focus shows it at once. */
export const TIP_DELAY_MS = 450
/** A tip that was up this recently glides to the next button at once (no second wait). */
export const TIP_GLIDE_WINDOW_MS = 400
const MARGIN = 8
const GAP = 6

const NO_TIP = '[role="alertdialog"], .ap-approval, .ap-permcard, .au-plan, .ap-ask, [data-no-tip], [role="tooltip"]'

/** The wired target for an event target: an icon-only panel button with a name, never Stop and never inside an approval card. */
export function tipTarget(node: EventTarget | null, narrow: () => boolean = () => typeof matchMedia === 'function' && matchMedia('(max-width: 340px)').matches): HTMLElement | null {
  const el = node instanceof Element ? node.closest<HTMLElement>('button, [role="button"]') : null
  if (!el || el.hasAttribute('disabled') || el.closest(NO_TIP)) return null
  if (el.matches('[class*="stop"], [data-stop]') || el.querySelector('.ap-stop-glyph, .ap-stopmark')) return null
  if (!nameOf(el)) return null
  const text = (el.textContent ?? '').trim()
  const iconOnly = text === '' || (narrow() && !!el.closest('.ap-result__actions'))
  return iconOnly || el.hasAttribute('data-tip') ? el : null // `data-tip`: a button with a word whose tooltip says more than the word (the AI in the message box: its limit and its model)
}

export const nameOf = (el: HTMLElement): string => (el.getAttribute('aria-label') || el.getAttribute('data-tip-title') || el.getAttribute('title') || el.textContent || '').trim()

/** The words of the tip, and whether they add anything beyond the accessible name (then the tip is the button's description). */
export function tipWords(el: HTMLElement): { text: string; describes: boolean } {
  const label = (el.getAttribute('aria-label') ?? '').trim()
  const title = (el.getAttribute('data-tip-title') ?? el.getAttribute('title') ?? '').trim()
  const text = title || label || (el.textContent ?? '').trim()
  return { text, describes: !!label && !!title && title !== label }
}

export interface Place { x: number; y: number; below: boolean }
/** Where the tip goes: centred under the button (above when there is no room), inside the pane with a margin, never on the button. */
export function placeTip(btn: { left: number; top: number; right: number; bottom: number }, tip: { w: number; h: number }, view: { w: number; h: number }, side?: 'below' | 'above'): Place {
  const w = Math.min(tip.w, Math.max(0, view.w - 2 * MARGIN))
  let below = side ? side === 'below' : true
  if (!side && btn.bottom + GAP + tip.h > view.h - MARGIN && btn.top - GAP - tip.h >= MARGIN) below = false
  const y = below ? btn.bottom + GAP : btn.top - GAP - tip.h
  const centre = (btn.left + btn.right) / 2
  const x = Math.min(Math.max(centre - w / 2, MARGIN), Math.max(MARGIN, view.w - MARGIN - w))
  return { x: Math.round(x), y: Math.round(Math.min(Math.max(y, MARGIN), Math.max(MARGIN, view.h - MARGIN - tip.h))), below }
}

/** Whether a tip placed at `box` would cover the Stop control or a button of an approval card / dialog. */
export function collides(box: { left: number; top: number; right: number; bottom: number }, doc: Document, except: HTMLElement): boolean {
  const guarded = doc.querySelectorAll<HTMLElement>('.ap-stop-glyph, .ap-stopmark, .ap-approval button, .ap-permcard button, .au-plan button, [role="alertdialog"] button')
  for (const g of Array.from(guarded)) {
    const el = g.closest<HTMLElement>('button') ?? g
    if (el === except) continue
    const r = el.getBoundingClientRect()
    if (r.width === 0 && r.height === 0) continue
    if (box.left < r.right && box.right > r.left && box.top < r.bottom && box.bottom > r.top) return true
  }
  return false
}

export interface TipDeps { now: () => number; setTimer: (fn: () => void, ms: number) => number; clearTimer: (id: number) => void; motion: () => boolean }
const realDeps: TipDeps = { now: () => Date.now(), setTimer: (fn, ms) => window.setTimeout(fn, ms), clearTimer: id => window.clearTimeout(id), motion: motionAllowed }

/** The tip's behaviour on one document. `tip` is the one element it moves (role="tooltip"). Returns the stop function. */
export function installTips(doc: Document, tip: HTMLElement, deps: TipDeps = realDeps): () => void {
  let current: HTMLElement | null = null
  let timer: number | undefined
  let hiddenAt = -Infinity
  let describedBy: HTMLElement | null = null
  let titled: HTMLElement | null = null
  const win = doc.defaultView ?? window

  const restoreTitle = () => { if (titled) { const t = titled.getAttribute('data-tip-title'); if (t !== null) { titled.setAttribute('title', t); titled.removeAttribute('data-tip-title') } titled = null } }
  const unlink = () => { if (describedBy) { describedBy.removeAttribute('aria-describedby'); describedBy = null } }
  const hide = () => {
    if (timer !== undefined) { deps.clearTimer(timer); timer = undefined }
    if (current) hiddenAt = deps.now()
    current = null
    tip.removeAttribute('data-open')
    unlink()
    restoreTitle()
  }
  const show = (btn: HTMLElement) => {
    const was = tip.hasAttribute('data-open')
    const wasRecent = was || deps.now() - hiddenAt < TIP_GLIDE_WINDOW_MS
    restoreTitle(); unlink()
    // the OS tooltip would double the tip: the title waits on data-tip-title while the tip is up (restored on hide)
    if (btn.hasAttribute('title')) { btn.setAttribute('data-tip-title', btn.getAttribute('title') ?? ''); btn.removeAttribute('title'); titled = btn }
    const { text, describes } = tipWords(btn)
    tip.textContent = text
    current = btn
    if (describes) { btn.setAttribute('aria-describedby', tip.id); describedBy = btn }
    const r = btn.getBoundingClientRect()
    const view = { w: doc.documentElement.clientWidth || win.innerWidth, h: doc.documentElement.clientHeight || win.innerHeight }
    const size = { w: Math.min(tip.offsetWidth, view.w - 2 * MARGIN), h: tip.offsetHeight }
    let place = placeTip(r, size, view)
    // never over the Stop control or an approval card's buttons: the other side, else no tip at all
    const over = (p: Place) => collides({ left: p.x, top: p.y, right: p.x + size.w, bottom: p.y + size.h }, doc, btn)
    if (over(place)) { place = placeTip(r, size, view, place.below ? 'above' : 'below'); if (over(place)) { hide(); return } }
    const gliding = wasRecent && deps.motion()
    if (gliding) tip.setAttribute('data-glide', ''); else tip.removeAttribute('data-glide')
    tip.style.transform = `translate(${place.x}px, ${place.y}px)`
    tip.setAttribute('data-side', place.below ? 'below' : 'above')
    tip.removeAttribute('data-cut')
    tip.setAttribute('data-open', '')
  }
  const arm = (btn: HTMLElement, immediate: boolean) => {
    if (timer !== undefined) { deps.clearTimer(timer); timer = undefined }
    if (immediate || tip.hasAttribute('data-open') || deps.now() - hiddenAt < TIP_GLIDE_WINDOW_MS) { show(btn); return }
    timer = deps.setTimer(() => { timer = undefined; show(btn) }, TIP_DELAY_MS)
  }
  /** The button that was pressed: its hint is gone at once and does not come back while the pointer stays on it, nor while what it opened is open. */
  let pressed: HTMLElement | null = null
  const quiet = (btn: HTMLElement): boolean => btn === pressed || btn.getAttribute('aria-expanded') === 'true'
  const onOver = (e: Event) => { const t = tipTarget(e.target); if (pressed && t !== pressed) pressed = null; if (t && quiet(t)) { hide(); return } if (!t) { if (current && !(e.target instanceof Element && current.contains(e.target))) hide(); return } if (t !== current) arm(t, false) }
  const onOut = (e: Event) => { const to = (e as MouseEvent).relatedTarget; if (current && !(to instanceof Node && current.contains(to))) { if (timer !== undefined) { deps.clearTimer(timer); timer = undefined } hide() } else if (!current && timer !== undefined) { deps.clearTimer(timer); timer = undefined } }
  const onFocus = (e: Event) => {
    const t = tipTarget(e.target)
    if (!t) { hide(); return }
    if (!pointerFocus && !quiet(t)) arm(t, true)
  }
  let pointerFocus = false // a focus that came from a press is not a keyboard focus: no tip
  const onKey = (e: Event) => { pointerFocus = false; if ((e as KeyboardEvent).key === 'Escape') hide(); else pressed = null } // never stopped: Escape is also Stop in the panel
  const onHide = () => hide()
  const onPress = (e: Event) => { pointerFocus = true; pressed = tipTarget(e.target); tip.setAttribute('data-cut', ''); hide() }
  doc.addEventListener('pointerover', onOver)
  doc.addEventListener('pointerout', onOut)
  doc.addEventListener('focusin', onFocus)
  doc.addEventListener('focusout', onHide)
  doc.addEventListener('keydown', onKey, true)
  doc.addEventListener('pointerdown', onPress, true)
  doc.addEventListener('scroll', onHide, true)
  win.addEventListener('resize', onHide)
  win.addEventListener('blur', onHide)
  return () => {
    hide()
    doc.removeEventListener('pointerover', onOver); doc.removeEventListener('pointerout', onOut)
    doc.removeEventListener('focusin', onFocus); doc.removeEventListener('focusout', onHide)
    doc.removeEventListener('keydown', onKey, true); doc.removeEventListener('pointerdown', onPress, true)
    doc.removeEventListener('scroll', onHide, true)
    win.removeEventListener('resize', onHide); win.removeEventListener('blur', onHide)
  }
}

/** The tip's springs on the panel root: the glide is `menu.grow`, the fade `menu.fade` (the browser's table; Off: no motion). */
export function applyTipSprings(scale: number, root: HTMLElement | null = typeof document === 'undefined' ? null : (document.getElementById('root') ?? document.documentElement)): void {
  if (!root) return
  const speed = speedOf(scale)
  const grow = springFor('menu.grow', speed)
  const fade = springFor('menu.fade', speed)
  const g = grow ? springEasing(grow, 1) : { duration: 0, easing: 'linear' }
  root.style.setProperty('--d-tip-glide-ms', `${Math.round(g.duration)}ms`)
  root.style.setProperty('--d-tip-glide-ease', g.easing)
  root.style.setProperty('--d-tip-fade-ms', `${fade ? Math.round(fade.duration * 1000) : 0}ms`)
}
export { motionScale }
