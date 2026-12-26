// SPDX-License-Identifier: AGPL-3.0-only
// I5-B: a chat imported from another AI tool (Claude Code, Codex) is an archive: chats.list / chats.get serve it with its import marker, it can be renamed and
// deleted, it is left out of the audit export, and NO run can start in it, so its text is never loaded as model history.
import { afterEach, describe, expect, it } from 'vitest'
import { createChatsIpc } from '../../src/core/chats-ipc'
import { RuntimeError } from '../../src/runtime/run-manager'
import { makeHarness, MemStore, scriptedModel, type Harness } from './helpers'

let hs: Harness[] = []
afterEach(async () => {
  for (const h of hs) await h.rt.dispose()
  hs = []
})

type Row = Record<string, unknown> & { id: string }

function seed(store: MemStore): void {
  const chats = store.repo<Row>('chats')
  const messages = store.repo<Row>('messages')
  chats.put({
    id: 'imp_cc_1', title: 'Fix the login bug', createdAt: 100, updatedAt: 900, readOnly: true,
    aiHistoryImport: { source: 'claude-code', batchId: 'B1', sourceId: 's1', importedAt: 5000, messages: 2, project: 'my-app' },
  })
  messages.put({ id: 'imp_cc_1_m0000', chatId: 'imp_cc_1', ord: 0, role: 'user', createdAt: 100, ui: { id: 'imp_cc_1_m0000', role: 'user', parts: [{ type: 'text', text: 'imported question' }] } })
  messages.put({ id: 'imp_cc_1_m0001', chatId: 'imp_cc_1', ord: 1, role: 'assistant', createdAt: 200, ui: { id: 'imp_cc_1_m0001', role: 'assistant', parts: [{ type: 'text', text: 'imported answer' }] } })
  chats.put({ id: 'live-1', title: 'My own task', createdAt: 1, updatedAt: 2 })
}

function ipcOf(store: MemStore, deleted: string[] = []) {
  const runtime = { listRuns: () => [], attach: () => () => undefined, deleteChat: (id: string) => { deleted.push(id) }, tabClaim: () => undefined }
  return createChatsIpc({ store, runtime: runtime as never, listTabs: async () => [], scrub: (t) => t, now: () => 99 })
}

describe('imported chats in chats.*', () => {
  it('list carries the import marker and readOnly; get returns the stored messages and the same chat row', async () => {
    const store = new MemStore()
    seed(store)
    const ipc = ipcOf(store)
    const list = (await ipc['chats.list']()) as Array<Record<string, unknown>>
    const imported = list.find((c) => c.id === 'imp_cc_1')!
    expect(imported).toMatchObject({ title: 'Fix the login bug', updatedAt: 900, readOnly: true, aiHistoryImport: { source: 'claude-code', batchId: 'B1', project: 'my-app' } })
    expect(imported.runId).toBeUndefined()
    expect(imported.needsYou).toBe(false)
    const plain = list.find((c) => c.id === 'live-1')!
    expect(plain.readOnly).toBeUndefined()
    expect(plain.aiHistoryImport).toBeUndefined()
    const got = (await ipc['chats.get']({ chatId: 'imp_cc_1' })) as { chat: Record<string, unknown>; messages: Array<{ role: string }>; events: unknown[]; activeRunId?: string }
    expect(got.chat).toMatchObject({ readOnly: true, aiHistoryImport: { source: 'claude-code' } })
    expect(got.messages.map((m) => m.role)).toEqual(['user', 'assistant'])
    expect(got.events).toEqual([])
    expect(got.activeRunId).toBeUndefined()
  })

  it('can be renamed and deleted like any chat (messages go with it); the audit export leaves it out', async () => {
    const store = new MemStore()
    seed(store)
    const deleted: string[] = []
    const ipc = ipcOf(store, deleted)
    await ipc['chats.rename']({ chatId: 'imp_cc_1', title: 'My renamed import' })
    expect(store.repo<Row>('chats').get('imp_cc_1')).toMatchObject({ title: 'My renamed import', readOnly: true })
    const audit = (await ipc['audit.export']({})) as { chats: Array<{ chat: { id: string } }> }
    expect(audit.chats.map((c) => c.chat.id)).toEqual(['live-1'])
    expect(await ipc['chats.delete']({ chatId: 'imp_cc_1' })).toEqual({ ok: true })
    expect(store.repo('chats').get('imp_cc_1')).toBeUndefined()
    expect(store.repo('messages').list({ chatId: 'imp_cc_1' })).toEqual([])
    expect(deleted).toEqual(['imp_cc_1'])
  })
})

describe('no run can start in an imported chat', () => {
  it('send, startRun (schedules, skills) refuse it with read_only; nothing is persisted or loaded as history; a new chat works', async () => {
    const store = new MemStore()
    seed(store)
    const { model, calls } = scriptedModel([{ text: 'fresh answer' }])
    const h = makeHarness({ model, store })
    hs.push(h)
    await expect(h.rt.send({ chatId: 'imp_cc_1', text: 'continue this please' })).rejects.toBeInstanceOf(RuntimeError)
    await expect(h.rt.send({ chatId: 'imp_cc_1', text: 'again' })).rejects.toMatchObject({ code: 'read_only' })
    await expect(h.rt.startRun({ chatId: 'imp_cc_1', prompt: 'scheduled', principal: { kind: 'schedule', scheduleId: 's' } } as never)).rejects.toMatchObject({ code: 'read_only' })
    await h.rt.idle()
    expect(calls).toHaveLength(0)
    expect(store.repo('messages').list({ chatId: 'imp_cc_1' })).toHaveLength(2)
    expect(store.repo<Row>('runs').list().filter((r) => r.chatId === 'imp_cc_1')).toEqual([])
    expect(store.repo<Row>('chats').get('imp_cc_1')).toMatchObject({ title: 'Fix the login bug', readOnly: true })
    // a new chat is unaffected, and the model never sees the imported text
    const { runId } = await h.rt.send({ chatId: 'new-chat', text: 'hello' })
    await h.rt.idle()
    expect(h.runObj(runId).state).toBe('done')
    expect(JSON.stringify(calls.map((c) => c.prompt))).not.toContain('imported question')
  })
})
