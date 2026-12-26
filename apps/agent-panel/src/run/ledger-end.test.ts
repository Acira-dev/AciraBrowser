// SPDX-License-Identifier: AGPL-3.0-only
// LONGRUN: a task that stopped at a limit or ended unfinished says how far it got (the engine's task list: done of total), in the person's words.
import { describe, expect, it } from 'vitest'
import { ledgerOf } from './endState'
import type { RunView } from '../state/runs'

const run = (events: Array<Record<string, unknown>>): RunView => ({ state: 'done', timeline: events.map((event) => ({ kind: 'event', event })) }) as unknown as RunView

describe('ledgerOf', () => {
  it('reads done / total from the limit notice', () => {
    expect(ledgerOf(run([{ type: 'notice', tpl: 'notice.budget', values: { limit: 'max_steps', done: 12, total: 26 } }]))).toEqual({ done: 12, total: 26 })
  })
  it('reads it from an unfinished failure of the task list, never from a failure of another kind', () => {
    expect(ledgerOf(run([{ type: 'notice', tpl: 'notice.run_failed', values: { ledger: true, unfinished: true, done: 3, total: 7 } }]))).toEqual({ done: 3, total: 7 })
    expect(ledgerOf(run([{ type: 'notice', tpl: 'notice.run_failed', values: { shortfall: true, done: 3, total: 7 } }]))).toBeUndefined()
  })
  it('is nothing when the task had no list, and never exceeds the total', () => {
    expect(ledgerOf(run([{ type: 'notice', tpl: 'notice.budget', values: { limit: 'max_steps' } }]))).toBeUndefined()
    expect(ledgerOf(run([{ type: 'notice', tpl: 'notice.budget', values: { limit: 'max_steps', done: 40, total: 26 } }]))).toEqual({ done: 26, total: 26 })
  })
})
