// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area): guards. A chat renamed while its task runs keeps the person's name through the run's end and the chat's next run; the list shows it at once and keeps the chat's place;
// a fork keeps its fork mark and its profile after a run in it.
import { describe, expect, it, vi } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { makeHarness, scriptedModel } from './helpers'

vi.setConfig({ testTimeout: 30_000 })

describe('a chat renamed while it works (guards)', () => {
  it('the new name stays through the run\'s end and the next run, and the list shows it at once', async () => {
    const sm = scriptedModel([{ text: 'thinking', hang: true }, { text: 'second answer' }])
    const h = makeHarness({ model: sm.model })
    const ipc = createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
    const r = await h.rt.send({ chatId: 'c-ren', text: 'Find me a cheap flight to Rome' })
    await h.waitFor(() => sm.calls.length >= 1)
    await ipc['chats.rename']({ chatId: 'c-ren', title: '  My   Rome trip ' })
    const live = (await ipc['chats.list']()) as Array<{ id: string; title: string; state?: string }>
    expect(live.find((c) => c.id === 'c-ren')).toMatchObject({ title: 'My Rome trip', state: 'running' })
    h.rt.stop(r.runId, 'user')
    await h.rt.idle()
    expect(h.store.repo<any>('chats').get('c-ren')?.title).toBe('My Rome trip')
    await h.rt.send({ chatId: 'c-ren', text: 'And a hotel too' })
    await h.rt.idle()
    expect(h.store.repo<any>('chats').get('c-ren')?.title).toBe('My Rome trip')
  })

  it('a rename to only spaces changes nothing; a rename of a chat that does not exist is refused', async () => {
    const h = makeHarness()
    const ipc = createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
    h.store.repo<any>('chats').put({ id: 'c-x', title: 'Kept', createdAt: 1, updatedAt: 5 })
    await ipc['chats.rename']({ chatId: 'c-x', title: '   ' })
    expect(h.store.repo<any>('chats').get('c-x')).toMatchObject({ title: 'Kept', updatedAt: 5 })
    await expect(ipc['chats.rename']({ chatId: 'c-none', title: 'x' })).rejects.toThrow(/not_found/)
    await expect(ipc['chats.rename']({ chatId: 'c-x', title: 'y'.repeat(500) })).resolves.toMatchObject({ ok: true })
    expect(h.store.repo<any>('chats').get('c-x')?.title).toHaveLength(120)
  })

  it('a fork keeps its fork mark and profile after a task runs in it', async () => {
    const sm = scriptedModel([{ text: 'first' }, { text: 'in the fork' }])
    const h = makeHarness({ model: sm.model })
    const ipc = createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
    await h.rt.send({ chatId: 'c-parent', text: 'Hello there' })
    await h.rt.idle()
    const { chatId } = (await ipc['chats.fork']({ chatId: 'c-parent' })) as { chatId: string }
    const before = h.store.repo<any>('chats').get(chatId)
    await h.rt.send({ chatId, text: 'Try it another way' })
    await h.rt.idle()
    const after = h.store.repo<any>('chats').get(chatId)
    expect(after).toMatchObject({ forkOf: 'c-parent', forkOfTitle: before.forkOfTitle, title: before.title })
    expect(after.forkedAt).toBe(before.forkedAt)
  })
})
