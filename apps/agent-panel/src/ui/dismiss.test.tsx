// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// B15: a mouse press outside closes at once; a touch or a pen closes at its tap, not at its press; a scroll closes only when the person made it.
import { act, render } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it, vi } from 'vitest'
import { useOutsideDismiss } from './dismiss'

function Probe({ close, scroll }: { close: () => void; scroll?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  useOutsideDismiss(true, ref, close, { scroll })
  return <div><div ref={ref} data-testid="in">menu</div><p data-testid="out">page</p></div>
}
const fire = (el: Element, type: string, init: Record<string, unknown> = {}) => act(() => { el.dispatchEvent(Object.assign(new Event(type, { bubbles: true, cancelable: true }), init)) })
const pointer = (el: Element, pointerType: string) => fire(el, 'pointerdown', { pointerType })

describe('dismissing a menu or sheet', () => {
  it('a mouse press outside closes it at once, a press inside does not', () => {
    const close = vi.fn(); const { getByTestId } = render(<Probe close={close} />)
    pointer(getByTestId('in'), 'mouse'); fire(getByTestId('in'), 'mousedown'); expect(close).not.toHaveBeenCalled()
    pointer(getByTestId('out'), 'mouse'); fire(getByTestId('out'), 'mousedown'); expect(close).toHaveBeenCalledTimes(1)
  })
  it('a touch or a pen outside closes it at the tap (the click), never at the press that may start a scroll', () => {
    for (const kind of ['touch', 'pen']) {
      const close = vi.fn(); const { getByTestId, unmount } = render(<Probe close={close} />)
      pointer(getByTestId('out'), kind); fire(getByTestId('out'), 'mousedown'); expect(close).not.toHaveBeenCalled()
      fire(getByTestId('out'), 'click'); expect(close).toHaveBeenCalledTimes(1)
      unmount()
    }
  })
  it('a scroll closes it only right after the person\'s own input', () => {
    const close = vi.fn(); const { getByTestId } = render(<Probe close={close} scroll />)
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 5000)
    fire(getByTestId('out'), 'scroll'); expect(close).not.toHaveBeenCalled() // the thread following the newest words
    fire(document.body, 'wheel'); fire(getByTestId('out'), 'scroll'); expect(close).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
  it('a mouse that only moves (no button) is not the person scrolling: a thread that follows a streaming answer does not close the menu under their hand; a drag with a button down is', () => {
    const close = vi.fn(); const { getByTestId } = render(<Probe close={close} scroll />)
    vi.useFakeTimers(); vi.setSystemTime(Date.now() + 10_000)
    fire(getByTestId('in'), 'pointermove', { buttons: 0 })
    fire(getByTestId('out'), 'scroll'); expect(close).not.toHaveBeenCalled()
    fire(getByTestId('in'), 'pointermove', { buttons: 1 })
    fire(getByTestId('out'), 'scroll'); expect(close).toHaveBeenCalledTimes(1)
    vi.useRealTimers()
  })
})
