// SPDX-License-Identifier: AGPL-3.0-only
// FILL1 (REAL24): a Search-box FILL whose action class is nav_with_data is a typing question, not "Open a link that carries data?". The class (and every rule that reads it) is unchanged; only what the person reads.
import { describe, expect, it } from 'vitest'
import { renderApproval } from './templates'

const fill = (kind: string, extra: Record<string, unknown> = {}) => renderApproval({
  tpl: 'approval.nav_with_data', actionClass: 'nav_with_data', origin: 'https://www.walmart.com',
  values: { tool: 'act', kind, role: 'combobox', name: 'Search', label: 'Search', field: 'Search', text: '10.25 inch cast iron skillet', url: 'https://www.walmart.com/ip/x/1?from=/search', page: 'https://www.walmart.com', site: 'https://www.walmart.com', worker: 'Helper 1', form: 'Search: (empty)', ...extra },
} as never)

describe('FILL1 a fill / type on a nav_with_data step', () => {
  it('is titled as typing and says what is typed into, not "a link that carries data"', () => {
    for (const kind of ['fill', 'type']) {
      const r = fill(kind)
      expect(r.title).toBe('Type text')
      expect(r.summary).toBe('Type into “Search”')
      expect(`${r.title} ${r.summary}`).not.toMatch(/link|address|carries data/i)
    }
  })
  it('a press and a click on the same class keep the older wording', () => {
    expect(fill('click', { name: '', label: '' }).title).not.toBe('Type text')
    expect(fill('press').title).not.toBe('Type text')
  })
  it('a connector send keeps its own sentence', () => {
    const r = fill('fill', { connector: 'Notion' })
    expect(r.title).not.toBe('Type text')
  })
})
