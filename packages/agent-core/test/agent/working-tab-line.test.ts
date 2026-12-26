// SPDX-License-Identifier: AGPL-3.0-only
// UX3 a4 (one working tab per chat): the lead works in ONE tab of its own and reuses it, opens a second tab only when two pages are needed at the same moment or the person asks, and never cycles
// between several tabs of one site (the founder's real run: 3 Amazon tabs, 17 switches, slower than one tab). The sentence stands alone: it does not depend on the helper paragraph.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent'
import { WORKING_TAB_LINE, WORKING_TAB_LINE_COMPACT } from '../../src/agent/prompt'

const names = ['tabs', 'navigate', 'read', 'run_parallel']

describe('UX3 a4: the lead works in ONE tab and reuses it', () => {
  it('the prompt says so, and the old "open every page in a new tab" instruction is gone', () => {
    for (const runKind of ['interactive', 'scheduled'] as const) {
      const text = buildSystemPrompt({ runKind, toolNames: names } as never)
      expect(text, runKind).toContain(WORKING_TAB_LINE)
      expect(text).not.toContain('open the page in a new tab with tabs (open every page you need in ONE step)')
      expect(text).not.toContain('(open both tabs, ')
    }
    expect(WORKING_TAB_LINE).toMatch(/ONE tab of your own/)
    expect(WORKING_TAB_LINE).toMatch(/navigate that same tab to the next page/)
    expect(WORKING_TAB_LINE).toMatch(/second tab only when the task truly needs two pages at the same moment/)
    expect(WORKING_TAB_LINE).toMatch(/or the person asks for it/)
    expect(WORKING_TAB_LINE).toMatch(/never cycle between several tabs of one site/)
  })

  it('the rule that the page the person looks at is never sent to another site stays', () => {
    const text = buildSystemPrompt({ runKind: 'interactive', toolNames: names } as never)
    expect(text).toMatch(/never send it to a different site \(that is refused\)/)
    expect(text).toMatch(/open your own tab for that site instead/)
  })

  it('the one-tab sentence stands without the helper paragraph: it is there with and without the helper tool', () => {
    const withHelpers = buildSystemPrompt({ runKind: 'interactive', toolNames: names } as never)
    const without = buildSystemPrompt({ runKind: 'interactive', toolNames: ['tabs', 'navigate', 'read'] } as never)
    expect(without).toContain(WORKING_TAB_LINE)
    expect(withHelpers).toContain(WORKING_TAB_LINE)
    expect(withHelpers).toContain(without.split('\n').find((l) => l.includes(WORKING_TAB_LINE))!) // the same browsing line either way
  })

  it('a chat-only conversation has no browsing section, so no tab rule', () => {
    const text = buildSystemPrompt({ runKind: 'interactive', mode: 'chat', toolNames: [] } as never)
    expect(text).not.toContain(WORKING_TAB_LINE)
  })

  it('the compact prompt carries it too', () => {
    const text = buildSystemPrompt({ runKind: 'interactive', toolNames: names, compact: true } as never)
    expect(text).toContain(WORKING_TAB_LINE_COMPACT)
    expect(WORKING_TAB_LINE_COMPACT).toMatch(/never cycle between several tabs of one site/)
  })

  it('a helper keeps its own instruction (open its page in a tab of its own): the one-tab sentence is the lead\'s', () => {
    const text = buildSystemPrompt({ runKind: 'worker', toolNames: ['tabs', 'read'] } as never)
    expect(text).not.toContain(WORKING_TAB_LINE)
    expect(text).toContain('Open the page in a new tab with tabs (open every page you need in ONE step).')
  })
})
