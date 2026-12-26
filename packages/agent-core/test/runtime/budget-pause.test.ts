// SPDX-License-Identifier: AGPL-3.0-only
// AC-02: the wall clock counts ACTIVE time. Waiting on the person (approval card, takeover / 2FA / CAPTCHA hand-off, quarantine ask, task
// card) does not tick it; Stop is untouched; an absolute ceiling (8 h) still ends a run nobody ever answers.
import { describe, expect, it } from 'vitest'
import { BudgetTracker, createAciraAgent, DEFAULT_MAX_ABSOLUTE_WALL_MS } from '../../src/agent'
import { Run } from '../../src/runtime/run'
import { RunBudgetTree } from '../../src/runtime/budget'
import { collect, fakeDispatch, scriptedModel, userMessage } from '../agent/helpers'

const clock = () => {
  let t = 1_000_000
  return { now: () => t, advance: (ms: number) => void (t += ms) }
}

describe('BudgetTracker: active time', () => {
  it('a 30-minute wait inside a 25-minute budget costs nothing; time before and after counts', () => {
    const c = clock()
    const b = new BudgetTracker({ maxWallMs: 25 * 60_000 }, c.now)
    c.advance(10 * 60_000)
    b.setHumanWait(true)
    expect(b.waitingOnHuman).toBe(true)
    c.advance(30 * 60_000)
    expect(b.elapsedMs).toBe(10 * 60_000) // frozen while waiting
    expect(b.exceeded()).toBeUndefined()
    expect(b.remainingWallMs()).toBe(15 * 60_000)
    b.setHumanWait(false)
    c.advance(14 * 60_000)
    expect(b.exceeded()).toBeUndefined() // 24 active minutes
    expect(b.pausedTotalMs).toBe(30 * 60_000)
    c.advance(2 * 60_000)
    expect(b.exceeded()).toBe('max_wall_ms') // 26 active minutes
  })

  it('pause / resume are idempotent and the wrap-up (90%) follows ACTIVE time', () => {
    const c = clock()
    const b = new BudgetTracker({ maxWallMs: 100_000, maxSteps: 50 }, c.now)
    b.setHumanWait(true)
    b.setHumanWait(true)
    c.advance(500_000)
    b.setHumanWait(false)
    b.setHumanWait(false)
    expect(b.wrapUpReason()).toBeUndefined()
    c.advance(91_000)
    expect(b.wrapUpReason()).toBe('max_wall_ms')
  })

  it('the absolute ceiling (real time, waits included) still ends a forgotten card', () => {
    const c = clock()
    const b = new BudgetTracker({ maxWallMs: 25 * 60_000 }, c.now)
    expect(b.maxAbsoluteWallMs).toBe(DEFAULT_MAX_ABSOLUTE_WALL_MS)
    b.setHumanWait(true)
    c.advance(DEFAULT_MAX_ABSOLUTE_WALL_MS - 1)
    expect(b.exceeded()).toBeUndefined()
    c.advance(2)
    expect(b.exceeded()).toBe('max_wall_ms')
    expect(b.remainingAbsoluteMs()).toBe(0)
  })

  it('snapshot tells the truth: active time, time left, time spent waiting, waiting now', () => {
    const c = clock()
    const b = new BudgetTracker({ maxWallMs: 600_000 }, c.now)
    c.advance(60_000)
    b.setHumanWait(true)
    c.advance(120_000)
    expect(b.snapshot()).toMatchObject({ elapsedMs: 60_000, remainingMs: 540_000, pausedMs: 120_000, waitingOnHuman: true })
    b.setHumanWait(false)
    expect(b.snapshot()).toMatchObject({ waitingOnHuman: false, pausedMs: 120_000 })
  })

  it('listeners hear pause and resume and a throwing one cannot break the budget', () => {
    const b = new BudgetTracker({})
    const seen: boolean[] = []
    b.onWallClockChange(() => {
      throw new Error('boom')
    })
    const off = b.onWallClockChange((w) => seen.push(w))
    b.setHumanWait(true)
    b.setHumanWait(false)
    off()
    b.setHumanWait(true)
    expect(seen).toEqual([true, false])
  })
})

describe('Run.syncState drives the pause (every kind of human wait, shared by all workers of the tree)', () => {
  const makeRun = () => {
    const c = clock()
    const budget = new RunBudgetTree({ maxWallMs: 25 * 60_000 }, c.now)
    const run = new Run({ id: 'r1', chatId: 'c1', principal: { kind: 'user' } as never, home: { profileId: 'p1' } as never, title: 't', posture: 'ask_first' as never, budget, startedAt: c.now() })
    return { c, budget, run }
  }

  it('approval card, quarantine, task card and takeover each pause; leaving the last wait resumes', () => {
    const { c, budget, run } = makeRun()
    c.advance(60_000)
    run.blockers.approvals = 1
    run.syncState('approval')
    expect(budget.waitingOnHuman).toBe(true)
    c.advance(20 * 60_000)
    run.blockers.quarantine = 1 // a second wait (another worker)
    run.syncState('quarantine')
    run.blockers.approvals = 0
    run.syncState('approval')
    expect(budget.waitingOnHuman).toBe(true) // still waiting on the quarantine ask
    c.advance(20 * 60_000)
    run.blockers.quarantine = 0
    run.takeovers.set('tab1' as never, { handback: { resolve() {} } } as never) // a 2FA hand-off
    run.syncState('takeover')
    expect(budget.waitingOnHuman).toBe(true)
    run.takeovers.clear()
    run.syncState('handback')
    expect(budget.waitingOnHuman).toBe(false)
    expect(budget.elapsedMs).toBe(60_000) // 40 minutes of waiting counted for nothing
    expect(budget.exceeded()).toBeUndefined()
    run.blockers.rules = 1
    run.syncState('rules')
    expect(budget.waitingOnHuman).toBe(true)
  })

  it('a run that ends while waiting stops pausing (the lifecycle is no longer running)', () => {
    const { budget, run } = makeRun()
    run.blockers.approvals = 1
    run.syncState('approval')
    expect(budget.waitingOnHuman).toBe(true)
    run.setLifecycle('stopped')
    expect(budget.waitingOnHuman).toBe(false)
  })
})

describe('agent loop timer follows the pause (real timers, small numbers)', () => {
  it('a wait longer than the whole budget does not abort the run; the remaining ACTIVE time does, after the wait', async () => {
    const budget = new BudgetTracker({ maxWallMs: 300, maxSteps: 50 })
    const m = scriptedModel([{ text: 'working...', hang: true }])
    const agent = createAciraAgent({ system: 's', runId: 'r', workerId: 'w', model: m.model, tools: [], dispatch: fakeDispatch(), budget, wrapUpStep: false })
    const done = collect(await agent.streamUI({ uiMessages: [userMessage('go')] })).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 100)) // 100 ms of active time used
    budget.setHumanWait(true)
    await new Promise((r) => setTimeout(r, 450)) // longer than the whole 300 ms budget
    expect(agent.getStopReason()).toBeUndefined() // not killed while waiting
    budget.setHumanWait(false)
    await new Promise((r) => setTimeout(r, 80))
    expect(agent.getStopReason()).toBeUndefined() // ~180 ms of active time so far
    await Promise.race([done, new Promise((r) => setTimeout(r, 600))])
    expect(agent.getStopReason()).toBe('max_wall_ms')
  }, 8000)

  it('Stop still works while waiting (it is a signal, not a clock)', async () => {
    const budget = new BudgetTracker({ maxWallMs: 60_000 })
    const stop = new AbortController()
    const m = scriptedModel([{ text: 'working...', hang: true }])
    const agent = createAciraAgent({ system: 's', runId: 'r', workerId: 'w', model: m.model, tools: [], dispatch: fakeDispatch(), budget, signal: stop.signal })
    const done = collect(await agent.streamUI({ uiMessages: [userMessage('go')] })).catch(() => undefined)
    await new Promise((r) => setTimeout(r, 50))
    budget.setHumanWait(true)
    stop.abort(new Error('user pressed Stop'))
    await Promise.race([done, new Promise((r) => setTimeout(r, 1000))])
    expect(agent.getStopReason()).toBe('aborted')
  }, 8000)
})
