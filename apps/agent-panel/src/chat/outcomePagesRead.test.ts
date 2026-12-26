// SPDX-License-Identifier: AGPL-3.0-only
// 14.11 run-outcome job: a task that ended on a model error read "2 pages were read, nothing else." under an answer line that said "Based on 1 page it read" (opening a tab and reading it are two
// steps but one page). The card counts PAGES, from the same receipt evidence as the answer's line.
import type { RunView } from '../state/runs'
import { describe, expect, it } from 'vitest'
import { changedSentence } from './ChatError'

const home = { profileId: 'p', label: 'A', name: 'P', home: true }
const st = (kind: string, path = '/wiki/Lyon') => ({ kind: 'step', at: 1, step: { workerId: 'root', tool: kind, kind, profile: home, summary: 'x', delivery: 'done', origin: 'http://docs-fx.test', path } })
const run = (over: Partial<RunView>): RunView => ({ runId: 'r', chatId: 'c', state: 'error', steps: 2, startedAt: 0, timeline: [st('tab_open'), st('read')], ...over } as unknown as RunView)

describe('what a failed task says it read', () => {
  it('one page opened and read is "1 page", the same as the answer\'s evidence line', () => {
    expect(changedSentence(run({ receipt: { steps: 2, evidence: { pages: [{ origin: 'http://docs-fx.test', path: '/wiki/Lyon' }], actions: 0, notDone: 0 } } as never }))).toBe('1 page was read, nothing else.')
  })
  it('without a receipt, distinct pages read are counted (two reads of one page are one page)', () => {
    expect(changedSentence(run({ timeline: [st('tab_open'), st('read'), st('snapshot')] as never, steps: 3 }))).toBe('1 page was read, nothing else.')
    expect(changedSentence(run({ timeline: [st('read', '/a'), st('read', '/b')] as never, steps: 2 }))).toBe('2 pages were read, nothing else.')
  })
})
