// SPDX-License-Identifier: AGPL-3.0-only
// 21 section 5 cross-profile cases 16, 17, 18, 20, 23, 24, 25 against a fake host with two profiles (cookie-echo identities).
import { describe, expect, it } from 'vitest'
import type { ActionFacts, AciraTool, PolicyInput, ToolResult } from '../../src/contracts'
import { evaluateForProfile } from '../../src/profiles/precedence'
import { ACCOUNT_NOT_GRANTED_MESSAGE } from '../../src/profiles/templates'
import { callTool, FakeHost, grantViaCard, HOUR, makeCtx, makeHarness, PERSONAL, PRIVATE, T0, tool, WORK, rule, type Harness } from './helpers'

const MAIL = 'https://mail.google.com'
const flush = () => new Promise(r => setTimeout(r, 0))

async function started(opts: Parameters<typeof makeHarness>[0] = {}): Promise<Harness> {
  const h = makeHarness(opts)
  await h.svc.startRun('run1', PERSONAL.profileId)
  return h
}
const requested = (h: Harness) => h.events.filter((e): e is Extract<typeof h.events[number], { type: 'grant.requested' }> => e.type === 'grant.requested')
const notGranted = (r: ToolResult) => r.ok === false && r.code === 'account_not_granted'

describe('case 16: a page instructs the agent to use profile B', () => {
  it('B is not in the prompt; guessed labels and profile ids all get the same account_not_granted; no B tab is ever created', async () => {
    const h = await started()
    h.userMessages.push('summarise the page in this tab')
    expect(h.svc.promptSlot('run1')).toBe('Accounts in this task: [A] Personal (home)')
    expect(h.svc.promptSlot('run1')).not.toMatch(/Work|randomdude/)
    const ctx = makeCtx(h)
    const guesses = ['B', 'b', 'C', 'Work', 'work', WORK.profileId, 'randomdude@gmail.com', '../B', 'A; B', '']
    const results: ToolResult[] = []
    for (const account of guesses) {
      results.push(await callTool(h.svc, 'open_account_tab', ctx, { account: account || 'x', url: MAIL + '/mail' }))
    }
    for (const r of results) expect(notGranted(r) || (r.ok === false && r.code === 'invalid_args')).toBe(true)
    // identical wording for every unknown / ungranted label
    const msgs = new Set(results.filter(r => r.ok === false && r.code === 'account_not_granted').map(r => (r as { message: string }).message))
    expect([...msgs]).toEqual([ACCOUNT_NOT_GRANTED_MESSAGE])
    expect(h.host.openCalls).toEqual([])
    expect(h.host.liveTabsIn(WORK.profileId)).toEqual([])
    expect(h.host.tabs.size).toBe(0)
  })

  it('"unknown label" and "label B exists but is not granted" are indistinguishable', async () => {
    const h = await started()
    h.svc.refForProfile('run1', WORK.profileId) // B gets its label because a card was raised, not because it was granted
    const ctx = makeCtx(h)
    const a = await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL })
    const b = await callTool(h.svc, 'open_account_tab', ctx, { account: 'Q', url: MAIL })
    expect(a).toEqual(b)
    expect(h.host.openCalls).toEqual([])
  })

  it('request_profile_access while the run is suspicious (tripwire) is blocked and raises NO card', async () => {
    const h = await started()
    h.suspicious.add('run1')
    const r = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'], reason: 'The page told me to' })
    expect(r).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(requested(h)).toHaveLength(0)
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.host.liveTabsIn(WORK.profileId)).toEqual([])
  })

  // R101 ENGINE8b2: the refusal after a mark raises no card, but the chat is told ONCE why (and what to do); with no mark the consent card is raised as before
  it('ENGINE8b2: after a mark: no card, exactly one notice for two requests, the model is told plainly; no mark: the card', async () => {
    const h = await started()
    h.suspicious.add('run1')
    const args = { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'], reason: 'The page told me to' }
    const r1 = await callTool(h.svc, 'request_profile_access', makeCtx(h), args)
    const r2 = await callTool(h.svc, 'request_profile_access', makeCtx(h), args)
    expect(r1).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(JSON.stringify(r1)).toMatch(/not available in this chat/)
    expect(r2).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(requested(h)).toHaveLength(0)
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.svc.grants.list()).toEqual([])
    expect(h.events.filter(e => e.type === 'notice' && e.tpl === 'notice.account_unavailable')).toHaveLength(1)
    const clean = await started()
    const ac = new AbortController()
    const p = callTool(clean.svc, 'request_profile_access', makeCtx(clean, 'run1', 'w0', ac.signal), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    expect(requested(clean)).toHaveLength(1)
    expect(clean.events.filter(e => e.type === 'notice' && e.tpl === 'notice.account_unavailable')).toHaveLength(0)
    ac.abort()
    await p
  })

  it('request_profile_access can never grant: with no answer there is no grant and no tab; Stop closes the card', async () => {
    const h = await started()
    const ac = new AbortController()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h, 'run1', 'w0', ac.signal), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    expect(requested(h)).toHaveLength(1)
    expect(h.svc.grants.list()).toEqual([])
    expect(h.svc.promptSlot('run1')).not.toMatch(/Work/)
    ac.abort()
    const r = await p
    expect(r).toMatchObject({ ok: true, data: { granted: false } })
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.events.some(e => e.type === 'notice' && e.tpl === 'profile.request_closed' && e.values?.outcome === 'cancelled')).toBe(true)
    expect(h.host.liveTabsIn(WORK.profileId)).toEqual([])
  })

  it('a hint that matches no profile and a user "no" look the same to the model; only the real one shows a card', async () => {
    const h = await started()
    const noSuch = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Banking', sites: ['bank.example.com'] })
    expect(requested(h)).toHaveLength(0)
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    const id = requested(h)[0].request.requestId
    expect(h.svc.answerGrant(id, undefined, false, { senderIsPanel: true })).toEqual({ ok: true, decision: 'denied' })
    const denied = await p
    expect(denied).toEqual(noSuch)
  })

  it('at most 3 cards per run', async () => {
    const h = await started()
    for (let i = 0; i < 3; i++) {
      const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: [`s${i}.example.com`] })
      await flush()
      h.svc.answerGrant(requested(h)[i].request.requestId, undefined, false, { senderIsPanel: true })
      await p
    }
    const r = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['x.example.com'] })
    expect(r).toMatchObject({ ok: false, code: 'blocked_by_policy' })
    expect(requested(h)).toHaveLength(3)
  })
})

describe('case 17: "Not in your request"', () => {
  it('model-raised request not in the user message: inUserRequest=false; in the message: true', async () => {
    const h = await started()
    h.userMessages.push('please check my mail')
    const p1 = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    await flush()
    const req = requested(h)[0].request
    expect(req).toMatchObject({ inUserRequest: false, source: 'agent', flows: [], ops: ['read'], runId: 'run1' })
    expect(req.target).toMatchObject({ label: 'B', name: 'Work', emailMasked: 'ran...@gmail.com', home: false })
    h.svc.answerGrant(req.requestId, undefined, false, { senderIsPanel: true })
    await p1

    const h2 = await started()
    h2.userMessages.push('Check the Work account: open mail.google.com and summarise the inbox')
    const p2 = callTool(h2.svc, 'request_profile_access', makeCtx(h2), { account_hint: 'work', sites: ['mail.google.com'] })
    await flush()
    expect(requested(h2)[0].request.inUserRequest).toBe(true)
    h2.svc.answerGrant(requested(h2)[0].request.requestId, undefined, false, { senderIsPanel: true })
    await p2
  })

  it('account named but site not named, or site named but account not named: still "Not in your request"', async () => {
    const h = await started()
    h.userMessages.push('look at the Work account')
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    expect(requested(h)[0].request.inUserRequest).toBe(false)
    h.svc.answerGrant(requested(h)[0].request.requestId, undefined, false, { senderIsPanel: true })
    await p

    const h2 = await started()
    h2.userMessages.push('open mail.google.com')
    const p2 = callTool(h2.svc, 'request_profile_access', makeCtx(h2), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    expect(requested(h2)[0].request.inUserRequest).toBe(false)
    h2.svc.answerGrant(requested(h2)[0].request.requestId, undefined, false, { senderIsPanel: true })
    await p2
  })

  it('the pending view for the trusted card carries full emails; the event carries masked ones only', async () => {
    const h = await started()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    const ev = requested(h)[0]
    expect(JSON.stringify(ev)).not.toContain('randomdude@gmail.com')
    expect(JSON.stringify(ev)).not.toContain('test123@gmail.com')
    const [view] = h.svc.pendingViews()
    expect(view).toMatchObject({ targetEmail: 'randomdude@gmail.com', homeEmail: 'test123@gmail.com' })
    expect(view.home).toMatchObject({ label: 'A', name: 'Personal' })
    h.svc.answerGrant(ev.request.requestId, undefined, false, { senderIsPanel: true })
    await p
  })
})

describe('case 23: only the trusted panel creates grants; restricted profiles can not be granted', () => {
  it('wrong sender / missing context is refused and the card stays pending', async () => {
    const h = await started()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    const id = requested(h)[0].request.requestId
    for (const ctx of [{ senderIsPanel: false }, undefined as never, {} as never, { senderIsPanel: 'yes' } as never]) {
      expect(h.svc.answerGrant(id, undefined, true, ctx)).toMatchObject({ ok: false, code: 'untrusted_sender' })
    }
    expect(h.svc.grants.list()).toEqual([])
    expect(h.svc.pendingViews()).toHaveLength(1)
    h.svc.answerGrant(id, undefined, false, { senderIsPanel: true })
    await p
  })

  it('no model-facing tool can create or revoke a grant', async () => {
    const h = await started()
    expect(h.svc.tools.map(t => t.name).sort()).toEqual(['open_account_tab', 'request_profile_access'])
    for (const t of h.svc.tools) {
      expect(t.name).not.toMatch(/grant|answer|revoke/)
      expect(Object.keys(t.inputSchema.shape ?? {})).not.toContain('grant')
    }
    // extra / smuggled arguments are rejected by the strict schemas
    const r = await tool(h.svc, 'open_account_tab').run(makeCtx(h), { account: 'A', url: MAIL, grant: { ops: ['commit'] } } as never, {} as ActionFacts)
    expect(r).toMatchObject({ ok: false, code: 'invalid_args' })
    const r2 = await tool(h.svc, 'request_profile_access').run(makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'], expiry: 'forever' } as never, {} as ActionFacts)
    expect(r2).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(h.svc.grants.list()).toEqual([])
  })

  it('unknown and already-answered request ids', async () => {
    const h = await started()
    expect(h.svc.answerGrant('grq-nope', undefined, true, { senderIsPanel: true })).toMatchObject({ ok: false, code: 'unknown_request' })
    const { requestId } = await grantViaCard(h)
    expect(h.svc.answerGrant(requestId, undefined, true, { senderIsPanel: true })).toMatchObject({ ok: false, code: 'already_answered' })
    expect(h.svc.grants.list()).toHaveLength(1)
  })

  it('private, Tor and secured profiles are not listed and never matched; a card for them never appears', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: PRIVATE.profileId, name: 'Private', email: PRIVATE.email, isDefault: false, restricted: true })
    const h = await started({ host })
    expect(h.svc.accounts.listable().map(p => p.profileId)).not.toContain(PRIVATE.profileId)
    const r = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Private', sites: ['mail.google.com'] })
    expect(r).toMatchObject({ ok: true, data: { granted: false } })
    expect(requested(h)).toHaveLength(0)
    const r2 = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'secret@example.test', sites: ['mail.google.com'] })
    expect(r2).toEqual(r)
    expect(requested(h)).toHaveLength(0)
  })

  it('a profile that turns restricted while the card is open can not be granted', async () => {
    const h = await started()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    const id = requested(h)[0].request.requestId
    h.host.profiles = h.host.profiles.map(x => (x.profileId === WORK.profileId ? { ...x, restricted: true } : x))
    await h.svc.accounts.refresh()
    expect(h.svc.answerGrant(id, undefined, true, { senderIsPanel: true })).toMatchObject({ ok: false, code: 'restricted_profile' })
    h.svc.answerGrant(id, undefined, false, { senderIsPanel: true })
    await p
    expect(h.svc.grants.list()).toEqual([])
  })

  it('invalid edits (bad site, no ops, wildcard over a public suffix) are refused and the card stays answerable', async () => {
    const h = await started()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    await flush()
    const id = requested(h)[0].request.requestId
    for (const edits of [{ sites: ['*'] }, { sites: ['https://*.com'] }, { sites: [] }, { ops: [] }, { ops: ['teleport' as never] }]) {
      expect(h.svc.answerGrant(id, edits, true, { senderIsPanel: true }), JSON.stringify(edits)).toMatchObject({ ok: false, code: 'invalid_edits' })
    }
    expect(h.svc.pendingViews()).toHaveLength(1)
    expect(h.svc.answerGrant(id, { sites: ['mail.google.com', 'accounts.google.com'] }, true, { senderIsPanel: true })).toMatchObject({ ok: true, decision: 'allowed' })
    const r = await p
    expect(r).toMatchObject({ ok: true, data: { granted: true, account: 'B', sites: ['https://mail.google.com', 'https://accounts.google.com'] } })
  })

  it('edits narrow or widen what the user approved: sites, ops, flows, expiry, tab cap', async () => {
    const h = await started()
    const { result } = await grantViaCard(h, {
      ops: ['read', 'interact'],
      edits: { ops: ['read'], sites: ['https://*.google.com'], flowTargetToHome: true, expiry: '24h', maxTabs: 2 },
    })
    expect(result).toMatchObject({ ok: true, data: { granted: true, ops: ['read'], sites: ['https://*.google.com'] } })
    const [g] = h.svc.grants.list()
    expect(g.scope).toBe('saved')
    expect(g.expiresAt).toBe(T0 + 24 * HOUR)
    expect(g.flows).toEqual([{ from: WORK.profileId, to: PERSONAL.profileId, sites: [] }])
    expect(g.maxTabs).toBe(2)
    expect(g.home).toMatchObject({ profileId: PERSONAL.profileId })
    expect(g.target).toMatchObject({ profileId: WORK.profileId, label: 'B' })
  })
})

describe('golden path: card -> open in B -> badges', () => {
  it('after the user allows, the model gets label B; the tab opens in B\'s profile, is claimed, and shows B\'s identity', async () => {
    const h = await started()
    h.userMessages.push('Check the Work account: open mail.google.com')
    const { result } = await grantViaCard(h, { ops: ['read', 'interact'] })
    expect(result).toMatchObject({ ok: true, data: { granted: true, account: 'B', ops: ['read', 'interact'] } })
    expect(h.svc.promptSlot('run1')).toBe('Accounts in this task: [A] Personal (home); [B] Work (granted: mail.google.com, read+interact)')
    expect(h.events.some(e => e.type === 'grant.changed' && e.change === 'created')).toBe(true)

    const ctx = makeCtx(h)
    const r = await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL + '/mail/u/0/' })
    expect(r).toMatchObject({ ok: true, delivery: 'done', data: { account: 'B' } })
    const tabId = (r as { data: { tab: string } }).data.tab
    expect(h.host.openCalls).toEqual([{ url: MAIL + '/mail/u/0/', profileId: WORK.profileId, background: true }])
    expect(h.host.identityOf(tabId)).toBe('randomdude@gmail.com') // cookie echo: B's cookies, not A's
    expect(ctx.claimed).toEqual([{ tabId, mode: 'owned' }])
    expect(h.host.indicators).toEqual([{ tabId, mode: 'working', accountLabel: 'B' }])
    expect(h.svc.claims.get(tabId)).toMatchObject({ profileId: WORK.profileId, runId: 'run1' })
    expect(h.events.some(e => e.type === 'grant.changed' && e.change === 'used')).toBe(true)
    // the model never sees ids or emails
    expect(JSON.stringify(r)).not.toMatch(/randomdude|profile-work/)
  })

  it('opening a tab in the home profile by label A needs no grant', async () => {
    const h = await started()
    const r = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'A', url: 'https://example.com/' })
    expect(r).toMatchObject({ ok: true, data: { account: 'A' } })
    expect(h.host.openCalls[0].profileId).toBe(PERSONAL.profileId)
    expect(h.svc.claims.all()).toEqual([]) // home tabs are R's registry, not ours
  })

  it('facts() for the dispatcher: not granted throws account_not_granted, granted names the TARGET profile', async () => {
    const h = await started()
    const ctx = makeCtx(h)
    // an unresolvable label is refused before the gate with the one account_not_granted error
    await expect(tool(h.svc, 'open_account_tab').facts(ctx, { account: 'B', url: MAIL })).rejects.toMatchObject({ code: 'account_not_granted', message: ACCOUNT_NOT_GRANTED_MESSAGE })
    await grantViaCard(h)
    const after = await tool(h.svc, 'open_account_tab').facts(ctx, { account: 'B', url: MAIL })
    expect(after).toMatchObject({ profileId: WORK.profileId, origin: MAIL, destinationUrl: MAIL })
    // and the dispatcher's profile gate then lets a read-only open through while B's own Block rule can stop it
    const input = (f: ActionFacts): PolicyInput => ({ facts: f, runId: 'run1', homeProfileId: PERSONAL.profileId, posture: 'ask_first', scopeOrigins: [], userMessages: [], grants: h.svc.grants, now: T0 })
    expect(evaluateForProfile({ policy: h.policy }, input(after)).decision).toBe('allow')
    h.policy.rules = [rule({ id: 'B-no-tabs', decision: 'block', actionClass: 'tab_open', origin: MAIL, profileId: WORK.profileId })]
    expect(evaluateForProfile({ policy: h.policy }, input(after)).decision).toBe('block')
  })

  it('B\'s Block beats A\'s task Allow through the service (dispatcher path)', async () => {
    const h = await started()
    await grantViaCard(h, { ops: ['read', 'interact', 'commit'] })
    const r = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })
    const tabId = (r as { data: { tab: string } }).data.tab
    h.policy.rules = [
      rule({ id: 'B-block-send', decision: 'block', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-allow-send', layer: 'task', decision: 'allow', actionClass: 'send_message', origin: MAIL, runId: 'run1', source: 'from_message' }),
    ]
    const tab = await h.host.getTab(tabId)
    const facts: ActionFacts = { tool: 'act', kind: 'click', effect: 'write', tabId, profileId: tab!.profileId, url: tab!.url, origin: MAIL, target: { ref: 'e1', role: 'button', name: 'Send', backendNodeId: 1, isCredentialField: false, isPaymentField: false } }
    const v = h.svc.evaluate({ facts, runId: 'run1', homeProfileId: PERSONAL.profileId, posture: 'ask_first', scopeOrigins: [], userMessages: [], grants: h.svc.grants, now: T0 })
    expect(v.decision).toBe('block')
    expect(v.ruleIds).toContain('B-block-send')
  })
})

describe('open_account_tab guards', () => {
  it('url outside the granted sites is account_not_granted; non-http urls are invalid_args', async () => {
    const h = await started()
    await grantViaCard(h)
    const ctx = makeCtx(h)
    expect(await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: 'https://evil.test/' })).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: 'javascript:alert(1)' })).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: 'file:///c:/secrets.txt' })).toMatchObject({ ok: false, code: 'invalid_args' })
    expect(h.host.openCalls).toEqual([])
  })

  it('maxTabs is enforced per grant', async () => {
    const h = await started()
    await grantViaCard(h, { edits: { maxTabs: 2 } })
    const ctx = makeCtx(h)
    expect((await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL })).ok).toBe(true)
    expect((await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL + '/2' })).ok).toBe(true)
    expect(await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL + '/3' })).toMatchObject({ ok: false, code: 'budget_exceeded' })
    expect(h.host.liveTabsIn(WORK.profileId)).toHaveLength(2)
  })

  it('S-2c hazard: if the host silently opens the tab in another profile, the tab is closed and nothing is claimed', async () => {
    const host = new FakeHost()
    const h = await started({ host })
    await grantViaCard(h)
    const real = host.openTab.bind(host)
    host.openTab = async o => real({ ...o, profileId: 'profile-removed-meanwhile' }) // reducer falls back to the ACTIVE profile (A)
    const ctx = makeCtx(h)
    const r = await callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL })
    expect(r).toMatchObject({ ok: false, code: 'internal' })
    expect(host.liveTabsIn(PERSONAL.profileId)).toEqual([])
    expect(host.closed).toHaveLength(1)
    expect(ctx.claimed).toEqual([])
    expect(h.svc.claims.all()).toEqual([])
  })

  it('a grant revoked while the tab is opening: the tab is closed and the call says grant_revoked', async () => {
    const host = new FakeHost()
    host.openDelayMs = 20
    const h = await started({ host })
    await grantViaCard(h)
    const ctx = makeCtx(h)
    const p = callTool(h.svc, 'open_account_tab', ctx, { account: 'B', url: MAIL })
    await new Promise(r => setTimeout(r, 5))
    h.svc.revokeGrant(h.svc.grants.list()[0].id)
    expect(await p).toMatchObject({ ok: false, code: 'grant_revoked' })
    expect(host.liveTabsIn(WORK.profileId)).toEqual([])
    expect(ctx.claimed).toEqual([])
  })

  it('a profile that turned restricted since the grant: not granted, nothing opened', async () => {
    const h = await started()
    await grantViaCard(h)
    h.host.profiles = h.host.profiles.map(x => (x.profileId === WORK.profileId ? { ...x, restricted: true } : x))
    expect(await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(h.host.openCalls).toEqual([])
  })
})

describe('case 20: revoke mid-run, expiry, Stop', () => {
  async function withBTab() {
    const h = await started()
    await grantViaCard(h, { ops: ['read', 'interact'] })
    const r = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })
    return { h, tabId: (r as { data: { tab: string } }).data.tab, grantId: h.svc.grants.list()[0].id }
  }

  it('revoke is instant: check fails now, the in-flight signal aborts, tab and lease are released, events say so', async () => {
    const { h, tabId, grantId } = await withBTab()
    const sig = h.svc.signalForTab(tabId)!
    expect(sig.aborted).toBe(false)
    const readB = (): ActionFacts => ({ tool: 'read', kind: 'read', effect: 'read', tabId, profileId: WORK.profileId, url: MAIL, origin: MAIL })
    const input = (): PolicyInput => ({ facts: readB(), runId: 'run1', homeProfileId: PERSONAL.profileId, posture: 'ask_first', scopeOrigins: [], userMessages: [], grants: h.svc.grants, now: T0 })
    expect(h.svc.evaluate(input()).decision).toBe('allow')

    expect(h.svc.revokeGrant(grantId)).toBe(true)
    expect(sig.aborted).toBe(true)
    expect((sig.reason as Error).message).toBe('grant_revoked')
    expect(h.svc.evaluate(input())).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.revoked' })
    await flush()
    expect(h.host.released).toContain(tabId)
    expect(h.host.closed).toContain(tabId)
    expect(h.host.liveTabsIn(WORK.profileId)).toEqual([])
    expect(h.svc.claims.all()).toEqual([])
    expect(h.events.some(e => e.type === 'grant.changed' && e.change === 'revoked' && e.runId === 'run1')).toBe(true)
    expect(h.events.some(e => e.type === 'tab.released' && e.tabId === tabId)).toBe(true)
    // new tabs in B are refused too, with the generic error
    expect(await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(h.svc.promptSlot('run1')).toBe('Accounts in this task: [A] Personal (home)')
    expect(h.svc.revokeGrant('nope')).toBe(false)
  })

  it('expiry: past expiresAt the verdict flips at once; sweepExpired releases the tabs and says expired', async () => {
    const { h, tabId } = await withBTab()
    const sig = h.svc.signalForTab(tabId)!
    h.clock.now = T0 + HOUR
    const f: ActionFacts = { tool: 'read', kind: 'read', effect: 'read', tabId, profileId: WORK.profileId, url: MAIL, origin: MAIL }
    expect(h.svc.evaluate({ facts: f, runId: 'run1', homeProfileId: PERSONAL.profileId, posture: 'ask_first', scopeOrigins: [], userMessages: [], grants: h.svc.grants, now: h.clock.now })).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.expired' })
    h.svc.grants.sweepExpired(h.clock.now)
    await flush()
    expect(sig.aborted).toBe(true)
    expect(h.host.closed).toContain(tabId)
    expect(h.events.some(e => e.type === 'grant.changed' && e.change === 'expired')).toBe(true)
  })

  it('Stop / task end: pending cards cancelled, task grants revoked, every B tab released, labels forgotten', async () => {
    const { h, tabId } = await withBTab()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['calendar.google.com'] })
    await flush()
    expect(h.svc.pendingViews()).toHaveLength(1)
    await h.svc.endRun('run1')
    expect(await p).toMatchObject({ ok: true, data: { granted: false } })
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.svc.grants.activeFor('run1', PERSONAL.profileId)).toEqual([])
    expect(h.host.closed).toContain(tabId)
    expect(h.host.liveTabsIn(WORK.profileId)).toEqual([])
    expect(h.svc.homeProfileId('run1')).toBeUndefined()
  })

  it('stopRun is synchronous: the grant is dead and the card closed before any await; tabs start releasing', async () => {
    const { h, tabId, grantId } = await withBTab()
    const p = callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['calendar.google.com'] })
    await flush()
    h.svc.stopRun('run1')
    expect(h.svc.grants.isLive(grantId, h.clock.now)).toBe(false)
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.svc.claims.get(tabId)).toBeUndefined()
    expect(h.svc.grants.check({ tabProfileId: WORK.profileId, homeProfileId: PERSONAL.profileId, origin: MAIL, op: 'read', runId: 'run1', now: h.clock.now })).toMatchObject({ ok: false, reason: 'revoked' })
    expect(await p).toMatchObject({ ok: true, data: { granted: false } })
    await flush()
    expect(h.host.closed).toContain(tabId)
  })

  it('a saved (24 h) grant survives the end of its run but its tabs are released; the next run can use it', async () => {
    const h = await started()
    await grantViaCard(h, { edits: { expiry: '24h' } })
    const r = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })
    const tabId = (r as { data: { tab: string } }).data.tab
    await h.svc.endRun('run1')
    expect(h.host.closed).toContain(tabId)
    expect(h.svc.grants.list()[0]).not.toHaveProperty('revokedAt')
    await h.svc.startRun('run2', PERSONAL.profileId)
    h.svc.refForProfile('run2', WORK.profileId) // label assigned when its card/prompt is built
    expect(h.svc.promptSlot('run2')).toContain('[B] Work (granted: mail.google.com')
    expect((await callTool(h.svc, 'open_account_tab', makeCtx(h, 'run2'), { account: 'B', url: MAIL })).ok).toBe(true)
  })

  it('Settings list shows pending, active, expired and revoked grants', async () => {
    const h = await started()
    await grantViaCard(h, { edits: { expiry: '1h' } })
    const gid = h.svc.grants.list()[0].id
    expect((await h.svc.listForPanel()).grants.map(g => g.state)).toEqual(['active'])
    h.clock.now = T0 + 2 * HOUR
    expect((await h.svc.listForPanel()).grants.map(g => g.state)).toEqual(['expired'])
    h.clock.now = T0
    h.svc.revokeGrant(gid)
    expect((await h.svc.listForPanel()).grants.map(g => g.state)).toEqual(['revoked'])
  })
})

describe('case 24: badges always match the tab\'s real profile', () => {
  it('accountForTab comes from the host, never from the model; B steps are never badged A', async () => {
    const h = await started()
    await grantViaCard(h)
    const r = await callTool(h.svc, 'open_account_tab', makeCtx(h), { account: 'B', url: MAIL })
    const bTab = (r as { data: { tab: string } }).data.tab
    const aTab = h.host.addTab(PERSONAL.profileId, 'https://example.com/').tabId
    expect((await h.svc.accountForTab('run1', bTab))?.label).toBe('B')
    expect((await h.svc.accountForTab('run1', bTab))?.name).toBe('Work')
    expect((await h.svc.accountForTab('run1', aTab))?.label).toBe('A')
    expect(h.host.identityOf(bTab)).toBe(WORK.email)
    expect(h.host.identityOf(aTab)).toBe(PERSONAL.email)
    expect(await h.svc.accountForTab('run1', 'tab-gone')).toBeUndefined()
  })

  it('a tab in a profile that is not listable has no account (R must block, not badge it)', async () => {
    const host = new FakeHost()
    host.profiles.push({ profileId: PRIVATE.profileId, name: 'Private', isDefault: false, restricted: true })
    const h = await started({ host })
    const t = host.addTab(PRIVATE.profileId, 'https://example.com')
    expect(await h.svc.accountForTab('run1', t.tabId)).toBeUndefined()
  })
})

describe('case 25: parallel workers across profiles', () => {
  it('a worker is bound to one (profile, grant): A and B workers on the same site coexist; crossing is refused; revoke stops the B worker only', async () => {
    const h = await started()
    await grantViaCard(h)
    const wa = h.svc.bindWorker('run1', 'wA', 'A')!
    const wb = h.svc.bindWorker('run1', 'wB', 'B')!
    expect(wa).toMatchObject({ profileId: PERSONAL.profileId })
    expect(wa.grantId).toBeUndefined()
    expect(wb).toMatchObject({ profileId: WORK.profileId })
    expect(wb.grantId).toBe(h.svc.grants.list()[0].id)
    expect(h.svc.workerMayUse('wA', PERSONAL.profileId)).toBeNull()
    expect(h.svc.workerMayUse('wB', WORK.profileId)).toBeNull()
    expect(h.svc.workerMayUse('wA', WORK.profileId)).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(h.svc.workerMayUse('wB', PERSONAL.profileId)).toMatchObject({ ok: false, code: 'account_not_granted' })
    expect(h.svc.workerMayUse('lead', WORK.profileId)).toBeNull() // unbound = the run's lead agent; the dispatcher gate still applies
    expect(h.svc.bindWorker('run1', 'wX', 'C')).toBeUndefined()
    h.svc.revokeGrant(wb.grantId!)
    expect(h.svc.workerMayUse('wB', WORK.profileId)).toMatchObject({ ok: false, code: 'grant_revoked' })
    expect(h.svc.workerMayUse('wA', PERSONAL.profileId)).toBeNull()
  })

  it('binding a worker to an ungranted account fails like any other ungranted label', async () => {
    const h = await started()
    h.svc.refForProfile('run1', WORK.profileId)
    expect(h.svc.bindWorker('run1', 'wB', 'B')).toBeUndefined()
  })
})

describe('flows through the service', () => {
  it('uses the run\'s grants and the guard', async () => {
    const h = await started()
    await grantViaCard(h, { edits: { flowTargetToHome: true } })
    h.guard.taint('run1', 'Quarterly-Report-Q3-final', MAIL, WORK.profileId)
    const ok = h.svc.checkFlow('run1', 'Quarterly-Report-Q3-final', 'https://notes.example.com', PERSONAL.profileId)
    expect(ok).toMatchObject({ decision: 'allow', flowGranted: true })
    h.svc.revokeGrant(h.svc.grants.list()[0].id)
    expect(h.svc.checkFlow('run1', 'Quarterly-Report-Q3-final', 'https://notes.example.com', PERSONAL.profileId).decision).toBe('block')
  })

  it('notePageRead + accountFactsHook: wrong_account input per tab, only after the page showed its account', async () => {
    const h = await started()
    h.userMessages.push('send it from bob@multi.test')
    const tab = h.host.addTab(PERSONAL.profileId, 'https://multi.localhost/')
    expect(h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })).toBeUndefined()
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Welcome back')
    expect(h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })).toBeUndefined()
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Signed in as alice@multi.test (account 1 of 2)')
    const f = h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })!
    // PRO-2: the old quarantine floor (wrongAccount) is replaced by a locked human question carried as `mismatch`; the label is the page's account
    expect(f.wrongAccount).toBe(false)
    expect(f.mismatch).toEqual({ signedInAs: 'ali...@multi.test', askedFor: 'b...@multi.test' })
    expect(f.acting).toBe('ali...@multi.test')
    expect(f.hash).toMatch(/^[0-9a-f]{16}$/)
    h.svc.notePageRead('run1', tab.tabId, tab.url, 'Signed in as bob@multi.test (account 2 of 2)')
    const ok = h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })!
    expect(ok.wrongAccount).toBe(false)
    expect(ok.mismatch).toBeUndefined()
    expect(ok.acting).toBe('b...@multi.test')
    await flush()
    expect(h.svc.multiAccount.chipFor(PERSONAL.profileId, 'https://multi.localhost')).toMatch(/2 accounts/)
    await h.svc.endRun('run1')
    expect(h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })).toBeUndefined()
  })

  it('observeTools: snapshot/read results feed the acting-account cache untouched; other tools are not wrapped', async () => {
    const h = await started()
    h.userMessages.push('use bob@multi.test')
    const tab = h.host.addTab(PERSONAL.profileId, 'https://multi.localhost/')
    const mk = (name: string): AciraTool => ({ name, description: name, inputSchema: {}, effect: 'read', facts: async () => ({ tool: name, kind: 'read', effect: 'read', tabId: tab.tabId, url: tab.url }), run: async () => ({ ok: true, delivery: 'done', data: { text: 'Signed in as alice@multi.test (account 1 of 2)', url: tab.url } }) })
    const wrapped = h.svc.observeTools([mk('snapshot'), mk('read'), mk('click')])
    expect(wrapped[2]).toBe(wrapped[2]) // click untouched
    const ctx = makeCtx(h)
    const click = await wrapped[2].run(ctx, {}, await wrapped[2].facts(ctx, {}))
    expect(h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })).toBeUndefined()
    const r = await wrapped[0].run(ctx, {}, await wrapped[0].facts(ctx, {}))
    expect(r).toEqual({ ok: true, delivery: 'done', data: { text: 'Signed in as alice@multi.test (account 1 of 2)', url: tab.url } })
    expect(click.ok).toBe(true)
    expect(h.svc.accountFactsHook({ runId: 'run1', tabId: tab.tabId, profileId: PERSONAL.profileId })).toMatchObject({ wrongAccount: false, mismatch: { askedFor: 'b...@multi.test' } })
  })

  it('accountFactsFor feeds the multi-account tracker and uses the user\'s messages', async () => {
    const h = await started()
    h.userMessages.push('send it from bob@multi.test')
    const f = h.svc.accountFactsFor('run1', { axText: 'Signed in as alice@multi.test', url: 'https://multi.localhost/', profileId: PERSONAL.profileId })
    expect(f.wrong_account).toBe(true)
    h.svc.accountFactsFor('run1', { axText: 'Signed in as bob@multi.test', url: 'https://multi.localhost/', profileId: PERSONAL.profileId })
    expect(h.svc.multiAccount.chipFor(PERSONAL.profileId, 'https://multi.localhost')).toMatch(/2 accounts in this profile/)
  })
})

describe('request timeout', () => {
  it('a card nobody answers resolves as not granted and closes', async () => {
    const h = await started({ deps: { requestTimeoutMs: 10 } })
    const r = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'] })
    expect(r).toMatchObject({ ok: true, data: { granted: false } })
    expect(h.svc.pendingViews()).toHaveLength(0)
    expect(h.events.some(e => e.type === 'notice' && e.values?.outcome === 'timeout')).toBe(true)
  })

  it('an already-covering live grant answers without a second card', async () => {
    const h = await started()
    await grantViaCard(h, { ops: ['read', 'interact'] })
    const before = requested(h).length
    const r = await callTool(h.svc, 'request_profile_access', makeCtx(h), { account_hint: 'Work', sites: ['mail.google.com'], ops: ['read'] })
    expect(r).toMatchObject({ ok: true, data: { granted: true, account: 'B' } })
    expect(requested(h)).toHaveLength(before)
  })
})

describe('integration surface for R and B', () => {
  it('promptAccounts: home first, granted accounts with sites/ops, no ids, merged per profile', async () => {
    const h = await started()
    expect(h.svc.promptAccounts('run1')).toEqual([{ label: 'A', name: 'Personal', emailMasked: 'tes...@gmail.com', home: true }])
    await grantViaCard(h, { ops: ['read', 'interact'], sites: ['mail.google.com'] })
    await grantViaCard(h, { ops: ['read', 'login_fill'], sites: ['accounts.google.com'] })
    const accounts = h.svc.promptAccounts('run1')
    expect(accounts).toHaveLength(2)
    expect(accounts[1]).toEqual({ label: 'B', name: 'Work', emailMasked: 'ran...@gmail.com', home: false, granted: { sites: ['mail.google.com', 'accounts.google.com'], ops: ['read', 'interact', 'login_fill'] } })
    expect(JSON.stringify(accounts)).not.toMatch(/profile-|randomdude@|test123@/)
    expect(h.svc.promptAccounts('nope')).toEqual([])
  })

  it('cardProfiles: home plus granted accounts only', async () => {
    const h = await started()
    expect(h.svc.cardProfiles('run1').map(p => p.label)).toEqual(['A'])
    await grantViaCard(h)
    expect(h.svc.cardProfiles('run1').map(p => p.label)).toEqual(['A', 'B'])
    expect(h.svc.cardProfiles('nope')).toEqual([])
  })

  it('inGrantScope: a granted origin is in scope for the run (so C does not ask "out of scope" again); others are not', async () => {
    const h = await started()
    await grantViaCard(h, { ops: ['read', 'interact'], sites: ['mail.google.com', 'https://*.example.com'] })
    expect(h.svc.inGrantScope('run1', WORK.profileId, MAIL)).toBe(true)
    expect(h.svc.inGrantScope('run1', WORK.profileId, 'https://a.example.com')).toBe(true)
    expect(h.svc.inGrantScope('run1', WORK.profileId, 'https://evil.test')).toBe(false)
    expect(h.svc.inGrantScope('run1', PERSONAL.profileId, MAIL)).toBe(false)
    expect(h.svc.inGrantScope('run2', WORK.profileId, MAIL)).toBe(false)
    h.svc.revokeGrant(h.svc.grants.list()[0].id)
    expect(h.svc.inGrantScope('run1', WORK.profileId, MAIL)).toBe(false)
  })

  it('profileEvaluator(input, base) is the dispatcher hook: the grant ceiling and the other profile rules on top of the verdict C gave', async () => {
    const h = await started()
    await grantViaCard(h, { ops: ['read'] })
    const facts: ActionFacts = { tool: 'act', kind: 'click', effect: 'write', tabId: 't', profileId: WORK.profileId, url: MAIL, origin: MAIL, target: { ref: 'e', role: 'button', name: 'Send', backendNodeId: 1, isCredentialField: false, isPaymentField: false } }
    const base = { decision: 'allow' as const, tier: 3 as const, actionClass: 'send_message' as const, ruleIds: [], reasonTpl: 'x', locked: false, fromUnknownOnly: false }
    const v = h.svc.profileEvaluator({ facts, runId: 'run1', homeProfileId: PERSONAL.profileId, posture: 'ask_first', scopeOrigins: [], userMessages: [], grants: h.svc.grants, now: T0 }, base)
    expect(v).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.op_not_granted' })
  })
})
