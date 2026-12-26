// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C19 (agent UI pass): the "Always allow ..." choice of the More menu and the vault card's "Fills" row are in the person's language, not an English phrase inside a translated sentence.
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C19: the More menu in German', () => {
  it('names the kind of action in German', { timeout: 30000 }, async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('de')
    const { alwaysLabel } = await import('./ApprovalCard')
    const label = alwaysLabel('shop.test', 'submit_form')
    expect(label).toBe('Absenden von Formularen auf shop.test immer erlauben')
    expect(alwaysLabel('shop.test', 'click')).not.toMatch(/clicking/)
  })
  it('English stays as it was', { timeout: 30000 }, async () => {
    const { alwaysLabel } = await import('./ApprovalCard')
    expect(alwaysLabel('shop.test', 'submit_form')).toBe('Always allow submitting forms on shop.test')
  })
})
