// SPDX-License-Identifier: AGPL-3.0-only
// EXEC5b item 5 (+ item 6: an unmet `expect` opens verification debt): the answer verifier's count rule ("exactly N", "top N", "all N", "each of the N") and its state-claim rule.
// Deterministic, no model, no question for the person. Both directions.
import { describe, expect, it } from 'vitest'
import type { StepEvent } from '../../src/contracts'
import { countAsked, itemsListed, verifyAnswer, type VerifyInput } from '../../src/runtime/answer-verifier'
import { unobservedOf } from '../../src/runtime/evidence'

const base = (over: Partial<VerifyInput> = {}): VerifyInput => ({ answer: 'Done.', request: 'Look at the page', items: [], filesWritten: 0, attempts: 4, actions: 3, ...over })
const kinds = (over: Partial<VerifyInput>): string[] => verifyAnswer(base(over)).map((p) => p.kind)
const list = (n: number): string => Array.from({ length: n }, (_, i) => `${i + 1}. Item number ${i + 1}`).join('\n')
const table = (n: number): string => `| Name | Price |\n|---|---|\n${Array.from({ length: n }, (_, i) => `| Shop ${i + 1} | ${10 + i} |`).join('\n')}`

describe('countAsked / itemsListed', () => {
  it.each([
    ['List exactly 5 laptops', { n: 5, mode: 'exact' }],
    ['give me the top 10 stories', { n: 10, mode: 'exact' }],
    ['the three best phones', { n: 3, mode: 'exact' }],
    ['check all 12 pages', { n: 12, mode: 'all' }],
    ['for each of the 4 shops get the price', { n: 4, mode: 'all' }],
    ['find a laptop', undefined],
    ['top 1 result', undefined],
    ['in 2026 the 5 star hotel', undefined],
  ])('%s', (request, expected) => {
    expect(countAsked(request)).toEqual(expected)
  })
  it('counts table rows, then numbered lines, then bullets; prose is not decidable', () => {
    expect(itemsListed(table(4))).toBe(4)
    expect(itemsListed(list(6))).toBe(6)
    expect(itemsListed('- one\n- two\n- three')).toBe(3)
    expect(itemsListed('Several things were found.')).toBeUndefined()
    expect(itemsListed(`${table(3)}\n| **Total** | 33 |`)).toBe(3)
  })
})

describe('the count rule', () => {
  it('"exactly N" with fewer rows is sent back; with N rows it passes', () => {
    expect(kinds({ request: 'Give me exactly 5 laptops under 900 EUR', answer: table(4) })).toContain('count_short')
    expect(kinds({ request: 'Give me exactly 5 laptops under 900 EUR', answer: table(5) })).toEqual([])
  })
  it('"top N" with too many is sent back too; "all N" with more is fine', () => {
    expect(kinds({ request: 'the top 3 stories', answer: list(5) })).toContain('count_over')
    expect(kinds({ request: 'the top 3 stories', answer: list(3) })).toEqual([])
    expect(kinds({ request: 'check all 3 shops', answer: list(4) })).toEqual([])
  })
  it('"each of the N" short of N: sent back, unless the answer says which are missing', () => {
    expect(kinds({ request: 'price at each of the 4 shops', answer: list(3) })).toContain('count_short')
    expect(kinds({ request: 'price at each of the 4 shops', answer: `${list(3)}\nThe fourth shop is missing: its site was down.` })).toEqual([])
    expect(kinds({ request: 'price at each of the 4 shops', answer: `${list(3)}\nI could not find the fourth shop.` })).toEqual([])
  })
  it('a prose answer, or a request with no stated count, is never judged by this rule', () => {
    expect(kinds({ request: 'exactly 5 laptops', answer: 'There were five good ones, mostly around 800 EUR.' })).toEqual([])
    expect(kinds({ request: 'list laptops', answer: list(2) })).toEqual([])
  })
})

describe('the state-claim rule', () => {
  it('"I submitted the form" with no acting step on record is sent back; with acting steps, or said plainly as not done, it passes', () => {
    expect(kinds({ answer: 'I have submitted the form and the order is placed.', actions: 0 })).toContain('state_unbacked')
    expect(kinds({ answer: 'I have submitted the form and the order is placed.', actions: 2 })).toEqual([])
    expect(kinds({ answer: 'I could not submit the form: the button never reacted.', actions: 0 })).toEqual([])
    expect(kinds({ answer: 'The page is about shipping rates.', actions: 0 })).toEqual([])
  })
  it('when the engine does not know the count the claim is not judged', () => {
    expect(kinds({ answer: 'I have selected the red one.', actions: undefined })).toEqual([])
  })
})

describe('an unmet expect opens verification debt (item 6)', () => {
  const step = (over: Partial<StepEvent>): StepEvent => ({ workerId: 'root', tool: 'act', kind: 'click', tabId: 't1', delivery: 'done', profile: { profileId: 'p', name: 'P' }, summary: '', ...over }) as StepEvent
  it('a click whose page reacted but whose expectation was not met is a debt until the tab is looked at', () => {
    expect(unobservedOf([step({ effect: 'page_changed', expect: 'not_met' })])).toEqual(['click on tab t1'])
    expect(unobservedOf([step({ effect: 'page_changed', expect: 'not_met' }), step({ tool: 'snapshot', kind: 'snapshot' })])).toEqual([])
    expect(unobservedOf([step({ effect: 'page_changed' })])).toEqual([])
  })
})
