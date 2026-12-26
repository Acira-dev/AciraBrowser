// SPDX-License-Identifier: AGPL-3.0-only
// EXEC2 port D: the short reliability rules are in the browsing prompt (lead and helper, not plain chat); no existing safety wording was removed.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, RELIABILITY_LINES } from '../../src/agent/prompt'

describe('reliability rules in the system prompt', () => {
  const tools = ['snapshot', 'read', 'note', 'track', 'tabs', 'act']
  it('there are at most 12 lines, each one sentence-sized, with no vendor name', () => {
    expect(RELIABILITY_LINES.length).toBeLessThanOrEqual(12)
    for (const l of RELIABILITY_LINES) {
      expect(l.length).toBeLessThan(260)
      expect(l).not.toMatch(new RegExp(['nano', 'browser-use', 'skyvern', 'stagehand', 'browser' + 'os', 'openai', 'anthropic', 'claude', 'gemini'].join('|'), 'i'))
    }
  })

  it('the lead and a helper both get every rule: look after acting, the Effect word, field read-back, never drop records, partial is not success, collect in one call, no second sign-in', () => {
    for (const runKind of [undefined, 'worker'] as const) {
      const p = buildSystemPrompt({ toolNames: tools, ...(runKind ? { runKind, workerBrief: 'count' } : {}) } as never)
      expect(p).toContain('Always look after you act, then decide')
      expect(p).toContain('"Effect:" word')
      expect(p).toContain('read what the field says it now holds')
      expect(p).toContain('never drop records')
      expect(p).toContain('Partial is not success')
      expect(p).toContain('one collecting call over many open-and-read pairs')
      expect(p).toContain('do not start a new sign-in')
    }
  })

  it('plain chat (no browsing) is not given them, and the safety wording of the browsing section is all still there', () => {
    expect(buildSystemPrompt({ mode: 'chat', toolNames: [] } as never)).not.toContain('Partial is not success')
    const p = buildSystemPrompt({ toolNames: tools } as never)
    for (const kept of ['Never end a turn by announcing', 'Report only values you saw in a tool result', 'Never report an action as done without evidence', 'never accept all', 'Acira has a policy engine outside of you', 'No independent goals']) expect(p, kept).toContain(kept)
  })
})
