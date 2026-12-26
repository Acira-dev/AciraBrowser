// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// 22 Dec 2026 (the drawing): a finished task ends on the page it ended on (picture, title, site, two keys); nothing while it works or when it used no page. The work line's picture is the page chip's own.
import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests, type IpcClient } from '../ipc/client'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ResultCard } from './ResultCard'
import { setWorkPicture, useWorkPicture } from '../features/pages/workPicture'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const PIC = 'data:image/jpeg;base64,AAAA'
let invoke: ReturnType<typeof vi.fn>
const install = (pages: unknown[]) => {
  invoke = vi.fn(async (_c: string, a: { pages?: { action: string } }) => a?.pages?.action === 'list' ? { result: { pages } } : a?.pages?.action === 'capture' ? { result: { image: PIC } } : { result: { ok: true } })
  setIpcForTests({ available: true, invoke: invoke as unknown as IpcClient['invoke'], onChunk: () => () => undefined, onEvent: () => () => undefined, onShell: () => () => undefined })
}
beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined) })

describe('the result card', () => {
  it('a finished task shows the page it ended on: its picture, title, site, Open the page and Keep as tab', async () => {
    install([{ tabId: 't1', runId: 'r1', url: 'https://paperandframe.example/by-the-sea', title: 'By the sea, Paper & Frame', seen: true, kept: false, open: true }])
    ingestEvents([state(1, 'running'), state(2, 'done')])
    const { container } = render(<ResultCard runId="r1" />)
    await waitFor(() => expect(screen.getByTestId('result-card')).toBeTruthy())
    expect(screen.getByText('By the sea, Paper & Frame')).toBeTruthy()
    expect(screen.getByText('paperandframe.example')).toBeTruthy()
    await waitFor(() => expect(container.querySelector('.ap-result__pic')?.getAttribute('src')).toBe(PIC))
    expect(screen.getByRole('button', { name: 'Open the page' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Keep as tab' })).toBeTruthy()
  })
  it('a task that has just ended: the card comes with its picture, not before it (it never grows a moment later); a page that cannot be pictured keeps it waiting no longer than 600 ms', async () => {
    install([{ tabId: 't1', runId: 'r1', url: 'https://paperandframe.example/by-the-sea', title: 'By the sea', seen: true, kept: false, open: true }])
    let give: (v: unknown) => void = () => undefined
    const list = invoke.getMockImplementation()!
    invoke.mockImplementation((c: string, a: { pages?: { action: string } }) => a?.pages?.action === 'capture' ? new Promise(r => { give = r }) : list(c, a))
    const now = Date.now()
    ingestEvents([{ ...state(1, 'running'), at: now - 3000 } as RunEvent, { ...state(2, 'done'), at: now - 10 } as RunEvent])
    const { container } = render(<ResultCard runId="r1" />)
    await waitFor(() => expect(invoke.mock.calls.some(k => (k[1] as { pages?: { action: string } })?.pages?.action === 'capture')).toBe(true))
    expect(screen.queryByTestId('result-card')).toBeNull()
    await act(async () => { give({ result: { image: PIC } }) })
    expect(screen.getByTestId('result-card')).toBeTruthy()
    expect(container.querySelector('.ap-result__pic')?.getAttribute('src')).toBe(PIC)
  })
  it('... and without a picture it still comes', async () => {
    install([{ tabId: 't1', runId: 'r1', url: 'https://paperandframe.example/by-the-sea', title: 'By the sea', seen: true, kept: false, open: true }])
    const list = invoke.getMockImplementation()!
    invoke.mockImplementation((c: string, a: { pages?: { action: string } }) => a?.pages?.action === 'capture' ? new Promise(() => undefined) : list(c, a))
    const now = Date.now()
    ingestEvents([{ ...state(1, 'running'), at: now - 3000 } as RunEvent, { ...state(2, 'done'), at: now - 10 } as RunEvent])
    render(<ResultCard runId="r1" />)
    await waitFor(() => expect(screen.getByTestId('result-card')).toBeTruthy(), { timeout: 1500 })
  })
  it('nothing while the task works, and nothing when it used no page', async () => {
    install([])
    ingestEvents([state(1, 'running')])
    const live = render(<ResultCard runId="r1" />)
    expect(live.container.textContent).toBe('')
    live.unmount()
    act(() => ingestEvents([state(2, 'done')]))
    const done = render(<ResultCard runId="r1" />)
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(done.queryByTestId('result-card')).toBeNull()
  })
  it('the work line\'s picture is the one the page chip took, per run', () => {
    const Probe = () => <i>{useWorkPicture('r9') ?? 'none'}</i>
    render(<Probe />)
    expect(screen.getByText('none')).toBeTruthy()
    act(() => setWorkPicture('r9', PIC))
    expect(screen.getByText(PIC)).toBeTruthy()
  })
})
