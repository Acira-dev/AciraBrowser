// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// A button or link with a long name: the sentence quotes it cut at 80 characters, and a row of the card opens the name whole ("Show all").
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest, ProfileRef } from '@contracts'
import { renderApproval } from './templates'

const HOME: ProfileRef = { profileId: 'p1', label: 'A', name: 'Personal', home: true }
const click = (values: Record<string, unknown>): ApprovalRequest => ({
  id: 'a1', runId: 'r1', workerId: 'w0', principal: { kind: 'agent', chatId: 'c1' }, profile: HOME, actionClass: 'click', tpl: 'approval.click',
  values: { site: 'http://shop.test', kind: 'click', ...values }, origin: 'http://shop.test', ruleIds: [], whyTpl: 'why.rule.ask', digest: 'd', choices: ['allow_once', 'deny'], notInRequest: false,
} as unknown as ApprovalRequest)

const WHOLE = `Add to cart and agree that ${'the seller may charge more '.repeat(8)}for shipping`

describe('a control with a long name', () => {
  it('is quoted cut in the sentence and shown whole in a row that opens', () => {
    const cut = `${WHOLE.slice(0, 79)}…`
    const view = renderApproval(click({ name: cut, label: cut, nameWhole: WHOLE, shortened: 'name,label' }))
    expect(view.summary).toContain(cut)
    const row = view.rows.find(r => r.label === 'Control')
    expect(row).toBeDefined()
    expect(JSON.stringify(row)).toBe(JSON.stringify({ id: 'control', label: 'Control', value: cut, full: WHOLE }))
  })
  it('a short name has no such row', () => {
    const view = renderApproval(click({ name: 'Add to cart', label: 'Add to cart' }))
    expect(view.rows.find(r => r.label === 'Control')).toBeUndefined()
  })
})
