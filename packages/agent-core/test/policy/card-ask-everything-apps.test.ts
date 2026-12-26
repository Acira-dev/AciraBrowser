// SPDX-License-Identifier: AGPL-3.0-only
// Agent UI pass (cards, C4): "Ask me before everything" is a rule of the person's that always wins, so the task card promises nothing without asking: not a site row, and not a connected-app row
// or a named site-to-site flow either (both started as Allow). Edits the person makes on the card still go through (Block stays a Block), and a card without the rule is as before.
import { describe, expect, it } from 'vitest'
import type { Rule } from '../../src/contracts'
import { buildPermissionCard } from '../../src/policy/card'
import { taskIntent } from '../../src/policy/intent'
import type { ConnectedApp } from '../../src/mcp/tool-family'
import { rule } from './helpers'

const LINEAR: ConnectedApp = { slug: 'linear', name: 'Linear', aliases: ['linear'], verified: true, readOnly: false, families: ['read', 'create', 'update', 'delete'], noun: 'issues' } as ConnectedApp
const MSG = 'Find the price of the Hario V60 on amazon.com and put it in a new row of my sheet on sheets.google.com, and in Linear create an issue about it'
const everythingAsk = (): Rule => rule({ id: 'user.everything.ask', decision: 'ask' })
const build = (savedRules: Rule[], previous?: unknown) => {
  const i = taskIntent(MSG)
  return buildPermissionCard({ runId: 'r1', userMessage: MSG, proposals: [], sites: i.sites, profiles: [], homeProfileId: 'p1', engineClasses: i.actionClasses, raisedBy: 'engine', posture: 'ask_first', now: 1, apps: [LINEAR], savedRules, ...(previous ? { previous } : {}) } as never)
}

describe('C4: ask-before-everything on the task card\'s apps and flows', () => {
  it('without the rule the app row and the named flow start as Allow (so the rest proves something)', () => {
    const card = build([])
    expect(card.apps?.[0]?.decision).toBe('allow')
    expect(card.flows?.length).toBeGreaterThan(0)
    expect(card.flows!.every((f) => f.decision === 'allow')).toBe(true)
  })
  it('with the rule no app row and no flow row is an Allow', () => {
    const card = build([everythingAsk()])
    expect(card.apps?.length).toBeGreaterThan(0)
    expect(card.flows?.length).toBeGreaterThan(0)
    expect(card.apps!.map((a) => a.decision)).not.toContain('allow')
    expect(card.flows!.map((f) => f.decision)).not.toContain('allow')
  })
  it('a Block the person set on a row survives the next revision', () => {
    const first = build([everythingAsk()])
    const blocked = { ...first, apps: first.apps!.map((a) => ({ ...a, decision: 'block' as const })), flows: first.flows!.map((f) => ({ ...f, decision: 'block' as const })) }
    const next = build([everythingAsk()], blocked)
    expect(next.apps!.every((a) => a.decision === 'block')).toBe(true)
    expect(next.flows!.every((f) => f.decision === 'block')).toBe(true)
  })
})
