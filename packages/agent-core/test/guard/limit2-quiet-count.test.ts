// SPDX-License-Identifier: AGPL-3.0-only
// LIMIT2 / SEC-R28 (RULED 15 Dec 2026 by the team): a decision made strictly because the call only waited too long in the send line (`queue_wait`) is counted like any away decision: toward the task's own 150 decisions
// and the stop at the 151st, apart for the page's held requests; the only difference is that nothing is SAID to the person about it. Before, such a decision skipped the counts and so could never end the task.
import { describe, expect, it } from 'vitest'
import { currentCallScope } from '../../src/guard/abandoned-call'
import { awayCall } from '../../src/guard/away-decision-client'
import { AWAY_DECISION_CEILING, createAwayRoute } from '../../src/guard/away-wiring'
import type { GuardLinkEvent } from '../../src/guard/net/link'

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
function fakeLink(start: 'away' | 'online') {
  const s = start
  const ls = new Set<(e: GuardLinkEvent) => void>()
  return { state: () => s, on: (l: (e: GuardLinkEvent) => void) => { ls.add(l); return () => { ls.delete(l) } } }
}
const askIn = (point: 'step' | 'sentinel') => ({ taskId: 'run1', facts: { point, family: 'request', site: 'shop.test', dest: 'cdn.test' }, remembered: [] })
const PASS = { decision: 'pass', rule: 'x' }
/** a call that sits in the line past its bound (what a flooded line does to it) */
const waitsInLine = async (): Promise<unknown> => {
  const sc = currentCallScope()
  sc?.onQueued?.(9)
  await sleep(200)
  return PASS
}

function rig(link: 'away' | 'online') {
  const notices: string[] = []
  const reached: string[] = []
  const away = createAwayRoute(fakeLink(link) as never, { emit: (_id, ev) => notices.push(ev.tpl), stopRun: () => undefined, soleTask: () => 'run1', awayShowMs: 0, ceilingReached: (id) => void reached.push(id) })
  away.route.queueWaitMs = 3
  away.route.inflightMs = 3
  return { notices, reached, away, route: away.route }
}

describe('LIMIT2 (SEC-R28 item 1): queue_wait decisions count like away decisions, without a notice', () => {
  it('150 queue_wait step decisions are free; the 151st stops the task, once (as 150 + 1 away decisions do)', async () => {
    const q = rig('online')
    for (let i = 0; i < AWAY_DECISION_CEILING; i++) await awayCall(q.route, 'ask', askIn('step'), waitsInLine)
    expect(q.reached).toEqual([])
    await awayCall(q.route, 'ask', askIn('step'), waitsInLine)
    await awayCall(q.route, 'ask', askIn('step'), waitsInLine)
    expect(q.reached).toEqual(['run1']) // once
    expect(q.notices).toEqual([]) // and nothing was said to the person about the safety server
    // the same count with the link really away
    const a = rig('away')
    for (let i = 0; i < AWAY_DECISION_CEILING; i++) await awayCall(a.route, 'ask', askIn('step'), async () => PASS)
    expect(a.reached).toEqual([])
    await awayCall(a.route, 'ask', askIn('step'), async () => PASS)
    expect(a.reached).toEqual(['run1'])
  })

  it('the page\'s held requests that waited in the line are counted apart, as the server counts them: hundreds never stop the task', async () => {
    const q = rig('online')
    for (let i = 0; i < 300; i++) await awayCall(q.route, 'ask', askIn('sentinel'), waitsInLine)
    expect(q.reached).toEqual([])
    for (let i = 0; i < AWAY_DECISION_CEILING; i++) await awayCall(q.route, 'ask', askIn('step'), waitsInLine) // its own 150 are still free
    expect(q.reached).toEqual([])
    await awayCall(q.route, 'ask', askIn('step'), waitsInLine) // the 151st of its own
    expect(q.reached).toEqual(['run1'])
    expect(q.notices).toEqual([])
  })
})
