// SPDX-License-Identifier: AGPL-3.0-only
// TELEM3 (D): outcome signals on the task row (T1): the task ended without doing the job after a refusal (and the refusal's coarse reason), the person took over (a count), the same request was started again within 10 minutes
// (a salted hash compared on the device only), the sign-in expired mid-task. Failing-first.
import { describe, expect, it } from 'vitest'
import type { ReasonCode } from '../../src/guard/reason-codes'
import type { RunEvent } from '../../src/contracts'
import { collectReport, emptyHealth } from '../../src/guard/telemetry/collect'
import { noteRequestText, resetObserver, takeRequestAgain } from '../../src/guard/telemetry/observer'
import { validateReport } from '../../src/guard/telemetry/schema'
import { zeroFacts } from '../../src/guard/telemetry/vocab'

let seq = 0
const T0 = 1_700_000_000_000
const ev = (at: number, e: Record<string, unknown>): RunEvent => ({ runId: 'run-1', chatId: 'chat-1', seq: ++seq, at: T0 + at, ...e }) as unknown as RunEvent
const step = (at: number, extra: Record<string, unknown> = {}): RunEvent =>
  ev(at, { type: 'step', step: { workerId: 'root', tool: 'click', kind: 'click', profile: { id: 'p', name: 'Pat' }, actionClass: 'click', verdict: 'allow', decidedBy: 'rule', ruleIds: ['default.read'], summary: 'x', delivery: 'done', origin: 'https://shop.example', ...extra } })
const state = (at: number, s: string, reason?: string): RunEvent => ev(at, { type: 'run.state', state: s, ...(reason ? { reason } : {}) })
const take = (at: number, st: string): RunEvent => ev(at, { type: 'takeover', tabId: 't1', profile: { id: 'p', name: 'Pat' }, state: st, reason: 'login' })
const task = (events: RunEvent[], codes: Record<string, ReasonCode> = {}, facts = zeroFacts()) => {
  const health = emptyHealth()
  health.facts = facts
  const r = collectReport({ events, ref: '0123456789abcdef0123456789abcdef', health, codeOf: (id) => codes[id] ?? 'default_row', siteOf: () => ({ c: 'other', r: 'unlisted' }), revisions: [] })
  expect(validateReport(r).ok, JSON.stringify(validateReport(r))).toBe(true)
  return r.rows.find((x) => x.k === 'task') as unknown as Record<string, unknown>
}

describe('TELEM3 D: outcome signals', () => {
  it('the task ended on a refusal: refEnd with the refusal\'s coarse code; a later success, a Stop, or no step at all: not', () => {
    seq = 0
    const refused = (extra: Record<string, unknown> = {}) => step(500, { actionClass: 'file_download', verdict: 'block', decidedBy: 'rule', ruleIds: ['floor.file_download.executable'], delivery: 'not_sent', ...extra })
    const codes: Record<string, ReasonCode> = { 'floor.file_download.executable': 'floor_exec_download' }
    expect(task([state(0, 'running'), step(100), refused(), state(900, 'done')], codes)).toMatchObject({ refEnd: true, refCode: 'floor_exec_download' })
    expect(task([state(0, 'running'), refused(), step(700), state(900, 'done')], codes)).toMatchObject({ refEnd: false, refCode: 'none' })
    expect(task([state(0, 'running'), refused(), state(900, 'stopped', 'user')], codes)).toMatchObject({ refEnd: false, refCode: 'none', end: 'stopped' }) // the person's Stop is not a give-up
    expect(task([state(0, 'running'), state(900, 'done')])).toMatchObject({ refEnd: false, refCode: 'none' })
  })

  it('takeovers are counted (the person took over), a refused sign-in is a bool, the repeated request is a bool the run was given', () => {
    seq = 0
    const t = task([state(0, 'running'), take(100, 'requested'), take(200, 'user_control'), take(300, 'handed_back'), take(400, 'user_control'), take(500, 'handed_back'), state(900, 'done')], {}, { ...zeroFacts(), signIn: 2, again: true })
    expect(t).toMatchObject({ tkn: 2, signIn: true, again: true })
    expect(task([state(0, 'running'), state(900, 'done')])).toMatchObject({ tkn: 0, signIn: false, again: false })
  })
})

describe('TELEM3 D: the repeated request (a salted hash, compared here, never kept in a row)', () => {
  it('the same words within 10 minutes (any case, any spacing) are "again"; later, or other words, are not; the flag is read once', () => {
    resetObserver()
    const t = 1_700_000_000_000
    noteRequestText('chat-a', 'Find me a  cheap flight to Oslo', t)
    expect(takeRequestAgain('chat-a')).toBe(false)
    noteRequestText('chat-b', 'find me a cheap flight to oslo', t + 9 * 60_000)
    expect(takeRequestAgain('chat-b')).toBe(true)
    expect(takeRequestAgain('chat-b')).toBe(false)
    noteRequestText('chat-c', 'find me a cheap flight to oslo', t + 9 * 60_000 + 5 * 60_000) // 5 minutes after the second
    expect(takeRequestAgain('chat-c')).toBe(true)
    noteRequestText('chat-g', 'find me a cheap flight to oslo', t + 14 * 60_000 + 11 * 60_000) // 11 minutes after the last of the same words
    expect(takeRequestAgain('chat-g')).toBe(false)
    noteRequestText('chat-d', 'something else entirely', t + 60_000)
    expect(takeRequestAgain('chat-d')).toBe(false)
    noteRequestText('chat-e', 'find me a cheap flight to oslo', t + 3 * 3_600_000)
    expect(takeRequestAgain('chat-e')).toBe(false) // hours later
    noteRequestText('chat-f', '   ', t) // nothing to compare
    expect(takeRequestAgain('chat-f')).toBe(false)
    expect(takeRequestAgain(undefined)).toBe(false)
  })
})
