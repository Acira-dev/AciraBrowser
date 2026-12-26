// XP-3 (profiles audit): recurring and scheduled cross-profile work. A schedule-scoped grant is bound to ONE schedule id, read/interact only,
// no data flows, <= 30 days, revocable, listed with its schedule, audited on every use. Run grants stay at 1 h, saved grants at 24 h.
import { describe, expect, it } from 'vitest'
import type { Grant, GrantOp, ProfileRef } from '../../src/contracts'
import { GrantError, GrantStoreImpl, type GrantChange } from '../../src/profiles/grants'
import { GRANT_LIMITS } from '../../src/profiles/types.local'
import { HOUR, MemRepo, PERSONAL, T0, WORK } from './helpers'

const home: ProfileRef = { profileId: PERSONAL.profileId, label: 'A', name: 'Personal', home: true }
const work: ProfileRef = { profileId: WORK.profileId, label: 'B', name: 'Work', home: false }
const DAY = 24 * HOUR

function store() {
  const clock = { now: T0 }
  const repo = new MemRepo<Grant>()
  const schedules = new Map<string, string>() // runId -> scheduleId
  let n = 0
  const s = new GrantStoreImpl({ repo, now: () => clock.now, newId: () => `g${++n}`, scheduleOf: (runId) => schedules.get(runId) })
  const changes: GrantChange[] = []
  s.onChange((c) => changes.push(c))
  return { s, clock, repo, schedules, changes }
}

const check = (s: GrantStoreImpl, runId: string, now: number, op: GrantOp = 'read') =>
  s.check({ tabProfileId: WORK.profileId, homeProfileId: PERSONAL.profileId, origin: 'https://mail.google.com', op, runId, now })

const mk = (s: GrantStoreImpl, o: Partial<Parameters<GrantStoreImpl['create']>[0]> = {}) =>
  s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: 'schedule', scheduleId: 'sch-morning', ...o })

describe('schedule-scoped grants', () => {
  it('lasts up to 30 days and is stored with its schedule id (listed, revocable)', () => {
    const { s, clock } = store()
    const g = mk(s)
    expect(g).toMatchObject({ scope: 'saved', scheduleId: 'sch-morning', ops: ['read'], flows: [] })
    expect(g.expiresAt - clock.now).toBe(30 * DAY)
    expect(s.list().map((x) => x.scheduleId)).toEqual(['sch-morning'])
    expect(mk(s, { days: 7 }).expiresAt - clock.now).toBe(7 * DAY)
  })

  it('only runs of THAT schedule can use it: a chat run, a manual run and another schedule are refused', () => {
    const { s, clock, schedules } = store()
    mk(s)
    schedules.set('run-sched', 'sch-morning')
    schedules.set('run-other', 'sch-evening')
    expect(check(s, 'run-sched', clock.now)).toMatchObject({ ok: true })
    expect(check(s, 'run-chat', clock.now)).toMatchObject({ ok: false })
    expect(check(s, 'run-other', clock.now)).toMatchObject({ ok: false })
    expect(s.activeFor('run-sched', PERSONAL.profileId)).toHaveLength(1)
    expect(s.activeFor('run-chat', PERSONAL.profileId)).toHaveLength(0)
  })

  it('read and interact only: commit, login_fill and card_fill need the person there; no data flows', () => {
    const { s } = store()
    for (const op of ['commit', 'login_fill', 'card_fill'] as GrantOp[]) {
      expect(() => mk(s, { ops: ['read', op] }), op).toThrow(GrantError)
    }
    expect(mk(s, { ops: ['read', 'interact'] }).ops).toEqual(['read', 'interact'])
    expect(() => mk(s, { flows: [{ from: work.profileId, to: home.profileId, sites: [] }] })).toThrow(/copy data/)
  })

  it('needs a schedule id and 1-30 days', () => {
    const { s } = store()
    expect(() => mk(s, { scheduleId: '' })).toThrow(GrantError)
    expect(() => mk(s, { scheduleId: undefined })).toThrow(GrantError)
    expect(() => mk(s, { days: 0 })).toThrow(GrantError)
    expect(() => mk(s, { days: 31 })).toThrow(GrantError)
  })

  it('expires by itself after its days and is revocable at once', () => {
    const { s, clock, schedules } = store()
    schedules.set('run-sched', 'sch-morning')
    const g = mk(s, { days: 2 })
    expect(check(s, 'run-sched', clock.now + 2 * DAY - 1)).toMatchObject({ ok: true })
    expect(check(s, 'run-sched', clock.now + 2 * DAY)).toMatchObject({ ok: false, reason: 'expired' })
    const h = mk(s, { scheduleId: 'sch-morning' })
    s.revoke(h.id)
    s.revoke(g.id)
    expect(check(s, 'run-sched', clock.now)).toMatchObject({ ok: false, reason: 'revoked' })
    expect(g.id).not.toBe(h.id)
  })

  it('every use is audited (markUsed emits `used` with the run) and creation / revoke are events too', () => {
    const { s, schedules, changes } = store()
    schedules.set('run-sched', 'sch-morning')
    const g = mk(s)
    s.markUsed(g.id, 'run-sched')
    s.markUsed(g.id, 'run-sched')
    s.revoke(g.id)
    expect(changes.map((c) => c.change)).toEqual(['created', 'used', 'used', 'revoked'])
    expect(changes[1]).toMatchObject({ runId: 'run-sched', grant: { scheduleId: 'sch-morning' } })
  })

  it('the run / saved limits are unchanged (task 1 h, saved 24 h)', () => {
    const { s, clock } = store()
    expect(s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: 'task', runId: 'r1' }).expiresAt - clock.now).toBe(GRANT_LIMITS.taskTtlMs)
    expect(GRANT_LIMITS.taskTtlMs).toBe(HOUR)
    expect(s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: '24h' }).expiresAt - clock.now).toBe(DAY)
  })
})
