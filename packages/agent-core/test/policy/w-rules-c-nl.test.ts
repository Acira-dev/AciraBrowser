// SPDX-License-Identifier: AGPL-3.0-only
// R101 W-RULES C: the plain-language SITE PLAN grammar (rule-nl.ts parseSitePlan / parseRuleRequest.sitePlan): allow-lists ("only use X",
// "nothing except X and Y", "no other sites", "stay on X"), removal ("don't go to X anymore", "stop using X"), scope (this chat by default,
// "always" / "from now on" = saved), English + fr/es/de/it/pt. The person's own words only; the model is never involved.
import { describe, expect, it } from 'vitest'
import { looksLikeRuleRequest, parseRuleRequest, parseSitePlan } from '../../src/policy/rule-nl'

const WP = 'https://wikipedia.org'
const AMZ = 'https://amazon.com'

type Case = [string, { only?: string[]; remove?: string[]; scope: 'task' | 'saved' } | null]

const CASES: Case[] = [
  // allow-lists
  ['only use wikipedia.org', { only: [WP], scope: 'task' }],
  ['only use wikipedia.org from now on', { only: [WP], scope: 'saved' }],
  ['use only wikipedia.org', { only: [WP], scope: 'task' }],
  ['just use wikipedia.org', { only: [WP], scope: 'task' }],
  ['only go to wikipedia.org and github.com', { only: [WP, 'https://github.com'], scope: 'task' }],
  ['nothing except wikipedia.org', { only: [WP], scope: 'task' }],
  ['nothing but amazon.com and ebay.com', { only: [AMZ, 'https://ebay.com'], scope: 'task' }],
  ['no sites other than wikipedia.org', { only: [WP], scope: 'task' }],
  ['stay on wikipedia.org', { only: [WP], scope: 'task' }],
  ['stay on wikipedia.org for this chat', { only: [WP], scope: 'task' }],
  ['stick to amazon.com', { only: [AMZ], scope: 'task' }],
  ['limit yourself to wikipedia.org always', { only: [WP], scope: 'saved' }],
  ['restrict it to amazon.com', { only: [AMZ], scope: 'task' }],
  ['wikipedia.org only', null], // no verb of going: left to the ordinary parser (not a plan)
  ['use wikipedia.org only', { only: [WP], scope: 'task' }],
  ['only use wikipedia', { only: [WP], scope: 'task' }],
  // removal
  ["don't go to amazon.com anymore", { remove: [AMZ], scope: 'task' }],
  ['do not use amazon.com anymore', { remove: [AMZ], scope: 'task' }],
  ['stop using amazon.com', { remove: [AMZ], scope: 'task' }],
  ['stop using amazon', { remove: [AMZ], scope: 'task' }],
  ['stop going to ebay.com and amazon.com', { remove: ['https://ebay.com', AMZ], scope: 'task' }],
  ['never use amazon.com again', { remove: [AMZ], scope: 'saved' }],
  ["don't go to amazon.com anymore, from now on", { remove: [AMZ], scope: 'saved' }],
  ['leave amazon.com', { remove: [AMZ], scope: 'task' }],
  ['forget about amazon.com', { remove: [AMZ], scope: 'task' }],
  ['no more amazon.com', { remove: [AMZ], scope: 'task' }],
  // other languages
  ['utilise uniquement wikipedia.org', { only: [WP], scope: 'task' }],
  ["n'utilise plus amazon.com", { remove: [AMZ], scope: 'task' }],
  ['usa solo wikipedia.org', { only: [WP], scope: 'task' }],
  ['no uses amazon.com mas', { remove: [AMZ], scope: 'task' }],
  ['benutze nur wikipedia.org', { only: [WP], scope: 'task' }],
  ['usa solo wikipedia.org d\'ora in poi', { only: [WP], scope: 'saved' }],
  ['use apenas wikipedia.org', { only: [WP], scope: 'task' }],
  // not site plans
  ['never buy anything over $50 on amazon.com', null],
  ['always ask before sending email on gmail.com', null],
  ['block linkedin.com', null],
  ['only buy on amazon.com', null],
  ['remove the item from my cart on amazon.com', null],
  ['forget about the price on amazon.com', null],
  ['open amazon.com and add a skillet to my cart', null],
  ['what is on this page', null],
  ['stop', null],
]

describe('W-RULES C: the site plan grammar (a table of real sentences)', () => {
  for (const [text, want] of CASES) {
    it(`${want ? 'plan' : 'no plan'}: ${text}`, () => {
      const got = parseSitePlan(text)
      if (!want) return expect(got).toBeUndefined()
      expect(got, text).toBeDefined()
      expect([...(got?.only ?? [])].sort()).toEqual([...(want.only ?? [])].sort())
      expect([...(got?.remove ?? [])].sort()).toEqual([...(want.remove ?? [])].sort())
      expect(got?.scope).toBe(want.scope)
    })
  }
})

describe('W-RULES C: "no other sites" means the sites already in the plan', () => {
  it('uses the sites of the plan', () => {
    expect(parseSitePlan('no other sites', { activeSites: ['https://www.amazon.com'] })?.only).toEqual([AMZ])
    expect(parseSitePlan('do not go anywhere else', { activeSites: ['https://en.wikipedia.org'] })?.only).toEqual(['https://en.wikipedia.org'])
  })
  it('without a site in play it names none and asks which', () => {
    const r = parseRuleRequest('no other sites')
    expect(r.understood).toBe(false)
    expect(r.notes.map((n) => n.code)).toContain('which_site')
  })
  it('"stay on this site" is the page they are on', () => {
    expect(parseSitePlan('stay on this site', { activeSites: ['https://shop.example'] })?.only).toEqual(['https://shop.example'])
  })
})

describe('W-RULES C: the parsed request carries rows the engine can apply', () => {
  it('an allow-list is a General Block with allowOnly, this chat by default', () => {
    const r = parseRuleRequest('only use wikipedia.org')
    expect(r.understood).toBe(true)
    expect(r.target).toBe('task')
    expect(r.sitePlan).toMatchObject({ only: [WP], scope: 'task' })
    expect(r.rules).toHaveLength(1)
    expect(r.rules[0]).toMatchObject({ scope: 'general', actionClass: '*', decision: 'block', allowOnly: [WP] })
  })
  it('"from now on" is a saved rule', () => {
    const r = parseRuleRequest('only use wikipedia.org from now on')
    expect(r.target).toBe('saved')
    expect(r.sitePlan?.scope).toBe('saved')
  })
  it('a removal is a Block on that site and its subdomains', () => {
    const r = parseRuleRequest("don't go to amazon.com anymore")
    expect(r.target).toBe('task')
    expect(r.rules).toEqual([expect.objectContaining({ scope: 'website', origin: 'https://*.amazon.com', actionClass: '*', decision: 'block' })])
    expect(r.sitePlan).toMatchObject({ remove: [AMZ] })
  })
  it('a brand word asks the person to check the address', () => {
    const r = parseRuleRequest('stop using amazon')
    expect(r.notes.map((n) => n.code)).toContain('guessed_site')
  })
  it('a plan next to an ordinary rule keeps both', () => {
    const r = parseRuleRequest('only use amazon.com. never buy anything over $50 on amazon.com')
    expect(r.rules.some((x) => x.allowOnly)).toBe(true)
    expect(r.rules.some((x) => x.actionClass === 'purchase' && x.decision === 'block')).toBe(true)
  })
  it('is a rule request (the engine raises the Before -> After card without the model)', () => {
    expect(looksLikeRuleRequest('only use wikipedia.org from now on')).toBe(true)
    expect(looksLikeRuleRequest("don't go to amazon.com anymore")).toBe(true)
    expect(looksLikeRuleRequest('what is on wikipedia.org')).toBe(false)
  })
})
