// SPDX-License-Identifier: AGPL-3.0-only
// R101 NEG: the error card said "Failed to process successful response" twice (the run's state reason and its failure notice carry the same sentence). Said once.
import { describe, expect, it } from 'vitest'
import { describeError, runErrorText, sentenceOnce } from './ChatError'

const S = 'Failed to process successful response'
const run = (reason: string, notices: Array<{ tpl: string; values: Record<string, unknown> }>) =>
  ({ stateReason: reason, timeline: notices.map(n => ({ kind: 'event', event: { type: 'notice', tpl: n.tpl, values: n.values } })) }) as never

describe('the failure sentence is said once', () => {
  it('the state reason and the failure notice carry the same sentence: one copy, and the card text has it once', () => {
    const text = runErrorText(run(S, [{ tpl: 'notice.run_failed', values: { reason: S } }]))
    expect(text).toBe(S)
    const v = describeError(text, 'ChatGPT')
    // (round 3: the engine's sentence for a cut connection is no longer printed at all: the card has its own words, so the sentence is said zero times, never twice)
    expect((v.text.match(/Failed to process successful response/g) ?? []).length).toBe(0)
  })
  it('different sentences are all kept, in order; retries of one reason count once', () => {
    expect(runErrorText(run('The model stopped.', [{ tpl: 'notice.provider_retry', values: { code: '429', reason: 'rate limited' } }, { tpl: 'notice.provider_retry', values: { code: '429', reason: 'rate limited' } }]))).toBe('The model stopped. 429 rate limited')
  })
  it('one sentence written twice in a row, in different case or spacing, reads once; a longer version replaces the shorter', () => {
    expect(sentenceOnce([`${S} ${S}`])).toBe(S)
    expect(sentenceOnce([S, ` ${S.toUpperCase()}. `])).toBe(S)
    expect(sentenceOnce(['Stream failed', 'Stream failed: the connection reset'])).toBe('Stream failed: the connection reset')
    expect(sentenceOnce(['', '  '])).toBe('')
  })
})
