// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13 (the real-AI tester, 320 px, three helpers: at the end of a task the answer left the place above the work block and took the one under it, in ONE frame: the block's row stepped -110, +80, -44, -29 px and the answer -34 / -176).
// The turn remembers where its marked parts (`data-flip`) stood before the change and lets each glide from there to its new place in the calm 180 ms of the other folds (a transform only: nothing about the layout is animated, so
// what the thread measures is final at once); reduced motion and a browser without Web Animations: at once, nothing.

/** Where each marked part of the turn stands (viewport px) right now. The first part of a name wins. */
export function snapshotFlip(root: HTMLElement | null): Map<string, number> {
  const out = new Map<string, number>()
  if (!root) return out
  for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    const key = el.dataset.flip!
    if (!out.has(key)) out.set(key, el.getBoundingClientRect().top)
  }
  return out
}

/** The chat's fold (ui/premium/dsnb9.css .ap-fold): 260 ms with this curve. */
export const FOLD_MS = 260
export const FOLD_EASE = 'cubic-bezier(.22, 1, .36, 1)'

/** 180 ms for a short way, up to 360 ms for a long one. */
export function flipMs(distance: number): number { return Math.round(Math.min(360, Math.max(180, 120 + distance * 0.45))) }

/** After the change: every marked part that was somewhere else starts from there and glides to where it is now. Returns how many moved. */
export function playFlip(root: HTMLElement | null, before: Map<string, number>): number {
  if (!root || before.size === 0) return 0
  const reduced = document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (reduced) return 0
  const seen = new Set<string>()
  let moved = 0
  for (const el of root.querySelectorAll<HTMLElement>('[data-flip]')) {
    const key = el.dataset.flip!
    if (seen.has(key)) continue
    seen.add(key)
    const was = before.get(key)
    if (was === undefined || typeof el.animate !== 'function') continue
    const dy = was - el.getBoundingClientRect().top
    if (Math.abs(dy) < 2) continue
    // The work block's own way: a longer way takes a little longer (180 ms up to 360 ms) and starts gently (a strong ease-out covers most of a long way in the first frame). What sits UNDER the block is carried by the block's own
    // 260 ms fold as well (its rows fold away while the answer glides): it glides with the very same time and curve (the two add up to one steady movement; with another curve the answer first rose, then fell: five reversals measured).
    const under = key !== 'run'
    el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], under ? { duration: FOLD_MS, easing: FOLD_EASE } : { duration: flipMs(Math.abs(dy)), easing: 'cubic-bezier(.45, 0, .2, 1)' })
    moved++
  }
  return moved
}

/** DSNB13c (REAL51): the rest of the thread around a turn (the turns and notices before and after it): where each stands now. When the end of a task moves the view, they glide with it. */
export function snapshotSiblings(turn: HTMLElement | null): Array<[HTMLElement, number]> {
  const out: Array<[HTMLElement, number]> = []
  const parent = turn?.parentElement
  if (!turn || !parent) return out
  for (const el of Array.from(parent.children)) if (el !== turn && el instanceof HTMLElement) out.push([el, el.getBoundingClientRect().top])
  return out
}

/** After the change: each of them that is somewhere else starts from there and glides to its place with the work block's fold (same time, same curve), so the view's move and the fold's are ONE movement. Returns how many moved. */
export function playSiblings(before: Array<[HTMLElement, number]>): number {
  if (before.length === 0) return 0
  const reduced = document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true' || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches)
  if (reduced) return 0
  let moved = 0
  for (const [el, was] of before) {
    if (typeof el.animate !== 'function') continue
    const dy = was - el.getBoundingClientRect().top
    if (Math.abs(dy) < 2) continue
    el.animate([{ transform: `translateY(${dy}px)` }, { transform: 'none' }], { duration: FOLD_MS, easing: FOLD_EASE })
    moved++
  }
  return moved
}
