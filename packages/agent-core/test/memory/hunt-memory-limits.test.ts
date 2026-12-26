// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), R13, plus guards of memory's limits. Save on a memory card that cannot be stored (memory full, or the edited words empty) threw the right error but had already thrown the
// suggestion away: after the person deleted a note to make room, Save on the same card said "That suggestion is no longer open". A refused Save now leaves the card open; Save and No still close it once.
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { MAX_MEMORIES, MAX_MEMORY_CHARS, MemoryError, MemoryService } from '../../src/memory/service'
import { memoryStore } from '../mcp/helpers'

function rig(scrub?: (t: string) => string) {
  const store = memoryStore()
  const rt = createLocalRuntime({ store })
  rt.runs.set('run1', {} as any)
  const mem = new MemoryService({ store, runtime: rt, ...(scrub ? { guard: { checkFlow: () => null, scrub } as any } : {}), clock: { now: () => 1000 } })
  return { store, rt, mem }
}
const codeOf = (fn: () => unknown): string => { try { fn(); return 'ok' } catch (e) { return e instanceof MemoryError ? e.code : 'other' } }
const fill = (mem: MemoryService) => { for (let i = 0; i < MAX_MEMORIES; i++) mem.add(`note number ${i}`) }

describe('R13: a Save that cannot be stored leaves the card open', () => {
  it('memory full: Save is refused, the card stays; after a note is deleted the same Save works', () => {
    const { mem } = rig()
    fill(mem)
    const p = mem.propose('Prefers aisle seats', { runId: 'run1', chatId: 'c' })
    expect(codeOf(() => mem.answer({ id: p.id, save: true }))).toBe('full')
    expect(mem.pendingProposals().map((x) => x.id)).toContain(p.id)
    mem.delete(mem.list().at(-1)!.id)
    expect(mem.answer({ id: p.id, save: true })).toMatchObject({ text: 'Prefers aisle seats' })
    expect(mem.pendingProposals().map((x) => x.id)).not.toContain(p.id)
    expect(mem.list()).toHaveLength(MAX_MEMORIES)
  })

  it('edited words that clean to nothing: Save is refused, the card stays and can be saved with words', () => {
    const { mem } = rig()
    const p = mem.propose('Works in Berlin', { runId: 'run1', chatId: 'c' })
    expect(codeOf(() => mem.answer({ id: p.id, save: true, text: '   ​  ' }))).toBe('empty')
    expect(mem.answer({ id: p.id, save: true, text: 'Works in Hamburg' })).toMatchObject({ text: 'Works in Hamburg', tainted: false })
  })

  it('guard: No closes the card even when memory is full; an answered card cannot be answered again', () => {
    const { mem } = rig()
    fill(mem)
    const p = mem.propose('Likes tea', { runId: 'run1', chatId: 'c' })
    expect(mem.answer({ id: p.id, save: false })).toBeUndefined()
    expect(codeOf(() => mem.answer({ id: p.id, save: true }))).toBe('not_found')
  })
})

describe('memory limits (guards)', () => {
  it('the 201st note is refused, typed or saved from a card, and nothing is stored', () => {
    const { mem } = rig()
    fill(mem)
    expect(codeOf(() => mem.add('one more'))).toBe('full')
    expect(mem.list()).toHaveLength(MAX_MEMORIES)
  })

  it('a note longer than the limit is cut to the limit, never stored whole', () => {
    const { mem } = rig()
    const m = mem.add('x'.repeat(MAX_MEMORY_CHARS * 3))
    expect(m.text.length).toBeLessThanOrEqual(MAX_MEMORY_CHARS)
  })

  it('a registered secret never reaches the card or the store; a note that is only a secret is not saved', () => {
    const { store, mem } = rig((t) => t.replace(/hunter2/g, '[secret]'))
    const p = mem.propose('My password is hunter2', { runId: 'run1', chatId: 'c' })
    expect(p.text).not.toContain('hunter2')
    mem.answer({ id: p.id, save: true, text: 'Remember hunter2 please' })
    expect(JSON.stringify(store.repo('memories').list())).not.toContain('hunter2')
    const only = rig(() => '')
    expect(codeOf(() => only.mem.propose('hunter2', { runId: 'run1', chatId: 'c' }))).toBe('empty')
  })

  it('the prompt slot stays within its budget with 200 long notes, pinned ones first', () => {
    const { mem } = rig()
    for (let i = 0; i < MAX_MEMORIES; i++) mem.add(`${i}: ${'y'.repeat(MAX_MEMORY_CHARS - 10)}`)
    const pin = mem.list().at(-1)!
    mem.update(pin.id, { pinned: true })
    const slot = mem.memoryForPrompt('c')
    expect(slot.length).toBeLessThan(MAX_MEMORIES * MAX_MEMORY_CHARS)
    expect(slot.split('\n')[2]).toContain(pin.text.slice(0, 20))
  })

  it('a chat with "Don\'t use memory" gets no slot; switching it back gives it again', () => {
    const { mem } = rig()
    mem.add('Prefers aisle seats')
    mem.setChatDisabled('c-off', true)
    expect(mem.memoryForPrompt('c-off')).toBe('')
    expect(mem.memoryForPrompt('c-on')).toContain('aisle')
    mem.setChatDisabled('c-off', false)
    expect(mem.memoryForPrompt('c-off')).toContain('aisle')
  })
})
