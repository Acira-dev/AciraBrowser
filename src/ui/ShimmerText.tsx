// SPDX-License-Identifier: AGPL-3.0-only
// The one text shimmer of the product (R101 UI-7): <ShimmerText text="Reading the page" /> for words that mean "working right now"
// (the live line, a running check, a sign-in being finished). Never for a state that is waiting, finished or settled.
//
// The technique (a soft band in a 250%-wide gradient, clipped to the glyphs, its background-position sliding) is ElevenLabs UI's
// ShimmeringText, https://github.com/elevenlabs/ui, MIT, Copyright (c) 2025 Eleven Labs Inc.; the full notice is in
// THIRD_PARTY_NOTICES.md. What this file adds to it: no animation library (the sweep is plain CSS, shimmer.css), one shared phase for
// every shimmer on the page, a pause while the words are off screen or the page is hidden, and a short opacity arrival when the
// words change (the sweep is never restarted by a new label, so a run that changes its words often still shows whole sweeps).
//
// It lives in the browser tree because the shared Connect component (features/connect-ai) is mounted in the browser's setup as well
// as in the agent panel; the panel reaches it as `@/ui/ShimmerText`. Colours are the host's `--text-1` and `--text-2`.
import { createElement, useLayoutEffect, useRef, type HTMLAttributes } from 'react'
import './shimmer.css'
import { systemReducedMotion } from './sharedMotion';

/** One sweep and its rest, in ms. It is `--ap-shimmer-cycle` in shimmer.css; shimmer.test.ts keeps the two equal. */
export const SHIMMER_CYCLE_MS = 3200

const live = new Set<HTMLElement>()
let observer: IntersectionObserver | undefined
let listening = false

/** Every shimmer starts at the page clock's position in the cycle, so two on screen sweep together (one calm wave, not two). */
function phase(el: HTMLElement): void {
  el.style.animationDelay = `${-(performance.now() % SHIMMER_CYCLE_MS)}ms`
}

function onVisibility(): void {
  document.documentElement.toggleAttribute('data-shimmer-paused', document.hidden)
  if (!document.hidden) live.forEach(phase)
}

function watch(el: HTMLElement): void {
  live.add(el)
  phase(el)
  if (!listening && typeof document !== 'undefined') {
    listening = true
    document.addEventListener('visibilitychange', onVisibility)
    if (document.hidden) onVisibility()
  }
  if (typeof IntersectionObserver === 'undefined') return
  observer ??= new IntersectionObserver(entries => {
    for (const entry of entries) {
      const target = entry.target as HTMLElement
      if (entry.isIntersecting) { if (target.hasAttribute('data-paused')) { target.removeAttribute('data-paused'); phase(target) } }
      else target.setAttribute('data-paused', '')
    }
  })
  observer.observe(el)
}

function unwatch(el: HTMLElement): void {
  live.delete(el)
  observer?.unobserve(el)
}

const reducedMotion = (): boolean =>
  systemReducedMotion() ||
  document.querySelector('.app')?.getAttribute('data-reduced-motion') === 'true'

export type ShimmerTextProps = Omit<HTMLAttributes<HTMLElement>, 'children'> & {
  /** The words. Real text (selectable, read by assistive technology); only the paint is the shimmer. */
  text: string
  /** The element to render; a span unless the words are a block of their own. */
  as?: 'span' | 'div' | 'strong' | 'p'
}

export function ShimmerText({ text, as = 'span', className, ...rest }: ShimmerTextProps) {
  const ref = useRef<HTMLElement>(null)
  const arrived = useRef(false)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    watch(el)
    return () => unwatch(el)
  }, [])
  // The first words arrive by opacity (280 ms, the enter curve); later words ease in from 40% (200 ms), never a cut and never a blink.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el || typeof el.animate !== 'function') return
    const first = !arrived.current
    arrived.current = true
    const reduced = reducedMotion()
    el.animate({ opacity: [first ? 0 : 0.4, 1] }, { duration: reduced ? 120 : first ? 280 : 200, easing: 'cubic-bezier(.23, 1, .32, 1)' })
  }, [text])
  return createElement(as, { ...rest, ref, className: className ? `ap-shimmer ${className}` : 'ap-shimmer' }, text)
}
