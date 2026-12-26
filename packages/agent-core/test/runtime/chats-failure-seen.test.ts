// SPDX-License-Identifier: AGPL-3.0-only
// 24 Dec 2026: the chat list marks a chat whose task failed until the person has opened it. "Seen" is kept on the chat's own row: gone with the chat, told again by the next failure, never told or changed for another profile.
import { describe, expect, it } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { makeHarness } from './helpers'

const A = { profileId: 'profile-a' }, B = { profileId: 'profile-b' }
type Row = { id: string; failedUnseen?: boolean }
function setup() {
  const h = makeHarness()
  let t = 1_000
  const ipcAt = () => createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (x) => x, now: () => t })
  const run = (id: string, chatId: string, state: string, at: number) => h.store.repo<any>('runs').put({ id, chatId, state, startedAt: at, endedAt: at + 1, homeProfileId: 'profile-a' })
  const chat = (id: string) => h.store.repo<any>('chats').put({ id, title: id, createdAt: 1, updatedAt: 1, homeProfileId: 'profile-a' })
  const marked = async (ipc: ReturnType<typeof createChatsIpc>, scope = A) => ((await ipc['chats.list'](undefined, scope)) as Row[]).filter((c) => c.failedUnseen).map((c) => c.id)
  return { h, ipcAt, run, chat, marked, at: (n: number) => { t = n } }
}

describe('a chat whose task failed', () => {
  it('is marked until it was opened, also after a restart, and again when it fails anew', async () => {
    const s = setup(); s.chat('c1'); const ipc = s.ipcAt()
    s.run('r1', 'c1', 'error', 2_000)
    expect(await s.marked(ipc)).toEqual(['c1'])
    await ipc['chats.failureSeen']({ chatId: 'c1' }, A)
    expect(await s.marked(ipc)).toEqual([])
    s.at(9_000); expect(await s.marked(s.ipcAt())).toEqual([]) // a restart
    s.run('r2', 'c1', 'error', 3_000)
    expect(await s.marked(ipc)).toEqual(['c1'])
  })
  it('what failed before this was first kept is not marked, and a done or stopped chat never is', async () => {
    const s = setup(); for (const id of ['old', 'done', 'stopped']) s.chat(id)
    s.run('r0', 'old', 'error', 500); const ipc = s.ipcAt()
    s.run('r1', 'done', 'done', 2_000); s.run('r2', 'stopped', 'stopped', 2_000)
    expect(await s.marked(ipc)).toEqual([])
  })
  it('keeps nothing when the chat is deleted', async () => {
    const s = setup(); s.chat('c1'); const ipc = s.ipcAt(); s.run('r1', 'c1', 'error', 2_000)
    await ipc['chats.failureSeen']({ chatId: 'c1' }, A); await ipc['chats.delete']({ chatId: 'c1' }, A)
    expect(s.h.store.repo<any>('chats').get('c1')).toBeUndefined()
    await ipc['chats.failureSeen']({ chatId: 'c1' }, A) // a late word from a panel does not bring it back
    expect(s.h.store.repo<any>('chats').get('c1')).toBeUndefined()
  })
  it('another profile can neither see nor clear it, and being seen does not move the chat', async () => {
    const s = setup(); s.chat('c1'); const ipc = s.ipcAt(); s.run('r1', 'c1', 'error', 2_000)
    await ipc['chats.failureSeen']({ chatId: 'c1' }, B)
    expect(await s.marked(ipc, B)).toEqual([]); expect(await s.marked(ipc)).toEqual(['c1'])
    await ipc['chats.failureSeen']({ chatId: 'c1' }, A)
    expect(s.h.store.repo<any>('chats').get('c1')).toMatchObject({ updatedAt: 1, failureSeen: 'r1' })
  })
})
