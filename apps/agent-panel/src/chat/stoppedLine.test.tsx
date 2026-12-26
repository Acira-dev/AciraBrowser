// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13e (REAL56, the tester's picture r72-stopped): a turn stopped while its answer was being written said "Stopped before it did anything. Run again" with the words standing right above it. That line is true only when the turn did
// nothing at all: no step, no tab AND nothing written on screen. Otherwise the ordinary stopped line ("Stopped · nothing was submitted"). The same rule live and opened again (both read the same held answer: chat/heldAnswer.ts).
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'
import { forgetPlacesForTests, Messages } from './Messages'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const owned = (seq: number): RunEvent => ({ ...b(seq), type: 'tab.claimed', tabId: 't1', profile: HOME, workerId: 'root', mode: 'owned' } as unknown as RunEvent)
const readStep = (seq: number): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool: 'read', kind: 'read', profile: HOME, summary: 'Read the page', delivery: 'done', outcome: 'ok', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const noop = () => undefined

const LIST = Array.from({ length: 6 }, (_, i) => `${i + 1}. A browser cookie fact number ${i + 1}: a small piece of data stored by your browser for one site`).join('\n')
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Cookie facts without browsing' }] } as UIMessage
const answer = (text: string, done = true): UIMessage => ({ id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text, state: done ? 'done' : 'streaming' }], metadata: { runId: 'r1' } }) as unknown as UIMessage

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const open = (messages: UIMessage[], streaming = false) => render(<Messages chatId="c1" messages={messages} streaming={streaming} pending={false} onRunAgain={noop} />)
const lineOf = (c: HTMLElement) => c.querySelector('[data-testid="stopped-line"]')
const lineText = (c: HTMLElement) => (lineOf(c)?.textContent ?? '').replace(/\s+/g, ' ').trim()
const bubbles = (c: HTMLElement) => [...c.querySelectorAll('.ap-bubble--agent')]
const button = (c: HTMLElement, re: RegExp) => [...c.querySelectorAll('button')].find(x => re.test(x.textContent ?? ''))

describe('the stopped line of a turn that stopped while its answer was being written', () => {
  it('opened again: the answer stands above, so the line is the ordinary stopped line, with Run again (no step to resume)', () => {
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    const { container } = open([user, answer(LIST.slice(0, 300), false)])
    expect(bubbles(container)).toHaveLength(1)
    expect(lineText(container)).not.toMatch(/before it did anything/i)
    expect(lineText(container)).toMatch(/^Stopped · nothing was submitted/)
    expect(button(container, /run again/i)).toBeTruthy()
    expect(button(container, /resume/i)).toBeUndefined()
  })

  it('live: the same line, from the moment it stops (the answer was streaming)', () => {
    ingestEvents([state(1, 'running')])
    const live = open([user, answer(LIST.slice(0, 300), false)], true)
    act(() => { ingestEvents([state(2, 'stopped')]) })
    live.rerender(<Messages chatId="c1" messages={[user, answer(LIST.slice(0, 300), false)]} streaming={false} pending={false} onRunAgain={noop} />)
    expect(bubbles(live.container)).toHaveLength(1)
    expect(lineText(live.container)).not.toMatch(/before it did anything/i)
    expect(lineText(live.container)).toMatch(/^Stopped · nothing was submitted/)
  })

  it('a turn that wrote nothing that stays on screen keeps "Stopped before it did anything." (no step, no tab, no words)', () => {
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    const { container } = open([user, answer('Opening the page.')])
    expect(bubbles(container)).toHaveLength(0)
    expect(lineText(container)).toMatch(/^Stopped before it did anything\./)
    expect(button(container, /run again/i)).toBeTruthy()
  })

  it('a turn with no words at all keeps it too', () => {
    ingestEvents([state(1, 'running'), state(2, 'stopped')])
    const { container } = open([user])
    expect(lineText(container)).toMatch(/^Stopped before it did anything\./)
  })

  it('a step was taken and the answer stands: the stopped line is as before (with Resume)', () => {
    ingestEvents([state(1, 'running'), readStep(2), state(3, 'stopped')])
    const { container } = open([user, answer(LIST.slice(0, 300), false)])
    expect(lineText(container)).toMatch(/^Nothing was submitted/) // 21 Dec 2026: the one line of the work above says it stopped
    expect(lineText(container)).not.toMatch(/before it did anything/i)
    expect(button(container, /resume/i)).toBeTruthy()
  })

  it('a tab was opened and the answer stands: the tab line still tells what was done', () => {
    ingestEvents([state(1, 'running'), owned(2), state(3, 'stopped')])
    const { container } = open([user, answer(LIST.slice(0, 300), false)])
    expect(lineText(container)).toMatch(/^Stopped\. It had opened 1 tab\./)
  })
})
