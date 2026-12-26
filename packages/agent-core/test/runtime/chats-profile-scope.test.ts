// SPDX-License-Identifier: AGPL-3.0-only
// HI-2: chat history, replay and audit belong to the browser profile that ran them. Profile A cannot list, open, rename, replay, export or delete profile B's chats;
// a chat saved before the profile was recorded on it takes the profile its latest run recorded (migration); in-process callers (no scope) see everything.
import { describe, expect, it } from 'vitest'
import type { RunEvent } from '../../src/contracts'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { MemStore } from './helpers'

function setup() {
  const store = new MemStore()
  const chats = store.repo<Record<string, unknown> & { id: string }>('chats')
  const runs = store.repo<Record<string, unknown> & { id: string }>('runs')
  const put = (chatId: string, runId: string, home: string | undefined, over: { chatHome?: string | undefined } = {}) => {
    chats.put({ id: chatId, title: 'Chat ' + chatId, createdAt: 1, updatedAt: 2, ...(over.chatHome !== undefined || home ? { homeProfileId: 'chatHome' in over ? over.chatHome : home } : {}) })
    runs.put({ id: runId, chatId, state: 'done', startedAt: 10, endedAt: 20, ...(home ? { homeProfileId: home } : {}) })
    store.appendEvent({ runId, chatId, seq: 1, at: 11, type: 'run.state', state: 'done' } as RunEvent)
    store.repo('messages').put({ id: 'm-' + chatId, chatId, ord: 1, ui: { id: 'm-' + chatId, role: 'user', parts: [] } } as never)
  }
  put('chat-a', 'run-a', 'prof-a')
  put('chat-b', 'run-b', 'prof-b')
  const deleted: string[] = []
  const runtime = {
    listRuns: () => [],
    attach: () => () => undefined,
    deleteChat: (id: string) => deleted.push(id),
    tabClaim: () => undefined,
  }
  const ipc = createChatsIpc({ store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t, now: () => 99 })
  return { store, chats, runs, ipc, deleted, put }
}

const A = { profileId: 'prof-a' }
const B = { profileId: 'prof-b' }

describe('chats are scoped to the asking profile', () => {
  it('list shows only the asking profile\'s chats; no scope (in-process caller) shows all', async () => {
    const { ipc } = setup()
    expect(((await ipc['chats.list'](undefined, A)) as Array<{ id: string }>).map((c) => c.id)).toEqual(['chat-a'])
    expect(((await ipc['chats.list'](undefined, B)) as Array<{ id: string }>).map((c) => c.id)).toEqual(['chat-b'])
    expect(((await ipc['chats.list']()) as Array<{ id: string }>).map((c) => c.id).sort()).toEqual(['chat-a', 'chat-b'])
  })

  it('get returns null for another profile\'s chat (it looks like it does not exist), the chat for its own', async () => {
    const { ipc } = setup()
    expect(await ipc['chats.get']({ chatId: 'chat-b' }, A)).toBeNull()
    expect(await ipc['chats.get']({ chatId: 'chat-a' }, A)).toMatchObject({ chat: { id: 'chat-a' } })
    expect(await ipc['chats.get']({ chatId: 'chat-b' }, B)).toMatchObject({ chat: { id: 'chat-b' }, events: [expect.objectContaining({ type: 'run.state' })] })
  })

  it('renaming a chat changes its title only: it keeps its place in the list (UX pass FA, U1-18)', async () => {
    const { ipc, chats } = setup()
    await ipc['chats.rename']({ chatId: 'chat-a', title: '  A   better name ' }, A)
    expect(chats.get('chat-a')).toMatchObject({ title: 'A better name', updatedAt: 2 })
  })

  it('profile A cannot delete or rename profile B\'s chat; its rows and frames stay', async () => {
    const { ipc, chats, runs, deleted } = setup()
    await expect(ipc['chats.delete']({ chatId: 'chat-b' }, A)).rejects.toThrow(/not_found/)
    await expect(ipc['chats.rename']({ chatId: 'chat-b', title: 'mine now' }, A)).rejects.toThrow(/not_found/)
    expect(deleted).toEqual([])
    expect(chats.get('chat-b')?.title).toBe('Chat chat-b')
    expect(runs.get('run-b')).toBeDefined()
    expect(await ipc['chats.delete']({ chatId: 'chat-a' }, A)).toEqual({ ok: true })
    expect(deleted).toEqual(['chat-a'])
    expect(chats.get('chat-a')).toBeUndefined()
  })

  it('replay and audit export of another profile\'s run are refused / left out', async () => {
    const { ipc } = setup()
    await expect(ipc['replay.get']({ runId: 'run-b' }, A)).rejects.toThrow(/not_found/)
    expect(await ipc['replay.get']({ runId: 'run-a' }, A)).toMatchObject({ runId: 'run-a' })
    const own = (await ipc['audit.export']({}, A)) as { chats: Array<{ chat: { id: string } }> }
    expect(own.chats.map((c) => c.chat.id)).toEqual(['chat-a'])
    const other = (await ipc['audit.export']({ chatId: 'chat-b' }, A)) as { chats: unknown[] }
    expect(other.chats).toEqual([])
    const all = (await ipc['audit.export']({})) as { chats: unknown[] }
    expect(all.chats).toHaveLength(2)
  })
})

describe('migration of chats saved before the profile was recorded', () => {
  it('a chat without a profile takes its latest run\'s recorded profile; one with nothing recorded stays visible everywhere', async () => {
    const store = new MemStore()
    const chats = store.repo<Record<string, unknown> & { id: string }>('chats')
    const runs = store.repo<Record<string, unknown> & { id: string }>('runs')
    chats.put({ id: 'old-b', title: 'Old B', createdAt: 1, updatedAt: 2 })
    runs.put({ id: 'r1', chatId: 'old-b', state: 'done', startedAt: 1, homeProfileId: 'prof-a' })
    runs.put({ id: 'r2', chatId: 'old-b', state: 'done', startedAt: 5, homeProfileId: 'prof-b' })
    chats.put({ id: 'orphan', title: 'Orphan', createdAt: 1, updatedAt: 2 })
    runs.put({ id: 'r3', chatId: 'orphan', state: 'done', startedAt: 1 })
    const ipc = createChatsIpc({ store, runtime: { listRuns: () => [], attach: () => () => undefined, deleteChat: () => undefined, tabClaim: () => undefined } as never, listTabs: async () => [], scrub: (t) => t })
    expect(chats.get('old-b')?.homeProfileId).toBe('prof-b') // written once, from the latest run
    expect(chats.get('orphan')?.homeProfileId).toBeUndefined()
    expect(((await ipc['chats.list'](undefined, A)) as Array<{ id: string }>).map((c) => c.id)).toEqual(['orphan'])
    expect(((await ipc['chats.list'](undefined, B)) as Array<{ id: string }>).map((c) => c.id).sort()).toEqual(['old-b', 'orphan'])
  })
})
