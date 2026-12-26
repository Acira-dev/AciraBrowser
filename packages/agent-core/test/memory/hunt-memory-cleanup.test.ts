// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), O4 (decided by the team, 17 Dec).
//  - "Don't use memory" kept the last 500 chats: switching it off for a 501st chat silently switched the OLDEST one back on, and its notes reached the model again. Over 500, the ids of chats that no longer
//    exist are dropped instead; a chat that exists keeps its switch.
//  - An unanswered memory card stayed in memory for good. It is often answered after its task's last words (like a rule-change card), so it is kept for PROPOSAL_KEEP_AFTER_RUN_MS after its run ended, then
//    dropped.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { MemoryError, MemoryService, PROPOSAL_KEEP_AFTER_RUN_MS } from '../../src/memory/service'
import { memoryStore } from '../mcp/helpers'

function rig() {
  const clock = { t: 1_000_000, now() { return this.t } }
  const store = memoryStore()
  const rt = createLocalRuntime({ store })
  rt.runs.set('run1', {} as any)
  rt.runs.set('run2', {} as any)
  const mem = new MemoryService({ store, runtime: rt, clock })
  const end = (runId: string, state = 'done') => rt.emit({ type: 'run.state', runId, chatId: 'c', state } as RunEvent)
  return { store, rt, mem, clock, end }
}
const codeOf = (fn: () => unknown): string => { try { fn(); return 'ok' } catch (e) { return e instanceof MemoryError ? e.code : 'other' } }

describe('O4: "Don\'t use memory" past 500 chats', () => {
  it('the 501st switch keeps every existing chat switched off; ids of deleted chats are what goes', () => {
    const { store, mem } = rig()
    for (let i = 0; i < 500; i++) {
      if (i % 2 === 0) store.repo<any>('chats').put({ id: `c-${i}`, title: 't', createdAt: 1, updatedAt: 1 }) // odd ids: chats deleted since
      mem.setChatDisabled(`c-${i}`, true)
    }
    store.repo<any>('chats').put({ id: 'c-new', title: 't', createdAt: 1, updatedAt: 1 })
    mem.setChatDisabled('c-new', true)
    expect(mem.isDisabledFor('c-0')).toBe(true) // the oldest, still a chat: stays off
    expect(mem.isDisabledFor('c-498')).toBe(true)
    expect(mem.isDisabledFor('c-new')).toBe(true)
    expect(mem.isDisabledFor('c-1')).toBe(false) // a deleted chat's id is gone
    expect(mem.disabledChats()).toHaveLength(251)
  })

  it('500 existing chats switched off and one more: none is switched back on', () => {
    const { store, mem } = rig()
    for (let i = 0; i <= 500; i++) {
      store.repo<any>('chats').put({ id: `k-${i}`, title: 't', createdAt: 1, updatedAt: 1 })
      mem.setChatDisabled(`k-${i}`, true)
    }
    expect(mem.disabledChats()).toHaveLength(501)
    expect(mem.isDisabledFor('k-0')).toBe(true)
    mem.add('Prefers aisle seats')
    expect(mem.memoryForPrompt('k-0')).toBe('')
  })
})

describe('O4: unanswered memory cards of ended runs', () => {
  it('kept while the run works and for a while after its end (Save still works then), dropped after', () => {
    const { mem, clock, end } = rig()
    const a = mem.propose('Prefers aisle seats', { runId: 'run1', chatId: 'c' })
    const b = mem.propose('Likes tea', { runId: 'run2', chatId: 'c' })
    clock.t += 2 * PROPOSAL_KEEP_AFTER_RUN_MS // a long task: its card stays open while it works
    expect(mem.pendingProposals().map((p) => p.id).sort()).toEqual([a.id, b.id].sort())
    end('run1')
    clock.t += PROPOSAL_KEEP_AFTER_RUN_MS - 1000
    expect(mem.answer({ id: a.id, save: true })).toMatchObject({ text: 'Prefers aisle seats' }) // answered after the task's last words
    end('run2', 'stopped')
    clock.t += PROPOSAL_KEEP_AFTER_RUN_MS + 1000
    expect(mem.pendingProposals()).toHaveLength(0)
    expect(codeOf(() => mem.answer({ id: b.id, save: true }))).toBe('not_found')
  })

  it('an end told twice (a Stop told again) does not move the time it is kept from', () => {
    const { mem, clock, end } = rig()
    const a = mem.propose('Works in Berlin', { runId: 'run1', chatId: 'c' })
    end('run1', 'stopped')
    clock.t += PROPOSAL_KEEP_AFTER_RUN_MS - 1000
    end('run1', 'stopped')
    clock.t += 2000
    expect(mem.pendingProposals().map((p) => p.id)).not.toContain(a.id)
  })

  it('a state that is not an end, or another run\'s end, keeps the card', () => {
    const { mem, clock, end } = rig()
    const a = mem.propose('Works in Berlin', { runId: 'run1', chatId: 'c' })
    end('run1', 'awaiting_approval')
    end('run2', 'done')
    clock.t += 10 * PROPOSAL_KEEP_AFTER_RUN_MS
    expect(mem.pendingProposals().map((p) => p.id)).toContain(a.id)
  })
})
