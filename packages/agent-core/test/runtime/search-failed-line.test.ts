// SPDX-License-Identifier: AGPL-3.0-only
// REVIEW (review F4): a web search that did not go through (no engine answered: delivery not_sent, code navigation_failed) read "Searched the web" in the work log. It now says it did not go through, with the plain reason.
import { describe, expect, it } from 'vitest'
import { sayEnglish } from '../../src/say'
import { notDoneSay } from '../../src/runtime/summary'

const search = { tool: 'search', kind: 'meta' as const, effect: 'read' as const }

describe('a web search that did not go through', () => {
  it('says so, with the reason', () => {
    const s = notDoneSay(search as never, { delivery: 'not_sent', code: 'navigation_failed' })
    expect(s && sayEnglish(s)).toBe('Did not search the web: no search engine answered')
  })
  it('a search that was blocked by Acira keeps its own sentence', () => {
    const s = notDoneSay(search as never, { delivery: 'not_sent', verdict: 'block', code: 'blocked_by_policy' })
    expect(s && sayEnglish(s)).toMatch(/^(Did not|Blocked|Tried)/)
    expect(s && sayEnglish(s)).not.toMatch(/no search engine answered/)
  })
  it('a search that worked, or whose outcome is unknown, is still not "not done"', () => {
    expect(notDoneSay(search as never, { delivery: 'done' })).toBeUndefined()
    expect(notDoneSay(search as never, { delivery: 'unknown', code: 'navigation_failed' })).toBeUndefined()
  })
  it('other meta tools that fail are still not "not done", and a page step keeps "on this page"', () => {
    expect(notDoneSay({ tool: 'history_search', kind: 'meta', effect: 'read' } as never, { delivery: 'not_sent', code: 'navigation_failed' })).toBeUndefined()
    const nav = notDoneSay({ tool: 'navigate', kind: 'navigate', effect: 'write' } as never, { delivery: 'not_sent', code: 'navigation_failed' })
    expect(nav && sayEnglish(nav)).toMatch(/could not be done on this page/)
  })
})
