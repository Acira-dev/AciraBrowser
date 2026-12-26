// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A2-13 (design audit 25 Dec): after "Not now" on a payment the thread says in one quiet line that nothing was paid. The sheets of the word "Not paid" exist already (say.step.out.over_limit_*).
import { render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef, RunEvent } from '@contracts'
import { buildRegistry, setRegistryForTests } from '../app/registry'
import { ingestEvents, resetRunsForTests, runsStore } from '../state/runs'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { PayRefused } from './PayRefused'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const b = (seq: number) => ({ runId: 'r1', chatId: 'c1', seq, at: 1000 + seq * 1000 })
const ask = (id: string, actionClass: string, values: Record<string, unknown>): ApprovalRequest => ({ id, runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass, tpl: 'approval.click', values, origin: 'https://s2-fx.test', ruleIds: [], whyTpl: 'why.default.purchase', digest: 'd', choices: ['allow_once', 'deny', 'deny_note'], notInRequest: true, expiresAt: Date.now() + 9e5 } as unknown as ApprovalRequest)
const requested = (seq: number, a: ApprovalRequest): RunEvent => ({ ...b(seq), type: 'approval.requested', approval: a } as unknown as RunEvent)
const resolved = (seq: number, id: string, choice: string): RunEvent => ({ ...b(seq), type: 'approval.resolved', id, choice, via: 'panel' } as unknown as RunEvent)
const PAY = ask('a1', 'purchase', { kind: 'click', name: 'Place order', label: 'Place order', amount: '$12.99', merchant: 's2-fx.test', site: 'https://s2-fx.test' })
const load = (events: RunEvent[]) => { ingestEvents(events); return runsStore.get().runs.r1! }

beforeEach(() => { resetRunsForTests(); setRegistryForTests(buildRegistry({})) })
afterEach(() => setRegistryForTests(undefined))

describe('A2-13: the thread says that nothing was paid', () => {
  it('after Not now on a payment: one line with the amount and the site (it says what was not paid, not what was or was not bought)', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, requested(2, PAY), resolved(3, 'a1', 'deny'), { ...b(4), type: 'run.state', state: 'done' }])
    render(<PayRefused run={run} />)
    expect(screen.getByTestId('pay-refused').textContent).toBe('Not paid: $12.99 to s2-fx.test.')
  })
  it('the same with a note ("Not now" with words)', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, requested(2, PAY), resolved(3, 'a1', 'deny_note')])
    render(<PayRefused run={run} />)
    expect(screen.getByTestId('pay-refused')).toBeInTheDocument()
  })
  it('no amount known: the line names the site only', () => {
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, requested(2, ask('a1', 'purchase', { kind: 'click', name: 'Pay', site: 'https://s2-fx.test' })), resolved(3, 'a1', 'deny')])
    render(<PayRefused run={run} />)
    expect(screen.getByTestId('pay-refused').textContent).toBe('Not paid: s2-fx.test.')
  })
  it('refused, then a change asked for and the next card paid in the same task: the line is about the refused payment only and claims nothing else', () => {
    const PAY2 = ask('a2', 'purchase', { kind: 'click', name: 'Place order', label: 'Place order', amount: '$9.50', merchant: 's2-fx.test', site: 'https://s2-fx.test' })
    const run = load([{ ...b(1), type: 'run.state', state: 'running' }, requested(2, PAY), resolved(3, 'a1', 'deny_note'), requested(4, PAY2), resolved(5, 'a2', 'allow_once'), { ...b(6), type: 'run.state', state: 'done' }])
    render(<PayRefused run={run} />)
    const lines = screen.getAllByTestId('pay-refused')
    expect(lines).toHaveLength(1)
    expect(lines[0]!.textContent).toBe('Not paid: $12.99 to s2-fx.test.')
    expect(document.body.textContent).not.toMatch(/bought|9\.50/)
  })
  it('says nothing when the payment was allowed, still waits, or the question was about something else', () => {
    for (const events of [
      [requested(2, PAY), resolved(3, 'a1', 'allow_once')],
      [requested(2, PAY)],
      [requested(2, ask('a2', 'click', { kind: 'click', site: 'https://s2-fx.test' })), resolved(3, 'a2', 'deny')],
    ]) {
      resetRunsForTests()
      const { container, unmount } = render(<PayRefused run={load([{ ...b(1), type: 'run.state', state: 'running' }, ...events])} />)
      expect(container.textContent).toBe('')
      unmount()
    }
  })
  it('the line is one sentence in one column: no icon column of the grid it borrows from the other quiet lines', () => {
    const css = readFileSync(path.resolve(__dirname, '../ui/thread.css'), 'utf8')
    expect(css).toMatch(/\.ap-acira-line\.ap-payrefused \{ grid-template-columns: none; \}/)
  })
})
