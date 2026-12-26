// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-C row 9: the credits line's bar goes to its new length with clip-path: inset() on a spring from the browser's table (a touch past, then settles). The length is the same percent as before.
import type { CSSProperties } from 'react'
import { cSpring } from './c-motion'

export function springBarStyle(percent: number): CSSProperties {
  const p = Math.max(0, Math.min(100, percent))
  const s = cSpring('reorder.release')
  return { clipPath: `inset(0 ${100 - p}% 0 0)`, ...(s ? ({ '--c-bar-ms': `${s.ms}ms`, '--c-bar': s.easing } as CSSProperties) : {}) }
}
