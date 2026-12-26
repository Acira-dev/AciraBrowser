// SPDX-License-Identifier: AGPL-3.0-only
// LONGRUN: only the lead keeps the task list; a helper is told to use notes, not a tool that would refuse it.
import { describe, expect, it } from 'vitest'
import { buildSystemPrompt } from '../../src/agent/prompt'
describe('worker prompt', () => {
  it('a helper is not told to use the lead\'s task list', () => {
    const p = buildSystemPrompt({ runKind: 'worker', workerBrief: 'count', toolNames: ['snapshot', 'read', 'note', 'track', 'set_progress'] } as never)
    expect(p.includes('call track FIRST')).toBe(false)
    expect(p).toMatch(/call note right after/)
    expect(buildSystemPrompt({ toolNames: ['snapshot', 'read', 'note', 'track'] } as never)).toMatch(/call track FIRST/)
  })
})
