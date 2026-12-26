// SPDX-License-Identifier: AGPL-3.0-only
// Agent review (runtime area), O3 (decided by the team, 17 Dec). Deleting a chat stops its registered starts (R7), but a second message that was only WAITING for the chat's first start (not
// registered yet) went on once the first was stopped and started a task in the deleted chat, writing the chat back. A message that was already on its way when the chat was deleted now starts nothing.
// A message sent AFTER the delete is the person's own new message: "Delete all history" and a delete in another window leave the chat open in the panel, and that message starts the chat afresh
// (b35dde715 refused it for 5 minutes: the regression engine8b-r5-close found).
import { describe, expect, it, vi } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { makeHarness, scriptedModel, sleep } from './helpers'

vi.setConfig({ testTimeout: 30_000 })
const codeOf = async (p: Promise<unknown>): Promise<string> => p.then(() => 'started', (e: { code?: string }) => e.code ?? 'error')

function rig() {
  const clock = { t: 1_800_000_000_000 }
  let open!: () => void
  const gate = new Promise<void>((r) => (open = r))
  const sm = scriptedModel([{ text: 'an answer' }])
  const h = makeHarness({ model: sm.model, overrides: { now: () => clock.t, guardTasks: { begin: async () => { await gate }, end: async () => undefined, receiptOf: () => undefined, cancel: () => undefined } as never } })
  const ipc = createChatsIpc({ store: h.store as never, runtime: h.rt as never, listTabs: async () => [], scrub: (t) => t })
  return { h, sm, ipc, open, clock }
}

describe('O3: nothing starts in a deleted chat', () => {
  it('two messages in the start window, then Delete: neither starts, the chat stays gone, the model is never asked', async () => {
    const { h, sm, ipc, open } = rig()
    h.store.repo<any>('chats').put({ id: 'c-del', title: 'Old', createdAt: 1, updatedAt: 1 })
    const first = codeOf(h.rt.send({ chatId: 'c-del', text: 'First message' }))
    await sleep(5)
    const second = codeOf(h.rt.send({ chatId: 'c-del', text: 'Second message' })) // waits for the first start
    await sleep(5)
    await ipc['chats.delete']({ chatId: 'c-del' })
    open()
    expect(await first).toBe('start_stopped')
    expect(await second).toBe('start_stopped')
    await h.rt.idle()
    expect(sm.calls).toHaveLength(0)
    expect(h.store.repo('chats').get('c-del')).toBeUndefined()
    expect(h.store.repo<any>('messages').list({ chatId: 'c-del' })).toHaveLength(0)
  })

  it('a NEW message after the delete starts the chat afresh (Delete all history, or a delete in another window, leaves the chat open): only its own words, none of the old ones', async () => {
    const { h, sm, ipc, open } = rig()
    open()
    await h.rt.send({ chatId: 'c-again', text: 'OLD WORDS' })
    await h.rt.idle()
    await ipc['chats.deleteAll']({})
    expect(h.store.repo('chats').get('c-again')).toBeUndefined()
    expect(await codeOf(h.rt.send({ chatId: 'c-again', text: 'NEW WORDS' }))).toBe('started')
    await h.rt.idle()
    const texts = h.store.repo<any>('messages').list({ chatId: 'c-again' }).filter((m: any) => m.role === 'user').map((m: any) => m.ui.parts[0].text)
    expect(texts).toEqual(['NEW WORDS'])
    expect(JSON.stringify(sm.calls.at(-1)!.prompt)).not.toContain('OLD WORDS')
  })

  it('a hosted coding agent started after the delete is an ordinary start too', async () => {
    const { h, ipc, open } = rig()
    open()
    h.store.repo<any>('chats').put({ id: 'c-code', title: 'Old', createdAt: 1, updatedAt: 1 })
    await ipc['chats.delete']({ chatId: 'c-code' })
    expect(await codeOf(h.rt.startExternalRun({ principal: { kind: 'agent', chatId: 'c-code' }, title: 'Coding agent', origins: [], allowActions: true, hosted: { text: 'Fix it', chatId: 'c-code' }, own: true }))).toBe('started')
  })

  it('long after the delete the same id is an ordinary chat too (the record of deletes is short-lived)', async () => {
    const { h, ipc, open, clock } = rig()
    open()
    h.store.repo<any>('chats').put({ id: 'c-late', title: 'Old', createdAt: 1, updatedAt: 1 })
    await ipc['chats.delete']({ chatId: 'c-late' })
    clock.t += 60 * 60_000
    expect(await codeOf(h.rt.send({ chatId: 'c-late', text: 'Hello again' }))).toBe('started')
    await h.rt.idle()
  })
})
