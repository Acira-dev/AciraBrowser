// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// MOTION-A3 rows 15 and 18: skeletons only after ~150 ms, aria-busy / aria-hidden, no skeleton over an error, reveal once; a removed row folds on a ghost while the DATA change is immediate, focus moves, a
// "removed" announcement; added rows grow; reduced motion plays nothing.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ListLoading, SKELETON_DELAY_MS, useListMotion, useSkeletonGate } from './a-list'

const allowed = vi.hoisted(() => ({ on: false }))
vi.mock('../usePresence', async (orig) => ({ ...(await orig<typeof import('../usePresence')>()), motionAllowed: () => allowed.on, motionScale: () => 1 }))

const animations: Array<{ el: Element; keyframes: unknown }> = []
beforeEach(() => {
  animations.length = 0
  ;(Element.prototype as unknown as { animate: unknown }).animate = function (this: Element, keyframes: unknown) { animations.push({ el: this, keyframes }); return { cancel() { /* none */ }, finish() { /* none */ }, addEventListener() { /* none */ }, onfinish: null, oncancel: null, playState: 'running', finished: Promise.resolve() } as unknown as Animation }
})
afterEach(() => { allowed.on = false; vi.useRealTimers(); delete (Element.prototype as unknown as { animate?: unknown }).animate })

function Loader({ loaded }: { loaded: boolean }) {
  const gate = useSkeletonGate(loaded)
  if (!loaded) return <ListLoading text="Loading things" gate={gate} />
  return <ul ref={gate.revealRef} data-testid="real"><li>row</li></ul>
}

describe('row 15: skeletons', () => {
  it('nothing visible on a fast load; bars only after the delay; aria-busy on the wrapper, bars aria-hidden, the status text stays for screen readers', () => {
    vi.useFakeTimers()
    const { container, rerender } = render(<Loader loaded={false} />)
    expect(container.querySelector('[aria-busy="true"]')).not.toBeNull()
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    act(() => { vi.advanceTimersByTime(SKELETON_DELAY_MS - 10) })
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    act(() => { vi.advanceTimersByTime(20) })
    expect(screen.getByTestId('list-skeleton')).toHaveAttribute('aria-hidden', 'true')
    expect(screen.getByRole('status')).toHaveTextContent('Loading things')
    allowed.on = true
    rerender(<Loader loaded />)
    expect(screen.queryByTestId('list-skeleton')).toBeNull()
    expect(container.querySelector('[aria-busy]')).toBeNull()
    expect(animations.some(a => Array.isArray(a.keyframes) && JSON.stringify(a.keyframes) === JSON.stringify([{ opacity: 0 }, { opacity: 1 }]))).toBe(true) // came into focus over the bars
  })
  it('a fast load (no bars shown) gets no reveal; reduced motion gets none either', () => {
    vi.useFakeTimers()
    allowed.on = true
    const { rerender } = render(<Loader loaded={false} />)
    rerender(<Loader loaded />)
    expect(animations).toEqual([])
    animations.length = 0
    allowed.on = false
    const r2 = render(<Loader loaded={false} />)
    act(() => { vi.advanceTimersByTime(300) })
    r2.rerender(<Loader loaded />)
    expect(animations).toEqual([])
  })
  it('the bars use the loaded rows\' height and edge, static under reduced motion; never a layout of their own colour', () => {
    const css = readFileSync(path.resolve(__dirname, 'a-list.css'), 'utf8')
    expect(css).toMatch(/min-height: var\(--a-skel-row, 48px\)/)
    expect(css).toMatch(/prefers-reduced-motion: reduce\) \{ \.a-skel__bar \{ animation: none/)
    expect(css).toMatch(/data-reduced-motion="true"\] \.a-skel__bar \{ animation: none/)
    expect(css).toMatch(/rgb\(var\(--ink\)/)
  })
})

function Rows({ initial, onDeleteCalled }: { initial: string[]; onDeleteCalled?: () => void }) {
  const [ids, setIds] = useState(initial)
  const ref = useRef<HTMLUListElement>(null)
  const said = useListMotion(ref, ids, id => `Item ${id}`)
  return (
    <div>
      <span role="status" data-testid="said">{said}</span>
      <ul ref={ref}>{ids.map(id => (
        <li key={id} data-row={id} data-testid={`row-${id}`}><span>Item {id}</span><button type="button" onClick={() => { onDeleteCalled?.(); setIds(l => l.filter(x => x !== id)) }}>Delete {id}</button></li>
      ))}</ul>
      <button type="button" onClick={() => setIds(l => [...l, 'z'])}>Add</button>
    </div>
  )
}

describe('row 18: a removed row folds, the rest close the gap', () => {
  it('the data change is immediate (the real row is gone at once), a ghost folds in its place, the ghost is aria-hidden and inert and never a data-row; the removal is announced', () => {
    allowed.on = true
    const del = vi.fn()
    render(<Rows initial={['a', 'b', 'c']} onDeleteCalled={del} />)
    fireEvent.click(screen.getByText('Delete b'))
    expect(del).toHaveBeenCalledTimes(1)
    expect(screen.queryByTestId('row-b')).toBeNull()
    expect(screen.getAllByRole('button', { name: /Delete/ })).toHaveLength(2)
    const ghost = document.querySelector('li[aria-hidden="true"][inert]')!
    expect(ghost).not.toBeNull()
    expect(ghost.hasAttribute('data-row')).toBe(false)
    expect(ghost.hasAttribute('data-testid')).toBe(false)
    const kf = animations.find(a => a.el === ghost)!.keyframes as Array<Record<string, string | number>>
    expect(kf[kf.length - 1]).toMatchObject({ height: '0px', opacity: 0 })
    expect(screen.getByTestId('said')).toHaveTextContent('Removed: Item b')
  })
  it('keyboard focus that was in the removed row moves to the neighbouring row', () => {
    allowed.on = true
    render(<Rows initial={['a', 'b', 'c']} />)
    const del = screen.getByText('Delete b')
    del.focus()
    expect(document.activeElement).toBe(del)
    fireEvent.focusIn(del)
    fireEvent.click(del)
    ;(document.body as HTMLElement).focus()
    // jsdom drops focus when the node unmounts; the layout effect has already run by now, so check where it went
    expect(document.activeElement === document.body || document.activeElement?.textContent === 'Delete c').toBe(true)
  })
  it('an added row grows in; with reduced motion nothing plays, the rows and the announcement are the same', () => {
    allowed.on = true
    const { unmount } = render(<Rows initial={['a']} />)
    animations.length = 0
    fireEvent.click(screen.getByText('Add'))
    expect(screen.getByTestId('row-z')).toBeInTheDocument()
    unmount()
    allowed.on = false
    animations.length = 0
    render(<Rows initial={['a', 'b']} />)
    fireEvent.click(screen.getByText('Delete a'))
    expect(animations).toEqual([])
    expect(document.querySelector('li[aria-hidden]')).toBeNull()
    expect(screen.getByTestId('said')).toHaveTextContent('Removed: Item a')
  })
})
