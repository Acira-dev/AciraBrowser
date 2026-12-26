// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 review: while the page a task opened is still loading, its chip says so in words ("Opening shop-fx.test"), never the browser's address-as-title ("shop-fx.test:53697/").
import type { ProfileRef, RunEvent } from '@contracts'
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { PageButton, useWorkPage } from './PageSheet'

const Chip = () => { const page = useWorkPage('r1'); return page ? <><PageButton page={page} open={false} onToggle={() => undefined} /><i data-testid="page-image" data-image={page.image ?? ''} /></> : null }
const chip = () => screen.getByTestId('page-chip')
const pic = () => screen.queryByTestId('page-image')?.getAttribute('data-image') ?? ''

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const claimed = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'tab.claimed', tabId, profile: HOME, workerId: 'root', mode: 'owned' } as RunEvent)
const step = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Opened the page', delivery: 'done', tabId } } as RunEvent)
class OnScreen { constructor(private cb: (e: Array<{ isIntersecting: boolean }>) => void) {} observe() { this.cb([{ isIntersecting: true }]) } unobserve() {} disconnect() {} takeRecords() { return [] } }
const PIC = 'data:image/jpeg;base64,AAAA'

beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', OnScreen)
  resetRunsForTests()
  const invoke = vi.fn(async (name: string, payload: { pages?: { action: string; tabId?: string } }) => {
    if (name !== 'shell.expand') return {}
    const a = payload.pages!
    if (a.action === 'capture') return a.tabId === 'p1' ? { ok: true, result: { image: PIC } } : { ok: false }
    if (a.action === 'list') return { ok: true, result: { pages: [] } }
    return { ok: true, result: { ok: true } }
  })
  setIpcForTests({ invoke: invoke as never, onShell: () => () => undefined } as never)
})
afterEach(() => { setIpcForTests(undefined); vi.unstubAllGlobals() })

describe('the page chip while the next page loads', () => {
  it('says Opening <site>, never the address as a title, never another page\'s picture', async () => {
    appStore.set(s => ({ ...s, split: false, tabs: [{ tabId: 'p1', profileId: 'p1', url: 'http://docs-fx.test:5000/wiki/Lyon', title: 'Lyon', visible: false }] }))
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1')])
    render(<Chip />)
    await waitFor(() => expect(pic()).toContain(PIC))
    expect(chip().title).toBe('Lyon')
    // the task moves to a new tab that has no title yet (the browser names it by its address)
    appStore.set(s => ({ ...s, tabs: [...s.tabs, { tabId: 'p2', profileId: 'p1', url: 'http://shop-fx.test:5001/', title: 'shop-fx.test:5001/', visible: false }] }))
    act(() => ingestEvents([claimed(4, 'p2'), step(5, 'p2')]))
    await waitFor(() => expect(chip().title).toBe('Opening shop-fx.test'))
    expect(chip().outerHTML).not.toContain('5001')
    expect(pic()).toBe('') // the picture of another page is never shown under this one's name; the globe stands there until its own comes
    // a tab the task has opened but not sent anywhere yet is Acira's own inert page
    appStore.set(s => ({ ...s, tabs: [...s.tabs, { tabId: 'p3', profileId: 'p1', url: 'http://127.0.0.1:6000/acira-agent-inert', title: 'Acira', visible: false }] }))
    act(() => ingestEvents([claimed(6, 'p3'), step(7, 'p3')]))
    await waitFor(() => expect(chip().title).toBe('Opening a page'))
    expect(chip().outerHTML).not.toContain('127.0.0.1')
    expect(chip().title + chip().textContent).not.toContain('Acira')
    // back to the shop tab
    act(() => ingestEvents([step(8, 'p2')]))
    // the page has a title now
    appStore.set(s => ({ ...s, tabs: s.tabs.map(t => (t.tabId === 'p2' ? { ...t, title: 'Fixture Shop' } : t)) }))
    await waitFor(() => expect(chip().title).toBe('Fixture Shop'))
  })
})
