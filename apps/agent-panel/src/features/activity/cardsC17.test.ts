// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C17 (agent UI pass): the Activity page's own words (day labels, how a row ended) come from the catalogs, so another language is not left with English.
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C17: Activity in German', () => {
  it('day labels and decision words are German', async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const m = await import('./model')
    expect(m.dayLabel(Date.now())).toBe('Heute')
    expect(m.DECISION_WORD.blocked).toBe('Blockiert')
    expect(m.DECISION_WORD.allowed).not.toBe('Allowed')
    expect(m.DECISION_WORD.quarantined).not.toBe('Quarantined')
  })
})
