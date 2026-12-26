// SPDX-License-Identifier: AGPL-3.0-only
// EXEC5b item 1: work discipline replaces "retry at most once / stop after 2-3 failures"; dropdown, autocomplete and date-picker rules; every safety sentence stays.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt, WIDGET_LINES, WORK_DISCIPLINE_LINES } from '../../src/agent/prompt'
import { NUDGE_ERRORS } from '../../src/runtime/loop-guards'

const tools = ['snapshot', 'read', 'note', 'track', 'tabs', 'act']

describe('work discipline in the browsing prompt', () => {
  it('the old give-up rule is gone and the new rules are in (lead and helper)', () => {
    for (const runKind of [undefined, 'worker'] as const) {
      const p = buildSystemPrompt({ toolNames: tools, ...(runKind ? { runKind, workerBrief: 'count' } : {}) } as never)
      expect(p).not.toContain('retry at most once')
      expect(p).not.toContain('After 2-3 failed attempts')
      expect(p).toContain('work out WHY from what the tool result says')
      expect(p).toContain('try a DIFFERENT route')
      expect(p).toContain('Never repeat what the page just rejected')
      expect(p).toContain('do not type the same value again into a field that refused it')
      expect(p).toContain('only after you have tried clearly DIFFERENT approaches')
      expect(p).toContain('say exactly what you tried')
      expect(p).toContain('complete AND checked')
    }
  })
  it('dropdown, autocomplete and date-picker rules are in', () => {
    const p = buildSystemPrompt({ toolNames: tools } as never)
    expect(p).toContain('Never invent an option the list does not show')
    expect(p).toContain('pick one by its visible text')
    expect(p).toContain('CHOOSE one from the list that appeared')
    expect(p).toContain('Date pickers: if the field takes text, type the date')
    expect(WIDGET_LINES).toHaveLength(3)
    expect(WORK_DISCIPLINE_LINES.length).toBeLessThanOrEqual(6)
  })
  it('no vendor name; the safety sentences of the browsing section are untouched', () => {
    for (const l of [...WORK_DISCIPLINE_LINES, ...WIDGET_LINES]) expect(l).not.toMatch(/skyvern|hermes|nanobrowser|openai|anthropic|claude|gemini/i)
    const p = buildSystemPrompt({ toolNames: tools } as never)
    expect(p).toContain('never send it to a different site (that is refused)')
    expect(p).toContain('reject / necessary only, never accept all')
    expect(p).toContain('Never end a turn by announcing what you will do next')
    expect(p).toContain('Report only values you saw in a tool result')
    expect(p).toContain('Do not ask the user for permission to retry or to continue')
  })
  it('the engine sentence after five failed calls no longer says "stop trying new things": it reports what was tried', () => {
    expect(NUDGE_ERRORS).not.toMatch(/Stop trying new things/)
    expect(NUDGE_ERRORS).toMatch(/exactly what you tried/)
  })
})
