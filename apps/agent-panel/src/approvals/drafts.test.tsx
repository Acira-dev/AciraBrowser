// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// Beta 15: several questions wait at once. An edit begun in a question is there on the way back, and what Allow sends is what the card shows; a question that comes up never takes the shown one away.
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { setIpcForTests } from '../ipc/client'
import { appStore } from '../state/app'
import { ingestEvents, resetRunsForTests } from '../state/runs'
import { ARM_MS } from './arming'
import { draftCountForTests, resetDraftsForTests } from './drafts'
import { PendingApproval } from './PendingApproval'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
let seq = 0
const ev = (e: Record<string, unknown>): RunEvent => ({ runId: 'r1', chatId: 'c1', seq: ++seq, at: 1000 + seq * 10, ...e }) as RunEvent
const worker = (no: number): RunEvent => ev({ type: 'worker.state', workerId: `w${no}`, label: `Helper ${no}`, profile: HOME, state: 'running', goal: 'g', site: `site${no}.test` })
const ask = (no: number, text = `text ${no}`, over: Partial<ApprovalRequest> = {}): RunEvent => ev({
  type: 'approval.requested',
  approval: {
    id: `a${no}`, runId: 'r1', workerId: `w${no}`, principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'input_text', tpl: 'approval.input_text',
    values: { kind: 'type', role: 'textbox', name: 'Search', label: 'Search', field: 'Search', text, site: `https://site${no}.test` },
    origin: `https://site${no}.test`, ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny', 'edit', 'deny_note'], notInRequest: false, ...over,
  },
})
const answered = (no: number): RunEvent => ev({ type: 'approval.resolved', id: `a${no}`, choice: 'allow_once', via: 'panel' })
const shown = (): string | null => document.querySelector('.ap-approval-card:not([data-leaving])')!.getAttribute('data-approval-id')
const next = () => fireEvent.click(screen.getByRole('button', { name: 'Next question' }))
const back = () => fireEvent.click(screen.getByRole('button', { name: 'Previous question' }))
const field = () => screen.queryByRole('textbox') as HTMLTextAreaElement | null
const arm = () => act(() => { vi.advanceTimersByTime(ARM_MS + 10) })
const edit = (text: string) => { arm(); fireEvent.click(screen.getByRole('button', { name: 'Edit what it types' })); fireEvent.change(field()!, { target: { value: text } }) }

let invoke: ReturnType<typeof vi.fn>
const answers = () => invoke.mock.calls.filter(c => c[0] === 'approval.answer').map(c => c[1])
beforeEach(() => {
  vi.useFakeTimers(); seq = 0
  invoke = vi.fn(async () => ({ ok: true }))
  setIpcForTests({ invoke: invoke as never }); setRegistryForTests(buildRegistry({})); resetRunsForTests(); resetDraftsForTests()
  appStore.set(s => ({ ...s, chatId: 'c1', view: 'chat', settings: {} }))
})
afterEach(() => { setIpcForTests(undefined); setRegistryForTests(undefined); resetDraftsForTests(); vi.useRealTimers() })
const start = (...no: number[]) => { ingestEvents([ev({ type: 'run.state', state: 'awaiting_approval' }), ...no.map(worker), ...no.map(n => ask(n))]); return render(<PendingApproval chatId="c1" />) }

describe('an edit begun in a question', () => {
  it('is there on the way back, and Allow sends exactly the words in the field', () => {
    start(1, 2)
    edit('my own words')
    next()
    expect(shown()).toBe('a2'); expect(field()).toBeNull()
    back()
    expect(shown()).toBe('a1'); expect(field()!.value).toBe('my own words')
    arm()
    fireEvent.click(screen.getByRole('button', { name: 'Allow with this text' }))
    expect(answers()).toEqual([expect.objectContaining({ id: 'a1', choice: 'edit', editedText: 'my own words' })])
  })
  it('each question keeps its own, and the other one still sends its own text', () => {
    start(1, 2)
    edit('one'); next(); edit('two'); back()
    expect(field()!.value).toBe('one')
    next()
    expect(field()!.value).toBe('two')
    fireEvent.click(screen.getByRole('button', { name: 'Back' })) // the edit is given up: the question's own text stands there again, and that is what goes
    expect(document.querySelector('[data-testid="typed-text"]')!.textContent).toContain('text 2')
    arm(); fireEvent.click(screen.getByRole('button', { name: /^Allow/ }))
    expect(answers()).toEqual([expect.objectContaining({ id: 'a2', choice: 'allow_once' })])
    expect(answers()[0]).not.toHaveProperty('editedText')
    back(); expect(field()!.value).toBe('one')
  })
  it('is dropped when the question now says it would send something else: no edit of an old text is offered', () => {
    start(1, 2)
    edit('mine'); next()
    act(() => { ingestEvents([ask(1, 'another text')]) })
    back()
    expect(field()).toBeNull()
    expect(document.querySelector('[data-testid="typed-text"]')!.textContent).toContain('another text')
  })
  it('is forgotten with its question: answered, or the task over', () => {
    start(1, 2, 3)
    edit('private words'); next(); edit('more'); expect(draftCountForTests()).toBe(2)
    act(() => { ingestEvents([answered(1)]) }); expect(draftCountForTests()).toBe(1)
    act(() => { ingestEvents([ev({ type: 'run.state', state: 'stopped' })]) }); expect(draftCountForTests()).toBe(0)
  })
})

describe('the shown question', () => {
  it('stays when a question comes up that stands before it, with the words being written', () => {
    start(2)
    edit('half a sen')
    act(() => { ingestEvents([worker(1), ask(1)]) })
    expect(shown()).toBe('a2'); expect(field()!.value).toBe('half a sen')
    act(() => { ingestEvents([answered(2)]) })
    expect(shown()).toBe('a1')
  })
})
