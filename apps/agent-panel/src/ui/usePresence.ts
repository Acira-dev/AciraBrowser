// SPDX-License-Identifier: AGPL-3.0-only
// R101 G-8 (spec 1): "never a cut". Everything that appears also leaves the same way it came, in about 0.7x the time. A component that is shown or
// hidden by a condition keeps its node for the exit: `closing` is true from the moment `show` turns false until the exit is over; the stylesheet
// plays the reversed motion on [data-closing]. Where the browser cannot animate (jsdom) or the person asked for reduced motion the node goes at once.
import { useEffect, useState } from 'react'

/** Whether motion plays at all (the same test the dock's glide and the menus use). */
export function motionAllowed(): boolean {
  if (typeof Element === 'undefined' || typeof Element.prototype.animate !== 'function') return false
  if (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent)) return false // the tests' DOM has no paint: a menu that is closed is gone
  if (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches) return false
  return document.querySelector('.app')?.getAttribute('data-reduced-motion') !== 'true'
}

/** The browser's motion scale (Fast / Premium / Off in its Settings), as the panel's root carries it. */
export function motionScale(): number {
  if (typeof document === 'undefined') return 1
  const n = Number.parseFloat((document.getElementById('root') ?? document.documentElement).style.getPropertyValue('--motion-scale'))
  return Number.isFinite(n) && n >= 0 ? n : 1
}

export function usePresence(show: boolean, exitMs = 140): { mounted: boolean; closing: boolean } {
  const [was, setWas] = useState(show)
  const [closing, setClosing] = useState(false)
  // derived during render: the node is never unmounted and remounted for the exit
  if (show !== was) { setWas(show); setClosing(!show && motionAllowed()) }
  useEffect(() => {
    if (!closing) return
    const t = window.setTimeout(() => setClosing(false), exitMs * motionScale() + 20)
    return () => window.clearTimeout(t)
  }, [closing, exitMs])
  return { mounted: show || closing, closing: !show && closing }
}
