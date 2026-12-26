// @vitest-environment jsdom
// SPDX-License-Identifier: AGPL-3.0-only
// C22 (agent UI pass): "1 of 2" on a waiting question and "n of m" / "not run yet" on the Safety page are catalog words, not English glue.
import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(async () => { vi.resetModules(); await (await import('@browser/i18n')).setLocale('en') })

describe('C22: Safety and queue words in Japanese', () => {
  it('"not run yet" is the catalog\'s "Not run"', async () => {
    vi.resetModules()
    await (await import('@browser/i18n')).setLocale('ja')
    const { runLine } = await import('./model')
    expect(runLine('x', null)).not.toMatch(/not run yet/)
    const { tr } = await import('../../ui/tr')
    expect(tr('setup.counter', { n: 1, total: 2 })).not.toBe('1 of 2')
  })
})
