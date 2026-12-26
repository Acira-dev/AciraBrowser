// SPDX-License-Identifier: AGPL-3.0-only
// @vitest-environment jsdom
// A surface that cannot show every material fact whole must not offer Allow; the computer card opens the whole values behind "Show all".
import { render } from '@testing-library/react'
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { detailRows, shownWholeOnPhone } from '../../phone/templates'
import { ApprovalCard } from './ApprovalCard'
import { renderApproval } from './templates'

describe('the phone page draws every fact', () => {
  const click = { tool: 'act', kind: 'click', role: 'button', name: 'Send', label: 'Send', url: 'https://shop.test/a', page: 'https://shop.test', site: 'https://shop.test' }
  it('a hidden recipient and any new value are rows, however many other values there are', () => {
    const values = { ...click, hiddenRecipient: 'bcc field', newFact1: 'a', newFact2: 'b', newFact3: 'c' }
    const labels = detailRows(values).map(([label]) => label)
    for (const wanted of ['Hidden Recipient', 'New Fact1', 'New Fact2', 'New Fact3', 'Name', 'Site']) expect(labels).toContain(wanted)
    expect(shownWholeOnPhone({ values })).toBe(true)
  })
  it('a fact the page cannot draw means no Allow', () => {
    expect(shownWholeOnPhone({ values: { ...click, somethingNew: ['a'] as unknown as string } })).toBe(false)
  })
})

const request = (values: ApprovalRequest['values'], choices: ApprovalRequest['choices']): ApprovalRequest =>
  ({
    id: 'a1', runId: 'r1', workerId: 'root', digest: 'd', actionClass: 'delete', tpl: 'approval.delete', whyTpl: '', origin: 'https://drive.test', ruleIds: [], notInRequest: false,
    profile: { profileId: 'p', label: 'A', name: 'Personal' }, values, choices,
  }) as unknown as ApprovalRequest

describe('the computer card', () => {
  it('"Show all" holds every deleted name, whole', () => {
    const names = [...Array.from({ length: 6 }, (_, i) => `file ${i}`), `${'n'.repeat(200)} LAST`]
    const r = renderApproval(request({ kind: 'click', objectState: 'read', object: names.join('\n'), objectCount: names.length }, ['allow_once', 'deny']))
    const full = r.rows.find((row) => row.full?.includes('file 5'))?.full
    expect(full).toContain(`${'n'.repeat(200)} LAST`)
  })

  it('"Show all" holds the whole connector items and the whole statement of an outside agent', () => {
    const r = renderApproval(request({ kind: 'connector', items: 'short line', itemsAll: 'short line\nthe seventh item', agentTask: `${'w '.repeat(300)}LAST` }, ['allow_once', 'deny']))
    expect(r.rows.some((row) => row.full?.includes('the seventh item'))).toBe(true)
    expect(r.rows.some((row) => row.full?.includes('LAST'))).toBe(true)
  })

  it('has no Allow button when the question does not offer to allow', () => {
    const { container } = render(<ApprovalCard approval={request({ kind: 'click' }, ['deny', 'deny_note'])} autoFocus={false} />)
    expect(container.querySelector('[data-choice="allow_once"]')).toBeNull()
    expect(container.querySelector('[data-choice="deny"]')).not.toBeNull()
  })

  it('keeps it when it does', () => {
    const { container } = render(<ApprovalCard approval={request({ kind: 'click' }, ['allow_once', 'deny'])} autoFocus={false} />)
    expect(container.querySelector('[data-choice="allow_once"]')).not.toBeNull()
  })
})
