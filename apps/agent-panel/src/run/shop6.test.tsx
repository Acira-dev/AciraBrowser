// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// SHOP6 in the panel (real app REAL49/SHOP5 picture): once the task is OVER the refusal line is in the past and says what the person can do:
//   a check:       "{site} didn’t let the agent in. You can open it and pass the check yourself."   a refusal: "{site} didn’t let the agent in."
//   with two quiet buttons on one row: "Open {site}" (first) and "Continue" (the latest turn of a finished task). While the task runs the wording is as before (SHOP3).
//   "Open {site}" after the end: the task's tab when it still exists, else the person's own new tab on the address the task tried, the chat beside it (shell.expand pages openSite, checked in panel.cjs).
//   "Continue" keeps that tab: attached the normal way (the composer's tab chip) when it is still there but no longer the page in front.
import { fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent, StepEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore, prefsOf } from '../state/app'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { TaskStopLine } from './TaskStopLine'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq })
const refusing = (seq: number, why: string, extra: Record<string, unknown> = {}, site = 'shop.example'): RunEvent => ({ ...b(seq), type: 'notice', level: 'warn', tpl: 'notice.site_refusing', values: { site, why, ...extra } }) as RunEvent
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s }) as RunEvent
const step = (seq: number, over: Partial<StepEvent>): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'w0', tool: 'tabs', kind: 'tab_open', profile: HOME, summary: 's', delivery: 'done', ...over } as StepEvent })

type Answer = { ok?: boolean; result?: { ok: boolean; tabId?: string } | null }
let shell: Answer = { ok: true, result: { ok: true, tabId: 'tab-9' } }
const invoke = vi.fn(async (channel: string) => (channel === 'shell.expand' ? shell : { ok: true }))
const TAB = { tabId: 'tab-7', profileId: 'p1', url: 'https://shop.example/ip/1', title: 'Blocked', visible: false }

beforeEach(() => {
  shell = { ok: true, result: { ok: true, tabId: 'tab-9' } }
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: invoke as never })
  invoke.mockClear()
  resetRunsForTests()
  appStore.set((s) => ({ ...s, tabs: [TAB], prefs: {} }))
})
afterEach(() => {
  setIpcForTests(undefined)
  setRegistryForTests(undefined)
})

const over = (why: string, extra: Record<string, unknown> = {}, final = 'done') => ingestEvents([state(1, 'running'), step(2, { dest: 'https://www.shop.example', destPath: '/ip/1' } as Partial<StepEvent>), refusing(3, why, { button: true, tab: 'tab-7', ...extra }), state(4, final)])
const line = (onContinue?: () => void) => render(<TaskStopLine run={runsStore.get().runs.r1!} {...(onContinue ? { onContinue } : {})} />)

describe('SHOP6: the line after the end', () => {
  it('a check: in the past, says what the person can do, two buttons on ONE row: Open first, then Continue', () => {
    over('check')
    line(() => undefined)
    const el = screen.getByTestId('task-stop-line')
    expect(el.textContent).toBe("shop.example didn’t let the agent in. You can open it and pass the check yourself.Open shop.exampleContinue")
    const row = el.querySelector('.ap-acira-line__actions')!
    expect([...row.querySelectorAll('button')].map((x) => x.textContent)).toEqual(['Open shop.example', 'Continue'])
    expect(el.textContent).not.toMatch(/continues (with|without)|Hand back|letting/)
  })
  it('a refusal without a check: the short sentence, the same two buttons', () => {
    over('status')
    line(() => undefined)
    const el = screen.getByTestId('task-stop-line')
    expect(el.textContent).toBe("shop.example didn’t let the agent in.Open shop.exampleContinue")
    expect(el.textContent).not.toMatch(/pass the check/)
  })
  it('while the task runs the wording is as before and there is no Continue; a refusal the person said no to is as before too', () => {
    ingestEvents([state(1, 'running'), refusing(2, 'check', { button: true, tab: 'tab-7' })])
    const live = line(() => undefined)
    expect(screen.getByTestId('task-stop-line').textContent).toContain('wants a check that only you can do, so the agent continues with other sources.')
    expect(screen.queryByTestId('continue-after-check')).toBeNull()
    live.unmount()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'hop_denied'), state(3, 'done')])
    line(() => undefined)
    expect(screen.getByTestId('task-stop-line').textContent).toBe("shop.example sent the agent to a page that wasn’t allowed, so it continues without shop.example.")
  })
  it('a stopped task has the past line and Open, but its own Resume is the Continue (no second one here)', () => {
    over('check', {}, 'stopped')
    line()
    expect(screen.getByTestId('open-refused-tab')).toBeTruthy()
    expect(screen.queryByTestId('continue-after-check')).toBeNull()
  })
})

describe('SHOP6: "Open <site>" after the end', () => {
  it('asks for the task\'s tab (still there) or, failing that, the address the task tried, with the chat beside it', async () => {
    over('check')
    line(() => undefined)
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(invoke).toHaveBeenCalledWith('shell.expand', { pages: { action: 'openSite', site: 'shop.example', url: 'https://www.shop.example/ip/1', tabId: 'tab-7' } })
  })
  it('a line with no tab of its own still opens the site: the address of the last page the task read there (never a query), else the site itself', async () => {
    ingestEvents([state(1, 'running'), step(2, { kind: 'snapshot', origin: 'https://shop.example', path: '/cart' } as Partial<StepEvent>), refusing(3, 'status'), state(4, 'done')])
    const one = line()
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.expand', { pages: { action: 'openSite', site: 'shop.example', url: 'https://shop.example/cart' } }))
    one.unmount()
    invoke.mockClear()
    resetRunsForTests()
    ingestEvents([state(1, 'running'), refusing(2, 'status'), state(3, 'done')])
    line()
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('shell.expand', { pages: { action: 'openSite', site: 'shop.example', url: 'https://shop.example/' } }))
  })
  it('when the shell cannot, the address opens like any link of the chat (a foreground tab)', async () => {
    shell = { ok: true, result: { ok: false } }
    over('check')
    line()
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalledWith('open-link', { url: 'https://www.shop.example/ip/1', foreground: true }))
  })
})

describe('SHOP6: Continue keeps the tab the person opened', () => {
  const opened = async (onContinue: () => void) => {
    over('check')
    line(onContinue)
    fireEvent.click(screen.getByTestId('open-refused-tab'))
    await vi.waitFor(() => expect(invoke).toHaveBeenCalled())
    await new Promise((r) => setTimeout(r, 10))
  }
  it('the opened tab is still the page in front: nothing extra (the chat borrows the page in front, the normal way)', async () => {
    const onContinue = vi.fn()
    appStore.set((s) => ({ ...s, tabs: [TAB, { ...TAB, tabId: 'tab-9' }], pageContext: { tabId: 'tab-9', url: TAB.url, title: 'x' } as never }))
    await opened(onContinue)
    fireEvent.click(screen.getByTestId('continue-after-check'))
    expect(onContinue).toHaveBeenCalledTimes(1)
    expect(prefsOf(appStore.get(), 'c1').attachments).toEqual([])
  })
  it('the person looked elsewhere meanwhile: the opened tab is attached the normal way (read-only, a chip in the composer), once', async () => {
    const onContinue = vi.fn()
    appStore.set((s) => ({ ...s, tabs: [TAB, { ...TAB, tabId: 'tab-9' }, { ...TAB, tabId: 'tab-3', url: 'https://other.example/' }], pageContext: { tabId: 'tab-3', url: 'https://other.example/', title: 'y' } as never }))
    await opened(onContinue)
    fireEvent.click(screen.getByTestId('continue-after-check'))
    expect(prefsOf(appStore.get(), 'c1').attachments).toEqual([{ tabId: 'tab-9', allowActions: false }])
    fireEvent.click(screen.getByTestId('continue-after-check'))
    expect(prefsOf(appStore.get(), 'c1').attachments).toHaveLength(1)
    expect(onContinue).toHaveBeenCalledTimes(2)
  })
  it('the opened tab was closed meanwhile: nothing is attached, Continue still continues', async () => {
    const onContinue = vi.fn()
    await opened(onContinue) // tab-9 is not in the tab list
    fireEvent.click(screen.getByTestId('continue-after-check'))
    expect(prefsOf(appStore.get(), 'c1').attachments).toEqual([])
    expect(onContinue).toHaveBeenCalledTimes(1)
  })
})
