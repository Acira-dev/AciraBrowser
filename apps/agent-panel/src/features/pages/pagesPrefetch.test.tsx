// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13c (REAL51): the "Tabs Acira used" row of a task is asked for while the task works, so it is drawn in the frame the task ends in. Asked only at the end it arrived an IPC round later and pushed the answer down a row in the middle of
// the end of the task.
import type { ProfileRef, RunEvent } from '@contracts'
import { render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { setIpcForTests } from '../../ipc/client'
import { appStore } from '../../state/app'
import { ingestEvents, resetRunsForTests } from '../../state/runs'
import { PagesUsed } from './index'
import { useWorkPage } from './PageSheet'
import { knownPages, rememberPages } from './pagesApi'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r9', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const claimed = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'tab.claimed', tabId, profile: HOME, workerId: 'root', mode: 'owned' } as RunEvent)
const step = (seq: number, tabId: string): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Opened the page', delivery: 'done', outcome: 'ok', tabId, timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const PAGE = { tabId: 'p1', runId: 'r9', url: 'https://shop.example/cart', title: 'Cart', seen: true, kept: false, open: true }

class OnScreen { constructor(private cb: (e: Array<{ isIntersecting: boolean }>) => void) {} observe() { this.cb([{ isIntersecting: true }]) } unobserve() {} disconnect() {} takeRecords() { return [] } }
let invoke: ReturnType<typeof vi.fn>
let release: (() => void) | undefined
beforeEach(() => {
  vi.stubGlobal('IntersectionObserver', OnScreen)
  resetRunsForTests(); rememberPages('r9', [])
  appStore.set(s => ({ ...s, split: false, tabs: [{ tabId: 'p1', profileId: 'p1', url: 'https://shop.example/cart', title: 'Cart', visible: false }] }))
  invoke = vi.fn(async (name: string, payload: { pages?: { action: string } }) => {
    if (name !== 'shell.expand') return {}
    if (payload.pages!.action === 'list') { await new Promise<void>(res => { release = res; }); return { ok: true, result: { pages: [PAGE] } } }
    if (payload.pages!.action === 'capture') return { ok: true, result: { image: 'data:image/jpeg;base64,AAAA' } }
    return { ok: true, result: { ok: true } }
  })
  setIpcForTests({ invoke: invoke as never, onShell: (() => () => undefined) as never } as never)
})
afterEach(() => { setIpcForTests(undefined); vi.unstubAllGlobals(); release?.(); release = undefined })

describe('the tabs row at the end of a task', () => {
  it('the page chip of the box asks for the list of pages while the task works', async () => {
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1')])
    const Watch = () => { useWorkPage('r9'); return null }
    render(<Watch />)
    await waitFor(() => expect(invoke.mock.calls.some(([, p]) => (p as { pages?: { action: string } }).pages?.action === 'list')).toBe(true))
    release?.()
    await waitFor(() => expect(knownPages('r9')).toHaveLength(1))
  })
  it('a task that ends with the list already known draws the row in its first frame, before any answer of the IPC', () => {
    rememberPages('r9', [PAGE])
    ingestEvents([state(1, 'running'), claimed(2, 'p1'), step(3, 'p1'), state(4, 'done')])
    render(<PagesUsed runId="r9" />)
    expect(screen.getByTestId('pages-used')).toBeTruthy() // synchronous: the IPC round is still waiting
  })
})
