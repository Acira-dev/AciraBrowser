// SPDX-License-Identifier: AGPL-3.0-only
// B15: a chat's own choice (`care` on the chat row) is kept by EVERY writer of the chats table. A field lost by one writer is a silent fault (the chat comes back with another word).
// The writers (grep of the chats table, 24 Dec 2026):
//   run-manager.ts   startRun: every send writes the row (new chat, a later message, an edit of an earlier one) -> kept (this file)
//   chats-ipc.ts     chats.rename, the profile-home migration, chats.setCare (writes it), chats.fork (a NEW row; the panel writes the fork's choice), delete / deleteAll (the row goes with its field)
//   store-ipc.cjs    chats.rename (the store-only fallback; spreads the row)
//   agent-main.cjs   creates a row for a chat it does not know (a new row)
//   ai-history-store.cjs  imported chats (new, read-only rows) and their removal
// Pin and the automatic title are not row writers: pins live in the settings (`chats.marks`), and a title is only ever set when the row is made or renamed.
import { afterEach, describe, expect, it } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { makeHarness, MemStore, scriptedModel, type Harness } from './helpers'

const hs: Harness[] = []
afterEach(async () => { for (const h of hs.splice(0)) await h.rt.idle?.() })
const CARE = { posture: 'read_only', providerId: 'p1', modelId: 'm1', effort: 'high', at: 5 }
const careOf = (store: MemStore) => (store.repo<{ id: string; care?: unknown }>('chats').get('c') as { care?: unknown } | undefined)?.care

function rig() {
  const store = new MemStore()
  store.repo<Record<string, unknown> & { id: string }>('chats').put({ id: 'c', title: 'Chat', createdAt: 1, updatedAt: 2, homeProfileId: 'p1', care: CARE })
  const { model } = scriptedModel([{ text: 'One.' }, { text: 'Two.' }, { text: 'Three.' }])
  const h = makeHarness({ model, store })
  hs.push(h)
  const ipc = createChatsIpc({ store, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t, now: () => 99 })
  return { store, h, ipc }
}

describe('every writer of the chats table keeps the chat\'s choice', () => {
  it('a send, a second send and an edit of an earlier message', async () => {
    const { store, h } = rig()
    await h.rt.send({ chatId: 'c', text: 'first' })
    await h.rt.idle()
    expect(careOf(store)).toEqual(CARE)
    await h.rt.send({ chatId: 'c', text: 'second' })
    await h.rt.idle()
    expect(careOf(store)).toEqual(CARE)
    const first = store.repo<{ id: string; chatId: string; startedAt: number }>('runs').list({ chatId: 'c' }).sort((a, b) => a.startedAt - b.startedAt)[0]!
    await (h.rt as unknown as { send(i: unknown): Promise<unknown> }).send({ chatId: 'c', text: 'first, changed', replaces: first.id })
    await h.rt.idle()
    expect(careOf(store)).toEqual(CARE)
  })
  it('a rename and the profile migration', async () => {
    const { store, ipc } = rig()
    await ipc['chats.rename']({ chatId: 'c', title: 'Renamed' })
    expect(careOf(store)).toEqual(CARE)
    expect(store.repo<{ id: string; title: string }>('chats').get('c')!.title).toBe('Renamed')
  })
  it('deleting the chat and "Delete all" take the choice with the row; a fork does not carry it (the panel writes the fork\'s own)', async () => {
    const { store, ipc } = rig()
    const fork = (await ipc['chats.fork']({ chatId: 'c' })) as { chatId: string }
    expect((store.repo<{ id: string; care?: unknown }>('chats').get(fork.chatId) as { care?: unknown }).care).toBeUndefined()
    await ipc['chats.delete']({ chatId: 'c' })
    expect(store.repo('chats').get('c')).toBeUndefined()
    await ipc['chats.deleteAll']()
    expect(store.repo('chats').list()).toEqual([])
  })
})
