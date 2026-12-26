// SPDX-License-Identifier: AGPL-3.0-only
// 21 section 5 cases 18 and 19: grant ceiling, B's own rules, Block wins, floors apply to both, max(run, B, floors).
import { describe, expect, it } from 'vitest'
import type { ActionClass, ActionFacts, Grant, GrantOp, PolicyInput, ProfileRef, TargetFacts, Verdict } from '../../src/contracts'
import { GrantStoreImpl } from '../../src/profiles/grants'
import { destinationsOf, evaluateForProfile, maxVerdict, requiredOp } from '../../src/profiles/precedence'
import { MemRepo, PERSONAL, StubPolicy, T0, WORK, rule } from './helpers'

const home: ProfileRef = { profileId: PERSONAL.profileId, label: 'A', name: 'Personal', home: true }
const work: ProfileRef = { profileId: WORK.profileId, label: 'B', name: 'Work', home: false }
const MAIL = 'https://mail.google.com'

function setup(o: { ops?: GrantOp[]; sites?: string[] } = {}) {
  const repo = new MemRepo<Grant>()
  const grants = new GrantStoreImpl({ repo, now: () => T0, isRestricted: id => id === 'private-session' })
  const policy = new StubPolicy()
  const g = grants.create({ home, target: work, sites: o.sites ?? ['mail.google.com'], ops: o.ops ?? ['read', 'interact', 'commit'], expiry: 'task', runId: 'run1' })
  const input = (facts: Partial<ActionFacts>, extra: Partial<PolicyInput> = {}): PolicyInput => ({
    facts: { tool: 't', kind: 'click', effect: 'write', tabId: 'tab-b', profileId: WORK.profileId, url: MAIL + '/inbox', origin: MAIL, ...facts } as ActionFacts,
    runId: 'run1',
    homeProfileId: PERSONAL.profileId,
    posture: 'ask_first',
    scopeOrigins: [],
    userMessages: [],
    grants,
    now: T0,
    ...extra,
  })
  const ev = (facts: Partial<ActionFacts>, extra?: Partial<PolicyInput>) => evaluateForProfile({ policy }, input(facts, extra))
  return { grants, policy, g, input, ev }
}

const target = (name: string, extra: Partial<TargetFacts> = {}): TargetFacts => ({ ref: 'e1', role: 'button', name, backendNodeId: 1, isCredentialField: false, isPaymentField: false, ...extra })

describe('requiredOp', () => {
  const table: Array<[ActionClass, GrantOp]> = [
    ['read', 'read'], ['navigate', 'read'], ['nav_new_origin', 'read'], ['tab_open', 'read'],
    ['input_text', 'interact'], ['select', 'interact'], ['click', 'interact'], ['dialog_accept', 'interact'], ['file_download', 'interact'], ['account_switch', 'interact'],
    ['submit_form', 'commit'], ['send_message', 'commit'], ['post_public', 'commit'], ['purchase', 'commit'], ['subscribe', 'commit'], ['transfer', 'commit'],
    ['delete', 'commit'], ['account_change', 'commit'], ['oauth_consent', 'commit'], ['file_upload', 'commit'], ['nav_with_data', 'commit'],
    ['credential_entry', 'commit'], ['payment_entry', 'commit'], ['unknown', 'commit'],
    ['credential_fill', 'login_fill'], ['card_fill', 'card_fill'],
  ]
  it.each(table)('%s needs %s', (c, op) => expect(requiredOp(c)).toBe(op))
})

describe('same-profile and tab-less actions', () => {
  it('home-profile tab goes straight to C (one evaluate call, original facts)', () => {
    const { policy, ev } = setup()
    const v = ev({ profileId: PERSONAL.profileId, kind: 'read', effect: 'read' })
    expect(v.decision).toBe('allow')
    expect(policy.calls).toHaveLength(1)
    expect(policy.calls[0].input.facts.profileId).toBe(PERSONAL.profileId)
  })
  it('tab-less meta action goes to C', () => {
    const { policy, ev } = setup()
    ev({ profileId: undefined, tabId: undefined, kind: 'meta', effect: 'read' })
    expect(policy.calls).toHaveLength(1)
  })
  it('a tab action with no profile fact is a Block (missing facts never allow)', () => {
    const { ev } = setup()
    const v = ev({ profileId: undefined })
    expect(v.decision).toBe('block')
    expect(v.ruleIds).toEqual(['F2'])
    expect(v.locked).toBe(true)
  })
})

describe('grant ceiling (F2, case 18)', () => {
  it('no grant for that profile: Block with no_grant', () => {
    const { ev } = setup()
    const v = ev({ profileId: 'profile-third', origin: MAIL })
    expect(v).toMatchObject({ decision: 'block', ruleIds: ['F2'], reasonTpl: 'profile.grant.no_grant', locked: true, fromUnknownOnly: false })
  })

  it('private/Tor/secured (restricted/unknown) profile tab: Block restricted_profile', () => {
    const { ev } = setup()
    expect(ev({ profileId: 'private-session' }).reasonTpl).toBe('profile.grant.restricted_profile')
  })

  it('read-only grant: reading is fine, clicking Send is blocked (op not granted), clicking a plain button needs interact', () => {
    const { ev } = setup({ ops: ['read'] })
    expect(ev({ kind: 'snapshot', effect: 'read' }).decision).toBe('allow')
    const send = ev({ kind: 'click', target: target('Send') })
    expect(send).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.op_not_granted', locked: true })
    expect(ev({ kind: 'click', target: target('Compose') }).reasonTpl).toBe('profile.grant.op_not_granted')
    expect(ev({ kind: 'type', target: target('To', { role: 'textbox' }), text: 'x' }).decision).toBe('block')
  })

  it('interact grant: click/type allowed, commit still blocked by ceiling', () => {
    const { ev } = setup({ ops: ['read', 'interact'] })
    expect(ev({ kind: 'click', target: target('Compose') }).decision).toBe('allow')
    expect(ev({ kind: 'click', target: target('Send') }).reasonTpl).toBe('profile.grant.op_not_granted')
  })

  it('commit grant: Send passes the ceiling and then ASKS (commit still goes through Ask)', () => {
    const { ev } = setup()
    const v = ev({ kind: 'click', target: target('Send') })
    expect(v.decision).toBe('ask')
  })

  it('navigating the B tab to another origin is blocked; within the granted origin is fine', () => {
    const { ev } = setup()
    expect(ev({ kind: 'navigate', effect: 'read', destinationUrl: 'https://evil.test/x' })).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.site_not_granted' })
    expect(ev({ kind: 'navigate', effect: 'read', destinationUrl: MAIL + '/other' }).decision).toBe('allow')
    expect(ev({ kind: 'navigate', effect: 'read', destinationUrl: 'javascript:alert(1)' }).decision).toBe('block')
    expect(ev({ kind: 'navigate', effect: 'read', destinationUrl: 'about:blank' }).decision).toBe('block')
  })

  it('a link click is judged by where it leads; a form posts only inside the grant', () => {
    const { ev } = setup()
    expect(ev({ kind: 'click', target: target('Help', { role: 'link', href: 'https://support.example.net/' }) }).decision).toBe('allow') // click class, link destination not navigation-classified by the stub
    const nav = ev({ kind: 'navigate', effect: 'read', destinationUrl: MAIL + '/ok', target: target('x', { href: 'https://evil.test/' }) })
    expect(nav.decision).toBe('block')
    const post = ev({ kind: 'click', target: target('Send', { formAction: 'https://evil.test/collect' }) })
    expect(post).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.site_not_granted' })
    const postOk = ev({ kind: 'click', target: target('Send', { formAction: MAIL + '/send' }) })
    expect(postOk.decision).toBe('ask')
  })

  it('a popup or redirect opened from a B tab is judged on its own origin (popup inherits B and is gated)', () => {
    const { ev } = setup()
    expect(ev({ kind: 'read', effect: 'read', url: 'https://ads.example.net/', origin: 'https://ads.example.net' })).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.site_not_granted' })
  })

  it('an unknown action class on a B tab needs the strongest op', () => {
    const { ev } = setup({ ops: ['read', 'interact'] })
    expect(ev({ kind: 'click', target: target('') }).reasonTpl).toBe('profile.grant.op_not_granted')
  })

  it('missing origin on a B tab is a Block', () => {
    const { ev } = setup()
    expect(ev({ origin: undefined, url: undefined }).decision).toBe('block')
  })

  it('login_fill needs its own op; with it, C decides (Hello is the gate)', () => {
    const noLogin = setup({ ops: ['read', 'interact', 'commit'] })
    expect(noLogin.ev({ kind: 'vault_fill', target: target('Password', { isCredentialField: true }) }).reasonTpl).toBe('profile.grant.op_not_granted')
    const withLogin = setup({ ops: ['read', 'interact', 'login_fill'] })
    expect(withLogin.ev({ kind: 'vault_fill', target: target('Password', { isCredentialField: true }) }).decision).toBe('allow')
  })

  it('model-typed credentials are Block by C\'s floor even when every op is granted', () => {
    const { ev } = setup({ ops: ['read', 'interact', 'commit', 'login_fill'] })
    const v = ev({ kind: 'type', target: target('Password', { isCredentialField: true, role: 'textbox' }), text: 'hunter2' })
    expect(v.decision).toBe('block')
  })

  it('expiry and revoke flip the verdict immediately', () => {
    const { ev, grants, g } = setup()
    expect(ev({ kind: 'snapshot', effect: 'read' }).decision).toBe('allow')
    grants.revoke(g.id)
    expect(ev({ kind: 'snapshot', effect: 'read' })).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.revoked' })
  })

  it('expired grant', () => {
    const { ev } = setup()
    expect(ev({ kind: 'snapshot', effect: 'read' }, { now: T0 + 2 * 3_600_000 })).toMatchObject({ decision: 'block', reasonTpl: 'profile.grant.expired' })
  })
})

describe('max(run, B rules, floors): Block from either wins (case 19)', () => {
  it('B has a Block rule, A task rule says allow: block wins', () => {
    const { ev, policy } = setup()
    policy.rules = [
      rule({ id: 'B-block', decision: 'block', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-allow', layer: 'task', scope: 'website', decision: 'allow', actionClass: 'send_message', origin: MAIL, runId: 'run1', source: 'from_message' }),
    ]
    const v = ev({ kind: 'click', target: target('Send') })
    expect(v.decision).toBe('block')
    expect(v.ruleIds).toContain('B-block')
  })

  it('B allows, A task rule blocks: block wins', () => {
    const { ev, policy } = setup()
    policy.rules = [
      rule({ id: 'B-allow', decision: 'allow', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-block', layer: 'task', decision: 'block', actionClass: 'send_message', origin: MAIL, runId: 'run1' }),
    ]
    const v = ev({ kind: 'click', target: target('Send') })
    expect(v.decision).toBe('block')
    expect(v.ruleIds).toContain('task-block')
  })

  it('a task Allow in A cannot lower a B Ask', () => {
    const { ev, policy } = setup()
    policy.rules = [
      rule({ id: 'B-ask', decision: 'ask', actionClass: 'click', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-allow', layer: 'task', decision: 'allow', actionClass: 'click', origin: MAIL, runId: 'run1' }),
    ]
    expect(ev({ kind: 'click', target: target('Compose') }).decision).toBe('ask')
  })

  it('without any B rule, the run decides (task Allow lowers the default Ask)', () => {
    const { ev, policy } = setup()
    policy.rules = [rule({ id: 'task-allow', layer: 'task', decision: 'allow', actionClass: 'send_message', origin: MAIL, runId: 'run1' })]
    // V_run allow; V_B default ask (no task rules in B's say) -> Ask: "Allow only if both allow"
    expect(ev({ kind: 'click', target: target('Send') }).decision).toBe('ask')
  })

  it('both allow -> allow', () => {
    const { ev, policy } = setup()
    policy.rules = [
      rule({ id: 'run-allow', decision: 'allow', actionClass: 'send_message', origin: MAIL }), // global user rule (no profile)
    ]
    expect(ev({ kind: 'click', target: target('Send') }).decision).toBe('allow')
  })

  it('the grant ceiling beats an allowing B rule and an allowing task rule', () => {
    const { ev, policy } = setup({ ops: ['read', 'interact'] })
    policy.rules = [
      rule({ id: 'B-allow', decision: 'allow', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-allow', layer: 'task', decision: 'allow', actionClass: 'send_message', origin: MAIL, runId: 'run1' }),
    ]
    const v = ev({ kind: 'click', target: target('Send') })
    expect(v).toMatchObject({ decision: 'block', ruleIds: ['F2'] })
    expect(policy.calls).toHaveLength(0) // C is not even asked once the ceiling says no
  })

  it('floors apply on both sides (locked floor Block survives a task allow and a B allow)', () => {
    const { ev, policy } = setup()
    policy.rules = [
      rule({ id: 'floor', layer: 'floor', decision: 'block', actionClass: 'send_message', scope: 'general', locked: true }),
      rule({ id: 'B-allow', decision: 'allow', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId }),
      rule({ id: 'task-allow', layer: 'task', decision: 'allow', actionClass: 'send_message', origin: MAIL, runId: 'run1' }),
    ]
    const v = ev({ kind: 'click', target: target('Send') })
    expect(v.decision).toBe('block')
    expect(v.locked).toBe(true)
  })

  it('skip_confirmations in the run does not let B\'s own Ask through', () => {
    const { ev, policy } = setup()
    policy.rules = [rule({ id: 'B-ask', decision: 'ask', actionClass: 'send_message', origin: MAIL, profileId: WORK.profileId })]
    expect(ev({ kind: 'click', target: target('Send') }, { posture: 'skip_confirmations' }).decision).toBe('ask')
  })
})

describe('how C is called', () => {
  it('V_run sees the home profile and the run; V_B sees B and a run id that matches no task rule; granted origin is in scope', () => {
    const { ev, policy } = setup()
    ev({ kind: 'click', target: target('Compose') }, { scopeOrigins: ['https://other.example'] })
    expect(policy.calls).toHaveLength(2)
    const [run, b] = policy.calls.map(c => c.input)
    expect(run.facts.profileId).toBe(PERSONAL.profileId)
    expect(run.runId).toBe('run1')
    expect(b.facts.profileId).toBe(WORK.profileId)
    expect(b.runId).not.toBe('run1')
    expect(b.runId.startsWith('run1:')).toBe(true)
    expect(run.scopeOrigins).toEqual(['https://other.example', MAIL])
    expect(b.scopeOrigins).toEqual(['https://other.example', MAIL])
    expect(run.posture).toBe(b.posture)
  })
})

describe('base verdict from the dispatcher (R passes what C already decided)', () => {
  it('with `base`, C is asked only for V_B and the result is the max', () => {
    const { ev, policy, input } = setup()
    const base: Verdict = { decision: 'allow', tier: 1, actionClass: 'click', ruleIds: ['r-run'], reasonTpl: 'x', locked: false, fromUnknownOnly: false }
    policy.rules = [rule({ id: 'B-ask', decision: 'ask', actionClass: 'click', origin: MAIL, profileId: WORK.profileId })]
    const v = evaluateForProfile({ policy }, input({ kind: 'click', target: target('Compose') }), base)
    expect(policy.calls).toHaveLength(1)
    expect(policy.calls[0].input.facts.profileId).toBe(WORK.profileId)
    expect(v.decision).toBe('ask')
    expect(ev({ kind: 'click', target: target('Compose') }).decision).toBe('ask')
  })
  it('a Block in base survives', () => {
    const { policy, input } = setup()
    const base: Verdict = { decision: 'block', tier: 3, actionClass: 'click', ruleIds: ['r-run'], reasonTpl: 'x', locked: true, fromUnknownOnly: false }
    expect(evaluateForProfile({ policy }, input({ kind: 'click', target: target('Compose') }), base).decision).toBe('block')
  })
  it('the ceiling still blocks when base allowed', () => {
    const { policy, input } = setup({ ops: ['read'] })
    const base: Verdict = { decision: 'allow', tier: 1, actionClass: 'click', ruleIds: [], reasonTpl: 'x', locked: false, fromUnknownOnly: false }
    expect(evaluateForProfile({ policy }, input({ kind: 'click', target: target('Compose') }), base).reasonTpl).toBe('profile.grant.op_not_granted')
  })
})

describe('a C that enforces grants itself (the real one does)', () => {
  it('V_B under its synthetic run id still sees the task grant of its run', () => {
    const { ev, policy } = setup()
    policy.enforceGrants = true
    expect(ev({ kind: 'snapshot', effect: 'read' }).decision).toBe('allow')
    expect(policy.calls.every(c => c.input.facts.profileId !== WORK.profileId || c.input.runId.startsWith('run1'))).toBe(true)
  })
})

describe('maxVerdict', () => {
  const v = (o: Partial<Verdict>): Verdict => ({ decision: 'allow', tier: 0, actionClass: 'read', ruleIds: [], reasonTpl: 'x', locked: false, fromUnknownOnly: false, ...o })
  it('Block > Ask > Allow, in either order', () => {
    expect(maxVerdict(v({}), v({ decision: 'ask' })).decision).toBe('ask')
    expect(maxVerdict(v({ decision: 'block' }), v({ decision: 'ask' })).decision).toBe('block')
    expect(maxVerdict(v({ decision: 'ask' }), v({ decision: 'block' })).decision).toBe('block')
    expect(maxVerdict(v({}), v({})).decision).toBe('allow')
  })
  it('takes the winner\'s reason, the higher tier, unions ids only on a tie', () => {
    const r = maxVerdict(v({ decision: 'allow', ruleIds: ['a'], tier: 1 }), v({ decision: 'block', ruleIds: ['b'], tier: 3, reasonTpl: 'why', locked: true }))
    expect(r).toMatchObject({ decision: 'block', ruleIds: ['b'], tier: 3, reasonTpl: 'why', locked: true })
    const t = maxVerdict(v({ decision: 'ask', ruleIds: ['a'] }), v({ decision: 'ask', ruleIds: ['b'] }))
    expect(t.ruleIds).toEqual(['a', 'b'])
  })
  it('fromUnknownOnly survives only when every Ask came from `unknown`', () => {
    expect(maxVerdict(v({ decision: 'ask', fromUnknownOnly: true }), v({})).fromUnknownOnly).toBe(true)
    expect(maxVerdict(v({ decision: 'ask', fromUnknownOnly: true }), v({ decision: 'ask' })).fromUnknownOnly).toBe(false)
    expect(maxVerdict(v({ decision: 'allow', fromUnknownOnly: true }), v({})).fromUnknownOnly).toBe(false)
    expect(maxVerdict(v({ decision: 'ask', fromUnknownOnly: true }), v({ decision: 'block' })).fromUnknownOnly).toBe(false)
  })
})

describe('destinationsOf', () => {
  it('collects destination, nav link and form action origins; flags unparsable destinations', () => {
    const d = destinationsOf({ tool: 't', kind: 'navigate', effect: 'read', destinationUrl: 'https://a.test/x', target: target('l', { href: 'https://b.test/', formAction: 'https://c.test/' }) }, 'navigate')
    expect(d.dests.map(x => x.origin).sort()).toEqual(['https://a.test', 'https://b.test', 'https://c.test'])
    expect(d.unparsable).toBe(false)
    expect(destinationsOf({ tool: 't', kind: 'navigate', effect: 'read', destinationUrl: 'javascript:1' }, 'navigate').unparsable).toBe(true)
  })
})
