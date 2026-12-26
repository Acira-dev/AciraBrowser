// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-C rows 8 and 9: the code field is still ONE real input with the same value, nothing is cut, reduced motion removes only the motion; the bar and the number end where they did before.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import { OtpField } from './c-OtpField'
import { RollText } from './c-Roll'
import { springBarStyle } from './c-bar'

function reduced(on: boolean) {
  window.matchMedia = ((q: string) => ({ matches: on && q.includes('reduce'), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as never
}
afterEach(() => { cleanup(); document.documentElement.style.removeProperty('--motion-scale'); reduced(false) })

function Host({ shake = 0, seen }: { shake?: number; seen?: (v: string) => void }) {
  const [v, setV] = useState('')
  return <label htmlFor="c"><span>Code</span><OtpField id="c" value={v} shake={shake} onChange={n => { seen?.(n); setV(n) }} /></label>
}

describe('MOTION-C row 8: the sign-in code', () => {
  it('is one real input with the same attributes as before; the label still names it; a screen reader gets "6 digits"', () => {
    reduced(false)
    const { container } = render(<Host />)
    expect(container.querySelectorAll('input')).toHaveLength(1)
    const input = screen.getByLabelText('Code')
    expect(input).toHaveAttribute('autocomplete', 'one-time-code')
    expect(input).toHaveAttribute('inputmode', 'numeric')
    expect(input).toHaveAttribute('maxlength', '12')
    expect(input.getAttribute('aria-description')).toMatch(/6/)
    expect(container.querySelector('.ap-otp__cells')).toHaveAttribute('aria-hidden', 'true')
  })
  it('the value handed on is exactly what was typed or pasted (spaces, hyphen and all); the digits are drawn into the cells', () => {
    const seen = vi.fn()
    const { container } = render(<Host seen={seen} />)
    const input = screen.getByLabelText('Code') as HTMLInputElement
    fireEvent.change(input, { target: { value: '123 456' } })
    expect(seen).toHaveBeenLastCalledWith('123 456')
    expect(input.value).toBe('123 456')
    expect([...container.querySelectorAll('.ap-otp__cell')].map(c => c.textContent).join('')).toBe('123456')
    fireEvent.change(input, { target: { value: '12' } }) // backspace
    expect([...container.querySelectorAll('.ap-otp__cell')].map(c => c.textContent).join('')).toBe('12')
  })
  it('the code is in no attribute but the input value (nothing else carries it)', () => {
    const { container } = render(<Host />)
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '654321' } })
    for (const el of container.querySelectorAll('*')) for (const a of Array.from(el.attributes)) expect(a.name === 'value' ? '' : a.value).not.toContain('654321')
  })
  it('a code longer than the cells is never cut: the plain field takes over and shows all of it', () => {
    const { container } = render(<Host />)
    fireEvent.change(screen.getByLabelText('Code'), { target: { value: '12345678' } })
    expect(container.querySelector('.ap-otp')).toHaveAttribute('data-plain')
    expect((screen.getByLabelText('Code') as HTMLInputElement).value).toBe('12345678')
  })
  it('a wrong answer gives the row one shake; reduced motion gives none (the error text is the form\'s, untouched)', () => {
    reduced(false)
    const a = render(<Host shake={0} />)
    expect(a.container.querySelector('.ap-otp')).not.toHaveAttribute('data-shake')
    a.rerender(<Host shake={1} />)
    expect(a.container.querySelector('.ap-otp')).toHaveAttribute('data-shake')
    cleanup()
    reduced(true)
    const b = render(<Host shake={0} />)
    expect(b.container.querySelector('.ap-otp')).toHaveAttribute('data-still')
    b.rerender(<Host shake={1} />)
    expect(b.container.querySelector('.ap-otp')).not.toHaveAttribute('data-shake')
  })
  it('the browser\'s Off (--motion-scale 0) also stills it', () => {
    document.documentElement.style.setProperty('--motion-scale', '0')
    const { container } = render(<Host shake={1} />)
    expect(container.querySelector('.ap-otp')).toHaveAttribute('data-still')
    expect(container.querySelector('.ap-otp')).not.toHaveAttribute('data-shake')
  })
})

describe('MOTION-C row 9: the credits line', () => {
  it('the bar keeps the same percent as a clip on the browser\'s spring; Off gives the end state with no spring', () => {
    reduced(false)
    const on = springBarStyle(32) as Record<string, string>
    expect(on.clipPath).toBe('inset(0 68% 0 0)')
    expect(on['--c-bar']).toMatch(/^linear\(/)
    reduced(true)
    const off = springBarStyle(32) as Record<string, string>
    expect(off.clipPath).toBe('inset(0 68% 0 0)')
    expect(off['--c-bar']).toBeUndefined()
    expect((springBarStyle(140) as Record<string, string>).clipPath).toBe('inset(0 0% 0 0)')
  })
  it('the number reads as the new value at once; changed digits roll, the first draw and reduced motion do not', () => {
    reduced(false)
    const r = render(<RollText text="3,200" />)
    expect(r.container.querySelector('.ap-roll__d')).toBeNull()
    r.rerender(<RollText text="3,450" />)
    expect(r.container.textContent).toBe('3,450')
    const rolling = [...r.container.querySelectorAll('.ap-roll__d')]
    expect(rolling.map(e => e.textContent).join('')).toBe('45')
    expect(rolling.map(e => e.getAttribute('data-prev')).join('')).toBe('20')
    cleanup()
    reduced(true)
    const q = render(<RollText text="3,200" />)
    q.rerender(<RollText text="3,450" />)
    expect(q.container.textContent).toBe('3,450')
    expect(q.container.querySelector('.ap-roll__d')).toBeNull()
  })
})

describe('MOTION-C review F1 and the row 8 LOWs', () => {
  it('the old digit is only drawn while the roll runs: the attribute is gone when it ends, and the drawing carries an empty alternative text', async () => {
    reduced(false)
    const r = render(<RollText text="3,200" />)
    r.rerender(<RollText text="3,450" />)
    const spans = [...r.container.querySelectorAll('.ap-roll__d')]
    expect(spans.every(s => s.hasAttribute('data-prev'))).toBe(true)
    await act(async () => { await new Promise(res => setTimeout(res, 900)) })
    expect(r.container.querySelectorAll('[data-prev]')).toHaveLength(0)
    expect(r.container.textContent).toBe('3,450')
    const { readFileSync } = await import('node:fs')
    expect(readFileSync('src/ui/motion/c-roll.css', 'utf8')).toMatch(/content: attr\(data-prev\) \/ ""/)
  })
  it('the same answer twice shakes twice (each rise of the counter restarts the shake)', () => {
    reduced(false)
    const a = render(<Host shake={1} />)
    const row = () => a.container.querySelector('.ap-otp') as HTMLElement
    expect(row()).toHaveAttribute('data-shake')
    row().removeAttribute('data-shake') // the first shake has ended
    a.rerender(<Host shake={2} />)
    expect(row()).toHaveAttribute('data-shake')
  })
  it('while the field has focus the whole field is marked (also with six digits in)', () => {
    const { container } = render(<Host />)
    const input = screen.getByLabelText('Code')
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '123456' } })
    expect(container.querySelector('.ap-otp')).toHaveAttribute('data-focus')
    fireEvent.blur(input)
    expect(container.querySelector('.ap-otp')).not.toHaveAttribute('data-focus')
  })
})
