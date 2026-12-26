// SPDX-License-Identifier: AGPL-3.0-only
// RULE12: the "no rule saved" note answers every allow lead-in whose allow the gate dropped, and never a sentence that saved a rule, a plain chat line, or a sentence with a task part.
import { describe, expect, it } from 'vitest'
import { parseRuleRequest, unsavedRuleNote } from '../../src/policy/rule-nl'

describe('RULE12: which sentences get the no-rule note', () => {
  it.each([
    'you may do anything on example.com without asking except posting',
    'always allow posting on example.com except replies',
    'allow posting on example.com today',
    'let it post on example.com without asking today',
    'you may post photos on example.com without asking',
    'never ask me before posting photos on example.com',
  ])('%s -> no allow saved, the note', (s) => {
    expect(parseRuleRequest(s).rules.filter((r) => r.decision === 'allow')).toEqual([])
    expect(unsavedRuleNote(s)).toBe('no_rule_saved')
  })
  it.each([
    'you may post on example.com without asking',
    'never ask me before opening example.com',
    'hi',
    'you can tell me about cats',
    'allow me to explain what I need',
    'what is the weather in Paris',
    'stop asking on shop.example and fill the form',
  ])('%s -> no note', (s) => {
    expect(unsavedRuleNote(s)).toBeUndefined()
  })
})
