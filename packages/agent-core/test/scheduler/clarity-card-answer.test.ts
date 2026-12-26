// SPDX-License-Identifier: AGPL-3.0-only
// 14.12 clarity, FIX 4 (the team, 23 Dec 2026): a schedule or memory card answered by the person left no trace in the run's log (the panel learned the answer only from the call it made),
// so after a restart the card came back as "Waiting for your decision". The answer is now recorded in the PROPOSING run's log: schedule.answered (saved, with the new schedule's id, or not)
// and memory.answered (saved, with the note as stored, or not). An answer that fails records nothing.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createStore } from '../../src'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { MemoryService } from '../../src/memory/service'
import { Scheduler } from '../../src/scheduler'
import { fixedOffsetTz } from '../../src/scheduler/time'
import { memoryStore } from '../mcp/helpers'

const dirs: string[] = []
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }) })

function schedulerRig() {
  const dir = mkdtempSync(join(tmpdir(), 'clarity-answer-'))
  dirs.push(dir)
  const store = createStore({ dir })
  const clock = { t: Date.UTC(2026, 11, 23, 7, 0), now() { return this.t } }
  const runtime = { startRun: vi.fn(async () => ({ runId: 'run_s', chatId: 'chat_s' })), emit: vi.fn(), onEvent: () => () => undefined, chatIdOf: () => 'chat_1', startExternalRun: vi.fn(), appliedCard: vi.fn(() => undefined) }
  const s = new Scheduler({ store, runtime: runtime as never, clock, tz: fixedOffsetTz(0) })
  return { s, runtime }
}
const input = { title: 'Reddit replies', prompt: 'Reply to the new comments under my post', profileId: 'p', spec: { kind: 'weekly', day: 1, hour: 9, minute: 5 } } as never
const answers = (runtime: { emit: ReturnType<typeof vi.fn> }, type: string) => runtime.emit.mock.calls.map((c) => c[0] as Record<string, unknown>).filter((e) => e.type === type)

describe('FIX 4: a schedule card\'s answer is recorded in the proposing run\'s log', () => {
  it('Save records schedule.answered with the new schedule\'s id, in the run and chat that proposed it', () => {
    const { s, runtime } = schedulerRig()
    const p = s.propose(input, { runId: 'run_chat', chatId: 'chat_1' })
    const saved = s.answerProposal({ proposalId: p.proposalId, save: true, confirmPrompt: 'Reply to the new comments under my post' })!
    expect(answers(runtime, 'schedule.answered')).toEqual([{ type: 'schedule.answered', runId: 'run_chat', chatId: 'chat_1', proposalId: p.proposalId, saved: true, scheduleId: saved.id }])
  })
  it('Don\'t save records schedule.answered with saved: false', () => {
    const { s, runtime } = schedulerRig()
    const p = s.propose(input, { runId: 'run_chat', chatId: 'chat_1' })
    expect(s.answerProposal({ proposalId: p.proposalId, save: false })).toBeUndefined()
    expect(answers(runtime, 'schedule.answered')).toEqual([{ type: 'schedule.answered', runId: 'run_chat', chatId: 'chat_1', proposalId: p.proposalId, saved: false }])
  })
  it('an answer that is refused (the exact text was not confirmed) records nothing, and the card stays open', () => {
    const { s, runtime } = schedulerRig()
    const p = s.propose(input, { runId: 'run_chat', chatId: 'chat_1', untrusted: true })
    expect(() => s.answerProposal({ proposalId: p.proposalId, save: true })).toThrow()
    expect(answers(runtime, 'schedule.answered')).toEqual([])
    expect(s.pendingProposals().map((x) => x.id)).toEqual([p.proposalId])
  })
})

describe('FIX 4: a memory card\'s answer is recorded the same way', () => {
  function memoryRig() {
    const store = memoryStore()
    const rt = createLocalRuntime({ store })
    rt.runs.set('run1', {} as never)
    const mem = new MemoryService({ store, runtime: rt, clock: { now: () => 1000 } })
    return { rt, mem }
  }
  it('Save records memory.answered with the note as it was stored (an edit included)', () => {
    const { rt, mem } = memoryRig()
    const p = mem.propose('Prefers aisle seats', { runId: 'run1', chatId: 'chat1' })
    mem.answer({ id: p.id, save: true, text: 'Prefers aisle seats on long flights' })
    expect(rt.events.filter((e) => e.type === 'memory.answered')).toEqual([expect.objectContaining({ type: 'memory.answered', runId: 'run1', chatId: 'chat1', id: p.id, saved: true, text: 'Prefers aisle seats on long flights' })])
  })
  it('No records memory.answered with saved: false and no text', () => {
    const { rt, mem } = memoryRig()
    const p = mem.propose('Prefers aisle seats', { runId: 'run1', chatId: 'chat1' })
    mem.answer({ id: p.id, save: false })
    const ev = rt.events.filter((e) => e.type === 'memory.answered')
    expect(ev).toEqual([expect.objectContaining({ id: p.id, saved: false })])
    expect('text' in (ev[0] as object)).toBe(false)
  })
})
