// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-D row 11: the notice stack. Order (the newest important one stays in front), the clocks (unchanged), a stack that spreads for keyboard users too, close / action reachable.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { alive, pushOlder, stackOrder, toastLifeMs, toastSprings, STACK_MAX, type Aged, type StackToast } from './d-toasts'
import { ToastCard, useToastStack } from './d-toast-stack'

const css = readFileSync(join(__dirname, 'd-toast.css'), 'utf8')
const T = (id: number, action?: boolean): StackToast => ({ id, text: `n${id}`, ...(action ? { action: { label: `a${id}`, run: () => undefined } } : {}) })
const A = (id: number, action?: boolean, at = 0): Aged => ({ toast: T(id, action), at })

describe('MOTION-D row 11: order and clocks', () => {
  it('the newest is in front; the newest important (action) one stays in front of newer plain ones', () => {
    expect(stackOrder([A(1), A(2), A(3)]).map(x => x.toast.id)).toEqual([3, 2, 1])
    expect(stackOrder([A(1, true), A(2), A(3)]).map(x => x.toast.id)).toEqual([1, 3, 2])
    expect(stackOrder([A(1, true), A(2, true), A(3)]).map(x => x.toast.id)).toEqual([2, 3, 1])
  })
  it('never more than the cap are drawn', () => {
    expect(stackOrder([A(1), A(2), A(3), A(4), A(5)])).toHaveLength(STACK_MAX)
  })
  it('lifetimes are the unchanged 7 s / 14 s and an older notice never outlives its own clock', () => {
    expect(toastLifeMs(T(1))).toBe(7000)
    expect(toastLifeMs(T(1, true))).toBe(14000)
    expect(alive([A(1, false, 0), A(2, true, 0)], 6999)).toHaveLength(2)
    expect(alive([A(1, false, 0), A(2, true, 0)], 7000).map(x => x.toast.id)).toEqual([2])
    expect(alive([A(2, true, 0)], 14000)).toHaveLength(0)
  })
  it('a notice that replaced another sends it behind once', () => {
    const a = A(1)
    expect(pushOlder([], a, T(2)).map(x => x.toast.id)).toEqual([1])
    expect(pushOlder([a], a, T(2))).toHaveLength(1)
    expect(pushOlder([], a, undefined)).toHaveLength(0)
    expect(pushOlder([], a, T(1))).toHaveLength(0)
  })
  it('the springs are the browser\'s toast.in / toast.stack; Off is no motion', () => {
    const f = toastSprings(.6), p = toastSprings(1.7), o = toastSprings(0)
    expect(p.in.ms).toBeGreaterThan(f.in.ms)
    expect(f.in.ms).toBeGreaterThan(0)
    expect(p.stack.ms).toBeGreaterThan(f.stack.ms)
    expect(o.in.ms).toBe(0)
    expect(o.stack.ms).toBe(0)
  })
  it('the stylesheet spreads on pointer AND keyboard focus, animates transform / opacity only, and is off for reduced motion', () => {
    expect(css).toMatch(/:has\(\.t-toast:hover\)/)
    expect(css).toMatch(/:has\(\.t-toast:focus-within\)/)
    expect(css).toMatch(/prefers-reduced-motion: reduce[\s\S]*animation: none/)
    expect(css).toMatch(/data-reduced-motion="true"[\s\S]*animation: none/)
    expect(css).not.toMatch(/gradient|\bwidth\s*:|\bheight\s*:|\btop\s*:|\bleft\s*:/)
  })
})

function Harness({ list, onClose, onAction }: { list: StackToast[]; onClose: (id: number) => void; onAction: (id: number) => void }) {
  const [i, setI] = [list.length - 1, 0]
  void setI
  const { cards } = useToastStack(list[i])
  return <div className="ap-toast-wrap" data-stack={cards.length > 1 || undefined}>{cards.map((c, d) => <ToastCard key={c.toast.id} toast={c.toast} depth={d} lift={0} front={d === 0} onClose={() => onClose(c.toast.id)} onAction={() => onAction(c.toast.id)} />)}</div>
}

describe('MOTION-D row 11: the stack in the DOM', () => {
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
  afterEach(() => vi.useRealTimers())
  it('a second notice stacks the first behind it; every card keeps its close and its action; only the front is a live region', () => {
    const { rerender, container } = render(<Harness list={[{ ...T(1, true) }]} onClose={() => undefined} onAction={() => undefined} />)
    rerender(<Harness list={[T(1, true), T(2)]} onClose={() => undefined} onAction={() => undefined} />)
    const cards = container.querySelectorAll('.t-toast')
    expect(cards).toHaveLength(2)
    // the important one (has an action) stays in front although a newer plain one arrived
    expect(cards[0].textContent).toContain('n1')
    expect(cards[0].getAttribute('role')).toBe('status')
    expect(cards[1].getAttribute('role')).toBeNull()
    expect(container.querySelector('.ap-toast-wrap')?.hasAttribute('data-stack')).toBe(true)
    expect(screen.getAllByRole('button', { name: /dismiss/i }).length + container.querySelectorAll('.ap-toast__close').length).toBeGreaterThan(1)
    expect(container.querySelectorAll('.ap-toast__action')).toHaveLength(1)
  })
  it('close and action of a card behind reach their own notice', () => {
    const closed: number[] = [], acted: number[] = []
    const { rerender, container } = render(<Harness list={[T(1)]} onClose={id => closed.push(id)} onAction={id => acted.push(id)} />)
    rerender(<Harness list={[T(1), T(2, true)]} onClose={id => closed.push(id)} onAction={id => acted.push(id)} />)
    const btns = container.querySelectorAll<HTMLButtonElement>('.ap-toast__close')
    fireEvent.click(btns[1])
    expect(closed).toEqual([1])
    fireEvent.click(container.querySelector('.ap-toast__action')!)
    expect(acted).toEqual([2])
  })
  it('an older notice leaves at its own time', () => {
    const { rerender, container } = render(<Harness list={[T(1)]} onClose={() => undefined} onAction={() => undefined} />)
    rerender(<Harness list={[T(1), T(2)]} onClose={() => undefined} onAction={() => undefined} />)
    expect(container.querySelectorAll('.t-toast')).toHaveLength(2)
    act(() => { vi.advanceTimersByTime(7100) })
    expect(container.querySelectorAll('.t-toast')).toHaveLength(1)
  })
})
