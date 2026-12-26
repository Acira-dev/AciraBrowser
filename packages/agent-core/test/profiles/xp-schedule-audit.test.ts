// XP-3 / XP-8 through the real ProfileService: a schedule grant made in Settings is used by that schedule's runs only, the audit trail records
// created / used / revoked (also for Settings grants that have no run), and a request a live grant already covers does not eat the card allowance.
import { describe, expect, it } from 'vitest'
import { callTool, FakeHost, grantViaCard, HOUR, makeCtx, makeHarness, PERSONAL, T0, WORK } from './helpers'

const PANEL = { senderIsPanel: true }
const MAIL = 'https://mail.google.com'

async function world() {
  const host = new FakeHost()
  host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
  const schedules = new Map<string, string>([['run-sched', 'sch-morning'], ['run-other', 'sch-evening']])
  const h = makeHarness({ host, deps: { scheduleOf: (runId: string) => schedules.get(runId) } })
  for (const run of ['run1', 'run-sched', 'run-other']) await h.svc.startRun(run, PERSONAL.profileId)
  await h.svc.accounts.refresh()
  h.userMessages.push('summarise my Work inbox')
  return { h, host }
}
const standing = (h: Awaited<ReturnType<typeof world>>['h'], s: object) =>
  h.svc.answerGrant('standing-grant', { standing: { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read'], ...s } } as never, true, PANEL)

describe('XP-3: a schedule grant makes recurring cross-profile work possible, and only for that schedule', () => {
  it('created in Settings with a schedule id and 30 days; its schedule\'s run uses it with no card; a chat run and another schedule do not', async () => {
    const { h } = await world()
    const r = await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning' })
    expect(r).toMatchObject({ ok: true, decision: 'allowed' })
    const g = (r as { grant: { scheduleId?: string; expiresAt: number; scope: string } }).grant
    expect(g).toMatchObject({ scheduleId: 'sch-morning', scope: 'saved' })
    expect(g.expiresAt).toBe(T0 + 30 * 24 * HOUR)

    expect(h.svc.promptSlot('run-sched')).toContain('[B] Work (granted: mail.google.com, read)')
    expect(h.svc.promptSlot('run-other')).not.toContain('[B]')
    expect(h.svc.promptSlot('run1')).not.toContain('[B]')

    const opened = await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-sched'), { account: 'B', url: MAIL + '/mail' })
    expect(opened).toMatchObject({ ok: true })
    expect(await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-other'), { account: 'B', url: MAIL + '/mail' })).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run1'), { account: 'B', url: MAIL + '/mail' })).toMatchObject({ ok: false, code: 'account_not_granted' })
  })

  it('refuses what an unattended run must never hold: commit / sign-in / pay ops, data flows, a missing schedule, more than 30 days', async () => {
    const { h } = await world()
    expect(await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning', ops: ['read', 'commit'] })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning', ops: ['read', 'login_fill'] })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning', flowTargetToHome: true })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing(h, { expiry: 'schedule' })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning', days: 45 })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing(h, { expiry: 'forever', scheduleId: 'sch-morning' })).toMatchObject({ ok: false, code: 'invalid_edits' })
  })

  it('it ends by itself after its days, and Revoke ends it at once', async () => {
    const { h } = await world()
    const g = (await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning', days: 3 })) as { grant: { id: string } }
    h.clock.now = T0 + 3 * 24 * HOUR - 1
    expect(h.svc.promptSlot('run-sched')).toContain('[B]')
    h.clock.now = T0 + 3 * 24 * HOUR
    expect(h.svc.promptSlot('run-sched')).not.toContain('[B]')
    const g2 = (await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning' })) as { grant: { id: string } }
    expect(h.svc.revokeGrant(g2.grant.id)).toBe(true)
    expect(h.svc.promptSlot('run-sched')).not.toContain('[B]')
    expect(g.grant.id).not.toBe(g2.grant.id)
  })

  it('a call a live grant already covers does not use up the run\'s three card requests', async () => {
    const { h } = await world()
    await grantViaCard(h, { runId: 'run1', hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    const ctx = makeCtx(h, 'run1')
    for (let i = 0; i < 6; i++) {
      const r = await callTool(h.svc, 'request_profile_access', ctx, { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
      expect(r, `covered call ${i}`).toMatchObject({ ok: true })
    }
  })
})

describe('XP-8: every grant event is audited, including grants made in Settings (no run)', () => {
  it('created / used / revoked rows for a standing schedule grant, newest last, listed for the panel', async () => {
    const { h } = await world()
    const g = (await standing(h, { expiry: 'schedule', scheduleId: 'sch-morning' })) as { grant: { id: string } }
    await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run-sched'), { account: 'B', url: MAIL + '/mail' })
    h.svc.revokeGrant(g.grant.id)
    const rows = h.svc.grantAudit(g.grant.id)
    expect(rows.map((r) => r.change)).toEqual(['created', 'used', 'revoked'])
    expect(rows[0]).toMatchObject({ scope: 'saved', scheduleId: 'sch-morning', targetName: 'Work', sites: ['https://mail.google.com'] })
    expect(rows[0]!.runId).toBeUndefined()
    expect(rows[1]).toMatchObject({ runId: 'run-sched' })
    const listing = await h.svc.listForPanel()
    expect(listing.audit?.map((r) => r.change)).toEqual(['created', 'used', 'revoked'])
    // no page text, secret or e-mail address in an audit row
    expect(JSON.stringify(rows)).not.toMatch(/@/)
  })

  it('a task grant from a consent card is audited too, with its run', async () => {
    const { h } = await world()
    await grantViaCard(h, { runId: 'run1' })
    const rows = h.svc.grantAudit()
    expect(rows.map((r) => r.change)).toContain('created')
    expect(rows.find((r) => r.change === 'created')).toMatchObject({ runId: 'run1', scope: 'task' })
  })

  it('an audit sink that throws never breaks a grant change', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', isDefault: false, restricted: false })
    const h = makeHarness({ host, deps: { onAudit: () => { throw new Error('disk full') } } })
    await h.svc.startRun('run1', PERSONAL.profileId)
    await h.svc.accounts.refresh()
    const r = await h.svc.answerGrant('standing-grant', { standing: { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read'], expiry: '1h' } } as never, true, PANEL)
    expect(r).toMatchObject({ ok: true })
  })
})

describe('XP-10: Revoke can also delete the replay frames recorded in that account', () => {
  async function withPurge() {
    const calls: Array<{ profileId: string; runId?: string }> = []
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    const h = makeHarness({ host, deps: { purgeAccountFrames: (i: { profileId: string; runId?: string }) => (calls.push(i), 3) } })
    await h.svc.startRun('run1', PERSONAL.profileId)
    await h.svc.accounts.refresh()
    h.userMessages.push('summarise my Work inbox')
    return { h, calls }
  }

  it('only when the person chooses it: a plain revoke keeps the recordings', async () => {
    const { h, calls } = await withPurge()
    await grantViaCard(h, { runId: 'run1' })
    const id = h.svc.grantAudit().find((r) => r.change === 'created')!.grantId
    expect(h.svc.revokeGrant(id)).toBe(true)
    expect(calls).toEqual([])
  })

  it('a task grant purges that run\'s frames of the account; a standing grant purges the account\'s frames', async () => {
    const { h, calls } = await withPurge()
    await grantViaCard(h, { runId: 'run1' })
    const taskId = h.svc.grantAudit().find((r) => r.change === 'created')!.grantId
    h.svc.revokeGrant(taskId, { deleteRecordings: true })
    expect(calls).toEqual([{ profileId: WORK.profileId, runId: 'run1' }])
    const s = (await standing(h as never, { expiry: '24h' })) as { grant: { id: string } }
    h.svc.revokeGrant(s.grant.id, { deleteRecordings: true })
    expect(calls[1]).toEqual({ profileId: WORK.profileId })
  })

  it('a failing purge never blocks the revoke', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', isDefault: false, restricted: false })
    const h = makeHarness({ host, deps: { purgeAccountFrames: () => { throw new Error('locked file') } } })
    await h.svc.startRun('run1', PERSONAL.profileId)
    await h.svc.accounts.refresh()
    const r = (await h.svc.answerGrant('standing-grant', { standing: { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read'], expiry: '1h' } } as never, true, PANEL)) as { grant: { id: string } }
    expect(h.svc.revokeGrant(r.grant.id, { deleteRecordings: true })).toBe(true)
    expect((await h.svc.listForPanel()).grants[0]!.state).toBe('revoked')
  })
})
