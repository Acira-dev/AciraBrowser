// SPDX-License-Identifier: AGPL-3.0-only
// UX pass FB (U3-17 / U2-08): the plan card lists the rule in force for each kind of action, never two that contradict each other.
import { describe, expect, it } from 'vitest'
import type { ActionClass, CardRow, Decision, Rule } from '@contracts'
import { resolveRows } from './cardRows'

let n = 0
const rule = (actionClass: ActionClass, decision: Decision, over: Partial<Rule> = {}): Rule => ({ id: `r${++n}`, revision: 1, layer: 'default', scope: 'general', actionClass, decision, locked: false, source: 'acira_default', createdAt: 0, ...over })
const row = (r: Rule, extra: Partial<CardRow> = {}): CardRow => ({ rule: r, provenance: r.layer === 'task' ? 'ai_suggestion' : r.layer === 'user' ? 'your_default' : 'acira_default', suggested: false, ...extra })
const ids = (rows: CardRow[]) => rows.map(r => r.rule.id)

describe('resolveRows: one row per kind of action, the one in force', () => {
  it('U3-17: a saved Block on the site replaces the general default Ask for the same kind of action', () => {
    const saved = rule('submit_form', 'block', { layer: 'user', scope: 'website', origin: '*.qua-fx.test', source: 'user' })
    const def = rule('submit_form', 'ask')
    const cred = rule('credential_entry', 'block', { layer: 'floor', locked: true })
    const { inForce } = resolveRows([row(saved), row(def), row(cred, { lockedReason: 'Always on.' })], ['http://qua-fx.test:56193'])
    expect(ids(inForce)).toEqual([saved.id, cred.id])
  })

  it('U2-08: the model\'s tighter Ask replaces the default Allow it would contradict', () => {
    const ask = rule('input_text', 'ask', { layer: 'task', source: 'ai_suggested' })
    const def = rule('input_text', 'allow')
    const { inForce } = resolveRows([row(ask), row(def)], ['https://shop-fx.test'])
    expect(ids(inForce)).toEqual([ask.id])
  })

  it('a saved Block is never replaced by a task rule, and a task Allow does not lower a locked default', () => {
    const blk = rule('delete', 'block', { layer: 'user', scope: 'website', origin: 'https://a.test', source: 'user' })
    const tAsk = rule('delete', 'ask', { layer: 'task', source: 'from_message' })
    expect(ids(resolveRows([row(blk), row(tAsk)], ['https://a.test']).inForce)).toEqual([blk.id])
    const lockedAsk = rule('purchase', 'ask', { layer: 'floor', locked: true })
    const tAllow = rule('purchase', 'allow', { layer: 'task', source: 'from_message' })
    expect(ids(resolveRows([row(lockedAsk, { lockedReason: 'Asked every time.' }), row(tAllow)], ['https://a.test']).inForce)).toEqual([lockedAsk.id])
  })

  it('a saved website Allow beats the general default Ask (the more specific rule wins), but only on that site', () => {
    const site = rule('submit_form', 'allow', { layer: 'user', scope: 'website', origin: 'https://a.test', source: 'user' })
    const def = rule('submit_form', 'ask')
    expect(ids(resolveRows([row(site), row(def)], ['https://a.test']).inForce)).toEqual([site.id])
    // with a second site the default still governs it, so both stay (each row says where it applies)
    expect(ids(resolveRows([row(site), row(def)], ['https://a.test', 'https://b.test']).inForce).sort()).toEqual([site.id, def.id].sort())
  })

  it('rows for different sites, and element rules, are never merged', () => {
    const a = rule('submit_form', 'block', { layer: 'user', scope: 'website', origin: 'https://a.test', source: 'user' })
    const b = rule('submit_form', 'allow', { layer: 'user', scope: 'website', origin: 'https://b.test', source: 'user' })
    const e1 = rule('click', 'ask', { layer: 'user', scope: 'element', element: { origin: 'https://a.test', namePattern: 'Add to cart' }, source: 'user' })
    const e2 = rule('click', 'block', { layer: 'user', scope: 'element', element: { origin: 'https://a.test', namePattern: 'Buy' }, source: 'user' })
    expect(ids(resolveRows([row(a), row(b), row(e1), row(e2)], ['https://a.test', 'https://b.test']).inForce)).toEqual([a.id, b.id, e1.id, e2.id])
  })

  it('suggestions are off: they are offered, not in force, and an offer that repeats what is in force is dropped', () => {
    const def = rule('submit_form', 'ask')
    const looser = rule('submit_form', 'allow', { layer: 'task', source: 'ai_suggested' })
    const same = rule('input_text', 'allow', { layer: 'task', source: 'ai_suggested' })
    const input = rule('input_text', 'allow')
    const r = resolveRows([row(def), row(looser, { suggested: true }), row(input), row(same, { suggested: true })], [])
    expect(ids(r.inForce)).toEqual([def.id, input.id])
    expect(ids(r.offered)).toEqual([looser.id])
  })

  it('with a wildcard saved rule the host of the task still matches it', () => {
    const wild = rule('submit_form', 'block', { layer: 'user', scope: 'website', origin: '*.qua-fx.test', source: 'user' })
    const def = rule('submit_form', 'ask')
    expect(ids(resolveRows([row(def), row(wild)], ['https://www.qua-fx.test']).inForce)).toEqual([wild.id])
  })
})

// RA-2 (real-model run, t08): the card's three groups never show one kind of action twice. The core names the rows another row overrides (policy/card.ts shadowedRowIds); the panel does not draw them.
import { decisionGroups } from './PermissionCard'
describe('decisionGroups: a kind of action is in ONE group', () => {
  it('the general default Ask under a "You asked" Allow on the named site is not drawn: Submit a form is only under "Will do without asking"', () => {
    const asked = rule('submit_form', 'allow', { layer: 'task', scope: 'website', origin: 'https://httpbin.org', source: 'from_message' })
    const def = rule('submit_form', 'ask')
    const cred = rule('credential_entry', 'block', { layer: 'floor', locked: true })
    const card = { cardId: 'c', runId: 'r', revision: 1, sites: ['https://httpbin.org'], profiles: [], hiddenDefaults: 0, state: 'draft' as const, rows: [row(asked, { provenance: 'from_message' }), row(def), row(cred)], shadowed: [def.id] }
    const groups = decisionGroups(card)
    const where = (id: string) => groups.filter(g => g.rows.some(r => r.row.rule.id === id)).map(g => g.key)
    expect(where(asked.id)).toEqual(['allow'])
    expect(where(def.id)).toEqual([])
    expect(where(cred.id)).toEqual(['block'])
    // without the core's list nothing is hidden (an older core): every row stays on screen
    expect(decisionGroups({ ...card, shadowed: undefined }).flatMap(g => g.rows)).toHaveLength(3)
  })

  // land6b: FIX-4's fold ("Elsewhere: asks first" on the "You asked" row) and RA-2's shadowed rows meet in the same function; neither may lose a kind of action or draw it twice
  it('a general row that is shadowed AND folded gives the "Elsewhere" line, a "You asked" row that is itself shadowed folds nothing away, and no class sits in two groups', () => {
    const asked = rule('submit_form', 'allow', { layer: 'task', scope: 'website', origin: 'https://form.example', source: 'from_message' })
    const def = rule('submit_form', 'ask')
    const base = { cardId: 'c', runId: 'r', revision: 1, sites: ['https://form.example'], profiles: [], hiddenDefaults: 0, state: 'draft' as const }
    const yourAsk = (r: Rule) => row(r, { source: 'your_request' })
    // the usual card: the general Ask is shadowed by the person's Allow; it is not drawn, and its decision is said once on the Allow row
    const usual = decisionGroups({ ...base, rows: [yourAsk(asked), row(def)], shadowed: [def.id] })
    expect(usual.map(g => g.key)).toEqual(['allow'])
    expect(usual[0]!.rows.map(r => [r.row.rule.id, r.elsewhere])).toEqual([[asked.id, 'ask']])
    // the person's Allow lost to a locked general Ask (core: asked is shadowed): the Ask that WINS stays drawn, the lost Allow is not, and the Allow does not fold the Ask away
    const locked = rule('submit_form', 'ask', { layer: 'floor', locked: true })
    const lost = decisionGroups({ ...base, rows: [yourAsk(asked), row(locked, { lockedReason: 'Asked every time.' })], shadowed: [asked.id] })
    expect(lost.flatMap(g => g.rows.map(r => [g.key, r.row.rule.id]))).toEqual([['ask', locked.id]])
    // without the core's list (an older core) the fold still applies and nothing is drawn twice
    const kinds = decisionGroups({ ...base, rows: [yourAsk(asked), row(def)] }).flatMap(g => g.rows.map(r => r.row.rule.actionClass))
    expect(kinds).toEqual(['submit_form'])
  })
})
