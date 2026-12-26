// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-B3 row 17: the settings folds and the "What costs credits?" list open on the browser's sweep / panel.expand with their lines easing in one after another. The state
// changes at the click (open, aria-expanded, presence); the motion is instant under reduced motion; the lines are 35 ms apart, the first six, opacity and 4 px.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CreditsExplainer } from '../features/account/AllowanceMeter'
import { setFoldForTests } from '../ui/motion/b-fold'
import { LINE_CAP, LINE_STEP_MS } from '../ui/motion/b-lines'
import { SettingsFold } from './SettingsFold'

let animated: Array<{ el: Element; frames: Keyframe[]; options: KeyframeAnimationOptions }>
beforeEach(() => {
  vi.useFakeTimers()
  animated = []
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, frames: Keyframe[], options: KeyframeAnimationOptions) { animated.push({ el: this, frames, options }); return { finished: new Promise<void>(() => undefined), cancel: () => undefined } }
  ;(Element.prototype as unknown as { getAnimations: unknown }).getAnimations = () => []
  Element.prototype.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 120, right: 300, bottom: 120, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect
})
afterEach(() => { vi.useRealTimers(); setFoldForTests(undefined); delete (Element.prototype as unknown as { animate?: unknown }).animate; delete (Element.prototype as unknown as { getAnimations?: unknown }).getAnimations })

const lines = (n: number) => Array.from({ length: n }, (_, i) => <p key={i}>line {i}</p>)

describe('SettingsFold', () => {
  it('lets the browser\'s own disclosure sweep run (no opt-out) and opens at the click', () => {
    setFoldForTests(false)
    const { container } = render(<SettingsFold title="Advanced">{lines(3)}</SettingsFold>)
    const details = container.querySelector('details')!
    expect(details.hasAttribute('data-no-disclosure-motion')).toBe(false)
    fireEvent.click(container.querySelector('summary')!)
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(details.open).toBe(true)
    expect(animated).toHaveLength(0) // reduced motion / Off: nothing moves
  })
  it('on open the first six lines ease in, 35 ms apart, opacity and 4 px', () => {
    setFoldForTests(true)
    const { container } = render(<SettingsFold title="How this works">{lines(9)}</SettingsFold>)
    const details = container.querySelector('details')!
    details.open = true
    fireEvent(details, new Event('toggle'))
    expect(animated).toHaveLength(9)
    const delays = animated.map(a => a.options.delay)
    expect(delays.slice(0, LINE_CAP)).toEqual([0, 1, 2, 3, 4, 5].map(i => i * LINE_STEP_MS))
    expect(delays.slice(LINE_CAP).every(d => d === (LINE_CAP - 1) * LINE_STEP_MS)).toBe(true) // the rest arrive with the sixth
    expect(animated[0]!.frames[0]).toEqual({ opacity: 0, transform: 'translateY(4px)' })
    expect(LINE_STEP_MS).toBeGreaterThanOrEqual(30); expect(LINE_STEP_MS).toBeLessThanOrEqual(40)
  })
  it('closing plays no line motion', () => {
    setFoldForTests(true)
    const { container } = render(<SettingsFold title="Advanced" open>{lines(3)}</SettingsFold>)
    const details = container.querySelector('details')!
    details.open = false
    fireEvent(details, new Event('toggle'))
    expect(animated).toHaveLength(0)
  })
})

describe('"What costs credits?"', () => {
  it('the list is in the page and aria-expanded is true AT the click; it slides open on panel.expand and its lines ease in', () => {
    setFoldForTests(true)
    render(<CreditsExplainer weights={{ look: 1, change: 2, commit: 5, start: 3 }} />)
    const toggle = screen.getByTestId('credits-explain-toggle')
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    const list = screen.getByTestId('credits-explain')
    expect(list).not.toBeNull()
    const slide = animated.find(a => a.el === list)!
    expect(slide.frames).toEqual([{ height: '0px' }, { height: '120px' }])
    expect(animated.filter(a => a.el !== list)).toHaveLength(5) // four rows and the note
  })
  it('closing: aria-expanded is false at once, the list stays only as an inert picture for its 0.7x exit', () => {
    setFoldForTests(true)
    render(<CreditsExplainer weights={{ look: 1, change: 2, commit: 5, start: 3 }} />)
    const toggle = screen.getByTestId('credits-explain-toggle')
    fireEvent.click(toggle)
    animated = []
    fireEvent.click(toggle)
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    const list = screen.getByTestId('credits-explain')
    expect(list.hasAttribute('inert')).toBe(true)
    expect(animated.find(a => a.el === list)!.frames).toEqual([{ height: '120px' }, { height: '0px' }])
    act(() => { vi.advanceTimersByTime(450) })
    expect(screen.queryByTestId('credits-explain')).toBeNull()
  })
  it('reduced motion / Off: opens and closes with no motion at all', () => {
    setFoldForTests(false)
    render(<CreditsExplainer />)
    const toggle = screen.getByTestId('credits-explain-toggle')
    fireEvent.click(toggle)
    expect(screen.getByTestId('credits-explain')).not.toBeNull()
    fireEvent.click(toggle)
    expect(screen.queryByTestId('credits-explain')).toBeNull()
    expect(animated).toHaveLength(0)
  })
})
