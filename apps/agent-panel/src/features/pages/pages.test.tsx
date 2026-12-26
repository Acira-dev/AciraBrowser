// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Audit 99 §26.4 (B6): the page a task works on and "Pages Acira used". Every action is one shell.expand {pages:{...}} (main checks the tab is this window's Acira page).
import type { ProfileRef, RunEvent } from '@contracts'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ingestEvents, resetRunsForTests, useRun } from '../../state/runs'
import { PagesUsed, openPage } from './index'
import { PageButton, PageSheet, useWorkPage } from './PageSheet'
import { actedOnTab, installPagesHint } from './pagesApi'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const claimed = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'tab.claimed', tabId, profile: HOME, workerId: 'root', mode: 'owned' } as RunEvent)
const step = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Opened the page', delivery: 'done', tabId } } as RunEvent)

let invoke: ReturnType<typeof vi.fn>
let shellListener: ((m: unknown) => void) | undefined
const PIC = 'data:image/jpeg;base64,AAAA'
// the card captures only while it is on screen: this observer says it is
class OnScreen { constructor(private cb: (e: Array<{ isIntersecting: boolean }>) => void) {} observe() { this.cb([{ isIntersecting: true }]) } unobserve() {} disconnect() {} takeRecords() { return [] } }
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', OnScreen)
  resetRunsForTests()
  appStore.set(s => ({ ...s, split: false, tabs: [
    { tabId: 'mine', profileId: 'p1', url: 'https://news.example/', title: 'News', visible: true },
    { tabId: 'p1', profileId: 'p1', url: 'https://shop.example/cart', title: 'Cart', visible: false },
    { tabId: 'p2', profileId: 'p1', url: 'https://www.pay.example/checkout', title: 'Checkout', visible: false },
  ] }))
  invoke = vi.fn(async (name: string, payload: { pages?: { action: string } }) => {
    if (name !== 'shell.expand') return {}
    const a = payload.pages!.action
    if (a === 'capture') return { ok: true, result: { image: PIC } }
    if (a === 'list') return { ok: true, result: { pages: [
      { tabId: 'p1', runId: 'r1', url: 'https://shop.example/cart', title: 'Cart', seen: true, kept: false, open: true },
      { tabId: 'p2', runId: 'r1', url: 'https://www.pay.example/checkout', title: 'Checkout', seen: false, kept: false, open: false },
    ] } }
    return { ok: true, result: { ok: true } }
  })
  setIpcForTests({ invoke: invoke as never, onShell: (cb: (m: unknown) => void) => { shellListener = cb; return () => undefined } } as never)
})
afterEach(() => { setIpcForTests(undefined); vi.unstubAllGlobals() })
const pageCalls = () => invoke.mock.calls.filter(([n]) => n === 'shell.expand').map(([, p]) => (p as { pages: Record<string, unknown> }).pages)

const onBack = vi.fn()
function Work() {
  const page = useWorkPage('r1'), run = useRun('r1')
  return page && run ? <><PageButton page={page} open onToggle={() => undefined} /><PageSheet run={run} page={page} rules={4} onBack={onBack} /></> : null
}
const row = (name: RegExp) => screen.getByRole(/beside|Show the page/.test(name.source) ? 'switch' : 'button', { name })

describe('the page a task works on: its chip in the box and "This page"', () => {
  it('is the page the run acts on now (its latest step), with its picture and site; never the person\'s own tab; two pictures of a page at most, not one every moment', async () => {
    vi.useFakeTimers()
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), claimed(3, 'p2'), step(4, 'p1'), step(5, 'p2')])
    render(<Work />)
    const chip = screen.getByTestId('page-chip')
    expect(chip.title).toBe('Checkout')
    expect(chip.textContent).toBe('pay.example')
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000) })
    expect(document.querySelector('.au-pagechip__pic')).toBeNull() // every chip icon is 16px: the globe, not the page's picture
    expect(chip.querySelector('svg')!.getAttribute('width')).toBe('16')
    expect(pageCalls().filter(c => c.action === 'capture')).toEqual([{ action: 'capture', tabId: 'p2' }, { action: 'capture', tabId: 'p2' }])
    vi.useRealTimers()
  })

  it('Show the page, Watch, Take over and Keep as tab reach main for that page only', async () => {
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1')])
    render(<Work />)
    fireEvent.click(row(/Show the page/))
    await waitFor(() => expect(pageCalls()).toContainEqual({ action: 'watch', tabId: 'p1' }))
    await waitFor(() => expect(row(/^Go to its tab$/)).not.toBeDisabled())
    fireEvent.click(row(/^Go to its tab$/))
    await waitFor(() => expect(pageCalls()).toContainEqual({ action: 'switch', tabId: 'p1' }))
    await waitFor(() => expect(row(/Take over/)).not.toBeDisabled())
    fireEvent.click(row(/Take over/))
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('takeover.start', { runId: 'r1', tabId: 'p1' }))
    await waitFor(() => expect(row(/Keep as tab/)).not.toBeDisabled())
    fireEvent.click(row(/Keep as tab/))
    await waitFor(() => expect(screen.getByText('Kept as a tab')).toBeTruthy())
    expect(pageCalls()).toContainEqual({ action: 'keep', tabId: 'p1' })
  })

  it('beside the chat the switch is on and turns it off again; nothing for a finished run or a run that holds no web page', async () => {
    appStore.set(s => ({ ...s, split: true }))
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1')])
    const { unmount } = render(<Work />)
    expect(row(/Show the page/)).toHaveAttribute('aria-checked', 'true')
    fireEvent.click(row(/Show the page/))
    await waitFor(() => expect(pageCalls().some(c => c.action !== 'capture' && c.action !== 'list' && c.action !== 'watch')).toBe(true))
    unmount()
    ingestEvents([state(9, 'done')])
    const { container } = render(<Work />)
    expect(container.innerHTML).toBe('')
    expect(actedOnTab(undefined, new Set())).toBeUndefined()
  })

  it('Escape and Back go back to the box', () => {
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1')])
    render(<Work />); onBack.mockClear()
    fireEvent.keyDown(row(/Take over/), { key: 'Escape' })
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(onBack).toHaveBeenCalledTimes(2)
  })

  // UX pass FD, U1-04
  const read = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'read_page', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done', tabId } } as RunEvent)
  it('a run that only reads the page it was given has none; the first action on a page brings it', () => {
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), read(3, 'p1')])
    const { container, unmount } = render(<Work />)
    expect(container.innerHTML).toBe('')
    unmount()
    ingestEvents([step(4, 'p1')])
    render(<Work />)
    expect(row(/Take over/)).toBeTruthy()
  })
})

describe('PagesUsed', () => {
  it('a finished run lists its pages, result first, with Switch to / Reopen / Keep as tab and Close Acira\'s pages', async () => {
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), state(3, 'done')])
    render(<PagesUsed runId="r1" />)
    const toggle = await screen.findByRole('button', { name: /Tabs Acira used/ })
    fireEvent.click(toggle)
    const titles = await screen.findAllByText(/Cart|Checkout/)
    expect(titles.map(t => t.textContent)).toEqual(['Checkout', 'Cart'])
    expect(screen.getByText('pay.example · Last page · Closed')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Reopen Checkout' }))
    fireEvent.click(screen.getByRole('button', { name: 'Switch to Cart' }))
    fireEvent.click(screen.getByRole('button', { name: 'Keep Cart as a tab' }))
    fireEvent.click(screen.getByRole('button', { name: /Close the agent’s pages/ }))
    await waitFor(() => expect(pageCalls()).toEqual(expect.arrayContaining([
      { action: 'reopen', tabId: 'p2' }, { action: 'switch', tabId: 'p1' }, { action: 'keep', tabId: 'p1' }, { action: 'closeAll', runIds: ['r1'] },
    ])))
  })

  it('nothing while the run is live', () => {
    ingestEvents([state(1, 'running')])
    const { container } = render(<PagesUsed runId="r1" />)
    expect(container.innerHTML).toBe('')
  })
})

describe('openPage and the first-close line', () => {
  it('openPage asks main to put the page beside the chat, focused', async () => {
    await openPage('p1')
    expect(pageCalls()).toEqual([{ action: 'open', tabId: 'p1' }])
  })
  it('"The chat is still in Chats" shows when main says so', async () => {
    installPagesHint()
    expect(shellListener).toBeTypeOf('function')
    act(() => shellListener!({ type: 'pages-hint', hint: 'chats' }))
    expect(appStore.get().toast?.text ?? JSON.stringify(appStore.get())).toContain('The chat is still in Chats')
  })
})
