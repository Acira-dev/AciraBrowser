// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D3 row 19: the one tip element (rendered once, in the panel's top layer) and its behaviour (d-tip.ts). A plain div: role="tooltip", never focusable, never clickable.
import { useEffect, useLayoutEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { applyTipSprings, installTips } from './d-tip'
import { motionScale } from '../usePresence'
import './d-tip.css'

export function TipHost() {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => { applyTipSprings(motionScale()) }, [])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    return installTips(document, el)
  }, [])
  const layer = typeof document === 'undefined' ? null : (document.getElementById('root') ?? document.body)
  if (!layer) return null
  return createPortal(<div ref={ref} id="ap-tip" className="ap-tip ap-frost" role="tooltip" />, layer)
}
