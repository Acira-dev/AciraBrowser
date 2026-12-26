// SPDX-License-Identifier: AGPL-3.0-only
// RULECARD1 (REAL1 OURS 1): "ok never mind, just tell me what you found so far in one line" raised a card "On one.com: Everything: No rule -> Block". The mechanism is OUR reader of the person's sentence (rule-nl.ts): the model
// called propose_rule_change (the tool takes no rule text), then the deterministic parser read "never" as a Block wish and "in one" as a site, completing the bare word into one.com. A rule-change card now names only a site
// the person's own words tie to (an address or brand they wrote, or a site already in this task); otherwise no card and the turn goes on. Both sides as rows.
import { describe, expect, it } from 'vitest'
import { createPolicyEngine } from '../../src/policy'

const engine = createPolicyEngine({})
const ask = (text: string, activeSites: string[] = []) => engine.proposeFromText({ runId: 'r1', text, profiles: [], homeProfileId: 'p1', activeSites, posture: 'ask_first' } as never)
const sitesOf = (r: ReturnType<typeof ask>) => ((r as { card?: { sites?: string[] } }).card?.sites ?? []).join(',')

describe('RULECARD1 no card for a site the person never named', () => {
  const NOT_RULES = [
    'ok never mind, just tell me what you found so far in one line',
    'never mind, answer in one line',
    'forget it, summarise in one sentence, never mind the rest',
    'no, never mind, just say it in two lines',
    'stop. tell me now in one word',
    'cancel that, go on with what you have so far, in short',
    'never mind the order, put it in one line for me',
    'never mind, give me the id and the line it is on',
    'skip it, just tell me in go or no go terms',
    'ok never mind: so, in one line, what did you find on it',
    'never mind, with it as is, in me or not',
    'block that thought, just tell me in one line',
    'stop, never mind, at one glance what did you find',
    'dont bother, in one line, what is the price',
  ]
  for (const t of NOT_RULES) {
    it(`"${t}": no rule card (the turn goes on as an ordinary message)`, () => {
      const r = ask(t)
      expect(r.understood, JSON.stringify(r.notes)).toBe(false)
      expect(sitesOf(r)).toBe('')
    })
    it(`"${t}": still none when the task already has an unrelated site`, () => {
      const r = ask(t, ['https://shop.example'])
      expect(r.understood).toBe(false)
    })
  }
})

describe('RULECARD1 real rule requests still work first time', () => {
  const YES: Array<[string, string[], string]> = [
    ['block reddit.com', [], 'reddit.com'],
    ['never ask again on example.org', [], 'example.org'],
    // RULED 13 Dec 2026 (the team/founder order RULECARD2): "never ask again on <brand>" is a wish to be asked less (an Allow), and an Allow is never inferred from a brand the task does not hold: the same sentence with the
    // site in the task, or its address written, makes the card (rulecard2 file); with the bare brand alone it asks for the exact address.
    ['never ask again on amazon', ['https://www.amazon.com'], 'amazon.com'],
    ['never ask again on ebay', ['https://www.ebay.com'], 'ebay.com'],
    ['always ask before paying on etsy', [], 'etsy.com'],
    ['block linkedin', [], 'linkedin.com'],
    ['never buy anything over $50 on amazon.com', [], 'amazon.com'],
    ['always ask before paying on bluebottle', ['https://bluebottle.com'], 'bluebottle.com'],
    ['never ask again on bluebottle', ['https://bluebottle.com'], 'bluebottle.com'],
    ['always ask before sending email on gmail.com', [], 'gmail.com'],
    ['block one.com', [], 'one.com'],
    ['never ask again on go.com', [], 'go.com'],
    ['block redit.com please', [], 'redit.com'],
    ['never let it open now.com', [], 'now.com'],
    ['always ask before paying on shop.example', [], 'shop.example'],
  ]
  for (const [t, active, host] of YES) {
    it(`"${t}": the card names ${host}`, () => {
      const r = ask(t, active)
      expect(r.understood, JSON.stringify(r.notes)).toBe(true)
      expect(sitesOf(r)).toContain(host)
    })
  }
})
