// SPDX-License-Identifier: AGPL-3.0-only
// SEC-REAL-2: browser profiles are separate identities (Personal, Work ...): a note saved in one was injected into the agent's prompt in every other, and Settings > Memory of the Work
// window listed the Personal notes. Notes now belong to the profile they were saved in; a note saved before this (no profile) stays visible everywhere, as it always was.
import { describe, expect, it } from 'vitest'
import { createLocalRuntime } from '../../src/mcp/local-runtime'
import { MemoryService } from '../../src/memory/service'
import { memoryStore } from '../mcp/helpers'

function rig() {
  const store = memoryStore()
  const rt = createLocalRuntime({ store })
  rt.runs.set('run-work', {} as never)
  const homeOf: Record<string, string> = { 'run-work': 'work', 'run-personal': 'personal' }
  const mem = new MemoryService({ store, runtime: rt, clock: { now: () => 1000 }, profileIdFor: (runId) => homeOf[runId] ?? '' })
  return { store, mem }
}

describe('memory belongs to the profile it was saved in', () => {
  it('a note typed in Personal is not listed in Work and is not in Work\'s prompt', () => {
    const { mem } = rig()
    mem.add('I live in Lyon, parcels go to Chronopost.', 'personal')
    mem.add('The Berlin office closes at six.', 'work')
    expect(mem.list('personal').map((m) => m.text)).toEqual(['I live in Lyon, parcels go to Chronopost.'])
    expect(mem.list('work').map((m) => m.text)).toEqual(['The Berlin office closes at six.'])
    expect(mem.memoryForPrompt('c1', 'work')).toContain('Berlin office')
    expect(mem.memoryForPrompt('c1', 'work')).not.toContain('Lyon')
    expect(mem.memoryForPrompt('c1', 'personal')).not.toContain('Berlin')
  })

  it('a note the agent proposed in a Work task and the person saved belongs to Work', () => {
    const { mem } = rig()
    const p = mem.propose('Invoices go to accounts@acme.example', { runId: 'run-work', chatId: 'c-work' })
    mem.answer({ id: p.id, save: true })
    expect(mem.list('work')).toHaveLength(1)
    expect(mem.list('personal')).toHaveLength(0)
  })

  it('a note saved before notes had a profile stays visible in every profile (nothing the person already has disappears)', () => {
    const { store, mem } = rig()
    store.repo('memories').put({ id: 'mem_old', text: 'Prefers aisle seats', source: 'user', tainted: false, createdAt: 1 } as never)
    expect(mem.list('work').map((m) => m.text)).toEqual(['Prefers aisle seats'])
    expect(mem.list('personal').map((m) => m.text)).toEqual(['Prefers aisle seats'])
    expect(mem.list().map((m) => m.text)).toEqual(['Prefers aisle seats'])
  })

  it('without a profile (a caller that does not know one) every note is listed, as before', () => {
    const { mem } = rig()
    mem.add('one', 'personal')
    mem.add('two', 'work')
    expect(mem.list()).toHaveLength(2)
  })
})
