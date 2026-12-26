// SPDX-License-Identifier: AGPL-3.0-only
// RULECARD2: how a real person writes a rule, fast and casual. "stop asking me for example.org" is an Allow wish for that site, "please block bluebottle" a Block, "dont ever let it open now.com" a Block (the
// address resolves by itself), "dont ask me again on this site" the task's site. A bare word names a site ONLY when a site of that name is already in the task (RULECARD1); the word "now" in "do it now" is never a site.
// Similar-looking sentences that are not rule wishes give no card. English phrases; other languages are unchanged by this unit.
import { describe, expect, it } from 'vitest'
import { createPolicyEngine } from '../../src/policy'
import { parseRuleRequest } from '../../src/policy/rule-nl'

const engine = createPolicyEngine({})
const card = (text: string, activeSites: string[] = []) => engine.proposeFromText({ runId: 'r1', text, profiles: [], homeProfileId: 'p1', activeSites, posture: 'ask_first' } as never)
const first = (text: string, activeSites: string[] = []) => parseRuleRequest(text, { activeSites }).rules[0]

describe('RULECARD2 real wishes, typed fast', () => {
  const ROWS: Array<[string, string[], string, 'allow' | 'block']> = [
    ['stop asking me for example.org', [], 'https://example.org', 'allow'],
    ['stop asking me on ebay', ['https://www.ebay.com'], 'https://ebay.com', 'allow'],
    ['please block bluebottle', ['https://bluebottle.com'], 'https://bluebottle.com', 'block'],
    ['dont ever let it open now.com', [], 'https://now.com', 'block'],
    ['dont ask me again on this site', ['https://shop.example'], 'https://shop.example', 'allow'],
    ['dont ask me again on ebay', ['https://www.ebay.com'], 'https://ebay.com', 'allow'],
    ['never ask for example.org again', [], 'https://example.org', 'allow'],
    ['never ask for bluebottle again', ['https://bluebottle.com'], 'https://bluebottle.com', 'allow'],
    ['always allow example.org', [], 'https://example.org', 'allow'],
    ['block example.org pls', [], 'https://example.org', 'block'],
    ['block reddit.com pls', [], 'https://reddit.com', 'block'],
    ['no more questions on example.org', [], 'https://example.org', 'allow'],
    ['Please block bluebottle pls', ['https://www.bluebottle.com'], 'https://bluebottle.com', 'block'],
    ['dont ever let it open go.com', [], 'https://go.com', 'block'],
    ['please dont let it open one.com', [], 'https://one.com', 'block'],
    ['block ebay pls', ['https://www.ebay.com'], 'https://ebay.com', 'block'],
    // RULECARD5: "never ask on X" (with or without a tail about what the task does) is stop asking = an Allow for that site, never a Block
    // RULED 14 Dec 2026 (LEFT1e, the team: an allow-without-asking only from the exact shape <lead-in> <one action> [on <one site>]; any extra word or clause asks the person)
    // ("never ask on github.com when you open my repos" and "don't ask me on github.com while you open my repos" carry extra words: they ask the person now, see the LEFT1e rows)
    ['never ask on github.com', [], 'https://github.com', 'allow'],
  ]
  for (const [text, sites, origin, decision] of ROWS) {
    it(`"${text}" -> ${decision} on ${origin}`, () => {
      const r = first(text, sites)
      expect(r, text).toBeTruthy()
      expect(r!.origin).toBe(origin)
      expect(r!.decision).toBe(decision)
      expect(card(text, sites).understood).toBe(true)
    })
  }

  it('a site Allow keeps paying, deleting and moving money locked (the card says so)', () => {
    expect(parseRuleRequest('stop asking me for example.org').notes.map((n) => n.code)).toContain('locked_allow')
  })
})

describe('RULECARD2 never a card for a site the person did not name', () => {
  const NO: Array<[string, string[]]> = [
    ['stop asking me on ebay', []], // a bare word with no such site in the task: no card
    ['please block bluebottle', []],
    ['stop asking me questions', []],
    ['stop asking me questions', ['https://shop.example']],
    ['block out an hour on my calendar', []],
    ['block out an hour on my calendar', ['https://calendar.example']],
    ['never mind', []],
    ['allow me a minute', []],
    ['allow me a minute', ['https://shop.example']],
    ['do it now', []],
    ['do it now please', ['https://now.example']],
    ['one line please', []],
    ['one line please', ['https://one.example']],
    ['please stop asking me', []],
    ['no more questions', []],
    ['no more questions please', ['https://shop.example']],
    ['never ask me for the word of the day again', []],
    // RULECARD3: a side remark of a task is no rule wish, even when the task is on a site of that very name
    ['go to gmail and delete the newsletters, dont ask me questions', ['https://mail.google.com']],
    ['open ebay and look at the first item, dont ask me anything', ['https://www.ebay.com']],
  ]
  for (const [text, sites] of NO) {
    it(`"${text}" ${sites.length ? '(task has a site)' : ''}: no card`, () => {
      const r = card(text, sites)
      expect(r.understood, JSON.stringify(r.notes)).toBe(false)
      expect(parseRuleRequest(text, { activeSites: sites }).rules).toEqual([])
    })
  }
})

describe('RULECARD2 a brand alone is never an Allow', () => {
  for (const t of ['never ask again on amazon', 'never ask again on ebay', 'stop asking me on etsy']) {
    it(`"${t}": no card, the exact address is asked for`, () => {
      const r = card(t)
      expect(r.understood).toBe(false)
      expect(r.notes.map((n) => n.code)).toContain('allow_needs_exact_site')
    })
  }
})

describe('RULECARD4 the card names only the site the RULE part ties to', () => {
  it('"block example.org and book me a table on opentable.com": only example.org is proposed for blocking', () => {
    const r = parseRuleRequest('block example.org and book me a table on opentable.com')
    expect(r.rules.map((x) => x.origin)).toEqual(['https://example.org'])
  })
  it('"stop asking on shop.example and fill the form": an Allow for shop.example only (the word shop in an address is no purchase), the task part is left to the task', () => {
    const r = parseRuleRequest('stop asking on shop.example and fill the form')
    // RULED 14 Dec 2026 (LEFT1e, the team: an allow-without-asking only from the exact shape <lead-in> <one action> [on <one site>]; any extra word or clause asks the person)
    expect(r.rules.some((x) => x.decision === 'allow')).toBe(false) // a tail after the site asks the person
  })
  it('"block out two hours on calendar.google.com" is a calendar task: no rule at all', () => {
    expect(parseRuleRequest('block out two hours on calendar.google.com').rules).toEqual([])
  })
  it('"block example.org and example.com" keeps both sites (a part that only names more sites stays in the rule)', () => {
    expect(parseRuleRequest('block example.org and example.com').rules.map((x) => x.origin).sort()).toEqual(['https://example.com', 'https://example.org'])
  })
})
