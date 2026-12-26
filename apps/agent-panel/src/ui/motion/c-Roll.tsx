// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-C row 9: a number that rolls by digit column when it changes. The visible text is exactly the new text (a changed digit keeps the old one only as a drawn pseudo-element), so what is read
// and copied is always the current number. Nothing rolls on the first draw, under reduced motion or the browser's Off.
// DSNB11 2: the roll is SHORT (a latency-bound token, never longer than ROLL_MAX_MS, no overshoot) and every changing digit sits in a window of its own that clips to the line (css: .ap-roll__d clips, the moving
// part is the inner .ap-roll__n), so a digit coming in from below or the old one leaving above never shows outside its line. Measured before: 737 ms, a new digit up to a full line below the clock's line.
import { useEffect, useState, type CSSProperties } from 'react'
import { cMotionAllowed, cSpring } from './c-motion'
import './c-roll.css'

/** A digit's roll never takes longer than this, whatever the browser's animation speed asks for. */
export const ROLL_MAX_MS = 180

export function RollText({ text }: { text: string }) {
  const [st, setSt] = useState({ text, prev: text, settled: true })
  if (st.text !== text) setSt({ text, prev: st.text, settled: false })
  const quick = cMotionAllowed() ? cSpring('hover.lift') : null
  const spring = quick ? { ...quick, ms: Math.min(quick.ms, ROLL_MAX_MS) } : null
  // the old digit's drawing ends with the roll (the animation's own end, or this timer when that event never comes, e.g. an interrupted animation)
  useEffect(() => {
    if (st.settled) return
    const t = setTimeout(() => setSt(s => (s.settled ? s : { ...s, settled: true })), (spring?.ms ?? 0) + 80)
    return () => clearTimeout(t)
  }, [st.settled, st.text]) // eslint-disable-line react-hooks/exhaustive-deps
  const cur = [...text]
  const old = [...st.prev]
  const shift = cur.length - old.length
  const style = spring ? ({ '--c-roll-ms': `${spring.ms}ms`, '--c-roll': spring.easing } as CSSProperties) : undefined
  return (
    <span className="ap-roll" style={style}>
      {cur.map((ch, i) => {
        const before = old[i - shift]
        const rolls = !!spring && st.prev !== text && /\d/.test(ch) && before !== ch
        // the old digit is only drawn (generated content with empty alternative text) and only while the roll runs: the attribute is removed when it ends, so nothing else ever reads it
        return rolls
          ? <span key={`${i}|${ch}|${st.prev}`} className="ap-roll__d" {...(!st.settled && before && /\d/.test(before) ? { 'data-prev': before } : {})} onAnimationEnd={e => { if (e.animationName === 'ap-roll-in') setSt(s => (s.settled ? s : { ...s, settled: true })) }}><span className="ap-roll__n">{ch}</span></span>
          : <span key={`${i}|${ch}`}>{ch}</span>
      })}
    </span>
  )
}

/** The line with ONE number in it rolling (the number is found in the finished sentence, so the wording stays the catalogue's). */
export function withRoll(line: string, num: string): React.ReactNode {
  const at = line.indexOf(num)
  if (at < 0 || !num) return line
  return <>{line.slice(0, at)}<RollText text={num} />{line.slice(at + num.length)}</>
}
