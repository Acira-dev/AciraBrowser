// SPDX-License-Identifier: AGPL-3.0-only
import { describe, expect, it } from 'vitest'
import type { ProfileRef } from '../../src/contracts'
import { looksLikeRuleRequest, NL_TEXT, parseRuleRequest, unsavedRuleNote } from '../../src/policy/rule-nl'

const A: ProfileRef = { profileId: 'pA', label: 'A', name: 'Personal', home: true }
const B: ProfileRef = { profileId: 'pB', label: 'B', name: 'Work', home: false, emailMasked: 'ran...@acme.example' }
const profiles = [A, B]

const rules = (text: string, ctx = {}) => parseRuleRequest(text, { profiles, ...ctx }).rules.map(({ clause: _c, ...r }) => r)

describe('plain-language rules: the lead examples', () => {
  it('"never let it buy anything over $50 on amazon" -> a Block above a $50 limit on amazon.com', () => {
    const p = parseRuleRequest('never let it buy anything over $50 on amazon', { profiles })
    expect(p.target).toBe('saved')
    expect(rules('never let it buy anything over $50 on amazon')).toEqual([{ scope: 'website', origin: 'https://amazon.com', actionClass: 'purchase', decision: 'block', amountCapMinor: 5000, amountCurrency: 'USD', siteGuessed: true }])
    expect(p.notes).toContainEqual({ code: 'guessed_site', values: { site: 'amazon.com' } })
  })

  it('"always ask before sending email from my work account" -> Ask on send_message for account B', () => {
    expect(rules('always ask before sending email from my work account')).toEqual([{ scope: 'general', actionClass: 'send_message', decision: 'ask', profileId: 'pB' }])
    expect(rules('Always ask me before sending messages with account B')).toEqual([{ scope: 'general', actionClass: 'send_message', decision: 'ask', profileId: 'pB' }])
    expect(rules('ask before sending email from my personal account')[0]?.profileId).toBe('pA')
  })

  it('"block linkedin" -> everything on linkedin.com is Blocked', () => {
    expect(rules('block linkedin')).toEqual([{ scope: 'website', origin: 'https://linkedin.com', actionClass: '*', decision: 'block', siteGuessed: true }])
    expect(rules('Block www.linkedin.com please')).toEqual([{ scope: 'website', origin: 'https://linkedin.com', actionClass: '*', decision: 'block' }])
  })
})

describe('plain-language rules: grammar', () => {
  it('decisions: ask, allow without asking, block', () => {
    expect(rules('ask me before downloading files on example.org')).toEqual([{ scope: 'website', origin: 'https://example.org', actionClass: 'file_download', decision: 'ask' }])
    expect(rules("don't ask me before submitting forms on bluebottle.com")).toEqual([{ scope: 'website', origin: 'https://bluebottle.com', actionClass: 'submit_form', decision: 'allow' }])
    expect(rules('stop asking before clicking on docs.example')[0]).toMatchObject({ actionClass: 'click', decision: 'allow' })
    expect(rules('never upload files')).toEqual([{ scope: 'general', actionClass: 'file_upload', decision: 'block' }])
    expect(rules('do not delete anything')).toEqual([{ scope: 'general', actionClass: 'delete', decision: 'block' }])
    expect(rules("don't let it post anything on facebook.com")).toEqual([{ scope: 'website', origin: 'https://facebook.com', actionClass: 'post_public', decision: 'block' }])
  })

  it('amounts: "up to" allows within a limit on one named website, "over" limits above', () => {
    expect(rules('allow it to spend up to $50 on bluebottle.com')).toEqual([{ scope: 'website', origin: 'https://bluebottle.com', actionClass: 'purchase', decision: 'allow', amountCapMinor: 5000, amountCurrency: 'USD' }])
    expect(rules('always ask before buying anything over 50 dollars on amazon.com')).toEqual([{ scope: 'website', origin: 'https://amazon.com', actionClass: 'purchase', decision: 'ask', amountCapMinor: 5000, amountCurrency: 'USD' }])
    expect(rules('never buy anything above €1,200.50 on shop.example')[0]).toMatchObject({ amountCapMinor: 120050, decision: 'block' })
    expect(rules('block purchases over $1.5k on shop.example')[0]).toMatchObject({ amountCapMinor: 150000 })
    expect(rules('never pay more than 20 bucks on shop.example')[0]).toMatchObject({ amountCapMinor: 2000 })
  })

  it('an Allow is never inferred from a brand or a guessed domain, and a paying Allow needs a limit and one website', () => {
    // RULED 13 Dec 2026 (founder order: a rule card names only a site the person's words tie to): a bare word is no longer completed into ".com"; with the site already in the task the same sentence still says an exact address is needed,
    // and without it the sentence makes no rule at all (never a rule for everywhere)
    const guess = parseRuleRequest('always allow submitting forms on bluebottle', { profiles, activeSites: ['https://bluebottle.com'] })
    // RULED 13 Dec 2026 (the team/founder order RULECARD2): a site already in the task, named by its own name, is not a guess; the Allow is for that very site
    expect(guess.rules[0]).toMatchObject({ origin: 'https://bluebottle.com', decision: 'allow' })
    expect(guess.notes.map((n) => n.code)).not.toContain('allow_needs_exact_site')
    expect(parseRuleRequest('always allow submitting forms on ebay', { profiles }).notes.map((n) => n.code)).toContain('allow_needs_exact_site') // a brand with no such site in the task is still a guess: no Allow
    expect(parseRuleRequest('always allow submitting forms on bluebottle', { profiles }).rules).toEqual([])
    const noSite = parseRuleRequest('allow purchases up to $50', { profiles })
    expect(noSite.rules).toEqual([])
    expect(noSite.notes.map((n) => n.code)).toContain('cap_needs_site')
    const locked = parseRuleRequest('always allow buying anything on bluebottle.com', { profiles })
    expect(locked.notes.map((n) => n.code)).toContain('locked_allow') // the card still clamps it
    expect(locked.rules[0]).toMatchObject({ actionClass: 'purchase', decision: 'allow' })
  })

  it('limits only work for buying', () => {
    const p = parseRuleRequest('never send messages over $100', { profiles })
    expect(p.rules).toEqual([])
    expect(p.notes.map((n) => n.code)).toContain('cap_unsupported')
    expect(parseRuleRequest('never buy anything under $5', { profiles }).notes.map((n) => n.code)).toContain('cap_unsupported')
  })

  it('this task vs saved', () => {
    expect(parseRuleRequest('for this task, never send messages', { profiles }).target).toBe('task')
    expect(parseRuleRequest('just this once ask before submitting', { profiles }).target).toBe('task')
    expect(parseRuleRequest('from now on ask before submitting', { profiles }).target).toBe('saved')
  })

  it('several sites, several actions, several clauses', () => {
    expect(rules('block amazon and ebay').map((r) => r.origin)).toEqual(['https://amazon.com', 'https://ebay.com'])
    const two = rules('never post or send anything on facebook.com')
    expect(two.map((r) => r.actionClass).sort()).toEqual(['post_public', 'send_message'])
    const multi = rules('never buy anything over $50 on amazon.com and always ask before sending email')
    expect(multi).toEqual([
      { scope: 'website', origin: 'https://amazon.com', actionClass: 'purchase', decision: 'block', amountCapMinor: 5000, amountCurrency: 'USD' },
      { scope: 'general', actionClass: 'send_message', decision: 'ask' },
    ])
    expect(rules('never send money')[0]).toMatchObject({ actionClass: 'transfer', decision: 'block' })
    expect(rules('never send money').length).toBe(1)
  })

  it('"this site" resolves to the current tab; everywhere means no site', () => {
    expect(rules('block this site', { activeSites: ['https://news.example'] })).toEqual([{ scope: 'website', origin: 'https://news.example', actionClass: '*', decision: 'block' }])
    expect(rules('always ask before submitting anything anywhere')[0]).toMatchObject({ scope: 'general', actionClass: 'submit_form', decision: 'ask' })
  })

  it('accounts map to profile labels and names; an unknown account asks which', () => {
    expect(rules('block downloads with my work profile')[0]).toMatchObject({ actionClass: 'file_download', profileId: 'pB' })
    const unknown = parseRuleRequest('always ask before sending email from my school account', { profiles })
    expect(unknown.rules).toEqual([])
    expect(unknown.notes.map((n) => n.code)).toContain('which_account')
    // no profiles known at all: also a question, never a profile-less (too broad) rule
    expect(parseRuleRequest('ask before sending email from my work account', {}).rules).toEqual([])
  })

  it('not a rule: a plain greeting, a task, posture words', () => {
    expect(parseRuleRequest('hello there', { profiles })).toMatchObject({ understood: false, rules: [] })
    expect(parseRuleRequest('hello there', { profiles }).notes[0]!.code).toBe('not_understood')
    expect(parseRuleRequest('use skip confirmations mode', { profiles }).notes.map((n) => n.code)).toContain('use_posture_chip')
  })

  it('multilingual commit verbs resolve through the lexicons', () => {
    expect(rules('never pagar en shop.example')[0]).toMatchObject({ actionClass: 'purchase', decision: 'block', origin: 'https://shop.example' })
  })

  it('every note has plain-language copy', () => {
    for (const code of Object.keys(NL_TEXT)) expect(NL_TEXT[code as keyof typeof NL_TEXT].length).toBeGreaterThan(10)
  })
})

describe('looksLikeRuleRequest', () => {
  it('recognizes rule statements and leaves tasks alone', () => {
    for (const t of ['never let it buy anything over $50 on amazon', 'always ask before sending email from my work account', 'block linkedin', "don't ask me before submitting forms on bluebottle.com", 'from now on ask before downloading files']) {
      expect(looksLikeRuleRequest(t, { profiles }), t).toBe(true)
    }
    for (const t of ['go to amazon.com and buy a USB cable', 'find the cheapest flight to Lyon', 'order my usual coffee from bluebottle', 'summarize this page', 'what is the weather', 'hello']) {
      expect(looksLikeRuleRequest(t, { profiles }), t).toBe(false)
    }
  })
})

describe('RULE9: an allow with an action phrase saves that action only', () => {
  const classes = (t: string) => parseRuleRequest(t).rules.map((r) => r.actionClass)
  for (const t of ['never ask me before opening example.com', 'never ask me before visiting example.com', 'never ask me before going to example.com']) {
    it(`"${t}": navigation classes only, never everything on the site`, () => {
      expect(classes(t)).toEqual(['navigate', 'nav_new_origin', 'tab_open'])
      expect(classes(t)).not.toContain('*')
    })
  }
  for (const t of ['never ask on example.com', 'never ask for example.org again']) it(`"${t}": a site and no action may still widen to the site's everything (floors as before)`, () => expect(classes(t)).toEqual(['*']))
  it('"never ask me before posting on example.com" stays the post class; "... posting photos ..." saves nothing and says so', () => {
    expect(classes('never ask me before posting on example.com')).toEqual(['post_public'])
    expect(parseRuleRequest('never ask me before posting photos on example.com').rules).toEqual([])
  })
  it('unsavedRuleNote: only a whole rule sentence that saved nothing', () => {
    expect(unsavedRuleNote('never ask me before posting photos on example.com')).toBe('no_rule_saved')
    expect(unsavedRuleNote('never ask me before posting on example.com')).toBeUndefined()
    expect(unsavedRuleNote('Summarize the posting photos guide on example.com')).toBeUndefined()
    expect(unsavedRuleNote('never ask me before opening example.com')).toBeUndefined()
  })
})

describe('RULE10: no allow leaves the parser unless the WHOLE message is one clean allow shape (any lead-in)', () => {
  const allows = (t: string) => parseRuleRequest(t, {}).rules.filter((r) => r.decision === 'allow')
  const NOT_SAVED = [
    'you may do anything on x.com without asking except posting', 'always allow posting on x.com except replies', 'let it post on x.com without asking today', 'allow posting on x.com today',
    'you may post photos on x.com without asking', 'you may post on x.com without asking unless it is a reply', 'you may post on x.com and facebook.com without asking',
    'should you post on x.com without asking?', 'my boss said you may post on x.com without asking', 'you may post on x.com without asking today', 'go ahead and post on x.com without asking twice',
  ]
  for (const t of NOT_SAVED) it(`"${t}": no allow, and the person is told nothing was saved`, () => {
    expect(allows(t)).toEqual([])
    expect(parseRuleRequest(t, {}).notes.map((n) => n.code)).toContain('no_rule_saved')
  })
  for (const [t, cls] of [['you may post on x.com without asking', ['post_public']], ['allow posting on x.com', ['post_public']], ['always allow opening example.com', ['navigate', 'nav_new_origin', 'tab_open']], ['you may open x.com without asking', ['navigate', 'nav_new_origin', 'tab_open']]] as const) {
    it(`"${t}": still saves its one class (${cls.join(', ')}), never Everything`, () => expect(allows(t).map((r) => r.actionClass)).toEqual([...cls]))
  }
  it('a Block clause of a dropped sentence is kept (stricter is always fine)', () => {
    const r = parseRuleRequest('never post on x.com and you may open facebook.com today', {})
    expect(r.rules.some((x) => x.decision === 'block' && x.actionClass === 'post_public')).toBe(true)
    expect(r.rules.some((x) => x.decision === 'allow')).toBe(false)
  })
  it('every locked kind carries the locked mark whatever the lead-in; a saved Allow for one does not lower the run-time decision', async () => {
    for (const t of ['you may buy on shop.example without asking', 'always allow buying on shop.example', 'never ask me before buying on shop.example']) expect(parseRuleRequest(t, {}).notes.map((n) => n.code), t).toContain('locked_allow')
    const { createPolicyEngineCore } = await import('../../src/policy')
    const { facts, policyInput, SHOP } = await import('./helpers')
    const e = createPolicyEngineCore()
    // the store itself refuses to save an uncapped Allow for a locked kind, so a parsed one can never lower the run-time decision
    expect(() => e.rules.save({ scope: 'website', origin: SHOP, actionClass: 'purchase', decision: 'allow' } as never)).toThrow(/cannot be set to Allow/)
    const buy = facts({ kind: 'click', url: `${SHOP}/checkout`, origin: SHOP, target: { role: 'button', name: 'Place order', ref: 'e9' } as never })
    expect(e.evaluate(policyInput(buy)).decision).not.toBe('allow')
  })
})
