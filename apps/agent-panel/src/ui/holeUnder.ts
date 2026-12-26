// SPDX-License-Identifier: AGPL-3.0-only
// THE HOLE UNDER A SEE-THROUGH MENU (25 Dec 2026, after the pictures of the joined app).
// A chat row's menu, its delete question, the answer's More menu and its forms take the ground right where they lie: on glass they are see-through, the ground and one faint step of the ink
// (ui/look.css), never a colour of their own (one colour cannot stand for glass where the ground has several: they were slate and maroon slabs on a theme's field and on a coloured desktop).
// A see-through plate is only right while NOTHING lies under it, and a popover lands where it finds room (ui/Popover.tsx): in its list, past the list's foot, flipped up over the search field, the tabs
// and the head's title, slid over its own row, down over the thread or the message box. A blur does not help: on a see-through page the blurred copy lies over the sharp original, so a word or an edge
// under the plate stays as sharp as it was (the list's lower edge ran as a line through the menu). So while such a menu is open, what lies under it has a hole of the menu's exact shape.
//   SAFE WHEN IT FAILS: the see-through look hangs on the mark this sets (`data-holed`, look.css). A menu is marked in the same turn in which what lies under it has been cut, before its first frame is
//   painted; where this does not run, throws, or finds nothing to cut, the menu has no mark and is the solid plate. So it is while a part under it wears another cut than this one (its own
//   movement, as an animation, wins over this cut for its time): the mark is held only while the cut is in force on every part under the menu, read each frame.
//   FROM THE FIRST FRAME TO THE LAST: it starts in the turn the menu is hung on #root and follows the menu's own box while it grows, stands and leaves (its place, its size and its corners, scaled as
//   the menu is); it ends in the turn the menu is taken away.
//   NO COST WHILE NONE IS OPEN: one watcher on what is hung on #root itself and one on three attribute names (see TOP), neither on what the thread writes; no timer, no frame loop. While one is open it
//   reads the places once a frame and writes only what moved.
//   EACH LAYER IS CUT BY ITSELF, never through an element that holds a plate of glass: a clip makes its element the root of every backdrop filter inside it, and the glass in it (the message box, a menu
//   of the top line) would lose the ground it filters. The thread is cut on its lane, not on its window: the window has a clip of its own while the box changes height (chat/Box.tsx), and the thread's
//   own fade (--thread-fade) is a mask on the list inside, so both hold together, also while an answer grows under an open menu (the hole stands where the menu stands, not where the words are).

/** The plates that may be see-through. They are hung on #root itself (ui/Popover.tsx layer()), outside the pane. */
export const MENUS = '.ap-pop.ap-chatrow-pop, .ap-pop.ap-pop--more, .ap-pop.ap-pop--form'
/** The menus of the top line, where the look asks for them see-through too (beside the open chats column, chats/chats.css): the "..." menu and the schedule line's menu are mounted for good and say
 *  with `data-open` that they are shown; the Chats list is in the page only while shown. They stand in the head, not on #root, so they are learned from the app's own marks. (The schedule sheet wears
 *  the same class but says nothing when it comes: it is not learned and keeps its solid plate.) */
export const TOP = '.au-top[data-open], .ap-pop.au-top'
/** A notice over a page of Settings (app/App.tsx says so on its wrap, and tells this helper that one has come: `syncHoles`): it fades in at its place, so nothing of the page moves away for it; the
 *  page's list is cut in its shape while it stands. Not in a stack, where one notice lies on another. */
export const NOTICE = '.ap-toast-wrap[data-page]:not([data-stack]) > .t-toast'
/** What can lie under them: the Chats list (plate and rows), the chats column and the page of all chats, the thread, what stands in the dock (the message box, a card), what stands in the head, and the
 *  lines under the head; and under a notice the list of a page of Settings, with the bar over unsaved changes where it stands there. */
export const LAYERS = '.ap-chats-pop, .ap-chatcol, .ap-allchats, .ap-chat__body, .ap-dock > *, .ap-header > *, .ap-needs, .ap-global, .ap-schedline, .ap-settings--embedded .bs-main, .rl-unsaved-bar'
/** The mark: set on a menu whose ground has been cleared. look.css makes the plate see-through only with it. */
export const HOLED = 'data-holed'

export interface Hole { x: number; y: number; w: number; h: number; rx: number; ry: number }
const n = (v: number): string => String(Math.round(v * 10) / 10)
/** How far past its own box a layer is kept: room for its soft shadow. Not "everything": a layer of glass is cut through a picture of its own, and Chromium drops a clip of tens of thousands of pixels there
 *  (the Chats list came out square and uncut, seen on the plain page, 25 Dec). */
export const AROUND = 64
/** `clip-path` for a layer of `w` x `h`: its box and the room for its shadow, but the rounded plates, given in the layer's own measure. */
export function holePath(holes: readonly Hole[], w: number, h: number): string {
  const one = ({ x, y, w, h, rx: cx, ry: cy }: Hole): string => {
    const rx = Math.max(0, Math.min(cx, w / 2)), ry = Math.max(0, Math.min(cy, h / 2)), right = x + w, foot = y + h, arc = `A${n(rx)} ${n(ry)} 0 0 1 `
    return `M${n(x + rx)} ${n(y)}H${n(right - rx)}${arc}${n(right)} ${n(y + ry)}V${n(foot - ry)}${arc}${n(right - rx)} ${n(foot)}H${n(x + rx)}${arc}${n(x)} ${n(foot - ry)}V${n(y + ry)}${arc}${n(x + rx)} ${n(y)}Z`
  }
  return `path(evenodd, "M${-AROUND} ${-AROUND}H${n(w + AROUND)}V${n(h + AROUND)}H${-AROUND}Z ${holes.map(one).join(' ')}")`
}

/** In the head a layer is never cut through an element that holds a plate of glass (its keys hold the Chats list): there its parts are cut one by one, each key by itself, and the plate is a layer of
 *  its own (LAYERS). Without this the keys of the head would stand sharp under a menu that opened upward over them. */
const GLASS = '.ap-pop, .au-top'
const apart = (layer: HTMLElement, holds: (part: HTMLElement) => boolean): HTMLElement[] =>
  layer.matches(GLASS) || !holds(layer) ? [layer] : [...layer.children].flatMap(part => (part instanceof HTMLElement && !part.matches(GLASS) ? apart(part, holds) : []))
const holdsGlass = (part: HTMLElement): boolean => part.querySelector(GLASS) !== null

/** The key a menu of the top line hangs on: the two stand in one small wrap (app/App.tsx, the schedule line). Only that wrap, never a larger thing that happens to hold the menu. */
const ownKey = (menu: HTMLElement, layer: HTMLElement): boolean => !!menu.parentElement?.matches('.ap-chip-wrap') && menu.parentElement.contains(layer)

/** Is this layer cut by the hole in fact? Read from what the layer wears, not from what was written on it. */
const inForce = (layer: HTMLElement): boolean => { const worn = getComputedStyle(layer); return (worn.clipPath || worn.getPropertyValue('clip-path')).includes('evenodd') }

/** Does the look want this menu see-through now? Its token says so (look.css: only on glass; with less transparency or more contrast the menu is solid and covers what is under it by itself). */
const wantsSeeThrough = (menu: HTMLElement): boolean => getComputedStyle(menu).getPropertyValue('--ap-over-if-holed').trim() !== ''

/** For a plate that is neither hung on #root nor a menu of the top line (the notice): its host says here that it has come or changed. Without the helper nothing happens, and the plate is solid. */
let again: (() => void) | null = null
export const syncHoles = (): void => { again?.() }

export function installHoleUnder(root: HTMLElement | null = typeof document === 'undefined' ? null : document.getElementById('root'), wants: (menu: HTMLElement) => boolean = wantsSeeThrough): () => void {
  if (!root || typeof MutationObserver === 'undefined' || typeof requestAnimationFrame === 'undefined') return () => {}
  let frame = 0, cut = new Map<HTMLElement, string>()
  const solid = (): void => { for (const layer of cut.keys()) layer.style.removeProperty('clip-path'); cut = new Map(); for (const menu of root.querySelectorAll(`[${HOLED}]`)) menu.removeAttribute(HOLED) }
  const sync = (): void => {
    if (frame) { cancelAnimationFrame(frame); frame = 0 }
    try {
      const menus = [...root.querySelectorAll<HTMLElement>(`${MENUS}, ${TOP}, ${NOTICE}`)].filter(wants)
      const holdsMenu = (part: HTMLElement): boolean => menus.some(menu => menu !== part && part.contains(menu))
      const plates = menus.map(menu => {
        const at = menu.getBoundingClientRect(), r = Number.parseFloat(getComputedStyle(menu).borderTopLeftRadius) || 0
        return { menu, at, rx: r * (menu.offsetWidth ? at.width / menu.offsetWidth : 1), ry: r * (menu.offsetHeight ? at.height / menu.offsetHeight : 1), under: [] as HTMLElement[], top: menu.matches('.au-top') } // scaled as the menu is while it comes and goes
      }).filter(p => p.at.width > 0 && p.at.height > 0)
      const next = new Map<HTMLElement, string>()
      // a layer that holds a plate of glass (in the head) or the open menu itself (the schedule line holds its own) is never cut whole: its parts are, one by one
      if (plates.length) for (const layer of [...root.querySelectorAll<HTMLElement>(LAYERS)].flatMap(layer => apart(layer, layer.parentElement?.matches('.ap-header') ? holdsGlass : holdsMenu))) {
        // never a menu for itself (the Chats list is a layer under a row's menu and may be a plate of its own); nor the key a menu of the top line hangs on: that menu grows out of its key, and the
        // key stays whole under it as it does where the menu is glass
        const own = layer.getBoundingClientRect()
        const over = plates.filter(({ at, menu, top }) => menu !== layer && at.left < own.right && at.right > own.left && at.top < own.bottom && at.bottom > own.top && !(top && ownKey(menu, layer)))
        if (!over.length) continue
        next.set(layer, holePath(over.map(({ at, rx, ry }) => ({ x: at.left - own.left, y: at.top - own.top, w: at.width, h: at.height, rx, ry })), own.width, own.height))
        for (const plate of over) plate.under.push(layer)
      }
      for (const [layer, path] of next) if (cut.get(layer) !== path) layer.style.setProperty('clip-path', path)
      for (const layer of cut.keys()) if (!next.has(layer)) layer.style.removeProperty('clip-path')
      cut = next
      // the mark: only a menu whose ground has just been cleared is see-through; one that found nothing to cut stays the solid plate. And cleared means the cut is IN FORCE on every part under it: a
      // part's own movement may cut it with an animation (a card that comes into the dock, the box that changes), and an animation wins over this cut for its time. For that time the menu is solid.
      // A menu of the top line may be alone: the app itself steps the chat back under it (ui/stepBack.ts), as it does where that menu is glass, so nothing to cut is its ordinary case.
      const holed = new Set(plates.filter(p => (p.under.length > 0 || p.top) && p.under.every(inForce)).map(p => p.menu))
      for (const menu of root.querySelectorAll<HTMLElement>(`[${HOLED}]`)) if (!holed.has(menu)) menu.removeAttribute(HOLED)
      for (const menu of holed) if (!menu.hasAttribute(HOLED)) menu.setAttribute(HOLED, '')
      if (menus.length) frame = requestAnimationFrame(sync) // it follows the menu while one is there; with none open nothing runs
    } catch { solid() } // whatever went wrong: no mark, no hole, the solid plates
  }
  // The menus of the top line are not hung on #root. They are learned from three marks: the app's own two on .ap-app (ui/stepBack.ts: a menu of the top line is open, the Chats list is open) and
  // `data-open` on a menu that is mounted for good. One watcher for these three attribute names under .ap-app, and it acts only for .ap-app itself or a menu of the top line: a growing answer writes
  // none of them, so nothing runs for the thread.
  let app: Element | null = null
  const marks = new MutationObserver(records => { if (records.some(r => r.target === app || (r.target instanceof Element && r.target.matches('.au-top')))) sync() })
  const findApp = (): void => {
    const now = root.querySelector('.ap-app')
    if (now === app) return
    marks.disconnect(); app = now
    if (app) marks.observe(app, { attributes: true, attributeFilter: ['data-open', 'data-head-open', 'data-chats-open'], subtree: true })
  }
  const watch = new MutationObserver(() => { findApp(); sync() }) // in the turn a menu is hung on #root or taken away, before that frame is painted
  watch.observe(root, { childList: true })
  findApp()
  sync()
  again = sync
  return () => { if (again === sync) again = null; watch.disconnect(); marks.disconnect(); if (frame) cancelAnimationFrame(frame); frame = 0; solid() }
}
