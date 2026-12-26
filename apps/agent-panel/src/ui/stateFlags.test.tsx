// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Build 37: the hook that puts a state on a high ancestor as an attribute (what a :has() on that ancestor used to read). The top line's two attributes are ui/stepBack.ts's (ui/stepBack.test.tsx).
import { render } from '@testing-library/react'
import { useRef } from 'react'
import { describe, expect, it } from 'vitest'
import { useFlagOn } from './stateFlags'

function Part({ value }: { value: boolean | string | undefined }) {
  const ref = useRef<HTMLDivElement>(null)
  useFlagOn(ref, '.host', 'data-on', value)
  return <div ref={ref} />
}

describe('build 37: a state as an attribute on a high ancestor', () => {
  it('useFlagOn: on while the value holds (\'\' or the word), off when it stops, off when the part goes', () => {
    const { container, rerender, unmount } = render(<div className="host"><Part value={false} /></div>)
    const host = container.querySelector('.host')!
    expect(host.hasAttribute('data-on')).toBe(false)
    rerender(<div className="host"><Part value /></div>); expect(host.getAttribute('data-on')).toBe('')
    rerender(<div className="host"><Part value="list" /></div>); expect(host.getAttribute('data-on')).toBe('list')
    rerender(<div className="host"><Part value="none" /></div>); expect(host.getAttribute('data-on')).toBe('none')
    rerender(<div className="host"><Part value={undefined} /></div>); expect(host.hasAttribute('data-on')).toBe(false)
    rerender(<div className="host"><Part value /></div>)
    rerender(<div className="host" />); expect(host.hasAttribute('data-on')).toBe(false)
    unmount()
  })
  it('B15: a change from one value to another never takes the attribute off in between (the CSS transition that depends on it must start); it is off when the part shows nothing, and when the part goes', () => {
    const { container, rerender, unmount } = render(<div className="host"><Part value="on" /></div>)
    const host = container.querySelector('.host')!
    const watch = new MutationObserver(() => {})
    watch.observe(host, { attributes: true, attributeOldValue: true, attributeFilter: ['data-on'] })
    rerender(<div className="host"><Part value /></div>)
    const records = watch.takeRecords()
    expect(host.getAttribute('data-on')).toBe('')
    expect(records.map(r => r.oldValue)).toEqual(['on'])  // one write, from 'on'; no removal (an old value of null would be a write after a removal)
    rerender(<div className="host"><Part value={false} /></div>); expect(host.hasAttribute('data-on')).toBe(false)
    rerender(<div className="host"><Part value="on" /></div>); expect(host.getAttribute('data-on')).toBe('on')
    watch.disconnect(); unmount(); expect(host.hasAttribute('data-on')).toBe(false)
  })
})

describe('B15: the host changes under a mounted part', () => {
  it('the new host gets the flag and the old one does not keep it', () => {
    const { container, rerender } = render(<div className="host" id="a"><Part value /></div>)
    expect(container.querySelector('#a')!.hasAttribute('data-on')).toBe(true)
    function Moving({ into }: { into: 'a' | 'b' }) {
      return <div><div className="host" id="a">{into === 'a' ? <Part value /> : null}</div><div className="host" id="b">{into === 'b' ? <Part value /> : null}</div></div>
    }
    rerender(<Moving into="a" />)
    rerender(<Moving into="b" />)
    expect(container.querySelector('#b')!.hasAttribute('data-on')).toBe(true)
    expect(container.querySelector('#a')!.hasAttribute('data-on')).toBe(false)
  })
})
