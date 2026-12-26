// SPDX-License-Identifier: AGPL-3.0-only
// VAULT2 feature 2: no picture of a page that shows a value the vault typed (a hostile page copies it where the field blanking cannot know), and no page read when the vault typed nothing.
import { describe, expect, it, vi } from 'vitest'
import type { BrowserHost } from '../../src/contracts'
import { createContentGuard } from '../../src/policy/guard'
import { pageShowsFilledValue, setFilledValuesProbe, setTextScrubber } from '../../src/tools/secrets'

const PW = 'Mirr0r-pass-4471!'
const host = {} as BrowserHost
const pageWith = (text: string | Error) => {
  const evaluate = vi.fn(async () => {
    if (text instanceof Error) throw text
    return { result: { value: text } }
  })
  return { page: { api: { Runtime: { evaluate } } }, evaluate }
}
const wire = (typed: boolean) => {
  const guard = createContentGuard()
  if (typed) guard.registerSecret('run-1', PW, { tabId: 'tab-1' })
  setTextScrubber(host, (t) => guard.scrub(t))
  setFilledValuesProbe(host, () => guard.hasFilled?.() === true)
}

describe('pageShowsFilledValue', () => {
  it('is false at once, with no page read, while the vault has typed nothing', async () => {
    wire(false)
    const p = pageWith(`Welcome ${PW}`)
    expect(await pageShowsFilledValue(host, p.page)).toBe(false)
    expect(p.evaluate).not.toHaveBeenCalled()
  })
  it('is true when the page shows the value in any shape (case-changed, spelled out)', async () => {
    wire(true)
    for (const text of [`Welcome ${PW}`, PW.toLowerCase(), [...PW].join(' '), `title\n${PW.toUpperCase()}`]) expect(await pageShowsFilledValue(host, pageWith(text).page), text).toBe(true)
  })
  it('is false for a page that does not show it (a normal logged-in page keeps its screenshots)', async () => {
    wire(true)
    expect(await pageShowsFilledValue(host, pageWith('Your orders. Total $41.00. Welcome back, Riley.').page)).toBe(false)
  })
  it('fails closed: a page that cannot be read counts as showing it', async () => {
    wire(true)
    expect(await pageShowsFilledValue(host, pageWith(new Error('frozen')).page)).toBe(true)
  })
})
