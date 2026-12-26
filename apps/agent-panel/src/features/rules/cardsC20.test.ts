// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C20 (agent UI pass): the Rules page's site postures and the "what it would have changed" phrases come from the catalogs in every language.
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C20: Rules words in German', () => {
  it('site postures and past-case phrases are German', async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { POSTURE_WORD } = await import('./SitePosture')
    expect([POSTURE_WORD.allowed, POSTURE_WORD.blocked, POSTURE_WORD.sensitive]).not.toContain('Allowed')
    expect(POSTURE_WORD.blocked).not.toBe('Blocked')
    expect(POSTURE_WORD.sensitive).not.toBe('Sensitive')
    const { casePhrase } = await import('./RuleEffect')
    expect(casePhrase('subscribe')).not.toBe('Subscribed')
  })
})
