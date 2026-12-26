// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD7: a question about a connected app names WHAT it is about (titles, keys, ids, recipients, amounts: read from the call's arguments by the runtime): a batch says how many it touches and lists them.
import { describe, expect, it } from 'vitest'
import type { ApprovalRequest } from '@contracts'
import { renderApproval } from './templates'

const card = (values: ApprovalRequest['values']) => renderApproval({ tpl: 't', actionClass: 'connector_write', values, origin: 'mcp:notion' })

describe('the connector question names its items', () => {
  it('one page: "Affects" lists it; two pages say how many', () => {
    expect(card({ connectorName: 'notion', toolTitle: 'Delete pages', items: '“Plan” (0b1c2d3e…0010)', itemCount: 1 }).rows.find(r => r.label === 'Affects')!.value).toBe('“Plan” (0b1c2d3e…0010)')
    expect(card({ connectorName: 'notion', toolTitle: 'Delete pages', items: '“Plan” (0b1c2d3e…0010)\n“Notes” (0b1c2d3e…0011)', itemCount: 2 }).rows.find(r => r.label === 'Affects')!.value).toBe('2: “Plan” (0b1c2d3e…0010); “Notes” (0b1c2d3e…0011)')
  })
  it('a batch of twelve lists the first six and says "… and 6 more"', () => {
    const items = Array.from({ length: 6 }, (_, i) => `page-${i + 1}`).join('\n')
    expect(card({ connectorName: 'notion', toolTitle: 'Delete pages', items, itemCount: 12, itemMore: 6 }).rows.find(r => r.label === 'Affects')!.value).toBe('12: page-1; page-2; page-3; page-4; page-5; page-6; … and 6 more')
  })
  it('a call that names nothing has no such row', () => {
    expect(card({ connectorName: 'notion', toolTitle: 'Create pages', argList: 'query: x' }).rows.some(r => r.label === 'Affects')).toBe(false)
  })
})
