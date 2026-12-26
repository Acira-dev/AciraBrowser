// SPDX-License-Identifier: AGPL-3.0-only
// 21 section 5 case 21: cross-account copy needs a flow grant; with one, the layer allows but flags it for the other rules.
import { describe, expect, it } from 'vitest'
import type { Grant, FlowGrant, ProfileRef } from '../../src/contracts'
import { checkCrossAccountFlow, flowFacts } from '../../src/profiles/flow'
import { GrantStoreImpl } from '../../src/profiles/grants'
import { HOUR, MemRepo, PERSONAL, StubGuard, T0, WORK } from './helpers'

const home: ProfileRef = { profileId: PERSONAL.profileId, label: 'A', name: 'Personal', home: true }
const work: ProfileRef = { profileId: WORK.profileId, label: 'B', name: 'Work', home: false }
const SECRET = 'Invoice-7781-ACME-total-4210' // 12+ chars read from a Work page

function setup(flows: FlowGrant[] = []) {
  const clock = { now: T0 }
  const grants = new GrantStoreImpl({ repo: new MemRepo<Grant>(), now: () => clock.now })
  const guard = new StubGuard()
  const g = grants.create({ home, target: work, sites: ['mail.google.com'], ops: ['read', 'interact'], flows, expiry: 'task', runId: 'run1' })
  guard.taint('run1', SECRET, 'https://mail.google.com', WORK.profileId)
  const flow = (value: string, toProfileId = PERSONAL.profileId, toOrigin = 'https://notes.example.com', runId = 'run1') =>
    checkCrossAccountFlow({ guard, grants, runId, value, toOrigin, toProfileId })
  return { grants, guard, g, flow, clock }
}

describe('cross-account flows (case 21)', () => {
  it('nothing tainted: allow, nothing flagged', () => {
    const { flow } = setup()
    expect(flow('hello world, nothing from B')).toEqual({ decision: 'allow', taintHit: false, crossAccount: false, flowGranted: false, ruleIds: [] })
  })

  it('B -> A copy of 12+ chars without a flow grant is blocked by F2', () => {
    const { flow } = setup()
    const r = flow(`Please pay ${SECRET} now`)
    expect(r).toMatchObject({ decision: 'block', taintHit: true, crossAccount: true, flowGranted: false, ruleIds: ['F2'], reasonTpl: 'profile.flow.cross_account', sourceProfileId: WORK.profileId })
  })

  it('under 12 chars is not a flow (C decides what counts as a hit)', () => {
    const { flow, guard } = setup()
    guard.taint('run1', 'short', 'https://mail.google.com', WORK.profileId)
    expect(flow('short').taintHit).toBe(false)
  })

  it('with a B -> A flow grant the layer allows but flags it; D keeps applying A1-A5/B3 on flow_granted + taint_hit', () => {
    const { flow } = setup([{ from: WORK.profileId, to: PERSONAL.profileId, sites: [] }])
    const r = flow(SECRET)
    expect(r).toMatchObject({ decision: 'allow', taintHit: true, crossAccount: true, flowGranted: true, ruleIds: ['F2'] })
    expect(flowFacts(r)).toEqual({ taint_hit: true, taint_source_profile: WORK.profileId, taint_source_origin: 'https://mail.google.com', flow_granted: true })
  })

  it('direction matters: an A -> B grant does not allow B -> A', () => {
    const { flow } = setup([{ from: PERSONAL.profileId, to: WORK.profileId, sites: [] }])
    expect(flow(SECRET).decision).toBe('block')
  })

  it('destination site restricts the grant', () => {
    const { flow } = setup([{ from: WORK.profileId, to: PERSONAL.profileId, sites: ['notes.example.com'] }])
    expect(flow(SECRET, PERSONAL.profileId, 'https://notes.example.com').decision).toBe('allow')
    expect(flow(SECRET, PERSONAL.profileId, 'https://evil.test').decision).toBe('block')
  })

  it('revoke, expiry and another run all end the permission', () => {
    const { flow, grants, g, clock } = setup([{ from: WORK.profileId, to: PERSONAL.profileId, sites: [] }])
    expect(flow(SECRET).decision).toBe('allow')
    expect(flow(SECRET, PERSONAL.profileId, 'https://notes.example.com', 'run2').taintHit).toBe(false) // taint is per run
    clock.now = T0 + HOUR
    expect(flow(SECRET).decision).toBe('block')
    clock.now = T0
    expect(flow(SECRET).decision).toBe('allow')
    grants.revoke(g.id)
    expect(flow(SECRET).decision).toBe('block')
  })

  it('text the user typed in their own message is not B\'s data', () => {
    const { flow, guard } = setup()
    guard.userText.push(`my invoice number is ${SECRET}`)
    const r = flow(SECRET)
    expect(r).toMatchObject({ decision: 'allow', taintHit: true, crossAccount: true, flowGranted: false })
  })

  it('same-profile taint (another site of the same account) is not an account flow; B3 handles new origins', () => {
    const { flow } = setup()
    const r = flow(SECRET, WORK.profileId, 'https://other.example.com')
    expect(r).toMatchObject({ decision: 'allow', taintHit: true, crossAccount: false })
  })

  it('flowFacts for the clean case carries only the flag', () => {
    const { flow } = setup()
    expect(flowFacts(flow('hello there'))).toEqual({ taint_hit: false, flow_granted: false })
  })
})
