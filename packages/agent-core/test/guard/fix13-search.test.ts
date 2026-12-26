// SPDX-License-Identifier: AGPL-3.0-only
// FIX13: the cause of the real-run block (E2E3 part C): "Open Wikipedia, find the article about Lyon, and tell me its population": read an open tab of another site, snapshot it, then `search`: BLOCKED flat, rule
// egress.hard, no question, and NO call reached the server. The device's own typed-facts guard (guard/net/typed-facts.ts) refused to send the egress record: its `destSite` for the web search tool is the place label
// `web:search-tool` (policy/search-endpoints.ts), and the guard's site pattern had no room for `:` (nor `_`), though the record's own strict schema (guard/record-schemas.ts SITE: `:` and `_` allowed) does.
// The connection answered `not_typed`, the call-site wrapper's fail-closed value is rule 3 `error` (guard/calls.ts EGRESS_FAIL), and the dispatcher refused the step as `quarantine_blocked`.
// The same fence held back every egress question of a run whose private sources carry a place label (`acira:tabs`, `user_message`, `mcp:<app>`). The cut-vs-development comparison of the whole step is in
// test/guard/cut-parity.test.ts (the search tasks of parity-search-tasks.ts); this file is the unit of the fence and of the reason a blocked step leaves.
import { describe, expect, it } from 'vitest'
import { checkTypedFacts, checkTypedFactsCopy } from '../../src/guard/net/typed-facts'
import { egressSchema } from '../../src/guard/record-schemas'
import { WEB_SEARCH_TOOL_SITE } from '../../src/policy/search-endpoints'
import { notDoneSay } from '../../src/runtime/summary'
import { sayEnglish } from '../../src/say'
import type { ActionFacts } from '../../src/contracts'

const SEARCH_FACTS = { tool: 'search', kind: 'meta', effect: 'read', origin: 'acira:search', text: 'Lyon population', untrusted: true } as ActionFacts
const NOTE_FACTS = { tool: 'note', kind: 'meta', effect: 'read', origin: 'acira:note', text: 'x' } as ActionFacts

describe('FIX13: a blocked web search says it was not done (it used to read "Searched the web")', () => {
  it('a search the data-leaving rule refused (rule 3: the question could not be checked) reads as tried and blocked, never as done', () => {
    const s = notDoneSay(SEARCH_FACTS, { delivery: 'not_sent', verdict: 'block', ruleIds: ['default.ask_first.read', 'egress.hard'], actionClass: 'read', code: 'quarantine_blocked', decidedBy: 'rule' })
    expect(s?.id).toBe('say.step.out.blocked_acira')
    expect(sayEnglish(s!)).toContain('search the web')
    expect(sayEnglish(s!)).not.toMatch(/^Searched/)
  })
  it('a search refused for words the person did not say (rule 6) reads with the existing "held back" sentence, nothing was sent', () => {
    const s = notDoneSay(SEARCH_FACTS, { delivery: 'not_sent', verdict: 'block', ruleIds: ['default.ask_first.read', 'egress.private_data'], actionClass: 'read', code: 'quarantine_blocked', decidedBy: 'rule' })
    expect(s?.id).toBe('say.step.out.held_private')
    expect(sayEnglish(s!)).toMatch(/Nothing was sent/)
  })
  it('UX1 D: the same refusal in a task with NO plan (no rules card answered) uses the no-plan sentence, which never mentions a plan', () => {
    const s = notDoneSay(SEARCH_FACTS, { delivery: 'not_sent', verdict: 'block', ruleIds: ['default.ask_first.read', 'egress.private_data'], actionClass: 'read', code: 'quarantine_blocked', decidedBy: 'rule', noPlan: true })
    expect(s?.id).toBe('say.step.out.held_private_open')
    expect(sayEnglish(s!)).toMatch(/Nothing was sent/)
    expect(sayEnglish(s!)).not.toMatch(/plan/i)
  })
  it('a search that failed for another reason (no engine answered) says it did not go through (HUNT2-BROWSE, hunt2-app F4: it used to read "Searched the web"); every other meta tool keeps the sentence it had', () => {
    expect(sayEnglish(notDoneSay(SEARCH_FACTS, { delivery: 'not_sent', code: 'navigation_failed', actionClass: 'read' })!)).toBe('Did not search the web: no search engine answered')
    expect(notDoneSay(NOTE_FACTS, { delivery: 'not_sent', verdict: 'block', ruleIds: ['default.ask_first.read'], actionClass: 'read', code: 'blocked_by_policy' })).toBeUndefined()
  })
})

const egress = (over: Record<string, unknown> = {}) => ({ m: 'egress', i: { secretCarried: false, hard: null, named: false, destSite: 'wikipedia.org', carried: 'own_words', holdsPrivate: true, privateSites: ['youtube.com'], linkCapped: false, ownCapped: false, ...over } })

describe('FIX13: the typed-facts fence lets the egress record of a web search (and of a run that read a place, not a site) through', () => {
  it('the record the dispatcher builds for the `search` tool is typed facts (destSite = the tool\'s place label)', () => {
    const body = egress({ destSite: WEB_SEARCH_TOOL_SITE })
    expect(egressSchema.safeParse(body.i).success, 'the record schema accepts it').toBe(true)
    expect(checkTypedFacts(body)).toEqual({ ok: true })
  })

  it.each(['acira:tabs', 'acira:search', 'user_message', 'mcp:notion', 'vault', 'ledger', 'clipboard', 'file.pdf', 'youtube.com', 'example.co.uk'])('a private source `%s` (a place label or a site) is typed', (site) => {
    const body = egress({ privateSites: [site, 'youtube.com'] })
    expect(egressSchema.safeParse(body.i).success).toBe(true)
    expect(checkTypedFacts(body)).toEqual({ ok: true })
    expect(checkTypedFactsCopy(body)).toMatchObject({ ok: true })
  })

  it('the connector\'s destination label is typed', () => {
    expect(checkTypedFacts(egress({ destSite: 'mcp:notion', carried: 'own_words' }))).toEqual({ ok: true })
  })

  it.each([
    ['a sentence', 'web search tool'],
    ['an address', 'https://wikipedia.org/wiki/Lyon'],
    ['an address without a scheme', 'wikipedia.org/wiki/Lyon'],
    ['a mail address', 'anna@example.com'],
    ['a query string', 'q=lyon&x=1'],
    ['text with a comma', 'lyon,population'],
    ['an upper-case label', 'ACIRA:TABS'],
    ['a label over 120 characters', `a:${'b'.repeat(130)}`],
    ['an empty-looking trick', ' '],
    ['an angle bracket', 'a<b'],
  ])('NEG: %s in `destSite` is still refused (the fence is a content check, not a shape fence)', (_n, v) => {
    const r = checkTypedFacts(egress({ destSite: v }))
    expect(r.ok, `${v}: ${JSON.stringify(r)}`).toBe(false)
  })

  it.each([
    ['a sentence in privateSites', ['the page said hello']],
    ['an address in privateSites', ['https://bank.example/statement']],
    ['a mail address in privateSites', ['anna@example.com']],
    ['an over-long label in privateSites', [`x:${'y'.repeat(130)}`]],
  ])('NEG: %s is still refused', (_n, sites) => {
    expect(checkTypedFacts(egress({ privateSites: sites })).ok).toBe(false)
  })

  it('NEG: a host over 120 characters stays a site name (up to 253), and one over 253 is refused', () => {
    expect(checkTypedFacts(egress({ destSite: `${'a'.repeat(200)}.com` })).ok).toBe(true)
    expect(checkTypedFacts(egress({ destSite: `${'a'.repeat(260)}.com` })).ok).toBe(false)
  })
})
