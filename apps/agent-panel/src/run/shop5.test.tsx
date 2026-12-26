// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SHOP5 in the panel (real app REAL49: "Open walmart.com" brought the site's tab to the front and the chat was gone until the end):
//  (1) the button is the person's intent to go to the site, so it opens the page the way Watch beside / Open the page does (shell.expand pages 'open': the chat beside it, or selected outright when there is no room);
//      only when the shell cannot (it answers no: not one of the run's tabs) the tab is brought to the front as before;
//  (2) after the task ended with a site's refusal or check, the line has ONE next step for a person who did the check by hand: Continue (the stopped task's own button), on the latest turn of a finished task only.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { TaskStopLine } from './TaskStopLine'

const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const refusing = (seq: number, why: string, extra: Record<string, unknown> = {}): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site: 'shop.example', why, ...extra } }) as RunEvent
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s }) as RunEvent

type Answer = { ok?: boolean; result?: { ok: boolean } | null }
let pageAnswer: Answer = { ok: true, result: { ok: true } }
const invoke = vi.fn(async (channel: string) => (channel === 'shell.expand' ? pageAnswer : { ok: true }))

beforeEach(() => {
  pageAnswer = { ok: true, result: { ok: true } }
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: invoke as never })
  invoke.mockClear()
  resetRunsForTests()
  appStore.set((s) => ({ ...s, tabs: [{ tabId: 'tab-7', profileId: 'p1', url: 'https://shop.example/ip/1', title: 'Blocked', visible: false }] }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

describe('SHOP5: "Open <site>" opens the page with the chat beside it', () => {
  it('goes through the page action Open the page uses (the chat stays), and nothing else when the shell took it', async () => {
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' })])
    render(<TaskStopLine run={runsStore.get().runs.r1!} />)
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('shell.expand', { pages: { action: 'open', tabId: 'tab-7' } })
    await new Promise((r) => setTimeout(r, 20))
    expect(invoke).toHaveBeenCalledTimes(1) // no second "bring it to the front" over the chat
    expect((invoke.mock.calls as unknown[][]).some((c) => String(c[0]).includes('handback') || String(c[0]).includes('takeover'))).toBe(false)
  })

  it('a tab the shell does not own (it answers no) is brought to the front as before', async () => {
    pageAnswer = { ok: true, result: { ok: false } }
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true, tab: 'tab-7' })])
    render(<TaskStopLine run={runsStore.get().runs.r1!} />)
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('tabs.activate', { tabId: 'tab-7' }))
  })

  it('a shell that cannot answer at all falls back the same way', async () => {
    pageAnswer = { ok: true, result: null }
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true, tab: 'tab-7' })])
    render(<TaskStopLine run={runsStore.get().runs.r1!} />)
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('tabs.activate', { tabId: 'tab-7' }))
  })
})

describe('SHOP5: one next step after the task ended with a refusal or a check', () => {
  const ended = (why: string, extra: Record<string, unknown> = {}) => ingestEvents([state(1, 'running'), refusing(2, why, { button: true, tab: 'tab-7', ...extra }), state(3, 'done')])
  it('a finished task shows Continue on the refusal line; it sends the same Continue as a stopped task', () => {
    ended('check')
    const onContinue = vi.fn()
    render(<TaskStopLine run={runsStore.get().runs.r1!} onContinue={onContinue} />)
    expect(screen.getByTestId('open-refused-tab')).toBeTruthy() // SHOP6: after the end it is the person's own way to the site (shop6.test.tsx)
    fireEvent.click(screen.getByTestId('continue-after-check'))
    expect(screen.getByTestId('continue-after-check')).toHaveTextContent('Continue')
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(invoke).not.toHaveBeenCalled() // it only starts a new turn: nothing touches a check or a tab
  })
  it('only on a finished task and only when the latest turn asks for it', () => {
    ended('status')
    const none = render(<TaskStopLine run={runsStore.get().runs.r1!} />)
    expect(screen.queryByTestId('continue-after-check')).toBeNull() // an older turn: no onContinue
    none.unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' })])
    render(<TaskStopLine run={runsStore.get().runs.r1!} onContinue={() => undefined} />)
    expect(screen.queryByTestId('continue-after-check')).toBeNull() // still running: the bar has Hand back
  })
  it('a stopped task keeps its own Resume (no second button here), and a site the person refused themselves has nothing to continue', () => {
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' }), state(3, 'stopped')])
    const stopped = render(<TaskStopLine run={runsStore.get().runs.r1!} onContinue={() => undefined} />)
    expect(screen.queryByTestId('continue-after-check')).toBeNull()
    stopped.unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'hop_denied'), state(3, 'done')])
    render(<TaskStopLine run={runsStore.get().runs.r1!} onContinue={() => undefined} />)
    expect(screen.queryByTestId('continue-after-check')).toBeNull()
  })
  it('two sites: one Continue, on the last refusal line', () => {
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' }), { ...refusing(3, 'status', { button: true, tab: 'tab-7' }), values: { site: 'other.example', why: 'status', button: true, tab: 'tab-7' } } as RunEvent, state(4, 'done')])
    render(<TaskStopLine run={runsStore.get().runs.r1!} onContinue={() => undefined} />)
    expect(screen.getAllByTestId('continue-after-check')).toHaveLength(1)
    const rows = [...screen.getByTestId('task-stop-line').querySelectorAll('p.ap-acira-line')]
    expect(rows).toHaveLength(2)
    expect(rows[1]!.querySelector('[data-testid="continue-after-check"]')).toBeTruthy()
    expect(rows[0]!.querySelector('[data-testid="continue-after-check"]')).toBeNull()
  })
})
