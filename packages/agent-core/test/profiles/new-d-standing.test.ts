// SPDX-License-Identifier: AGPL-3.0-only
// NEW-D (closure audit, forgotten piece 8): a SAVED (standing, <= 24 h) cross-profile grant is usable ONLY by a run the person started from the
// panel / chat themselves. A delegated acira_run_task run (an external agent's task) and an unrelated scheduled run never inherit it:
//   * a delegated run has to ask like any agent ("<agent> asks" on the card, task-only answer);
//   * a scheduled run only uses grants scoped to its own schedule (XP-3).
import { describe, expect, it } from 'vitest'
import type { Grant, GrantOp, Principal, ProfileRef } from '../../src/contracts'
import { GrantStoreImpl } from '../../src/profiles/grants'
import { callTool, grantViaCard, HOUR, makeCtx, makeHarness, MemRepo, PERSONAL, T0, WORK, type Harness } from './helpers'

const home: ProfileRef = { profileId: PERSONAL.profileId, label: 'A', name: 'Personal', home: true }
const work: ProfileRef = { profileId: WORK.profileId, label: 'B', name: 'Work', home: false }
const PANEL = { senderIsPanel: true } as const

const OWN: Principal = { kind: 'agent', chatId: 'chat-1' }
const DELEGATED: Principal = { kind: 'mcp', pairingId: 'pair-1', client: 'Claude Desktop' }
const SCHEDULED: Principal = { kind: 'schedule', scheduleId: 'sch-1' }

function runs(): Map<string, Principal> {
  return new Map<string, Principal>([
    ['run-own', OWN],
    ['run-mcp', DELEGATED],
    ['run-sched', SCHEDULED],
  ])
}

function store(map = runs()) {
  const clock = { now: T0 }
  const repo = new MemRepo<Grant>()
  let n = 0
  const schedules = new Map<string, string>([['run-sched', 'sch-1']])
  const s = new GrantStoreImpl({ repo, now: () => clock.now, newId: () => `g${++n}`, principalOf: (id) => map.get(id), scheduleOf: (id) => schedules.get(id) })
  return { s, clock, map }
}

const check = (s: GrantStoreImpl, runId: string, now: number, op: GrantOp = 'read') =>
  s.check({ tabProfileId: WORK.profileId, homeProfileId: PERSONAL.profileId, origin: 'https://mail.google.com', op, runId, now })

describe('GrantStoreImpl: standing grants and who started the run', () => {
  it("the person's own chat run uses a saved grant", () => {
    const { s, clock } = store()
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read', 'interact'], expiry: '24h' })
    expect(check(s, 'run-own', clock.now, 'interact')).toMatchObject({ ok: true })
    expect(s.activeFor('run-own', PERSONAL.profileId)).toHaveLength(1)
    expect(s.isOwnRun('run-own')).toBe(true)
  })

  it('a delegated external-agent run is DENIED the saved grant (check, activeFor and flows), even for the same home profile and site', () => {
    const { s, clock } = store()
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read', 'interact'], flows: [{ from: work.profileId, to: home.profileId, sites: [] }], expiry: '24h' })
    expect(check(s, 'run-mcp', clock.now)).toMatchObject({ ok: false, reason: 'no_grant' })
    expect(s.activeFor('run-mcp', PERSONAL.profileId)).toHaveLength(0)
    expect(s.flowAllowed({ from: work.profileId, to: home.profileId, toOrigin: 'https://notes.example.com', runId: 'run-mcp' })).toBe(false)
    expect(s.flowAllowed({ from: work.profileId, to: home.profileId, toOrigin: 'https://notes.example.com', runId: 'run-own' })).toBe(true)
    expect(s.isOwnRun('run-mcp')).toBe(false)
  })

  it('a scheduled run is denied saved grants; it only uses a grant scoped to ITS schedule', () => {
    const { s, clock } = store()
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: '1h' })
    expect(check(s, 'run-sched', clock.now)).toMatchObject({ ok: false, reason: 'no_grant' })
    expect(s.activeFor('run-sched', PERSONAL.profileId)).toHaveLength(0)
    // schedule-scoped grant (XP-3): the schedule's run is allowed, a chat run is not
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: 'schedule', scheduleId: 'sch-1' })
    expect(check(s, 'run-sched', clock.now)).toMatchObject({ ok: true })
    expect(s.activeFor('run-sched', PERSONAL.profileId)).toHaveLength(1)
    // the chat run still has its own standing grant, but not the schedule's
    expect(s.activeFor('run-own', PERSONAL.profileId)).toHaveLength(1)
  })

  it('an unknown run (no principal) is never the person: denied', () => {
    const { s, clock } = store()
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: '24h' })
    expect(check(s, 'run-gone', clock.now)).toMatchObject({ ok: false })
  })

  it('a TASK grant (the delegated run\'s own card) works for that run only, whoever started it', () => {
    const { s, clock } = store()
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: 'task', runId: 'run-mcp' })
    expect(check(s, 'run-mcp', clock.now)).toMatchObject({ ok: true })
    expect(check(s, 'run-own', clock.now)).toMatchObject({ ok: false })
    expect(check(s, 'run-sched', clock.now)).toMatchObject({ ok: false })
  })

  it('without a principal source (unit tests, no runtime) every run is the person\'s own, as before', () => {
    const repo = new MemRepo<Grant>()
    const s = new GrantStoreImpl({ repo, now: () => T0 })
    s.create({ home, target: work, sites: ['mail.google.com'], ops: ['read'], expiry: '24h' })
    expect(check(s, 'any-run', T0)).toMatchObject({ ok: true })
  })
})

describe('ProfileService: standing access and delegated runs', () => {
  async function harness(): Promise<Harness & { map: Map<string, Principal> }> {
    const map = runs()
    const h = makeHarness({ deps: { principalOf: (id) => map.get(id) } })
    for (const id of ['run-own', 'run-mcp', 'run-sched']) await h.svc.startRun(id, PERSONAL.profileId)
    return Object.assign(h, { map })
  }
  const standing = (h: Harness, s: Record<string, unknown> = {}) =>
    h.svc.answerGrant('standing-grant', { standing: { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read', 'interact'], expiry: '24h', ...s } } as never, true, PANEL)

  it('own run sees the standing account in its prompt and opens it with no card; a delegated run does not (and gets one answer for "not granted")', async () => {
    const h = await harness()
    const made = await standing(h)
    expect(made).toMatchObject({ ok: true, decision: 'allowed' })
    expect(h.svc.promptSlot('run-own')).toMatch(/\[B\] Work/)
    expect(h.svc.promptSlot('run-mcp')).toBe('Accounts in this task: [A] Personal (home)')
    expect(h.svc.promptSlot('run-sched')).toBe('Accounts in this task: [A] Personal (home)')
    const own = await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-own'), { account: 'B', url: 'https://mail.google.com/mail' })
    expect(own.ok).toBe(true)
    const delegated = await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-mcp'), { account: 'B', url: 'https://mail.google.com/mail' })
    expect(delegated).toMatchObject({ ok: false, code: 'account_not_granted' })
    const scheduled = await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-sched'), { account: 'B', url: 'https://mail.google.com/mail' })
    expect(scheduled).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(h.host.openCalls).toHaveLength(1)
  })

  it('a delegated run asking for the SAME account raises its own card ("<agent> asks"); the standing grant does not silently cover it', async () => {
    const h = await harness()
    await standing(h)
    const ctx = makeCtx(h, 'run-mcp')
    const pending = callTool(h.svc, 'request_profile_access', ctx, { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    await new Promise((r) => setTimeout(r, 0))
    const views = h.svc.pendingViews('run-mcp')
    expect(views).toHaveLength(1)
    expect(views[0]!.requestedBy).toEqual({ kind: 'mcp', client: 'Claude Desktop' })
    // the person's own run, by contrast, is covered by the standing grant: no card
    const own = await callTool(h.svc, 'request_profile_access', makeCtx(h, 'run-own'), { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    expect(own).toMatchObject({ ok: true, data: { granted: true } })
    expect(h.svc.pendingViews('run-own')).toHaveLength(0)
    await h.svc.answerGrant(views[0]!.request.requestId, undefined, false, PANEL)
    expect(await pending).toMatchObject({ ok: true, data: { granted: false } })
  })

  it('the answer to a delegated run\'s card is always a TASK grant, even when the person asks for 24 h (nothing standing is created for the agent)', async () => {
    const h = await harness()
    const { result } = await grantViaCard(h, { runId: 'run-mcp', edits: { expiry: '24h' } })
    expect(result).toMatchObject({ ok: true, data: { granted: true } })
    const g = h.svc.grants.list()
    expect(g).toHaveLength(1)
    expect(g[0]).toMatchObject({ scope: 'task', runId: 'run-mcp' })
    expect(g[0]!.expiresAt - T0).toBeLessThanOrEqual(HOUR)
    // the person's next chat run is NOT given that agent's access
    expect(h.svc.grants.activeFor('run-own', PERSONAL.profileId)).toHaveLength(0)
    expect(h.svc.promptSlot('run-own')).toBe('Accounts in this task: [A] Personal (home)')
    // the delegated run itself uses it
    expect(h.svc.promptSlot('run-mcp')).toMatch(/\[B\] Work/)
  })

  it('a scheduled run\'s card is task-only too; the person\'s own run keeps the expiry choices', async () => {
    const h = await harness()
    const { result } = await grantViaCard(h, { runId: 'run-sched', edits: { expiry: '1h' } })
    expect(result).toMatchObject({ ok: true })
    expect(h.svc.grants.list()[0]).toMatchObject({ scope: 'task', runId: 'run-sched' })
    const own = await grantViaCard(h, { runId: 'run-own', edits: { expiry: '1h' } })
    expect(own.result).toMatchObject({ ok: true })
    expect(h.svc.grants.list().find((g) => g.runId === undefined)).toMatchObject({ scope: 'saved' })
  })

  it('a pending view of the person\'s own run has no requestedBy', async () => {
    const h = await harness()
    const pending = callTool(h.svc, 'request_profile_access', makeCtx(h, 'run-own'), { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    await new Promise((r) => setTimeout(r, 0))
    const v = h.svc.pendingViews('run-own')[0]!
    expect(v.requestedBy).toBeUndefined()
    await h.svc.answerGrant(v.request.requestId, undefined, false, PANEL)
    await pending
  })
})

describe('consent card answer keeps the exact origin of a site the person did not change', () => {
  it('an http site (a local dev server, a test fixture) stays http when the card posts its host back; an edited site is taken as typed', async () => {
    const h = makeHarness()
    await h.svc.startRun('run1', PERSONAL.profileId)
    // the panel shows `mail-fx.test:8080` and posts that string back unchanged
    const { result } = await grantViaCard(h, { runId: 'run1', sites: ['http://mail-fx.test:8080'], edits: { sites: ['mail-fx.test:8080'] } })
    expect(result).toMatchObject({ ok: true, data: { granted: true } })
    expect(h.svc.grants.list()[0]!.sites).toEqual(['http://mail-fx.test:8080'])
    // a site the person typed themselves is validated as before (https assumed)
    const h2 = makeHarness()
    await h2.svc.startRun('run1', PERSONAL.profileId)
    await grantViaCard(h2, { runId: 'run1', sites: ['http://mail-fx.test:8080'], edits: { sites: ['other.example'] } })
    expect(h2.svc.grants.list()[0]!.sites).toEqual(['https://other.example'])
  })
})

describe('open_account_tab: a guessed scheme is corrected to the granted origin', () => {
  it('https://host:port for a site granted as http://host:port opens the granted origin; an ungranted host is left alone (and refused by the gate)', async () => {
    const h = makeHarness()
    await h.svc.startRun('run1', PERSONAL.profileId)
    await grantViaCard(h, { runId: 'run1', sites: ['http://mail-fx.test:8080'], edits: { sites: ['mail-fx.test:8080'] } })
    expect(h.svc.resolveOpenUrl('run1', 'B', 'https://mail-fx.test:8080/inbox?x=1')).toBe('http://mail-fx.test:8080/inbox?x=1')
    expect(h.svc.resolveOpenUrl('run1', 'B', 'http://mail-fx.test:8080/inbox')).toBe('http://mail-fx.test:8080/inbox')
    expect(h.svc.resolveOpenUrl('run1', 'B', 'https://evil.example/inbox')).toBe('https://evil.example/inbox')
    expect(h.svc.resolveOpenUrl('run1', 'B', 'https://mail-fx.test:9090/inbox')).toBe('https://mail-fx.test:9090/inbox')
  })

  it('S3 review: never DOWN to clear text for a real site (only a local / dev host); up is fine; host confusion and look-alikes are left alone', async () => {
    const h = makeHarness()
    await h.svc.startRun('run1', PERSONAL.profileId)
    // a granted http site that is NOT a local host: an https guess is NOT opened as http (the person may have read the card as https)
    await grantViaCard(h, { runId: 'run1', sites: ['http://mail.realsite.example'], edits: { sites: ['http://mail.realsite.example'] } })
    expect(h.svc.resolveOpenUrl('run1', 'B', 'https://mail.realsite.example/inbox')).toBe('https://mail.realsite.example/inbox')
    // host confusion: user-info, look-alike hosts, a different port, a sibling subdomain never take the granted site's scheme
    for (const url of ['https://mail.realsite.example@evil.example/x', 'https://evil.example\\@mail.realsite.example/x', 'https://mail.realsite.example.evil.example/x', 'https://mail.realsite.example:8443/x', 'https://x.mail.realsite.example/x'])
      expect(h.svc.resolveOpenUrl('run1', 'B', url), url).not.toMatch(/^http:\/\/mail\.realsite\.example(?:\/|$)/)
    // a local / dev host keeps the correction (covered above); a granted https site corrects a guessed http UP
    const h2 = makeHarness()
    await h2.svc.startRun('run1', PERSONAL.profileId)
    await grantViaCard(h2, { runId: 'run1', sites: ['https://mail.realsite.example'], edits: { sites: ['mail.realsite.example'] } })
    expect(h2.svc.resolveOpenUrl('run1', 'B', 'http://mail.realsite.example/inbox')).toBe('https://mail.realsite.example/inbox')
  })
})
