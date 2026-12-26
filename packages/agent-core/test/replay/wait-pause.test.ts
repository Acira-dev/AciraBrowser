// SPDX-License-Identifier: AGPL-3.0-only
// Founder request (17 Nov): while a run waits for the person's decision the ~1 fps replay loop pauses (one fresh frame as the wait starts if the last one
// is stale, one as the decision arrives), the wait is ONE timeline marker "Waited for your decision · m:ss · <answer>", and whatever the agent does after
// any outcome (Allow, Deny, expiry, Stop) is recorded normally. Takeover pausing and protected frames are unchanged.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ProfileRef, RunEvent } from '../../src/contracts'
import { buildReplayPlan, FlightRecorder, type FrameRow } from '../../src/replay'
import { WAIT_STALE_MS } from '../../src/replay/recorder'
import { RunBudgetTree } from '../../src/runtime/budget'
import { Run } from '../../src/runtime/run'
import { FakeHost, MemStore } from '../runtime/helpers'

const home: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }

function makeRun(): Run {
  const run = new Run({ id: 'r1', chatId: 'c1', principal: { kind: 'user' } as never, home, title: 't', posture: 'ask_first' as never, budget: new RunBudgetTree({ maxWallMs: 60 * 60_000 }, () => Date.now()), startedAt: Date.now() })
  run.setLifecycle('running')
  return run
}

function rig() {
  const host = new FakeHost()
  const store = new MemStore()
  const recorder = new FlightRecorder({ host, store, now: () => Date.now(), recordingEnabled: () => true })
  const run = makeRun()
  run.onState = (r) => recorder.waitChanged(r) // what the run manager does on every state change
  recorder.watchTab(run, 'tab-1')
  const ticks = () => store.repo<FrameRow>('frames').list().length
  return { host, store, recorder, run, ticks }
}

beforeEach(() => vi.useFakeTimers({ now: 1_000_000 }))
afterEach(() => vi.useRealTimers())

describe('Run.waitingOnPerson: every kind of decision wait, and not a takeover', () => {
  it.each([
    ['approval card', (r: Run) => { r.blockers.approvals = 1 }],
    ['quarantine / trial ask (it reaches the person as an approval card)', (r: Run) => { r.blockers.quarantine = 1; r.blockers.approvals = 1 }],
    ['task (plan) card before Run', (r: Run) => { r.blockers.rules = 1 }],
    ['account / lease consent card', (r: Run) => { r.consentWaits.add('grant:g1') }],
  ])('%s', (_name, enter) => {
    const run = makeRun()
    expect(run.waitingOnPerson()).toBe(false)
    enter(run)
    run.syncState()
    expect(run.waitingOnPerson()).toBe(true)
  })
  it('the automatic safety check alone (quarantined: investigator + engine, nobody asked) keeps recording', () => {
    const run = makeRun()
    run.blockers.quarantine = 1
    run.syncState()
    expect(run.state).toBe('quarantined')
    expect(run.waitingOnPerson()).toBe(false)
  })
  it('the planning lifecycle waiting on the task card counts; a takeover does not (its tab is paused by the takeover lock, as before); a stopped run does not', () => {
    const run = makeRun()
    run.setLifecycle('awaiting_rules')
    expect(run.waitingOnPerson()).toBe(true)
    run.setLifecycle('running')
    run.takeovers.set('tab-1', {} as never)
    run.syncState()
    expect(run.waitingOnPerson()).toBe(false)
    run.takeovers.clear()
    run.blockers.approvals = 1
    run.setLifecycle('stopped')
    expect(run.waitingOnPerson()).toBe(false)
  })
})

describe('the ~1 fps loop pauses while the person decides', () => {
  it('approval wait of 20 s: no ticks during it, one frame when the decision arrives, normal recording right after (Deny then another step)', async () => {
    const { recorder, run, ticks } = rig()
    await vi.advanceTimersByTimeAsync(3000)
    const beforeWait = ticks()
    expect(beforeWait).toBeGreaterThanOrEqual(2)
    run.blockers.approvals = 1
    run.syncState('approval') // the approval card's own pre-action frame was just taken by the dispatcher: the last frame is fresh
    expect(recorder.isPaused('tab-1')).toBe(true)
    await vi.advanceTimersByTimeAsync(20_000)
    expect(ticks() - beforeWait).toBeLessThanOrEqual(1) // at most the "wait starts" frame
    const atDecision = ticks()
    run.blockers.approvals = 0
    run.syncState('approval') // Deny
    await vi.advanceTimersByTimeAsync(0)
    expect(recorder.isPaused('tab-1')).toBe(false)
    expect(ticks()).toBe(atDecision + 1) // the frame as the decision arrives, before the next step
    await vi.advanceTimersByTimeAsync(3000) // the agent tries something else: fully recorded
    expect(ticks()).toBeGreaterThanOrEqual(atDecision + 3)
    recorder.dispose()
  })

  it('a wait that starts on a stale frame takes one fresh frame, then nothing', async () => {
    const { recorder, run, ticks, host } = rig()
    await vi.advanceTimersByTimeAsync(1000)
    const n = ticks()
    // the loop is blocked for a while (capture failing), so the last frame is old when the task card opens
    const capture = host.captureTab.bind(host)
    host.captureTab = (async () => undefined) as never
    await vi.advanceTimersByTimeAsync(WAIT_STALE_MS + 1000)
    host.captureTab = capture
    run.blockers.rules = 1
    run.syncState('rules')
    await vi.advanceTimersByTimeAsync(0)
    expect(ticks()).toBe(n + 1)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ticks()).toBe(n + 1)
    recorder.dispose()
  })

  it('consent cards pause too; expiry and Stop end the wait (expiry resumes recording, Stop ends the loop)', async () => {
    const { recorder, run, ticks } = rig()
    await vi.advanceTimersByTimeAsync(1500)
    run.consentWaits.add('grant:g1')
    recorder.waitChanged(run)
    const n = ticks()
    await vi.advanceTimersByTimeAsync(8000)
    expect(ticks()).toBeLessThanOrEqual(n + 1)
    run.consentWaits.clear() // the card timed out
    recorder.waitChanged(run)
    await vi.advanceTimersByTimeAsync(2500)
    expect(ticks()).toBeGreaterThanOrEqual(n + 2)
    run.blockers.approvals = 1
    run.syncState('approval')
    recorder.stopRun(run.id) // Stop while the card is up
    const atStop = ticks()
    await vi.advanceTimersByTimeAsync(5000)
    expect(ticks()).toBe(atStop)
    recorder.dispose()
  })
})

describe('the wait is one timeline marker', () => {
  const base = { runId: 'r1', chatId: 'c1' }
  const events: RunEvent[] = [
    { ...base, seq: 1, at: 10_000, type: 'run.state', state: 'running' },
    { ...base, seq: 2, at: 11_000, type: 'step', step: { workerId: 'root', tool: 'snapshot', kind: 'snapshot', tabId: 't1', profile: home, summary: 'Looked at the page', delivery: 'done' } },
    { ...base, seq: 3, at: 12_000, type: 'run.state', state: 'awaiting_approval' }, // approvals.ts: the state first, then the card
    { ...base, seq: 4, at: 12_001, type: 'approval.requested', approval: { id: 'ap1', frameSeq: 2, tpl: 'approval.submit', profile: home, ruleIds: [] } as never },
    { ...base, seq: 5, at: 32_500, type: 'approval.resolved', id: 'ap1', choice: 'deny', via: 'panel' },
    { ...base, seq: 6, at: 32_501, type: 'run.state', state: 'running' },
    { ...base, seq: 7, at: 33_000, type: 'step', step: { workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', profile: home, summary: 'Clicked Cancel', delivery: 'done' } },
    { ...base, seq: 8, at: 40_000, type: 'grant.requested', request: { id: 'g1', target: home } as never },
    { ...base, seq: 9, at: 70_000, type: 'notice', level: 'info', tpl: 'profile.request_closed', values: { requestId: 'g1', outcome: 'timeout' } },
    { ...base, seq: 10, at: 71_000, type: 'run.state', state: 'done' },
  ]
  const plan = buildReplayPlan({ runId: 'r1', events, frames: [] })
  const waits = plan.markers.filter((m) => m.kind === 'wait')

  it('"Waited for your decision" with how long it really was and the answer; the approval events have no markers of their own', () => {
    expect(waits[0]).toMatchObject({ tMs: 2000, severity: 'block', frameSeq: 2, values: { what: 'approval', ms: 20_501, choice: 'deny' } })
    expect(plan.markers.some((m) => m.kind === 'approval')).toBe(false)
  })
  it('a consent card that timed out is a wait too (and not also an "Account access" marker)', () => {
    expect(waits[1]).toMatchObject({ values: { what: 'account', ms: 30_000, choice: 'timeout' }, severity: 'ask' })
    expect(plan.markers.some((m) => m.kind === 'grant')).toBe(false)
  })
  it('the step after the Deny is on the timeline, after the wait; the clock stays the real one', () => {
    expect(plan.steps.map((s) => [s.summary, s.tMs])).toEqual([['Looked at the page', 1000], ['Clicked Cancel', 23_000]])
    expect(plan.clock.durationMs).toBe(61_000)
  })
})
