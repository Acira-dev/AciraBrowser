// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A: rows 1-4. Reduced motion changes no state; Stop stays clickable through the swap; the composer's growth changes neither the text nor Enter / Shift+Enter; the stagger is capped; the live line shows ONE readable line.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Composer, type ComposerProps } from '../../chat/Composer'
import { ROLL_IN, ROLL_OUT, RollText } from './a-RollText'
import { EmptyNote } from '../EmptyNote'
import { FileText } from '../icons'
import { STAGGER_MS, STAGGER_ROWS, staggerMs } from './a-motion'

const allowed = vi.hoisted(() => ({ on: false }))
vi.mock('../usePresence', async (orig) => ({ ...(await orig<typeof import('../usePresence')>()), motionAllowed: () => allowed.on, motionScale: () => 1 }))

const animations: Array<{ el: Element; keyframes: unknown; opts: unknown }> = []
beforeEach(() => {
  animations.length = 0
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, keyframes: unknown, opts: unknown) {
    animations.push({ el: this, keyframes, opts })
    return { cancel() { /* none */ }, finish() { /* none */ }, addEventListener() { /* none */ }, onfinish: null, oncancel: null, playState: 'running', finished: Promise.resolve() } as unknown as Animation
  }
})
afterEach(() => { allowed.on = false; delete (Element.prototype as unknown as { animate?: unknown }).animate })

function Harness(props: Partial<ComposerProps> & { initial?: string }) {
  const [value, setValue] = useState(props.initial ?? '')
  return <Composer value={value} onChange={setValue} busy={false} onSubmit={props.onSubmit ?? (() => undefined)} onStop={props.onStop ?? (() => undefined)} tabs={[]} attached={[]} onToggleTab={() => undefined} skills={[]} onPickSkill={() => undefined} onClearTag={() => undefined} onClearSkill={() => undefined} {...props} />
}
const box = () => screen.getByLabelText('Message to Acira') as HTMLTextAreaElement

describe('row 2: one button that changes', () => {
  it('the same button node is Send then Stop; a click on it while it is Stop stops the run; the hit area and label follow the state at once', () => {
    allowed.on = true
    const onStop = vi.fn()
    const { rerender } = render(<Harness busy={false} onStop={onStop} />)
    const send = screen.getByRole('button', { name: 'Send' })
    expect(send).toHaveAttribute('type', 'submit')
    rerender(<Harness busy onStop={onStop} />)
    const stop = screen.getByRole('button', { name: 'Stop' })
    expect(stop, 'the very same node').toBe(send)
    expect(stop).toHaveAttribute('type', 'button')
    expect(stop).not.toBeDisabled()
    fireEvent.click(stop) // mid-swap: the state already says Stop
    expect(onStop).toHaveBeenCalledTimes(1)
    rerender(<Harness busy={false} onStop={onStop} />)
    expect(screen.getByRole('button', { name: 'Send' })).toBe(send)
  })
  it('reduced motion: the same end state (nothing animates)', () => {
    allowed.on = false
    const { rerender } = render(<Harness busy={false} />)
    rerender(<Harness busy />)
    expect(screen.getByRole('button', { name: 'Stop' })).toHaveAttribute('data-mode', 'stop')
    expect(animations).toEqual([])
  })
})

describe('row 1: the composer grows on a spring without touching the text or Enter', () => {
  it('typing more lines animates the height (motion on) and changes neither the value nor Enter / Shift+Enter', () => {
    allowed.on = true
    const onSubmit = vi.fn()
    render(<Harness onSubmit={onSubmit} initial="one" />)
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: 90 })
    fireEvent.change(box(), { target: { value: 'one\ntwo\nthree' } })
    expect(box().value).toBe('one\ntwo\nthree')
    expect(box().style.height).toBe('90px') // the state is set first
    fireEvent.keyDown(box(), { key: 'Enter', shiftKey: true })
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.keyDown(box(), { key: 'Enter' })
    expect(onSubmit).toHaveBeenCalledWith('one\ntwo\nthree')
  })
  it('reduced motion: no animation, same height', () => {
    allowed.on = false
    render(<Harness initial="one" />)
    Object.defineProperty(box(), 'scrollHeight', { configurable: true, value: 90 })
    fireEvent.change(box(), { target: { value: 'one\ntwo' } })
    expect(box().style.height).toBe('90px')
    expect(animations).toEqual([])
  })
})

describe('row 3: the live line rolls, one readable line', () => {
  it('a changed text: the new words are in the DOM at once, the old copy is aria-hidden and leaves; reduced motion just changes the words', () => {
    allowed.on = true
    const { rerender } = render(<RollText className="ap-live__text" text="Reading the page" />)
    rerender(<RollText className="ap-live__text" text="Clicking Next" />)
    const out = screen.getByTestId('live-roll-out')
    expect(out).toHaveAttribute('aria-hidden', 'true')
    expect(out).toHaveTextContent('Reading the page')
    const readable = [...document.querySelectorAll('[data-testid="live-roll"] *')].filter(e => e.getAttribute('aria-hidden') !== 'true' && !e.closest('[aria-hidden="true"]') && e.children.length === 0 && e.textContent)
    expect(readable.map(e => e.textContent).join('|')).toBe('Clicking Next')
    expect(animations.length).toBeGreaterThanOrEqual(2)
    allowed.on = false
    rerender(<RollText className="ap-live__text" text="Done" />)
    expect(screen.getByTestId('live-roll')).toHaveTextContent('Done')
  })
  it('14.11: the old words are gone before the new ones show: at no point of the roll are both more than a tenth visible', () => {
    const at = (kf: Keyframe[], p: number): number => { const f = kf.map(k => ({ o: Number(k.opacity), t: k.offset ?? (kf.indexOf(k) === 0 ? 0 : kf.indexOf(k) === kf.length - 1 ? 1 : NaN) })); const hi = f.findIndex(x => x.t >= p); const lo = Math.max(0, hi - 1); const a = f[lo]!, b = f[hi] ?? f[f.length - 1]!; return b.t === a.t ? b.o : a.o + (b.o - a.o) * ((p - a.t) / (b.t - a.t)) }
    for (let i = 0; i <= 100; i++) { const p = i / 100; expect(Math.min(at(ROLL_IN, p), at(ROLL_OUT, p))).toBeLessThanOrEqual(0.1) }
    expect(at(ROLL_IN, 1)).toBe(1)
    expect(at(ROLL_OUT, 0)).toBe(1)
  })
  it('no leaving copy when motion is off', () => {
    allowed.on = false
    const { rerender } = render(<RollText text="a" />)
    rerender(<RollText text="b" />)
    expect(screen.queryByTestId('live-roll-out')).toBeNull()
  })
})

describe('row 4: the stagger is capped', () => {
  it('40 ms apart, six rows deep: a 40-step log is complete in under 0.3 s', () => {
    expect([0, 1, 2, 5, 6, 39].map(staggerMs)).toEqual([0, 40, 80, 200, 200, 200])
    expect(STAGGER_MS).toBe(40)
    expect(STAGGER_ROWS).toBe(6)
    const css = readFileSync(path.resolve(__dirname, 'a-motion.css'), 'utf8')
    const dur = Number(/\[data-opening\] > \.ap-step \{ animation-duration: calc\((\d+)ms/.exec(css)![1])
    const delays = [...css.matchAll(/nth-child\([^)]*\) \{ animation-delay: calc\((\d+)ms/g)].map(m => Number(m[1]))
    expect(Math.max(...delays) + dur, 'the last of 40 rows finishes in under 300 ms at the default speed').toBeLessThan(300)
    expect(Math.max(...delays)).toBe(staggerMs(39))
  })
  it('every motion rule has a reduced-motion switch-off', () => {
    const css = readFileSync(path.resolve(__dirname, 'a-motion.css'), 'utf8')
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*\.a-tick path:last-of-type \{ animation: none; \}/)
    expect(css).toMatch(/data-reduced-motion="true"\] \.a-tick/)
  })
})

describe('MOTION-A2 row 16: toggles', () => {
  const css = readFileSync(path.resolve(__dirname, 'a-motion.css'), 'utf8')
  it('the knob of a settings switch slides on the press.up spring and stretches scaleX 1.15; reduced motion switches both off', () => {
    expect(css).toMatch(/\[role='switch'\]::after \{ transition: transform var\(--a-up-ms/)
    expect(css).toMatch(/scale: 1\.15 1/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\)[\s\S]*\[role='switch'\]::after[\s\S]*animation: none/)
    expect(css).not.toMatch(/translateX/) // the position is still the state's own rule (composer.css, settings.css)
  })
  it('no :active scale rule here (b-press.css owns the shared press, the agent\'s keys their own)', () => {
    const active = [...css.matchAll(/([^{}]*):active[^{]*\{[^}]*scale\(/g)].map(m => m[1]!)
    expect(active).toEqual([])
  })
})

describe('MOTION-A2 row 21: empty notes', () => {
  it('render as before (same lines, same order); the fade is opacity only, 40 ms apart, once', () => {
    render(<EmptyNote icon={FileText} title="Nothing yet" line="It will show up here." />)
    expect(screen.getByTestId('empty-note')).toHaveTextContent('Nothing yetIt will show up here.')
    const css = readFileSync(path.resolve(__dirname, 'a-motion.css'), 'utf8')
    const block = css.slice(css.indexOf('@keyframes a-empty-in'))
    expect(block).toMatch(/@keyframes a-empty-in \{ from \{ opacity: 0; \} \}/)
    expect([...block.matchAll(/animation-delay: calc\((\d+)ms/g)].map(m => Number(m[1]))).toEqual([40, 80, 120])
    expect(block).not.toMatch(/translate|scale\(/)
  })
})
void act
