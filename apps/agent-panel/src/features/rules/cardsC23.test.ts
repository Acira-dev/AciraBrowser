// SPDX-License-Identifier: AGPL-3.0-only
// C23 (agent UI pass): the Rules page's revision list ("Created by you · 5 min ago") and its times are catalog words, not English.
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C23: revision list and times in the person\'s language', () => {
  it('times read in German', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { timeAgo } = await import('./model')
    const now = 1_800_000_000_000
    expect(timeAgo(now - 5 * 60_000, now)).toBe('vor 5 Min.')
    expect(timeAgo(now - 30_000, now)).toBe('gerade eben')
    expect(timeAgo(now - 3 * 86_400_000, now)).toBe('vor 3 Tagen')
    expect(timeAgo(undefined, now)).toBe('nie')
  })
  it('the revision line has no English words in the source', () => {
    const src = readFileSync(new URL('./RulesSettings.tsx', import.meta.url), 'utf8')
    expect(src).not.toMatch(/'Created'|'Changed'|'Restored'|'an approval'|'a rules card'|\} by \{/)
  })
})
