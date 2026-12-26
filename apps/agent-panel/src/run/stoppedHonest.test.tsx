// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// DSNB13g (REAL57, the team's question): "Stopped · nothing was submitted" is decided by the ledger's steps (run/endState.ts sentCount: finished steps of a sending kind) and now by the actions whose result is NOT known: a run that was stopped
// while a send was going out, or whose page never confirmed it, must never read "nothing was submitted". And the row under a stopped turn's words that holds only the "…" menu is not kept in view (alone, it read as "still writing").
import { cleanup, render } from '@testing-library/react'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { UIMessage } from 'ai'
import type { ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { initialSnapshot } from '../features/account/model'
import { resetGateForTests, setGateSnapshot } from '../features/account/gate'
import { forgetPlacesForTests, Messages } from '../chat/Messages'
import { appStore } from '../state/app'
import { finishOnboarding } from '../state/guide'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { setIpcForTests } from '../ipc/client'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const state = (seq: number, s: string): RunEvent => ({ ...b(seq), type: 'run.state', state: s } as RunEvent)
const step = (seq: number, tool: string, actionClass: string, delivery: 'done' | 'unknown' | 'not_sent'): RunEvent => ({ ...b(seq), type: 'step', step: { workerId: 'root', tool, kind: tool === 'read' ? 'read' : 'click', actionClass, profile: HOME, summary: 'A step', delivery, outcome: delivery === 'done' ? 'ok' : 'unknown', timing: { startedAt: 1, endedAt: 2 } } } as unknown as RunEvent)
const receipt = (seq: number, steps: number, unknownOutcomes = 0): RunEvent => ({ ...b(seq), type: 'receipt', receipt: { durationMs: 10_000, steps, approvals: 0, blocked: 0, autoCleared: 0, asked: 0, profilesUsed: [HOME], secretsToAi: 0, sentWithoutOk: 0, unknownOutcomes } } as unknown as RunEvent)
const noop = () => undefined
const user: UIMessage = { id: 'u1', role: 'user', parts: [{ type: 'text', text: 'Send the form' }] } as UIMessage
const LIST = Array.from({ length: 6 }, (_, i) => `${i + 1}. A fact number ${i + 1}: a small piece of data stored by your browser for one site`).join('\n')
const answer = (text: string, done = false): UIMessage => ({ id: 'a1', role: 'assistant', parts: [{ type: 'step-start' }, { type: 'text', text, state: done ? 'done' : 'streaming' }], metadata: { runId: 'r1' } }) as unknown as UIMessage

beforeEach(() => {
  resetRunsForTests(); resetGateForTests(); setGateSnapshot(initialSnapshot(), false)
  setRegistryForTests(buildRegistry({}))
  setIpcForTests({ invoke: (async () => ({ ok: true })) as never, onShell: (() => () => undefined) as never } as never)
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', surface: 'side', tabs: [] }))
  finishOnboarding(); forgetPlacesForTests()
  vi.spyOn(console, 'error').mockImplementation(() => undefined)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); resetGateForTests(); setIpcForTests(undefined); setRegistryForTests(undefined) })

const open = (messages: UIMessage[] = [user]) => render(<Messages chatId="c1" messages={messages} streaming={false} pending={false} onRunAgain={noop} />)
const lineText = (c: HTMLElement) => (c.querySelector('[data-testid="stopped-line"]')?.textContent ?? '').replace(/\s+/g, ' ').trim()
const stoppedAfter = (...events: RunEvent[]) => ingestEvents([state(1, 'running'), ...events, state(90, 'stopped')])

describe('"nothing was submitted": only when no send went through and none may have', () => {
  it('reads and a refused send: nothing was submitted (true)', () => {
    stoppedAfter(step(2, 'read', 'read', 'done'), step(3, 'click', 'submit_form', 'not_sent'), receipt(91, 1))
    expect(lineText(open().container)).toMatch(/^Nothing was submitted/)
  })
  it('a send that went through: the line says so, never "nothing was submitted"', () => {
    stoppedAfter(step(2, 'click', 'submit_form', 'done'), receipt(91, 1))
    const t = lineText(open().container)
    expect(t).toMatch(/^1 action was sent before it stopped/)
    expect(t).not.toMatch(/nothing was submitted/i)
  })
  it('a send stopped in the middle (its result is not known): the line says it is not confirmed, never "nothing was submitted"', () => {
    stoppedAfter(step(2, 'click', 'purchase', 'unknown'), receipt(91, 1))
    const t = lineText(open().container)
    expect(t).toMatch(/^1 outcome not confirmed\. Check the site before retrying/)
    expect(t).not.toMatch(/nothing was submitted/i)
  })
  it("the ledger's own tally of unconfirmed results counts even where the step rows are not there", () => {
    stoppedAfter(step(2, 'read', 'read', 'done'), receipt(91, 1, 2))
    const t = lineText(open().container)
    expect(t).toMatch(/2 outcomes not confirmed/)
    expect(t).not.toMatch(/nothing was submitted/i)
  })
  it('a read whose result is not known is not a send: nothing was submitted still holds', () => {
    stoppedAfter(step(2, 'read', 'read', 'unknown'), receipt(91, 1))
    expect(lineText(open().container)).toMatch(/^Nothing was submitted/)
  })
  it('a send that went through AND one not confirmed: the line counts the sent one (it is the larger fact)', () => {
    stoppedAfter(step(2, 'click', 'send_message', 'done'), step(3, 'click', 'purchase', 'unknown'), receipt(91, 2))
    expect(lineText(open().container)).toMatch(/^1 action was sent before it stopped/)
  })
})

describe('the row under a stopped turn\'s words that holds only the "…" menu', () => {
  const actions = (c: HTMLElement) => c.querySelector('.ap-result__actions')
  it('is marked lone: it is not kept in view (alone under cut words it read as "still writing")', () => {
    stoppedAfter(receipt(91, 0))
    const { container } = open([user, answer(LIST)])
    expect(container.querySelector('.ap-bubble--agent[data-interim]')).not.toBeNull()
    expect(actions(container)).not.toBeNull()
    expect(actions(container)!.hasAttribute('data-lone')).toBe(true)
    expect([...actions(container)!.querySelectorAll('button')]).toHaveLength(1) // the menu, nothing else
  })
  it('a finished turn with Copy beside the menu is not lone (as before)', () => {
    ingestEvents([state(1, 'running'), state(2, 'done'), receipt(3, 0)])
    const { container } = open([user, answer(LIST, true)])
    expect(actions(container)).not.toBeNull()
    expect(actions(container)!.hasAttribute('data-lone')).toBe(false)
  })
  it('the stylesheet keeps only a row with actions in view on the latest turn; a lone one shows on hover and focus', () => {
    const css = readFileSync(path.join(__dirname, '..', 'ui/thread.css'), 'utf8')
    expect(css).toMatch(/\.ap-turn\[data-latest\] \.ap-result__actions:not\(\[data-lone\]\)\s*\{\s*opacity:\s*1/)
    expect(css).toMatch(/\.ap-turn:hover \.ap-result__actions/)
  })
})
