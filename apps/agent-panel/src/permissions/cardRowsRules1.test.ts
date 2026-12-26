// SPDX-License-Identifier: AGPL-3.0-only
// GUARD RULES1: a Block the person saved by hand is the row the plan card shows for its kind of action, whatever else speaks about it (the engine blocks: policy/step-decide.ts "saved Block").
import { describe, expect, it } from 'vitest'
import type { ActionClass, CardRow, Decision, Rule } from '@contracts'
import { resolveRows } from './cardRows'

let n = 0
const rule = (actionClass: ActionClass, decision: Decision, over: Partial<Rule> = {}): Rule => ({ id: `q${++n}`, revision: 1, layer: 'default', scope: 'general', actionClass, decision, locked: false, source: 'acira_default', createdAt: 0, ...over }) as Rule
const row = (r: Rule): CardRow => ({ rule: r, provenance: r.layer === 'task' ? 'from_message' : r.layer === 'user' ? 'your_default' : 'acira_default', suggested: false })

describe('RULES1: the person\'s saved Block is the row in force', () => {
  it('a General Block beats a saved Website Allow and a task "You asked" Allow', () => {
    const general = rule('submit_form', 'block', { layer: 'user', source: 'user' })
    const site = rule('submit_form', 'allow', { layer: 'user', scope: 'website', origin: 'https://form.example', source: 'user' })
    const asked = rule('submit_form', 'allow', { layer: 'task', scope: 'website', origin: 'https://form.example', source: 'from_message' })
    const { inForce } = resolveRows([row(asked), row(site), row(general)], ['https://form.example'])
    expect(inForce.map((r) => r.rule.id)).toEqual([general.id])
  })
  it('a saved Ask is not a Block: the most specific saved rule still decides between saved Asks and Allows', () => {
    const general = rule('submit_form', 'ask', { layer: 'user', source: 'user' })
    const site = rule('submit_form', 'allow', { layer: 'user', scope: 'website', origin: 'https://form.example', source: 'user' })
    const { inForce } = resolveRows([row(site), row(general)], ['https://form.example'])
    expect(inForce.map((r) => r.rule.id)).toEqual([site.id])
  })
})
