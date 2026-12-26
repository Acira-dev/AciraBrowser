// SPDX-License-Identifier: AGPL-3.0-only
// R101 CARD6 (real Amazon, own9: opening a new tab never returned and the run sat for 3.5 minutes): the wait for a new tab's page is bounded, also against a page that never answers a call.
import { describe, expect, it } from 'vitest'
import { waitForPageLoaded } from '../../src/tools/tabs'

const page = (evaluate: () => Promise<unknown>, getSession?: () => Promise<unknown>) => ({ getSession: getSession ?? (async () => ({ session: { Runtime: { evaluate } } })) }) as never

describe('R101 CARD6: the new-tab wait never outlasts its cap', () => {
  it('a page whose evaluate never answers: false after the cap, not never', async () => {
    const t0 = Date.now()
    expect(await waitForPageLoaded(page(() => new Promise(() => {})), new AbortController().signal, 300)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1500)
  })
  it('a session that never attaches: false after the cap', async () => {
    const t0 = Date.now()
    expect(await waitForPageLoaded(page(async () => ({}), () => new Promise(() => {})), new AbortController().signal, 300)).toBe(false)
    expect(Date.now() - t0).toBeLessThan(1500)
  })
  it('an error page ends the wait at once (as before)', async () => {
    expect(await waitForPageLoaded(page(async () => ({ result: { value: 'chrome-error://chromewebdata/' } })), new AbortController().signal, 300)).toBe(true)
  })
})
