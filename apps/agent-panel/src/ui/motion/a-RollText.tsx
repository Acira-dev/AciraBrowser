// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A row 3: when the live line's words change, the old words roll up and out while the new ones roll in from below (0.22 s, ease .22,1,.36,1). A WRAPPER around the browser's
// ShimmerText: the shimmer and the dot matrix are untouched. The state changes first (the new words are in the DOM at once); the leaving copy is aria-hidden and gone after the roll, so a
// screen reader only ever reads the one current line. Off under reduced motion and the browser's Off (the words then simply change).
import { useLayoutEffect, useRef, useState } from 'react'
import { ShimmerText } from '@/ui/ShimmerText'
import { motionAllowed, motionScale } from '../usePresence'
import './a-motion.css'

const ROLL_MS = 220
const ROLL_EASE = 'cubic-bezier(.22, 1, .36, 1)'
/** 14.11 (review): the old words are gone before the new ones begin to show (a frame never holds both: the old words overlapping the new ones was read as a glitch); the move itself is unchanged. */
const SWAP_AT = 0.4
export const ROLL_IN: Keyframe[] = [{ transform: 'translateY(6px)', opacity: 0 }, { transform: 'translateY(6px)', opacity: 0, offset: SWAP_AT }, { transform: 'none', opacity: 1 }]
export const ROLL_OUT: Keyframe[] = [{ transform: 'none', opacity: 1 }, { transform: 'translateY(-2px)', opacity: 0, offset: SWAP_AT }, { transform: 'translateY(-6px)', opacity: 0 }]

export function RollText({ text, className }: { text: string; className?: string }) {
  const inRef = useRef<HTMLSpanElement>(null)
  const prev = useRef(text)
  const [leaving, setLeaving] = useState<{ text: string; key: number } | null>(null)
  const seq = useRef(0)
  useLayoutEffect(() => {
    if (prev.current === text) return
    const old = prev.current
    prev.current = text
    if (!motionAllowed()) { setLeaving(null); return }
    const ms = Math.min(255, ROLL_MS * Math.max(.4, motionScale())) // SMOOTH 16: never past the 255 ms spatial cap
    inRef.current?.getAnimations?.().forEach(a => a.cancel())
    inRef.current?.animate(ROLL_IN, { duration: ms, easing: ROLL_EASE })
    setLeaving({ text: old, key: ++seq.current })
  }, [text])
  return (
    <span className="a-roll" data-testid="live-roll">
      <span ref={inRef} className="a-roll__in" style={{ display: 'block', minWidth: 0 }}><ShimmerText className={className} text={text} /></span>
      {leaving && (
        <span
          key={leaving.key}
          className={`a-roll__out ${className ?? ''}`}
          aria-hidden="true"
          data-testid="live-roll-out"
          ref={el => {
            if (!el || el.dataset.rolled) return
            el.dataset.rolled = '1'
            const ms = Math.min(255, ROLL_MS * Math.max(.4, motionScale()))
            const a = el.animate(ROLL_OUT, { duration: ms, easing: ROLL_EASE, fill: 'forwards' })
            const done = (): void => setLeaving(cur => (cur && cur.key === leaving.key ? null : cur))
            a.onfinish = done
            a.oncancel = done
          }}
        >{leaving.text}</span>
      )}
    </span>
  )
}
