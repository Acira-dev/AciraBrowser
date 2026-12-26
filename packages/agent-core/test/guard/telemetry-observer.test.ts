// SPDX-License-Identifier: AGPL-3.0-only
// TELEM0 (U0): the observer (floor-changed, fail-closed, permit-covered, the connection's counters, the codes the answers carried) only counts; it hands every answer back untouched and never throws. Failing-first.
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { runInTask } from '../../src/guard/task-context'
import { codeOfRuleId, noteFailClosed, noteTaskEnd, notePermitCovered, observedFloor, resetObserver, setObserverEnabled, takeRunHealth } from '../../src/guard/telemetry/observer'
import { REASON_CODES } from '../../src/guard/telemetry/vocab'

beforeEach(() => resetObserver())
afterEach(() => resetObserver())

describe('TELEM0 observer', () => {
  it('hands the answer back as the very same object, and counts a floor change only when the floor replaced it', () => {
    const raw = { decision: 'allow', ruleIds: ['x'], reasonCodes: ['default_row'] }
    const tightened = { decision: 'ask', ruleIds: ['x'], reasonCodes: ['default_row'] }
    runInTask('run-1', () => {
      expect(observedFloor('step', raw, raw)).toBe(raw)
      expect(observedFloor('step', raw, tightened)).toBe(tightened)
      expect(observedFloor('case', undefined as never, undefined as never)).toBeUndefined()
    })
    expect(takeRunHealth('run-1')!.counters.floorChanged).toBe(1)
    expect(takeRunHealth('run-1')!.counters.floorChanged).toBe(0) // read once
  })

  it('counts nothing for a call outside any task, and nothing at all while switched off', () => {
    notePermitCovered()
    noteFailClosed('timeout')
    expect(takeRunHealth('run-1')!.counters.permitCovered).toBe(0)
    setObserverEnabled(false)
    runInTask('run-1', () => { notePermitCovered(); noteFailClosed('error'); observedFloor('step', { a: 1 }, { a: 2 }) })
    setObserverEnabled(true)
    const h = takeRunHealth('run-1')!.counters
    expect([h.permitCovered, h.failClosedError, h.floorChanged]).toEqual([0, 0, 0])
  })

  it('counts fail-closed answers by why, permit-covered steps, and the typed failures (a bad signature)', () => {
    runInTask('run-2', () => {
      noteFailClosed('error'); noteFailClosed('timeout'); noteFailClosed('timeout'); noteFailClosed('invalid')
      noteFailClosed('error', Object.assign(new Error('guard.remote_failed:bad_signature'), { reason: 'bad_signature' }))
      noteFailClosed('error', Object.assign(new Error('x'), { reason: 'not a typed reason with secret words' }))
      notePermitCovered(); notePermitCovered()
    })
    const c = takeRunHealth('run-2')!.counters
    expect(c).toMatchObject({ failClosedError: 3, failClosedTimeout: 2, failClosedInvalid: 1, permitCovered: 2, badSignature: 1 })
  })

  it('reads the connection\'s own loud counters at the end of the task (never changes them) and whether the ceiling ended it', () => {
    const conn = { stats: () => ({ frames: 7, framed_calls: 20, queue_full: 1, deadline_in_queue: 2, deadline_on_wire: 3, slow_down_retried: 4, slow_down_gave_up: 5, held_cap: 6 }) }
    noteTaskEnd('run-3', conn, true)
    noteTaskEnd('run-4', null, false)
    noteTaskEnd('run-5', { stats: () => { throw new Error('closed') } }, false)
    expect(takeRunHealth('run-3')!.counters).toMatchObject({ frames: 7, queueFull: 1, deadlineInQueue: 2, deadlineOnWire: 3, slowDownRetried: 4, slowDownGaveUp: 5, heldCap: 6, ceilingHit: 1 })
    expect(takeRunHealth('run-4')!.counters.ceilingHit).toBe(0)
    expect(takeRunHealth('run-5')!.counters.frames).toBe(0)
  })

  it('learns the closed code of a rule id from the answer that carried it, else the build\'s own table, else "other"', () => {
    runInTask('run-6', () => observedFloor('step', { ruleIds: ['zz.q1', 'zz.q2'], reasonCodes: ['plan_miss', 'saved_rule'] }, { ruleIds: ['zz.q1', 'zz.q2'], reasonCodes: ['plan_miss', 'saved_rule'] }))
    runInTask('run-6', () => observedFloor('egress', { kind: 'refuse', code: 'hard', why: 'error', counted: true }, { kind: 'refuse', code: 'hard', why: 'error', counted: true }))
    expect(codeOfRuleId('zz.q1')).toBe('plan_miss')
    expect(codeOfRuleId('zz.q2')).toBe('saved_rule')
    expect(codeOfRuleId('zz.e1')).toBe('other') // RULED 10 Dec 2026 by the team: fine rule names no longer leave the server: an egress decision has no id and no codes, nothing is learned from it (SRV2)
    expect(REASON_CODES).toContain(codeOfRuleId('never-seen-id'))
    // a list that does not line up, or a word that is not a code, teaches nothing
    runInTask('run-6', () => observedFloor('case', { ruleIds: ['zz.bad'], reasonCodes: ['a', 'b'] }, { ruleIds: ['zz.bad'], reasonCodes: ['a', 'b'] }))
    runInTask('run-6', () => observedFloor('case', { ruleIds: ['zz.bad2'], reasonCodes: ['not_a_code'] }, { ruleIds: ['zz.bad2'], reasonCodes: ['not_a_code'] }))
    expect(REASON_CODES).toContain(codeOfRuleId('zz.bad'))
    expect(codeOfRuleId('zz.bad2')).not.toBe('not_a_code')
  })

  it('never throws, whatever it is handed', () => {
    const hostile = { get ruleIds(): never { throw new Error('boom') }, get reasonCodes(): never { throw new Error('boom') } }
    runInTask('run-7', () => {
      expect(observedFloor('step', hostile, hostile)).toBe(hostile)
      expect(() => noteFailClosed('error', { get reason(): never { throw new Error('boom') } })).not.toThrow()
      expect(() => noteTaskEnd('run-7', { stats: () => ({ frames: Number.NaN, held_cap: -4, queue_full: 1e12 }) }, undefined)).not.toThrow()
    })
    const c = takeRunHealth('run-7')!.counters
    expect(c.heldCap).toBe(0)
    expect(c.queueFull).toBeLessThanOrEqual(1_000_000)
  })

  it('keeps a bounded memory: the code dictionary and the per-task counters are capped', () => {
    for (let i = 0; i < 6000; i++) runInTask('run-8', () => observedFloor('step', { ruleIds: [`id${i}`], reasonCodes: ['plan_miss'] }, { ruleIds: [`id${i}`], reasonCodes: ['plan_miss'] }))
    for (let i = 0; i < 300; i++) runInTask(`many-${i}`, () => notePermitCovered())
    expect(codeOfRuleId('id5999')).toBe('plan_miss')
    expect(takeRunHealth('many-0')!.counters.permitCovered).toBe(0) // the oldest were dropped
    expect(takeRunHealth('many-299')!.counters.permitCovered).toBe(1)
  })
})
