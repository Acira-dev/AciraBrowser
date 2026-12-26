// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// The live mini-preview in the status line, and the "finished while the panel was closed" notification + toast.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { flushFinished, installFinishedWatcher, setPanelOpen } from '../state/finished'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { StatusLine } from './StatusLine'
import { latestFrameSeq } from './StatusPreview'
import { runsStore } from '../state/runs'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number, runId = 'r1', chatId = 'c1') => ({ runId, chatId, seq, at: 1000 + seq })
const step = (seq: number, frameSeq?: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'navigate', kind: 'navigate', profile: HOME, summary: 'Browsed bestbuy.com', delivery: 'done', origin: 'https://www.bestbuy.com', ...(frameSeq === undefined ? {} : { frameSeq }) } })
const running: RunEvent[] = [
  { ...b(1), type: 'run.state', state: 'running' },
  { ...b(2), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'w0', mode: 'owned' },
]
let invoke: ReturnType<typeof vi.fn>

beforeEach(() => {
  setRegistryForTests(buildRegistry({}))
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never })
  resetRunsForTests()
  appStore.set(s => ({ ...s, chatId: 'other-chat', chats: [], toast: undefined, tabs: [{ tabId: 't1', profileId: 'p1', url: 'https://www.bestbuy.com/', title: 'Best Buy', visible: false }] }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined); setPanelOpen(true) })

/** 98 D19: the live tab card is kept only on a chat page too narrow for side by side (no site beside the chat). */
const narrowPage = (width = 800, surface: 'page' | 'side' = 'page', split = false) => {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
  appStore.set(s => ({ ...s, surface, split }))
}
afterEach(() => { Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1024 }); appStore.set(s => ({ ...s, surface: 'side', split: false })) })

describe('live mini-preview', () => {
  beforeEach(() => narrowPage())

  it('is drawn only on a narrow chat page: never beside a page, on a wide page (the split opens) or in the split', () => {
    ingestEvents([...running, step(3, 3)])
    for (const [w, surface, split] of [[800, 'side', false], [1280, 'page', false], [800, 'page', true]] as const) {
      narrowPage(w, surface, split)
      const { unmount } = render(<StatusLine chatId="c1" onRetry={() => undefined} />)
      expect(screen.queryByTestId('status-preview')).toBeNull()
      unmount()
    }
  })

  it('shows the latest recorder frame of the run and follows newer ones', () => {
    ingestEvents([...running, step(3, 3)])
    const { rerender } = render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    const img = () => screen.getByTestId('status-preview').querySelector('img')!
    expect(img().getAttribute('src')).toBe('acira-agent://frames/r1/3.jpg')
    expect(img().getAttribute('alt')).toBe('')
    act(() => ingestEvents([step(4), step(5, 7)]))
    rerender(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(img().getAttribute('src')).toBe('acira-agent://frames/r1/7.jpg')
    expect(latestFrameSeq(runsStore.get().runs.r1!)).toBe(7)
  })

  it('click = Watch: brings the agent tab forward; it is not a second tab stop', async () => {
    ingestEvents([...running, step(3, 3)])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    const preview = screen.getByTestId('status-preview')
    expect(preview).toHaveAttribute('tabindex', '-1')
    expect(preview).toHaveAccessibleName('Live preview of bestbuy.com')
    await act(async () => { fireEvent.click(preview) })
    expect(invoke).toHaveBeenCalledWith('tabs.activate', { tabId: 't1' })
  })

  it('no frame (recording off, or no step yet) means no preview; a frame that fails to load is dropped', () => {
    ingestEvents([...running, step(3)])
    const { unmount } = render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.queryByTestId('status-preview')).toBeNull()
    unmount()
    act(() => ingestEvents([step(4, 9)]))
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    fireEvent.error(screen.getByTestId('status-preview').querySelector('img')!)
    expect(screen.queryByTestId('status-preview')).toBeNull()
  })

  it('is not shown once the run is waiting on you or has ended (the approval card carries its own screenshot)', () => {
    ingestEvents([...running, step(3, 3), { ...b(4), type: 'run.state', state: 'awaiting_approval' }])
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.queryByTestId('status-preview')).toBeNull()
  })
})

describe('finished while the panel was closed', () => {
  const chat = (id: string, title: string) => ({ id, title, updatedAt: 1, state: 'idle' as const })
  const done = (runId: string, chatId: string, seq = 9): RunEvent => ({ ...b(seq, runId, chatId), type: 'run.state', state: 'done' })
  const start = (runId: string, chatId: string): RunEvent => ({ ...b(1, runId, chatId), type: 'run.state', state: 'running' })

  it('NOTIF2: asks the shell for no OS notification (waits.cjs is its one voice); shows the toast when the panel opens; Open goes to that chat', () => {
    appStore.set(s => ({ ...s, chats: [chat('c1', 'Order the usual coffee')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1')])
    setPanelOpen(false)
    ingestEvents([done('r1', 'c1')])
    expect(invoke).not.toHaveBeenCalledWith('shell.notify', expect.anything()) // RULED 16 Dec 2026: a 10 s task with the panel closed must not notify
    expect(appStore.get().toast).toBeUndefined()
    setPanelOpen(true)
    const toast = appStore.get().toast!
    expect(toast.text).toBe('"Order the usual coffee" is done.')
    expect(toast.action?.label).toBe('Open')
    toast.action!.run()
    expect(appStore.get().chatId).toBe('c1')
    off()
  })

  it('says so when a result is not confirmed or the task went wrong; a task you stopped is not announced', () => {
    appStore.set(s => ({ ...s, chats: [chat('c1', 'Pay the bill'), chat('c2', 'Find a flight'), chat('c3', 'Book a table')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1'), start('r2', 'c2'), start('r3', 'c3')])
    setPanelOpen(false)
    ingestEvents([
      { ...b(8, 'r1', 'c1'), type: 'receipt', receipt: { durationMs: 1, steps: 1, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes: 1 } },
      done('r1', 'c1'),
    ])
    setPanelOpen(true)
    expect(appStore.get().toast?.text).toBe('"Pay the bill" finished, but one result isn’t confirmed. Open it to check.')
    setPanelOpen(false)
    ingestEvents([
      { ...b(9, 'r2', 'c2'), type: 'run.state', state: 'error', reason: 'model_error' },
      { ...b(9, 'r3', 'c3'), type: 'run.state', state: 'stopped' },
    ])
    setPanelOpen(true)
    expect(appStore.get().toast?.text).toBe('"Find a flight" stopped with a problem.') // the stopped task is not announced
    expect(invoke).not.toHaveBeenCalledWith('shell.notify', expect.anything())
    off()
  })

  it('nothing happens while the panel is open, for the chat already on screen, or for runs loaded from history', () => {
    appStore.set(s => ({ ...s, chatId: 'c1', chats: [chat('c1', 'Visible chat'), chat('c2', 'Other')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1'), start('r2', 'c2')])
    ingestEvents([done('r2', 'c2')])
    expect(invoke).not.toHaveBeenCalledWith('shell.notify', expect.anything())
    expect(appStore.get().toast).toBeUndefined()
    // closed, finishes in the chat that is on screen: notified, but no toast on reopening
    ingestEvents([start('r4', 'c1')])
    setPanelOpen(false)
    ingestEvents([done('r4', 'c1')])
    setPanelOpen(true)
    expect(appStore.get().toast).toBeUndefined()
    // a run that arrives already finished (history) was never seen running
    setPanelOpen(false)
    ingestEvents([done('r5', 'c2')])
    expect(invoke).not.toHaveBeenCalledWith('shell.notify', expect.anything())
    off()
  })

  it('SIMPLE1 F3: a chat being replayed is not announced either, and the toast goes when its chat comes in front', () => {
    const was = appStore.get().chatId
    appStore.set(s => ({ ...s, chatId: 'c0', replayRunId: undefined, replayChatId: undefined, chats: [chat('c0', 'Front chat'), chat('c1', 'Replayed chat'), chat('c2', 'Other one'), chat('c3', 'Third one')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1'), start('r2', 'c2'), start('r3', 'c3')])
    setPanelOpen(false)
    ingestEvents([done('r1', 'c1'), done('r2', 'c2'), done('r3', 'c3')])
    // c1 is on screen as a replay (opened from c1's own chat while c0 is the chat page): only the two others are announced
    appStore.set(s => ({ ...s, chatId: 'c1', replayRunId: 'r1', replayChatId: 'c1' }))
    appStore.set(s => ({ ...s, chatId: 'c0' })) // another chat is in front, the replay of c1 still open (same view)
    appStore.set(s => ({ ...s, replayRunId: 'r1', replayChatId: 'c1' }))
    setPanelOpen(true)
    expect(appStore.get().toast?.text).toBe('2 tasks finished while you were away.')
    // one of the two comes in front: the toast has nothing left to say
    appStore.set(s => ({ ...s, chatId: 'c2' }))
    expect(appStore.get().toast).toBeUndefined()
    appStore.set(s => ({ ...s, chatId: was, replayRunId: undefined, replayChatId: undefined }))
    off()
  })

  it('SIMPLE1 F3: with only the replayed chat finished, no toast at all', () => {
    const was = appStore.get().chatId
    appStore.set(s => ({ ...s, chatId: 'c0', replayRunId: undefined, replayChatId: undefined, chats: [chat('c0', 'Front chat'), chat('c1', 'Replayed chat')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1')])
    setPanelOpen(false)
    ingestEvents([done('r1', 'c1')])
    appStore.set(s => ({ ...s, replayRunId: 'r1', replayChatId: 'c1' }))
    setPanelOpen(true)
    expect(appStore.get().toast).toBeUndefined()
    appStore.set(s => ({ ...s, chatId: was, replayRunId: undefined, replayChatId: undefined }))
    off()
  })

  it('the toast comes whatever the shell does (the panel does not use the notification channel at all)', async () => {
    invoke.mockRejectedValue(new Error('Channel not allowed'))
    appStore.set(s => ({ ...s, chats: [chat('c1', 'Quiet task')] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1')])
    setPanelOpen(false)
    ingestEvents([done('r1', 'c1')])
    await Promise.resolve()
    flushFinished()
    expect(appStore.get().toast?.text).toBe('"Quiet task" is done.')
    expect(invoke).not.toHaveBeenCalledWith('shell.notify', expect.anything())
    off()
  })

  it('the title is the chat title as plain text: no bidi characters, cut when long, a plain fallback when unknown', () => {
    appStore.set(s => ({ ...s, chats: [chat('c1', `Pay‮ the ${'very '.repeat(20)}long bill`)] }))
    const off = installFinishedWatcher()
    ingestEvents([start('r1', 'c1'), start('r2', 'c9')])
    setPanelOpen(false)
    ingestEvents([done('r1', 'c1')])
    setPanelOpen(true)
    const first = appStore.get().toast!.text
    expect(first).not.toMatch(/‮/)
    expect(first.length).toBeLessThan(90)
    setPanelOpen(false)
    ingestEvents([done('r2', 'c9')])
    setPanelOpen(true)
    expect(appStore.get().toast?.text).toBe('"Your task" is done.')
    off()
  })
})
