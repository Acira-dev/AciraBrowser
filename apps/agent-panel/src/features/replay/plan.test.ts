// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import { samplePlan } from './fixture'
import { buildTimeline, describeMarker, formatTime, frameAt, normalizePlan, stateAt, verdictWords } from './plan'

describe('normalizePlan', () => {
  it('accepts a plan or {plan}, sorts, clamps and extends the duration to the last moment', () => {
    const messy = { ...samplePlan(), frames: [...samplePlan().frames].reverse(), clock: { startAt: 0, endAt: 0, durationMs: 100 } }
    const plan = normalizePlan({ plan: messy })!
    expect(plan.frames.map((f) => f.seq)).toEqual([1, 2, 3, 4])
    expect(plan.clock.durationMs).toBe(40000)
    expect(normalizePlan(samplePlan())!.steps).toHaveLength(3)
  })
  it('the total and the rows share one clock: a longer core duration (events with no row) does not make the total pass the last row', () => {
    const raw = { ...samplePlan(), clock: { startAt: 1000, endAt: 13_000, durationMs: 12_000 }, frames: [{ seq: 1, tMs: 0, tabId: 't1', kind: 'pre' }], markers: [], steps: [{ ...samplePlan().steps[0]!, tMs: 2000 }] }
    const plan = normalizePlan(raw)!
    expect(plan.clock.durationMs).toBe(2000)
    expect(formatTime(plan.clock.durationMs)).toBe(formatTime(plan.steps.at(-1)!.tMs))
    expect(buildTimeline(plan).toReal(buildTimeline(plan).totalDisplayMs)).toBe(2000)
    expect(normalizePlan({ ...raw, frames: [], steps: [], markers: [] })!.clock.durationMs).toBe(12_000) // nothing on the timeline: the core’s value
  })
  it('drops rows that are not rows and refuses junk', () => {
    const plan = normalizePlan({ runId: 'r', frames: [null, { seq: 1, tMs: -5, tabId: 't' }, { seq: 'x' }], steps: [{ summary: 5 }], markers: 'nope' })!
    expect(plan.frames).toHaveLength(1)
    expect(plan.frames[0]!.tMs).toBe(0)
    expect(plan.steps).toHaveLength(0)
    expect(plan.markers).toHaveLength(0)
    expect(plan.tabs).toEqual([{ tabId: 't' }])
    expect(normalizePlan(null)).toBeNull()
    expect(normalizePlan('x')).toBeNull()
  })
})

describe('stateAt / frameAt', () => {
  const plan = samplePlan()
  it('is a pure projection of time: step, tab, frame and marker', () => {
    expect(stateAt(plan, 0)).toMatchObject({ stepIndex: -1, tabId: 't1', markerIndex: -1 })
    expect(stateAt(plan, 0).frame!.seq).toBe(1)
    const at4500 = stateAt(plan, 4500)
    expect(at4500).toMatchObject({ stepIndex: 1, tabId: 't1', markerIndex: 0 })
    expect(at4500.frame!.seq).toBe(2)
    expect(stateAt(plan, 6500)).toMatchObject({ stepIndex: 2, tabId: 't2', markerIndex: 1 })
    expect(stateAt(plan, 50000).markerIndex).toBe(2)
  })
  it('gives the same answer going forward and backward', () => {
    const forward = [0, 1500, 4500, 6500].map((t) => stateAt(plan, t))
    const backward = [6500, 4500, 1500, 0].map((t) => stateAt(plan, t)).reverse()
    expect(forward).toEqual(backward)
  })
  it('keeps the camera on a pinned tab and clamps to its first frame', () => {
    expect(stateAt(plan, 1000, 't2').frame!.seq).toBe(4)
    expect(frameAt(plan, 't1', 4500)!.seq).toBe(2)
    expect(frameAt(plan, null, 0)).toBeNull()
    expect(frameAt(plan, 'nope', 0)).toBeNull()
  })
})

describe('buildTimeline', () => {
  it('compresses long idle gaps, stays monotonic and inverts exactly at the moments', () => {
    const plan = samplePlan()
    const tl = buildTimeline(plan, 2000)
    expect(tl.totalDisplayMs).toBeLessThan(plan.clock.durationMs)
    expect(tl.toDisplay(40000) - tl.toDisplay(6000)).toBe(2000)
    let last = -1
    for (let t = 0; t <= 60000; t += 500) { const d = tl.toDisplay(t); expect(d).toBeGreaterThanOrEqual(last); last = d }
    for (const t of [0, 1000, 4000, 5000, 5500, 6000, 40000, 60000]) expect(Math.round(tl.toReal(tl.toDisplay(t)))).toBe(t)
    expect(tl.toDisplay(-5)).toBe(0)
    expect(tl.toReal(1e9)).toBe(60000)
  })
  it('an empty run has a zero-length clock', () => {
    const tl = buildTimeline({ ...samplePlan(), clock: { startAt: 0, endAt: 0, durationMs: 0 }, frames: [], steps: [], markers: [] })
    expect(tl.totalDisplayMs).toBe(0)
    expect(tl.toDisplay(5)).toBe(0)
  })
})

describe('markers and words', () => {
  it('colours markers: approved green, blocked coral, safety check shield, takeover amber, grant blue', () => {
    const m = (kind: any, severity: any, values?: any) => describeMarker({ id: 'x', tMs: 0, kind, severity, tpl: 't', values, eventSeq: 1 })
    expect(m('approval', 'ask', { choice: 'allow_once' }).tone).toBe('green')
    expect(m('approval', 'ask', { choice: 'deny' }).tone).toBe('coral')
    expect(m('approval', 'ask').tone).toBe('amber')
    expect(m('block', 'block').tone).toBe('coral')
    expect(m('quarantine', 'ask').tone).toBe('shield')
    expect(m('takeover', 'info').tone).toBe('amber')
    expect(m('grant', 'info').tone).toBe('blue')
    expect(m('approval', 'ask', { choice: 'allow_once', label: 'Place order' }).label).toBe('Approved: Place order')
  })
  it('a wait for the person is one row: "Waited for your decision · m:ss · <answer>", coloured by the answer', () => {
    const w = (values: any, severity: any = 'info') => describeMarker({ id: 'w', tMs: 0, kind: 'wait', severity, tpl: 'replay.wait', values, eventSeq: 1 })
    expect(w({ what: 'approval', ms: 20_501, choice: 'deny' }, 'block')).toEqual({ tone: 'coral', label: 'Waited for your decision · 0:20 · Deny' })
    expect(w({ what: 'approval', ms: 65_000, choice: 'allow_once' })).toEqual({ tone: 'green', label: 'Waited for your decision · 1:05 · Allow once' })
    expect(w({ what: 'approval', ms: 600_000, choice: 'expired' }, 'ask')).toEqual({ tone: 'amber', label: 'Waited for your decision · 10:00 · timed out' })
    expect(w({ what: 'account', ms: 30_000, choice: 'timeout' }, 'ask').label).toBe('Waited for your OK on account access · 0:30 · timed out')
    expect(w({ what: 'plan', ms: 4000, choice: 'run' }).label).toBe('Waited for your go-ahead · 0:04 · Run')
  })
  it('says how the task ended instead of "Run", and names stop / hand-back moments', () => {
    const t = (kind: any, tpl: string, severity: any = 'info') => describeMarker({ id: 'x', tMs: 0, kind, severity, tpl, eventSeq: 1 })
    expect(t('run', 'replay.run.done')).toEqual({ tone: 'green', label: 'Task finished' })
    expect(t('run', 'replay.run.error', 'block')).toEqual({ tone: 'coral', label: 'Task ended with an error' })
    expect(t('run', 'replay.run.interrupted').label).toMatch(/^Task interrupted/)
    expect(t('stop', 'replay.run.stopping').label).toBe('You pressed Stop')
    expect(t('stop', 'replay.run.stopped').label).toBe('Task stopped')
    expect(t('takeover', 'replay.takeover.handed_back').label).toBe('You handed control back to the agent')
    expect(t('takeover', 'replay.takeover.user_control').label).toBe('You took over')
  })
  it('formats time and verdicts', () => {
    expect(formatTime(0)).toBe('0:00')
    expect(formatTime(65_900)).toBe('1:05')
    expect(formatTime(-1)).toBe('0:00')
    expect(verdictWords('allow')).toBe('Allowed')
    expect(verdictWords('block')).toBe('Blocked')
    expect(verdictWords(undefined)).toBeNull()
  })
})
