// SPDX-License-Identifier: AGPL-3.0-only
// LIM1 C (RULED 14 Dec 2026, founder: his real task "paused after step 44 at its token limit", with his own ChatGPT and credits to spare): the run budget is a brake against a runaway, not a quota. A normal long task passes; a runaway still
// reaches a named limit (finite, never unattended for ever); Continue starts again with a fresh budget of the same size.
import { describe, expect, it } from 'vitest'
import { RUNTIME_LIMITS, RunBudgetTree } from '../../src/runtime/budget'

const clock = () => { const c = { t: 1_000_000 }; return { c, now: () => c.t } }

describe('LIM1 C: the per-task brake for a person\'s own AI', () => {
  it('the founder\'s real task (29 model steps, 1.40M tokens read, 3 minutes) is nowhere near a limit', () => {
    const { c, now } = clock()
    const b = new RunBudgetTree({}, now)
    for (let i = 0; i < 29; i++) { b.addStep({ inputTokens: 48_400, outputTokens: 74 }); c.t += 6_500 }
    expect(b.tokensUsed).toBeGreaterThan(1_400_000)
    expect(b.exceeded()).toBeUndefined()
    expect(b.wrapUpReason()).toBeUndefined()
    expect(b.earlyWarnings()).toEqual([])
  })

  it('a normal long task of 200 steps (about 100k tokens read per step late in the task, 6.5 s a step) passes with room to spare', () => {
    const { c, now } = clock()
    const b = new RunBudgetTree({}, now)
    for (let i = 0; i < 200; i++) {
      b.addStep({ inputTokens: Math.min(100_000, 20_000 + i * 800), outputTokens: 90 })
      expect(b.tickToolCall(), `call ${i}`).toBeUndefined()
      expect(b.exceeded(), `step ${i}`).toBeUndefined()
      expect(b.wrapUpReason(), `step ${i}`).toBeUndefined()
      c.t += 6_500
    }
    expect(b.stepsUsed).toBe(200)
  })

  it('a runaway still ends at a named limit: steps, tokens, time and calls are all finite (a pause, never unattended for ever)', () => {
    const steps = new RunBudgetTree({}, clock().now)
    for (let i = 0; i < RUNTIME_LIMITS.maxSteps - 1; i++) steps.addStep({ inputTokens: 10, outputTokens: 1 })
    expect(steps.wrapUpReason()).toBe('max_steps') // the next step is the last one, with the engine's account
    steps.addStep({ inputTokens: 10, outputTokens: 1 })
    expect(steps.exceeded()).toBe('max_steps')

    const tokens = new RunBudgetTree({}, clock().now)
    tokens.addStep({ inputTokens: RUNTIME_LIMITS.maxTokens * 0.9, outputTokens: 0 })
    expect(tokens.wrapUpReason()).toBe('max_tokens')
    tokens.addStep({ inputTokens: RUNTIME_LIMITS.maxTokens * 0.1, outputTokens: 0 })
    expect(tokens.exceeded()).toBe('max_tokens')

    const { c, now } = clock()
    const time = new RunBudgetTree({}, now)
    c.t += RUNTIME_LIMITS.maxRunWallMs * 0.9
    expect(time.wrapUpReason()).toBe('max_wall_ms')
    c.t += RUNTIME_LIMITS.maxRunWallMs * 0.1
    expect(time.exceeded()).toBe('max_wall_ms')
    expect(time.maxAbsoluteWallMs).toBe(8 * 60 * 60 * 1000) // the real-time ceiling (waits included) is untouched

    const calls = new RunBudgetTree({}, clock().now)
    let last: string | undefined
    for (let i = 0; i < RUNTIME_LIMITS.maxToolCalls + 1; i++) last = calls.tickToolCall()
    expect(last).toBe('max_tool_calls')
  })

  it('Continue grants the same amount again: a new run owns a fresh tree of the same size while the spent one stays spent', () => {
    const first = new RunBudgetTree({}, clock().now)
    first.addStep({ inputTokens: RUNTIME_LIMITS.maxTokens, outputTokens: 0 })
    expect(first.exceeded()).toBe('max_tokens')
    const again = new RunBudgetTree({}, clock().now)
    expect(again.exceeded()).toBeUndefined()
    expect([again.maxSteps, again.maxTokens, again.maxToolCalls, again.maxWallMs]).toEqual([first.maxSteps, first.maxTokens, first.maxToolCalls, first.maxWallMs])
  })

  it('what a person or an organisation set is still honoured, and the lease time of an external agent is its own (25 minutes)', () => {
    const own = new RunBudgetTree({ maxTokens: 1_000, maxSteps: 5 }, clock().now)
    own.addStep({ inputTokens: 1_000, outputTokens: 0 })
    expect(own.exceeded()).toBe('max_tokens')
    expect(RUNTIME_LIMITS.maxWallMs).toBe(25 * 60 * 1000)
  })
})
