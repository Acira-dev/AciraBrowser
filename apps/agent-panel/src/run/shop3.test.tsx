// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SHOP3 in the panel (real app REAL38): (1) the offer line says "press Hand back to agent" but the button lives only in the bar of the refused tab, which the person does not see from the chat. The line carries its own
// action, "Open <site>", that only brings that tab to the front; the line says where the button is; no button here lifts anything. (2) A robot check mid-task is the same offer; when nothing else is left its card names
// the check and has "Answer without <site>".
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { StatusLine } from './StatusLine'
import { TaskStopLine } from './TaskStopLine'
import { ARM_MS } from '../approvals/arming'

/** past the 300 ms in which a card's answers are inert (approvals/arming.ts) */
const arms = () => act(async () => { await new Promise(r => setTimeout(r, ARM_MS + 40)) })

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const invoke = vi.fn(async () => ({ ok: true }))
const refusing = (seq: number, why: string, extra: Record<string, unknown> = {}): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site: 'shop.example', why, ...extra } }) as RunEvent
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s }) as RunEvent

beforeEach(() => {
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

const line = () => render(<TaskStopLine run={runsStore.get().runs.r1!} />)

describe('SHOP3: the offer line carries its own action', () => {
  it('says where the button is and has "Open <site>", which only brings that tab to the front', () => {
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true, tab: 'tab-7' })])
    line()
    expect(screen.getByTestId('task-stop-line').textContent).toContain('open shop.example, do its check yourself and press “Give back to agent” in the bar on that page.')
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    expect(screen.getByTestId('open-refused-tab')).toHaveTextContent('Open shop.example')
    // RULED 15 Dec 2026 (SHOP5, the team): the button opens the page with the chat beside it (the page action Open the page uses); tabs.activate is only the fallback when the shell cannot (shop5.test.tsx)
    expect(invoke).toHaveBeenCalledWith('shell.expand', { pages: { action: 'open', tabId: 'tab-7' } })
    // nothing in this line hands anything back
    expect((invoke.mock.calls as unknown[][]).some((c) => String(c[0]).includes('handback'))).toBe(false)
  })

  it('a robot check is the same offer', () => {
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' })])
    line()
    expect(screen.getByTestId('task-stop-line').textContent).toContain('wants a check that only you can do, so the agent continues with other sources.')
    expect(screen.getByTestId('open-refused-tab')).toBeTruthy()
  })

  it('text and control match: no tab (it is gone) while it runs, a finished task (past tense, own way to the site), or no bar: no promise of a bar that is not there', () => {
    // the tab is gone from the browser
    appStore.set((s) => ({ ...s, tabs: [] }))
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true, tab: 'tab-7' })])
    const gone = line()
    expect(screen.queryByTestId('open-refused-tab')).toBeNull()
    expect(screen.getByTestId('task-stop-line').textContent).toBe("shop.example isn’t letting the agent in, so it continues without it.")
    gone.unmount()
    // the task is over
    appStore.set((s) => ({ ...s, tabs: [{ tabId: 'tab-7', profileId: 'p1', url: 'https://shop.example/', title: 'x', visible: false }] }))
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'status', { button: true, tab: 'tab-7' }), state(3, 'done')])
    const over = line()
    // SHOP6: after the end the line is in the past and "Open <site>" is the person's own way to the site (shop6.test.tsx): it no longer promises the bar
    expect(screen.getByTestId('task-stop-line').textContent).toBe("shop.example didn’t let the agent in.Open shop.example")
    expect(screen.getByTestId('task-stop-line').textContent).not.toContain('Hand back')
    over.unmount()
    // no bar was offered
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'status')])
    line()
    expect(screen.queryByTestId('open-refused-tab')).toBeNull()
  })
})

describe('SHOP3: a robot check when nothing else is left', () => {
  const ask = (): RunEvent[] => [
    state(1, 'running'),
    { ...b(2), type: 'tab.claimed', tabId: 'tab-7', profile: HOME, workerId: 'w0', mode: 'owned' } as RunEvent,
    { ...b(3), type: 'takeover', tabId: 'tab-7', profile: HOME, state: 'requested', reason: 'captcha', refused: 'shop.example', check: true } as RunEvent,
  ]
  it('the card names the check in one sentence and offers to finish without the site', async () => {
    ingestEvents(ask())
    render(<StatusLine chatId="c1" onRetry={() => undefined} />)
    expect(screen.getByRole('status').querySelector('.ac-title')).toHaveTextContent('shop.example wants a check that only you can do, and nothing else is left to do')
    expect(screen.getByRole('status').querySelector('.ac-line')).toHaveTextContent('Do it yourself and give it back, or finish without it.')
    await arms()
    fireEvent.click(screen.getByTestId('answer-without'))
    expect(invoke).toHaveBeenCalledWith('takeover.handback', { runId: 'r1', tabId: 'tab-7', declined: true })
  })
})
