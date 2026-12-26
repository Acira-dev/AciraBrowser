// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// ui/stepBack.ts: one source for what lies over the chat. The two attributes the look dims by and what is not live follow the same words; what was closed by a press beside it is held back for as long as a double press takes.
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AFTER_PRESS_MS, focusBack, headFlags, useHeadMenu, useSteppedBack, type HeadMenu } from './stepBack'

const Menu = ({ kind, open }: { kind: HeadMenu; open: boolean }) => { useHeadMenu(kind, open); return null }
const Parts = () => <><div id="thread" inert={useSteppedBack()} /><div id="dock" inert={useSteppedBack()} /></>
const App = ({ open }: { open: Partial<Record<HeadMenu, boolean>> }) => (
  <div ref={headFlags} id="app"><Parts />{(['chats', 'chats-none', 'menu'] as const).map(k => <Menu key={k} kind={k} open={!!open[k]} />)}<div className="au-top" id="layer" /><p id="beside" /></div>
)
const at = (id: string) => document.getElementById(id)!
const now = () => ({ head: at('app').hasAttribute('data-head-open'), chats: at('app').getAttribute('data-chats-open'), thread: at('thread').hasAttribute('inert'), dock: at('dock').hasAttribute('inert') })
const REST = { head: false, chats: null, thread: false, dock: false }
/** A pointer's own event: jsdom's has no kind of pointer. */
const send = (el: EventTarget, type: string, kind = 'mouse') => act(() => { const e = new Event(type, { bubbles: true }); Object.defineProperty(e, 'pointerType', { value: kind }); el.dispatchEvent(e) })

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] }) })
afterEach(() => { act(() => { vi.runAllTimers() }); cleanup(); vi.useRealTimers() })
const later = (ms: number) => act(() => { vi.advanceTimersByTime(ms) })

describe('what lies over the chat', () => {
  it('says it once: the look and what is not live come from the same word', () => {
    const view = render(<App open={{}} />); expect(now()).toEqual(REST)
    view.rerender(<App open={{ menu: true }} />); expect(now()).toEqual({ head: true, chats: null, thread: true, dock: true })
    view.rerender(<App open={{ chats: true }} />); expect(now()).toEqual({ head: true, chats: 'list', thread: true, dock: true })
    view.rerender(<App open={{ 'chats-none': true }} />); expect(now()).toEqual({ head: true, chats: 'none', thread: true, dock: true })
    view.rerender(<App open={{}} />); expect(now()).toEqual(REST)
  })
  it('one of two menus closing leaves what the other one asks for', () => {
    const view = render(<App open={{ chats: true, menu: true }} />); view.rerender(<App open={{ menu: true }} />)
    expect(now()).toEqual({ head: true, chats: null, thread: true, dock: true })
  })
  it('closed by the press of a mouse beside it: the look comes back at once, the parts are live only when a double press is over', () => {
    const view = render(<App open={{ chats: true }} />); send(at('beside'), 'pointerdown'); view.rerender(<App open={{}} />); send(at('beside'), 'pointerup')
    expect(now()).toEqual({ head: false, chats: null, thread: true, dock: true })
    later(AFTER_PRESS_MS - 1); expect(now().dock).toBe(true); later(1); expect(now()).toEqual(REST)
  })
  it.each(['touch', 'pen'])('closed by the tap of a %s beside it, which is up again by then: held back all the same', kind => {
    const view = render(<App open={{ chats: true }} />); send(at('beside'), 'pointerdown', kind); send(at('beside'), 'pointerup', kind); view.rerender(<App open={{}} />)
    expect(now()).toEqual({ head: false, chats: null, thread: true, dock: true }); later(AFTER_PRESS_MS); expect(now()).toEqual(REST)
  })
  it.each(['mouse', 'touch', 'pen'])('closed by a choice in it (%s): live at once, so the box can take the focus', kind => {
    const view = render(<App open={{ chats: true }} />); send(at('layer'), 'pointerdown', kind); send(at('layer'), 'pointerup', kind); view.rerender(<App open={{}} />); expect(now()).toEqual(REST)
  })
  it('a finger that scrolled (its press was taken away) is no tap', () => {
    const view = render(<App open={{ chats: true }} />); send(at('beside'), 'pointerdown', 'touch'); send(at('beside'), 'pointercancel', 'touch'); view.rerender(<App open={{}} />); expect(now()).toEqual(REST)
  })
  it.each([['the next key', () => send(document.body, 'keydown')], ['the window losing the focus', () => send(window, 'blur')], ['the page being hidden', () => send(document, 'visibilitychange')]])('a press whose end was lost is ended by %s', (_, end) => {
    const view = render(<App open={{ chats: true }} />); send(at('beside'), 'pointerdown'); end(); view.rerender(<App open={{}} />); expect(now()).toEqual(REST)
  })
  it('the focus going from one field to another ends no press', () => {
    const view = render(<App open={{ chats: true }} />); send(at('beside'), 'pointerdown'); send(at('beside'), 'blur'); view.rerender(<App open={{}} />); expect(now().dock).toBe(true); send(at('beside'), 'pointerup')
  })
  it('a view that goes takes its marks with it', () => {
    const view = render(<App open={{ chats: true }} />), app = at('app'); view.unmount(); expect(app.hasAttribute('data-head-open') || app.hasAttribute('data-chats-open')).toBe(false)
  })
})

describe('the focus goes back once a sheet has left', () => {
  const page = (menuState = '') => { document.body.innerHTML = `<span><button id="more" aria-haspopup="menu"></button><div role="menu" ${menuState}><button id="row" role="menuitem"></button></div></span><button id="else"></button>`; const row = document.getElementById('row')!; row.focus = () => {}; return row } // a row of a closed menu takes no focus; jsdom would give it
  afterEach(() => { document.body.innerHTML = '' })
  it('to the menu’s button, where it had been on a row of a menu that is gone', () => { focusBack(page()); expect(document.activeElement?.id).toBe('more') })
  it('also when the menu is still on its way out', () => {
    const row = page('inert'); focusBack(row); expect(document.activeElement).toBe(document.body)
    row.parentElement!.removeAttribute('inert'); vi.advanceTimersByTime(AFTER_PRESS_MS); expect(document.activeElement?.id).toBe('more')
  })
  it('never away from what the person has pressed meanwhile', () => { const row = page(); document.getElementById('else')!.focus(); focusBack(row); expect(document.activeElement?.id).toBe('else') })
})
