// SPDX-License-Identifier: AGPL-3.0-only
// Account onboarding: the user names an account that no profile holds. The consent flow offers to add it as a profile,
// opens its sign-in page for the USER (takeover), and only then raises the usual grant card. Plus Settings commands:
// add an account, standing (saved) grants, the profile listing and the multi-account note.
import { describe, expect, it } from 'vitest'
import type { ToolResult } from '../../src/contracts'
import { isValidEmail, offerableEmail, signInUrlFor, suggestProfileName } from '../../src/profiles/onboarding'
import { NEW_ACCOUNT_PREFIX, type SignInFn } from '../../src/profiles/types.local'
import { callTool, FakeAdmin, FakeHost, HOUR, makeCtx, makeHarness, PERSONAL, PRIVATE, T0, WORK, type Harness } from './helpers'

const flush = () => new Promise(r => setTimeout(r, 0))
const tick = async (n = 5) => { for (let i = 0; i < n; i++) await flush() }
const requested = (h: Harness) => h.events.filter((e): e is Extract<typeof h.events[number], { type: 'grant.requested' }> => e.type === 'grant.requested')
const notices = (h: Harness, tpl: string) => h.events.filter((e): e is Extract<typeof h.events[number], { type: 'notice' }> => e.type === 'notice' && e.tpl === tpl)
const PANEL = { senderIsPanel: true }

/** A host with only the Personal profile plus an admin that can add profiles. */
async function started(o: { signIn?: SignInFn; admin?: boolean; msg?: string } = {}) {
  const host = new FakeHost()
  host.profiles = host.profiles.filter(p => p.profileId === PERSONAL.profileId)
  const admin = new FakeAdmin(host)
  const h = makeHarness({ host, deps: { ...(o.admin === false ? {} : { profileAdmin: admin }), ...(o.signIn ? { requestSignIn: o.signIn } : {}) } })
  await h.svc.startRun('run1', PERSONAL.profileId)
  h.userMessages.push(o.msg ?? 'Use my work gmail randomdude@gmail.com to open mail.google.com and summarise the inbox')
  return { h, host, admin }
}
const call = (h: Harness, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult> =>
  callTool(h.svc, 'request_profile_access', makeCtx(h, 'run1', 'w0', signal), { account_hint: 'randomdude@gmail.com', sites: ['mail.google.com'], ops: ['read', 'interact'], ...args })

describe('helpers', () => {
  it('offerableEmail needs the email in the model hint AND in the user\'s own messages, and no profile holding it', () => {
    const msgs = ['please use randomdude@gmail.com for this']
    expect(offerableEmail('randomdude@gmail.com', msgs, [])).toBe('randomdude@gmail.com')
    expect(offerableEmail('my RANDOMDUDE@gmail.com account', msgs, [])).toBe('randomdude@gmail.com')
    expect(offerableEmail('randomdude@gmail.com', ['no email here'], [])).toBeUndefined() // the model made it up
    expect(offerableEmail('Work', msgs, [])).toBeUndefined() // hint has no email
    expect(offerableEmail('randomdude@gmail.com', msgs, ['Randomdude@Gmail.com'])).toBeUndefined() // a profile has it
    expect(offerableEmail('evil@x.test', msgs, [])).toBeUndefined() // hint email the user never wrote
    expect(offerableEmail('x', [], [])).toBeUndefined()
  })
  it('isValidEmail, suggestProfileName, signInUrlFor', () => {
    expect(isValidEmail('randomdude@gmail.com')).toBe(true)
    for (const bad of ['', 'x', 'a@b', '@x.io', 'a b@x.io', 'a@x.io\nb', 5, null]) expect(isValidEmail(bad as never), String(bad)).toBe(false)
    expect(suggestProfileName('randomdude@gmail.com')).toBe('Randomdude')
    expect(suggestProfileName('first.last+tag@x.io')).toBe('First last')
    expect(suggestProfileName('@x.io')).toBe('Account')
    expect(signInUrlFor('a@gmail.com')).toBe('https://accounts.google.com/')
    expect(signInUrlFor('a@outlook.com')).toBe('https://login.live.com/')
    expect(signInUrlFor('a@acme.example', ['https://*.acme.example', 'https://mail.acme.example'])).toBe('https://mail.acme.example/')
    expect(signInUrlFor('a@mail.acme.co.uk')).toBe('https://acme.co.uk/')
    expect(signInUrlFor('a@acme.example', ['http://mail.localhost:4000'])).toBe('https://acme.example/')
    // the model can not steer the user to a look-alike login page: only sites of the email's own domain count
    expect(signInUrlFor('a@acme.example', ['https://acme-login.evil.test', 'https://login.acme.example.evil.test'])).toBe('https://acme.example/')
    expect(signInUrlFor('a@gmail.com', ['https://evil.test'])).toBe('https://accounts.google.com/')
    expect(signInUrlFor('randomdude@gmail.com')).not.toContain('randomdude') // the email never goes into a URL
  })
})

describe('add-account offer -> profile -> sign-in -> grant card', () => {
  it('golden path: card offered, profile created on the trusted answer, sign-in tab for the user, hand back, then the usual grant card', async () => {
    let handBack!: (v: 'handed_back' | 'cancelled') => void
    const signInCalls: Array<{ runId: string; tabId: string; workerId: string }> = []
    const { h, host, admin } = await started({ signIn: i => { signInCalls.push({ runId: i.runId, tabId: i.tabId, workerId: i.workerId }); return new Promise(r => { handBack = r }) } })
    const home = host.addTab(PERSONAL.profileId, 'https://example.com/')
    host.activeTabId = home.tabId
    const pending = call(h, {})
    await tick()
    // 1. an add-account card (a grant.requested with a placeholder target), nothing created yet, nothing opened
    const card = requested(h)[0].request
    expect(card).toMatchObject({ source: 'proposal', inUserRequest: true, runId: 'run1' })
    expect(card.target.profileId.startsWith(NEW_ACCOUNT_PREFIX)).toBe(true)
    expect(card.target.emailMasked).toBe('ran...@gmail.com')
    expect(JSON.stringify(requested(h)[0])).not.toContain('randomdude@gmail.com')
    expect(admin.created).toEqual([])
    expect(host.openCalls).toEqual([])
    const [view] = h.svc.pendingViews()
    expect(view.addAccount).toMatchObject({ email: 'randomdude@gmail.com', suggestedName: 'Randomdude', signInHost: 'accounts.google.com', candidates: [] })
    // 2. the trusted answer creates the profile and opens its sign-in page (never the model)
    expect(await h.svc.answerGrant(card.requestId, { profileName: 'Work' }, true, PANEL)).toEqual({ ok: true, decision: 'allowed' })
    await tick()
    expect(admin.created).toEqual([{ name: 'Work', email: 'randomdude@gmail.com', profileId: 'profile-new-1' }])
    expect(host.openCalls).toEqual([{ url: 'https://accounts.google.com/', profileId: 'profile-new-1', background: false }])
    expect(notices(h, 'profile.add_account_step').map(n => n.values?.step)).toEqual(['creating', 'sign_in'])
    expect(signInCalls).toHaveLength(1)
    expect(host.tabs.get(signInCalls[0].tabId)!.profileId).toBe('profile-new-1')
    // the user signs in themselves; no grant card yet
    expect(requested(h)).toHaveLength(1)
    handBack('handed_back')
    await tick()
    // 3. back on the user's own tab; the usual grant card for the new profile
    expect(host.activeTabId).toBe(home.tabId)
    expect(notices(h, 'profile.request_closed').some(n => n.values?.outcome === 'added')).toBe(true)
    expect(requested(h)).toHaveLength(2)
    const grantCard = requested(h)[1].request
    expect(grantCard.target).toMatchObject({ profileId: 'profile-new-1', label: 'B', name: 'Work', emailMasked: 'ran...@gmail.com' })
    expect(grantCard.inUserRequest).toBe(true)
    expect(grantCard.source).toBe('agent')
    expect(await h.svc.answerGrant(grantCard.requestId, undefined, true, PANEL)).toMatchObject({ ok: true, decision: 'allowed' })
    const done = await pending
    expect(done).toMatchObject({ ok: true, data: { granted: true, account: 'B' } })
    // and the model can open the new account's tab
    const opened = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: 'https://mail.google.com/mail' })
    expect(opened).toMatchObject({ ok: true })
    expect(host.tabs.get((opened as { data: { tab: string } }).data.tab)!.profileId).toBe('profile-new-1')
  })

  it('declined: nothing is created, nothing opened, the model gets the same "no access" answer', async () => {
    const { h, host, admin } = await started()
    const pending = call(h, {})
    await tick()
    const card = requested(h)[0].request
    expect(await h.svc.answerGrant(card.requestId, undefined, false, PANEL)).toEqual({ ok: true, decision: 'denied' })
    const r = await pending
    expect(r).toMatchObject({ ok: true, data: { granted: false } })
    expect(admin.created).toEqual([])
    expect(host.openCalls).toEqual([])
    expect(notices(h, 'profile.request_closed').some(n => n.values?.outcome === 'denied')).toBe(true)
    expect(await h.svc.answerGrant(card.requestId, undefined, true, PANEL)).toMatchObject({ ok: false, code: 'already_answered' })
  })

  it('pick an existing profile instead of creating one', async () => {
    const { h, host, admin } = await started()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', isDefault: false, restricted: false }) // a Work profile with no email recorded
    const pending = call(h, {})
    await tick()
    const card = requested(h)[0].request
    expect(h.svc.pendingViews()[0].addAccount!.candidates).toEqual([{ profileId: WORK.profileId, name: 'Work' }])
    expect(await h.svc.answerGrant(card.requestId, { useProfileId: 'profile-ghost' }, true, PANEL)).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await h.svc.answerGrant(card.requestId, { useProfileId: WORK.profileId }, true, PANEL)).toEqual({ ok: true, decision: 'allowed' })
    await tick()
    expect(admin.created).toEqual([])
    const grantCard = requested(h)[1].request
    expect(grantCard.target).toMatchObject({ profileId: WORK.profileId, name: 'Work' })
    await h.svc.answerGrant(grantCard.requestId, undefined, true, PANEL)
    expect(await pending).toMatchObject({ ok: true, data: { granted: true } })
  })

  it('no hand-back port: the grant card follows at once after the sign-in tab is opened', async () => {
    const { h, host } = await started()
    const pending = call(h, {})
    await tick()
    await h.svc.answerGrant(requested(h)[0].request.requestId, undefined, true, PANEL)
    await tick()
    expect(host.openCalls).toHaveLength(1)
    expect(requested(h)).toHaveLength(2)
    await h.svc.answerGrant(requested(h)[1].request.requestId, undefined, true, PANEL)
    expect(await pending).toMatchObject({ ok: true, data: { granted: true, account: 'B' } })
  })

  it('profile creation fails: a failure notice, no tab, the model gets "no access"', async () => {
    const { h, host, admin } = await started()
    admin.fail = true
    const pending = call(h, {})
    await tick()
    await h.svc.answerGrant(requested(h)[0].request.requestId, undefined, true, PANEL)
    expect(await pending).toMatchObject({ ok: true, data: { granted: false } })
    expect(notices(h, 'profile.add_account_failed')).toHaveLength(1)
    expect(host.openCalls).toEqual([])
  })

  it('a sign-in tab that lands in another profile is closed and refused', async () => {
    const { h, host } = await started()
    const real = host.openTab.bind(host)
    host.openTab = async o => real({ ...o, profileId: PERSONAL.profileId })
    const pending = call(h, {})
    await tick()
    await h.svc.answerGrant(requested(h)[0].request.requestId, undefined, true, PANEL)
    expect(await pending).toMatchObject({ ok: true, data: { granted: false } })
    expect(notices(h, 'profile.add_account_failed')[0].values?.reason).toBe('wrong_profile')
    expect(host.closed).toHaveLength(1)
  })

  it('Stop during the sign-in wait: nothing continues, the profile the user agreed to stays', async () => {
    const ac = new AbortController()
    const { h, admin } = await started({ signIn: i => new Promise(r => i.signal.addEventListener('abort', () => r('cancelled'), { once: true })) })
    const pending = call(h, {}, ac.signal)
    await tick()
    await h.svc.answerGrant(requested(h)[0].request.requestId, undefined, true, PANEL)
    await tick()
    ac.abort()
    expect(await pending).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(1)
    expect(admin.created).toHaveLength(1)
    expect(h.svc.pendingViews()).toEqual([])
  })

  it('Stop while the card waits closes it (cancelled notice) and creates nothing', async () => {
    const { h, admin } = await started()
    const pending = call(h, {})
    await tick()
    h.svc.stopRun('run1')
    expect(await pending).toMatchObject({ ok: true, data: { granted: false } })
    expect(admin.created).toEqual([])
    expect(notices(h, 'profile.request_closed').some(n => n.values?.outcome === 'cancelled')).toBe(true)
  })

  it('only the trusted panel answers an add-account card', async () => {
    const { h, admin } = await started()
    const pending = call(h, {})
    await tick()
    const id = requested(h)[0].request.requestId
    for (const ctx of [{ senderIsPanel: false }, undefined as never, {} as never]) {
      expect(await h.svc.answerGrant(id, undefined, true, ctx)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    }
    expect(admin.created).toEqual([])
    await h.svc.answerGrant(id, undefined, false, PANEL)
    await pending
  })

  it('answered twice: the second answer is refused while the profile is being made', async () => {
    const { h, admin } = await started({ signIn: () => new Promise(() => undefined) })
    void call(h, {})
    await tick()
    const id = requested(h)[0].request.requestId
    expect(await h.svc.answerGrant(id, undefined, true, PANEL)).toMatchObject({ ok: true })
    expect(await h.svc.answerGrant(id, undefined, true, PANEL)).toMatchObject({ ok: false, code: 'already_answered' })
    await tick()
    expect(admin.created).toHaveLength(1)
  })
})

describe('when NO offer is made (the model can never talk its way into creating a profile)', () => {
  it('the email is not in the user\'s own words', async () => {
    const { h, admin } = await started({ msg: 'summarise my inbox' })
    const r = await call(h, {})
    expect(r).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(0)
    expect(admin.created).toEqual([])
  })
  it('the model\'s hint carries no email (a name that matches nothing)', async () => {
    const { h } = await started()
    expect(await call(h, { account_hint: 'my work gmail' })).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(0)
  })
  it('the model asks for a different email than the user wrote', async () => {
    const { h } = await started()
    expect(await call(h, { account_hint: 'attacker@evil.test' })).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(0)
  })
  it('profile creation is not available in this build', async () => {
    const { h } = await started({ admin: false })
    expect(await call(h, {})).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(0)
  })
  it('a tripwire run is refused with no card, even for a user-named email', async () => {
    const { h } = await started()
    h.suspicious.add('run1')
    expect(await call(h, {})).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(requested(h)).toHaveLength(0)
  })
  it('a profile already holds the email: the normal grant card, not an add-account card', async () => {
    const { h, host } = await started()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: 'randomdude@gmail.com', isDefault: false, restricted: false })
    const pending = call(h, {})
    await tick()
    const card = requested(h)[0].request
    expect(card.target.profileId).toBe(WORK.profileId)
    await h.svc.answerGrant(card.requestId, undefined, false, PANEL)
    await pending
  })
  it('offers count toward the per-run request limit', async () => {
    const { h } = await started()
    for (let i = 0; i < 3; i++) {
      const p = call(h, {})
      await tick()
      await h.svc.answerGrant(requested(h)[i].request.requestId, undefined, false, PANEL)
      await p
    }
    expect(await call(h, {})).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(requested(h)).toHaveLength(3)
  })
})

describe('Settings commands over grants.answer (trusted panel only)', () => {
  it('add-account: creates the profile and opens its sign-in page; refuses bad emails, existing accounts, no admin, untrusted senders', async () => {
    const { h, host, admin } = await started()
    const add = (edits: object, ctx = PANEL) => h.svc.answerGrant('add-account', { addAccount: edits } as never, true, ctx)
    expect(await add({ email: 'randomdude@gmail.com', name: 'Work' }, { senderIsPanel: false })).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await add({ email: 'not an email' })).toMatchObject({ ok: false, code: 'invalid_account' })
    expect(await add({ email: 'randomdude@gmail.com', name: 'Work' })).toEqual({ ok: true, decision: 'allowed' })
    expect(admin.created).toEqual([{ name: 'Work', email: 'randomdude@gmail.com', profileId: 'profile-new-1' }])
    expect(host.openCalls).toEqual([{ url: 'https://accounts.google.com/', profileId: 'profile-new-1', background: false }])
    expect(await add({ email: 'RandomDude@gmail.com' })).toMatchObject({ ok: false, code: 'exists' })
    const none = await started({ admin: false })
    expect(await none.h.svc.answerGrant('add-account', { addAccount: { email: 'a@b.io' } }, true, PANEL)).toMatchObject({ ok: false, code: 'unavailable' })
  })

  it('standing-grant: a saved grant (1 h or 24 h) between two profiles that a later run uses without a card', async () => {
    const { h, host } = await started()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', email: WORK.email, isDefault: false, restricted: false })
    await h.svc.accounts.refresh()
    const standing = (s: object, ctx = PANEL) => h.svc.answerGrant('standing-grant', { standing: s } as never, true, ctx)
    const base = { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read', 'interact'], expiry: '24h' }
    expect(await standing(base, { senderIsPanel: false })).toMatchObject({ ok: false, code: 'untrusted_sender' })
    expect(await standing({ ...base, expiry: 'task' })).toMatchObject({ ok: false, code: 'invalid_edits' }) // never "this task", never forever
    expect(await standing({ ...base, expiry: 'forever' })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing({ ...base, sites: ['https://*.com'] })).toMatchObject({ ok: false, code: 'invalid_edits' })
    expect(await standing({ ...base, targetProfileId: PRIVATE.profileId })).toMatchObject({ ok: false, code: 'restricted_profile' })
    const r = await standing({ ...base, flowTargetToHome: true })
    expect(r).toMatchObject({ ok: true, decision: 'allowed' })
    const g = (r as { grant: { scope: string; expiresAt: number; flows: unknown[]; runId?: string } }).grant
    expect(g.scope).toBe('saved')
    expect(g.runId).toBeUndefined()
    expect(g.expiresAt).toBe(T0 + 24 * HOUR)
    expect(g.flows).toHaveLength(1)
    // a later run (same home) sees the account at once, and the model can open its tab with no card
    await h.svc.startRun('run9', PERSONAL.profileId)
    expect(h.svc.promptSlot('run9')).toContain('[B] Work (granted: mail.google.com, read+interact)')
    const opened = await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run9'), { account: 'B', url: 'https://mail.google.com/mail' })
    expect(opened).toMatchObject({ ok: true })
    expect(requested(h)).toHaveLength(0)
    // it ends by itself
    h.clock.now = T0 + 24 * HOUR
    expect(h.svc.promptSlot('run9')).not.toContain('[B]')
  })

  it('the 1 h option, and a revoke from Settings ends it', async () => {
    const { h, host } = await started()
    host.profiles.push({ profileId: WORK.profileId, name: 'Work', isDefault: false, restricted: false })
    await h.svc.accounts.refresh()
    const r = await h.svc.answerGrant('standing-grant', { standing: { homeProfileId: PERSONAL.profileId, targetProfileId: WORK.profileId, sites: ['mail.google.com'], ops: ['read'], expiry: '1h' } }, true, PANEL)
    const g = (r as { grant: { id: string; expiresAt: number } }).grant
    expect(g.expiresAt).toBe(T0 + HOUR)
    expect(h.svc.revokeGrant(g.id)).toBe(true)
    expect((await h.svc.listForPanel()).grants.map(x => x.state)).toEqual(['revoked'])
  })
})

describe('grants.list for Settings', () => {
  it('lists the profiles that may be granted with full emails (never private/Tor/secured), the active one, pending cards and multi-account notes', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: PRIVATE.profileId, name: 'Private', email: 'secret@example.test', isDefault: false, restricted: true })
    const h = makeHarness({ host })
    await h.svc.startRun('run1', PERSONAL.profileId)
    const list = await h.svc.listForPanel()
    expect(list.profiles).toEqual([
      { profileId: PERSONAL.profileId, name: 'Personal', color: PERSONAL.color, email: PERSONAL.email, emailMasked: 'tes...@gmail.com', isActive: true },
      { profileId: WORK.profileId, name: 'Work', color: WORK.color, email: WORK.email, emailMasked: 'ran...@gmail.com', isActive: false },
    ])
    expect(JSON.stringify(list)).not.toMatch(/secret@|Private/)
    expect(list.multiAccount).toEqual([])
    const tab = host.addTab(PERSONAL.profileId, 'https://multi.localhost/')
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Signed in as alice@multi.test (account 1 of 2)')
    await flush()
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Signed in as bob@multi.test (account 2 of 2)')
    await flush()
    expect((await h.svc.listForPanel()).multiAccount).toEqual([{ profileId: PERSONAL.profileId, profileName: 'Personal', origin: 'https://multi.localhost', accounts: ['ali...@multi.test', 'b...@multi.test'] }])
  })
})
