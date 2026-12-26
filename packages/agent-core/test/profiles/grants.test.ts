// SPDX-License-Identifier: AGPL-3.0-only
// 21 section 5 cases 18, 20, 23 at the store level: the check matrix, expiry, revoke, flows, creation limits.
import { describe, expect, it } from 'vitest'
import type { Grant, GrantOp, ProfileRef } from '../../src/contracts'
import { GrantError, GrantStoreImpl, normalizeOps, opCovers, type GrantChange } from '../../src/profiles/grants'
import { GRANT_LIMITS } from '../../src/profiles/types.local'
import { HOUR, MemRepo, PERSONAL, T0, WORK } from './helpers'

const home: ProfileRef = { profileId: PERSONAL.profileId, label: 'A', name: 'Personal', home: true, emailMasked: 'tes...@gmail.com' }
const work: ProfileRef = { profileId: WORK.profileId, label: 'B', name: 'Work', home: false, emailMasked: 'ran...@gmail.com' }

function store(opts: { restricted?: string[] } = {}) {
  const clock = { now: T0 }
  const repo = new MemRepo<Grant>()
  let n = 0
  const s = new GrantStoreImpl({ repo, now: () => clock.now, isRestricted: id => !!opts.restricted?.includes(id), newId: () => `g${++n}` })
  const changes: GrantChange[] = []
  s.onChange(c => changes.push(c))
  return { s, clock, repo, changes }
}

function mk(s: GrantStoreImpl, o: Partial<Parameters<GrantStoreImpl['create']>[0]> = {}) {
  return s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: 'task', runId: 'run1', ...o })
}

const base = { tabProfileId: WORK.profileId, homeProfileId: PERSONAL.profileId, origin: 'https://mail.google.com', op: 'read' as GrantOp, runId: 'run1' }

describe('op ladder', () => {
  it('read < interact < commit; login_fill and card_fill stand alone', () => {
    expect(opCovers(['read'], 'read')).toBe(true)
    expect(opCovers(['read'], 'interact')).toBe(false)
    expect(opCovers(['read'], 'commit')).toBe(false)
    expect(opCovers(['interact'], 'read')).toBe(true)
    expect(opCovers(['interact'], 'commit')).toBe(false)
    expect(opCovers(['commit'], 'interact')).toBe(true)
    expect(opCovers(['commit'], 'read')).toBe(true)
    expect(opCovers(['read', 'interact', 'commit'], 'login_fill')).toBe(false)
    expect(opCovers(['login_fill'], 'login_fill')).toBe(true)
    expect(opCovers(['login_fill'], 'read')).toBe(false)
    expect(opCovers(['read', 'login_fill'], 'card_fill')).toBe(false)
    expect(opCovers(['card_fill'], 'card_fill')).toBe(true)
  })
  it('normalizeOps closes the set: anything needs read, commit needs interact', () => {
    expect(normalizeOps(['login_fill'])).toEqual(['read', 'login_fill'])
    expect(normalizeOps(['commit'])).toEqual(['read', 'interact', 'commit'])
    expect(() => normalizeOps([])).toThrow(GrantError)
    expect(() => normalizeOps(['teleport' as GrantOp])).toThrow(GrantError)
  })
})

describe('check matrix', () => {
  it('home profile needs no grant', () => {
    const { s } = store()
    expect(s.check({ ...base, tabProfileId: PERSONAL.profileId, now: T0 })).toEqual({ ok: true })
  })

  it('no grant -> no_grant', () => {
    const { s } = store()
    expect(s.check({ ...base, now: T0 })).toEqual({ ok: false, reason: 'no_grant' })
  })

  it('restricted (private/Tor/unknown) profile -> restricted_profile, whatever grants exist', () => {
    const { s } = store({ restricted: ['private-session'] })
    expect(s.check({ ...base, tabProfileId: 'private-session', now: T0 })).toEqual({ ok: false, reason: 'restricted_profile' })
  })

  it('read grant: read ok, interact and commit are op_not_granted (ceiling)', () => {
    const { s } = store()
    const g = mk(s)
    expect(s.check({ ...base, now: T0 })).toEqual({ ok: true, grantId: g.id })
    expect(s.check({ ...base, op: 'interact', now: T0 })).toEqual({ ok: false, reason: 'op_not_granted' })
    expect(s.check({ ...base, op: 'commit', now: T0 })).toEqual({ ok: false, reason: 'op_not_granted' })
    expect(s.check({ ...base, op: 'login_fill', now: T0 })).toEqual({ ok: false, reason: 'op_not_granted' })
  })

  it('site matrix: exact origin, other origin, http downgrade, wildcard', () => {
    const { s } = store()
    mk(s, { sites: ['mail.google.com', 'https://*.example.com'] })
    expect(s.check({ ...base, now: T0 }).ok).toBe(true)
    expect(s.check({ ...base, origin: 'https://accounts.google.com', now: T0 })).toEqual({ ok: false, reason: 'site_not_granted' })
    expect(s.check({ ...base, origin: 'http://mail.google.com', now: T0 })).toEqual({ ok: false, reason: 'site_not_granted' })
    expect(s.check({ ...base, origin: 'https://a.example.com', now: T0 }).ok).toBe(true)
    expect(s.check({ ...base, origin: 'https://example.com', now: T0 }).ok).toBe(false)
    expect(s.check({ ...base, origin: 'about:blank', now: T0 })).toEqual({ ok: false, reason: 'site_not_granted' })
  })

  it('op_not_granted outranks site_not_granted across grants; any ok grant wins', () => {
    const { s } = store()
    mk(s, { sites: ['mail.google.com'], ops: ['read'] })
    mk(s, { sites: ['calendar.google.com'], ops: ['read', 'interact'] })
    // mail: op not granted by grant 1; calendar grant does not cover the site
    expect(s.check({ ...base, op: 'interact', now: T0 })).toEqual({ ok: false, reason: 'op_not_granted' })
    expect(s.check({ ...base, origin: 'https://calendar.google.com', op: 'interact', now: T0 }).ok).toBe(true)
  })

  it('task grants belong to their run; saved grants serve any run of the home profile', () => {
    const { s } = store()
    mk(s)
    mk(s, { expiry: '1h', sites: ['saved.example.com'], runId: undefined })
    expect(s.check({ ...base, runId: 'run2', now: T0 })).toEqual({ ok: false, reason: 'site_not_granted' }) // only the saved grant is a candidate, for another site
    expect(s.check({ ...base, runId: 'run2', homeProfileId: 'nobody', now: T0 })).toEqual({ ok: false, reason: 'no_grant' })
    expect(s.check({ ...base, runId: 'run2', origin: 'https://saved.example.com', now: T0 }).ok).toBe(true)
  })

  it('a grant for another home profile does not apply', () => {
    const { s } = store()
    mk(s)
    expect(s.check({ ...base, homeProfileId: 'profile-other', now: T0 })).toEqual({ ok: false, reason: 'no_grant' })
  })
})

describe('expiry (case 20)', () => {
  it('task grants cap at 1 h, saved at 1 h or 24 h; expiry is exact and needs no sweep', () => {
    const { s, clock } = store()
    const t = mk(s)
    const h1 = mk(s, { expiry: '1h', sites: ['one.example.com'], runId: undefined })
    const d1 = mk(s, { expiry: '24h', sites: ['day.example.com'], runId: undefined })
    expect(t.expiresAt).toBe(T0 + GRANT_LIMITS.taskTtlMs)
    expect(h1.expiresAt).toBe(T0 + HOUR)
    expect(d1.expiresAt).toBe(T0 + 24 * HOUR)
    expect(d1.scope).toBe('saved')
    expect(t.scope).toBe('task')
    expect(s.check({ ...base, now: T0 + HOUR - 1 }).ok).toBe(true)
    expect(s.check({ ...base, now: T0 + HOUR })).toEqual({ ok: false, reason: 'expired' })
    expect(s.check({ ...base, origin: 'https://day.example.com', now: T0 + 23 * HOUR }).ok).toBe(true)
    expect(s.check({ ...base, origin: 'https://day.example.com', now: T0 + 24 * HOUR }).reason).toBe('expired')
    clock.now = T0 + 30 * HOUR
    expect(s.stateOf(d1)).toBe('expired')
  })

  it('never forever: unknown expiry is refused', () => {
    const { s } = store()
    expect(() => mk(s, { expiry: 'forever' as never })).toThrow(/expire/i)
    expect(() => mk(s, { expiry: undefined as never })).toThrow(GrantError)
  })

  it('sweepExpired emits `expired` once and aborts the grant signal', () => {
    const { s, changes } = store()
    const g = mk(s)
    const sig = s.signalFor(g.id)
    expect(s.sweepExpired(T0 + HOUR - 1)).toEqual([])
    expect(s.sweepExpired(T0 + HOUR)).toEqual([g.id])
    expect(s.sweepExpired(T0 + HOUR + 5)).toEqual([])
    expect(changes.filter(c => c.change === 'expired')).toHaveLength(1)
    expect(sig.aborted).toBe(true)
    expect((sig.reason as Error).message).toBe('grant_expired')
  })
})

describe('revoke (case 20)', () => {
  it('is instant for check(), aborts in-flight work, emits once, persists', () => {
    const { s, changes, repo } = store()
    const g = mk(s)
    const sig = s.signalFor(g.id)
    expect(sig.aborted).toBe(false)
    s.revoke(g.id)
    expect(s.check({ ...base, now: T0 })).toEqual({ ok: false, reason: 'revoked' })
    expect(sig.aborted).toBe(true)
    expect((sig.reason as Error).message).toBe('grant_revoked')
    expect(s.isLive(g.id)).toBe(false)
    expect(repo.get(g.id)?.revokedAt).toBe(T0)
    s.revoke(g.id) // idempotent
    expect(changes.filter(c => c.change === 'revoked')).toHaveLength(1)
  })

  it('a signal asked for after the revoke is already aborted', () => {
    const { s } = store()
    const g = mk(s)
    s.revoke(g.id)
    expect(s.signalFor(g.id).aborted).toBe(true)
    expect(s.signalFor('does-not-exist').aborted).toBe(true)
  })

  it('revokeRun ends task grants of that run only', () => {
    const { s } = store()
    const a = mk(s, { runId: 'run1' })
    const b = mk(s, { runId: 'run2', sites: ['other.example.com'] })
    const saved = mk(s, { expiry: '24h', runId: undefined, sites: ['saved.example.com'] })
    expect(s.revokeRun('run1')).toEqual([a.id])
    expect(s.isLive(a.id)).toBe(false)
    expect(s.isLive(b.id)).toBe(true)
    expect(s.isLive(saved.id)).toBe(true)
  })

  it('revoked grants survive a reload as revoked (history stays)', () => {
    const { s, repo } = store()
    const g = mk(s)
    s.revoke(g.id)
    const again = new GrantStoreImpl({ repo, now: () => T0 })
    expect(again.check({ ...base, now: T0 })).toEqual({ ok: false, reason: 'revoked' })
    expect(again.list()).toHaveLength(1)
  })

  it('a failing repo can not keep a revoked grant alive', () => {
    const { s, repo } = store()
    const g = mk(s)
    repo.put = () => { throw new Error('disk full') }
    expect(() => s.revoke(g.id)).not.toThrow()
    expect(s.isLive(g.id)).toBe(false)
  })
})

describe('creation limits (case 23 at store level)', () => {
  it('refuses same profile and restricted profiles', () => {
    const { s } = store({ restricted: ['private-session'] })
    expect(() => mk(s, { target: home })).toThrow(/home profile/)
    expect(() => mk(s, { target: { ...work, profileId: 'private-session' } })).toThrow(/cannot be granted/)
  })

  it('refuses bad sites (no bare *, no wildcard over a public suffix, no javascript:)', () => {
    const { s } = store()
    for (const bad of ['*', 'https://*.com', 'javascript:alert(1)', '']) expect(() => mk(s, { sites: [bad] }), bad).toThrow(GrantError)
    expect(() => mk(s, { sites: [] })).toThrow(GrantError)
    expect(() => mk(s, { sites: Array.from({ length: 11 }, (_, i) => `s${i}.example.com`) })).toThrow(/At most/)
  })

  it('normalises sites and ops, caps tabs', () => {
    const { s } = store()
    const g = mk(s, { sites: ['Mail.Google.com', 'https://mail.google.com/x'], ops: ['commit'], maxTabs: 99 })
    expect(g.sites).toEqual(['https://mail.google.com'])
    expect(g.ops).toEqual(['read', 'interact', 'commit'])
    expect(g.maxTabs).toBe(GRANT_LIMITS.maxTabsCap)
    expect(g.createdVia).toBe('consent_card')
    expect(g.revision).toBe(1)
    expect(mk(s, { sites: ['x.example.com'] }).maxTabs).toBe(GRANT_LIMITS.maxTabsDefault)
    // junk from the IPC payload never means unlimited
    for (const junk of [Number.NaN, 'abc' as never, Infinity, undefined]) expect(mk(s, { sites: ['y.example.com'], maxTabs: junk as number }).maxTabs).toBeLessThanOrEqual(GRANT_LIMITS.maxTabsCap)
    expect(mk(s, { sites: ['z.example.com'], maxTabs: 0 }).maxTabs).toBe(1)
    expect(mk(s, { sites: ['w.example.com'], maxTabs: -4 }).maxTabs).toBe(1)
  })

  it('flows only between the grant pair', () => {
    const { s } = store()
    const g = mk(s, { flows: [{ from: WORK.profileId, to: PERSONAL.profileId, sites: [] }] })
    expect(g.flows).toEqual([{ from: WORK.profileId, to: PERSONAL.profileId, sites: [] }])
    expect(() => mk(s, { flows: [{ from: 'profile-x', to: PERSONAL.profileId, sites: [] }] })).toThrow(/between the two accounts/)
    expect(() => mk(s, { flows: [{ from: PERSONAL.profileId, to: PERSONAL.profileId, sites: [] }] })).toThrow(GrantError)
    expect(() => mk(s, { flows: [{ from: WORK.profileId, to: PERSONAL.profileId, sites: ['*'] }] })).toThrow(GrantError)
  })

  it('a task grant needs its run', () => {
    const { s } = store()
    expect(() => mk(s, { runId: undefined })).toThrow(/run/)
  })

  it('digest is stable, bound to content, and changes with sites or ops', () => {
    const { s } = store()
    const a = mk(s, { sites: ['a.example.com', 'b.example.com'] })
    const b = mk(s, { sites: ['b.example.com', 'a.example.com'] })
    const c = mk(s, { sites: ['a.example.com', 'b.example.com'], ops: ['interact'] })
    expect(a.digest).toMatch(/^[0-9a-f]{64}$/)
    expect(a.digest).toBe(b.digest)
    expect(a.digest).not.toBe(c.digest)
  })
})

describe('flowAllowed', () => {
  it('same profile is always fine; cross-account needs a listed direction', () => {
    const { s } = store()
    expect(s.flowAllowed({ from: WORK.profileId, to: WORK.profileId, toOrigin: 'https://x.test', runId: 'run1' })).toBe(true)
    mk(s)
    expect(s.flowAllowed({ from: WORK.profileId, to: PERSONAL.profileId, toOrigin: 'https://x.test', runId: 'run1' })).toBe(false)
  })

  it('direction, destination sites, run scope, expiry and revoke all matter', () => {
    const { s } = store()
    const g = mk(s, { flows: [{ from: WORK.profileId, to: PERSONAL.profileId, sites: ['notes.example.com'] }] })
    const q = { from: WORK.profileId, to: PERSONAL.profileId, toOrigin: 'https://notes.example.com', runId: 'run1' }
    expect(s.flowAllowed(q)).toBe(true)
    expect(s.flowAllowed({ ...q, from: PERSONAL.profileId, to: WORK.profileId })).toBe(false) // other direction
    expect(s.flowAllowed({ ...q, toOrigin: 'https://evil.test' })).toBe(false) // other destination
    expect(s.flowAllowed({ ...q, runId: 'run2' })).toBe(false) // task grant of another run
    s.revoke(g.id)
    expect(s.flowAllowed(q)).toBe(false)
  })

  it('empty flow sites = any destination in the target profile; expiry ends it', () => {
    const { s, clock } = store()
    mk(s, { flows: [{ from: PERSONAL.profileId, to: WORK.profileId, sites: [] }] })
    const q = { from: PERSONAL.profileId, to: WORK.profileId, toOrigin: 'https://anything.test', runId: 'run1' }
    expect(s.flowAllowed(q)).toBe(true)
    clock.now = T0 + HOUR
    expect(s.flowAllowed(q)).toBe(false)
  })
})

describe('reads', () => {
  it('activeFor lists only live grants of that run/home; list is newest first and detached from internal state', () => {
    const { s, clock } = store()
    const a = mk(s)
    clock.now += 10
    const b = mk(s, { sites: ['b.example.com'] })
    expect(s.activeFor('run1', PERSONAL.profileId).map(g => g.id)).toEqual([a.id, b.id])
    expect(s.activeFor('run2', PERSONAL.profileId)).toEqual([])
    expect(s.list().map(g => g.id)).toEqual([b.id, a.id])
    const copy = s.get(a.id)!
    copy.ops.push('commit')
    expect(s.get(a.id)!.ops).toEqual(['read'])
  })

  it('markUsed only for live grants', () => {
    const { s, changes } = store()
    const g = mk(s)
    s.markUsed(g.id, 'run1')
    s.revoke(g.id)
    s.markUsed(g.id, 'run1')
    expect(changes.filter(c => c.change === 'used')).toHaveLength(1)
  })
})
